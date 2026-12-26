// squadrant workspace — the catalog of documents under the workspace root (@squadrant/workspace-catalog).
import { execFile } from "node:child_process";
import path from "node:path";
import readline from "node:readline/promises";
import { Command, Option } from "commander";
import chalk from "chalk";
import { loadConfig } from "@squadrant/shared";
import {
  actor, addItem, allRoots, alsoOf, applyKinds, applyMoves, behindLine, catalogExists, checkKinds, closeItems, findItems, formatSize, itemId, kindsUse, loadKinds, newPath, openStore, planMoves, readMoves, reconcile, scan,
  requireSqlite, showItem, snapshot, status, supersede, sweep, RECENT_MINUTES, toMove, undoMoves, writePage, type Ctx, type Item, type KindsCheck, type ScanReport, type Tally,
} from "@squadrant/workspace-catalog";
import { documentRoots } from "../lib/document-roots.js";
import { quote } from "../lib/workspace-hook.js";

/**
 * read: never creates anything; an absent catalog reads as empty.
 * write: needs a catalog. Only start creates one, so the operator decides when the first scan happens.
 */
type Access = "read" | "write" | "start";

export function buildCtx(access: Access, o: { createKinds?: boolean } = {}): Ctx {
  requireSqlite(); // fails before kinds.yaml or the catalog is created
  // Kinds first: a mistake in that file must stop the command before the catalog is touched.
  const kinds = loadKinds(undefined, { create: o.createKinds ?? access === "start" });
  const exists = catalogExists();
  if (access === "write" && !exists) throw new Error("no catalog yet; the operator starts it with: squadrant workspace scan");
  const store = access === "read" ? (exists ? openStore(undefined, { readOnly: true }) : openStore(":memory:")) : openStore();
  const projects = Object.keys(loadConfig().projects);
  return { store, kinds, roots: allRoots(kinds, projects, documentRoots(projects)), by: actor(process.env), now: () => new Date() };
}

/** Runs one command body; every error is one line on stderr and exit 1. */
async function run(access: Access, body: (ctx: Ctx) => void | Promise<void>, o: { createKinds?: boolean } = {}): Promise<void> {
  try {
    const ctx = buildCtx(access, o);
    try { await body(ctx); } finally { ctx.store.close(); }
  } catch (e) {
    console.error(chalk.red((e as Error).message));
    process.exit(1);
  }
}

/** Anything but y or yes is a no, and so is closing the input. */
async function confirm(question: string): Promise<boolean> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const closed = new Promise<string>((done) => rl.once("close", () => done("")));
    return /^y(es)?$/i.test((await Promise.race([rl.question(question), closed])).trim());
  } finally { rl.close(); }
}

const json = (v: unknown) => console.log(JSON.stringify(v, null, 2));
const line = (i: Item) => `${i.id}  ${i.kind}  ${i.project}  ${i.title}  ${i.location}`;

function printScan(r: ScanReport): void {
  const parts = (["created", "updated", "moved", "missing", "found", "reclassified"] as const).filter((k) => r[k]).map((k) => `${r[k]} ${k}`);
  console.log(parts.join(", ") || "no changes");
  const kinds = Object.entries(r.byKind).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(", ");
  if (kinds) console.log(`catalog: ${kinds}; ${r.inbox} in inbox`);
  if (r.unknownDirs.length) console.log(`not scanned (no such project in the config): ${r.unknownDirs.join(", ")}`);
  for (const p of r.unreadable) console.log(`could not read: ${p}`);
}

const parsePairs = (flag: string, pairs: string[] = []) => Object.fromEntries(pairs.map((p) => {
  const at = p.indexOf("=");
  if (at < 1) throw new Error(`${flag}, got "${p}"`);
  return [p.slice(0, at), p.slice(at + 1)];
}));
const collect = (v: string, all: string[] = []) => [...all, v];

const share = (n: number, of: number) => `${n} of ${of} (${of ? Math.round((n / of) * 100) : 100}%)`;
const sorted = (t: Tally) => [share(t.sorted, t.documents), share(t.sortedFiles, t.files)];

function printCheck(c: KindsCheck, draft: string, replace: string[]): void {
  const [a, b] = [sorted(c.before), sorted(c.after)];
  console.log(`documents sorted: ${a[0]} -> ${b[0]}\nfiles sorted: ${a[1]} -> ${b[1]}`);
  if (c.added.length) console.log(`new kinds: ${c.added.join(", ")}`);
  if (c.removed.length) console.log(`removed kinds: ${c.removed.join(", ")}`);
  for (const m of c.changes) console.log(`${String(m.count).padStart(6)}  ${m.from} -> ${m.to}`);
  console.log(`new on the delete list: ${c.toDelete.length}${c.toDelete.length ? ` (${c.dueNow} of them now, the rest later)` : ""}`);
  for (const i of c.toDelete) console.log(`  ${line(i)}`);
  console.log(`nothing was written. Apply it with:\n  squadrant workspace kinds --apply ${quote(draft)}${replace.map((r) => ` --replace ${quote(r)}`).join("")} --checked ${c.code}${c.toDelete.length ? ` --allow-delete ${c.toDelete.length}` : ""}`);
}

export function createWorkspaceCommand(): Command {
  const cmd = new Command("workspace").description("Catalog of the documents in the workspace: find, file, replace and clean them up");

  cmd.command("new").description("Print the path a new document should be written to")
    .requiredOption("--kind <kind>").requiredOption("--project <project>").requiredOption("--title <title>").option("--feature <name>", "a feature of the project; it starts the file name")
    .option("--no-date", "for a document that stays alive: a plan, a tracker, a tool").option("--ext <ext>", "file extension (default md; none for folder kinds)")
    .action((o: { kind: string; project: string; title: string; feature?: string; date: boolean; ext?: string }) => run("read", (ctx) => console.log(newPath(ctx, o))));

  cmd.command("add").description("Register a file, folder or URL, or update what the catalog says about it. Prints the id")
    .argument("<path or url>")
    .option("--kind <kind>").option("--project <project>", "for a URL").option("--title <title>").option("--supersedes <id>", "the item this one replaces")
    .option("--meta <key=value>", "repeatable; for example pr=12 or task=t1", collect).option("--propose-kind <name>", "no kind fits: suggest one and leave the item in the inbox")
    .option("--feature <name>", "repeatable; one more feature than the file name says", collect)
    .option("--also <name>", "repeatable; another project it is also for, or a group for the others of that group", collect)
    .action((target: string, o: { also?: string[]; feature?: string[]; kind?: string; project?: string; title?: string; supersedes?: string; meta?: string[]; proposeKind?: string }) =>
      run("write", (ctx) => console.log(addItem(ctx, target, { ...o, features: o.feature, meta: o.meta && parsePairs("--meta takes key=value", o.meta) }).id)));

  cmd.command("find").description("Find current documents; every word must match a title, path, kind, project or note, or a document inside a folder")
    .argument("<words...>")
    .option("--kind <kind>").option("--project <project>").option("--feature <name>").option("--body", "also search inside text files").option("--all", "include old, expired, missing and deleted ones").option("--json")
    .action((words: string[], o: { kind?: string; project?: string; feature?: string; body?: boolean; all?: boolean; json?: boolean }) => run("read", (ctx) => {
      const r = findItems(ctx, words, o);
      if (o.json) return json(r);
      for (const i of r.items) {
        console.log(line(i));
        const inner = r.inner[i.id] ?? [];
        for (const f of inner.slice(0, 5)) console.log(`    ${path.join(i.location, f)}`);
        if (inner.length > 5) console.log(`    and ${inner.length - 5} more in it`);
      }
      if (!r.items.length) console.log("no match");
      for (const k of new Set(r.items.map((i) => i.kind))) if (ctx.kinds.kinds[k]) console.log(chalk.dim(`${k}: ${ctx.kinds.kinds[k].describe}`));
      const left = Object.entries(r.hidden).filter(([, n]) => n).map(([k, n]) => `${n} ${k}`);
      if (left.length && !o.all) console.log(`left out: ${left.join(", ")} (use --all)`);
    }));

  cmd.command("show").description("One document: details, versions and history").argument("<id>").option("--json")
    .action((id: string, o: { json?: boolean }) => run("read", (ctx) => {
      const r = showItem(ctx, id);
      if (o.json) return json(r);
      const { item: i } = r;
      console.log(line(i));
      console.log(`status: ${i.status}${i.missing ? ", missing" : ""}${i.inbox ? ", in inbox" : ""}; ${i.mode} ${i.unit}${i.size === null ? "" : `, ${formatSize(i.size)}`}`);
      for (const [k, v] of Object.entries(i.meta)) if (k !== "also") console.log(`${k}: ${v}`);
      if (alsoOf(i).length) console.log(`also for: ${alsoOf(i).join(", ")}`);
      if (r.chain.length > 1) console.log("versions, oldest first:\n" + r.chain.map((c) => `  ${c.id === i.id ? "*" : " "} ${c.id}  ${c.title}`).join("\n"));
      console.log("history:\n" + r.events.map((e) => `  ${e.at}  ${e.type}  ${e.by}${Object.keys(e.detail).length ? "  " + JSON.stringify(e.detail) : ""}`).join("\n"));
    }));

  cmd.command("supersede").description("Mark a document as replaced by a newer one. Moves no file")
    .argument("<new>", "id or path").argument("<old>", "id or path")
    .action((next: string, old: string) => run("write", (ctx) => {
      const [a, b] = [itemId(ctx, next), itemId(ctx, old)];
      supersede(ctx, a, b);
      console.log(`${a} replaces ${b}`);
    }));

  cmd.command("close").description("The work is done: start the retention clock").argument("[id]").option("--pr <number>").option("--task <task>")
    .action((id: string | undefined, o: { pr?: string; task?: string }) => run("write", (ctx) => {
      if ([id, o.pr, o.task].filter((x) => x !== undefined).length !== 1) throw new Error("give one of: <id>, --pr, --task");
      const hits = closeItems(ctx, { id, ...o });
      console.log(hits.length ? hits.map(line).join("\n") : "nothing matched");
    }));

  cmd.command("snapshot").description("Keep a copy of the current content before a large rewrite. Prints the copy's path").argument("<id>")
    .action((id: string) => run("write", (ctx) => console.log(snapshot(ctx, id))));

  cmd.command("move").description("Move documents on disk and in the catalog. Shows what it would do; --apply does it and writes an undo list")
    .argument("[from]", "a path, or one from the workspace root on").argument("[to]", "the new path; with a slash at the end: into that folder")
    .option("--list <file>", "many at once: <old path><tab><new path> per line").option("--undo <list>", "put back what --apply moved").option("--apply")
    .option("--recent", `also move what changed in the last ${RECENT_MINUTES} minutes`)
    .action((from: string | undefined, to: string | undefined, o: { list?: string; undo?: string; apply?: boolean; recent?: boolean }) => run(o.apply || o.undo ? "write" : "read", (ctx) => {
      const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
      if ([from, o.list, o.undo].filter((x) => x !== undefined).length !== 1 || (from === undefined) !== (to === undefined)) throw new Error("give <from> <to>, --list <file> or --undo <list>");
      if (o.undo) {
        const r = undoMoves(ctx, o.undo);
        return console.log(`put back ${count(r.moved, "path")} with ${count(r.documents, "document")}${r.skipped ? `; ${r.skipped} were back already` : ""}`);
      }
      const moves = o.list ? readMoves(o.list) : [toMove(from!, to!)];
      if (o.apply) {
        const r = applyMoves(ctx, moves, o);
        return console.log(`moved ${count(r.moved, "path")} with ${count(r.documents, "document")}\nput them back with: squadrant workspace move --undo ${quote(r.list)}`);
      }
      const plan = planMoves(ctx, moves, o), bad = plan.filter((p) => p.problem).length;
      for (const p of plan) console.log(`${p.problem ? "NO " : "ok "} ${p.from} -> ${p.to} (${count(p.documents, "document")})${p.problem ? `: ${p.problem}` : ""}`);
      console.log(bad ? `${count(bad, "problem")}; nothing would be moved until they are solved` : `nothing was moved. ${count(plan.length, "path")} would be; add --apply to do it`);
    }));

  cmd.command("scan").description("Bring the catalog in line with the disk. Changes no document")
    .option("--dry-run", "report only; writes nothing").option("--project <project>").option("--json")
    .action((o: { dryRun?: boolean; project?: string; json?: boolean }) => run(o.dryRun ? "read" : "start", (ctx) => {
      const r = scan(ctx, o);
      if (o.json) return json(r);
      printScan(r);
      if (o.dryRun) console.log("dry run: nothing was written");
    }));

  cmd.command("reconcile").description("scan, then expire what is past its time. Deletes nothing")
    .addOption(new Option("--by <who>").hideHelp()) // the dashboard's check is recorded as its own (#1337)
    .action((o: { by?: string }) => run("start", (ctx) => {
      const r = reconcile(o.by ? { ...ctx, by: o.by } : ctx);
      printScan(r.scan);
      if (r.expired || r.restored) console.log(`${r.expired} expired, ${r.restored} restored`);
      console.log(r.summary ?? "nothing needs you");
    }));

  cmd.command("sweep").description("List what may be deleted; --apply asks, then deletes it, only from your own terminal").option("--apply")
    .action((o: { apply?: boolean }) => run(o.apply ? "write" : "read", async (ctx) => {
      const isTTY = Boolean(process.stdin.isTTY);
      if (o.apply && !isTTY) sweep(ctx, { apply: true, isTTY }); // refuses
      const r = sweep(ctx, { apply: false, isTTY });
      if (!r.items.length) return console.log("Nothing to delete");
      for (const i of [...r.items].sort((a, b) => (b.size ?? 0) - (a.size ?? 0))) console.log(`${formatSize(i.size ?? 0).padStart(8)}  ${line(i)}`);
      const n = r.items.length, items = n === 1 ? "item" : "items";
      if (!o.apply) return console.log(`${n} ${items}, ${formatSize(r.bytes)}. Delete them with: squadrant workspace sweep --apply`);
      if (!(await confirm(`Delete ${n} ${items} (${formatSize(r.bytes)})? This cannot be undone. [y/N] `))) return console.log("nothing was deleted");
      const done = sweep(ctx, { apply: true, isTTY, only: new Set(r.items.map((i) => i.id)) });
      console.log(`deleted ${done.deleted} of ${n}`);
    }));

  cmd.command("status").description("Counts per kind and status, inbox, proposed kinds, delete list").option("--json")
    .action((o: { json?: boolean }) => run("read", (ctx) => {
      const s = status(ctx);
      if (o.json) return json(s);
      for (const [k, d] of Object.entries(ctx.kinds.kinds)) {
        const counts = Object.entries(s.byKind[k] ?? {}).map(([st, n]) => `${n} ${st}`).join(", ");
        console.log(`${k.padEnd(10)} ${(counts || "0").padEnd(28)} ${chalk.dim(d.describe)}`);
      }
      const proposed = Object.entries(s.proposedKinds).map(([k, n]) => `${k} (${n})`).join(", ");
      console.log(`inbox ${s.inbox}${proposed ? `; proposed kinds: ${proposed}` : ""}; to delete ${s.deletable.count} (${formatSize(s.deletable.bytes)}); same content twice ${s.duplicates.length}`);
      if (s.tidy) console.log(s.tidy);
      const behind = behindLine(ctx.kinds);
      if (behind) console.log(behind);
      console.log(s.lastReconcile ? `last reconcile ${s.lastReconcile}` : catalogExists() ? "never reconciled" : "no catalog yet; the operator starts it with: squadrant workspace scan");
    }, { createKinds: true }));

  cmd.command("kinds").description("Kinds and rules with how many documents each has; check or apply a changed kinds.yaml")
    .option("--check <draft>", "what a changed copy of kinds.yaml would do; writes nothing").option("--apply <draft>", "put it in place, keep the old one as a backup, and scan")
    .option("--replace <old=new>", "with --check or --apply, repeatable: documents of a kind the draft renames or merges get the new one", collect)
    .option("--checked <code>", "with --apply: the code --check printed").option("--allow-delete <count>", "with --apply: accept this many new documents on the delete list", Number).option("--json")
    .action((o: { check?: string; apply?: string; replace?: string[]; checked?: string; allowDelete?: number; json?: boolean }) => run(o.apply ? "write" : "read", (ctx) => {
      const replace = parsePairs("--replace takes old=new", o.replace);
      if (o.check && o.apply) throw new Error("give --check or --apply, not both");
      if (o.check) {
        const c = checkKinds(ctx, o.check, replace);
        return o.json ? json(c) : printCheck(c, o.check, o.replace ?? []);
      }
      if (o.apply) {
        if (!o.checked) throw new Error("run --check first, then give its code with --checked");
        const r = applyKinds(ctx, o.apply, { replace, checked: o.checked, allowDelete: o.allowDelete });
        if (o.json) return json(r);
        const [docs, files] = sorted(r.after);
        return console.log(`documents sorted: ${docs}\nfiles sorted: ${files}\nthe old kinds.yaml: ${r.backup}`);
      }
      const u = kindsUse(ctx);
      if (o.json) return json(u);
      const [docs, files] = sorted(u.tally);
      console.log(`${u.file}\ndocuments sorted: ${docs}\nfiles sorted: ${files}\n`);
      for (const k of u.kinds) console.log(`${k.name.padEnd(10)} ${String(k.documents).padStart(5)}  ${k.describe} ${chalk.dim(`(${k.kept})`)}`);
      console.log("\nrules, with the documents each one decides:");
      for (const r of u.rules) console.log(`${String(r.hits).padStart(5)}  ${r.kind.padEnd(10)} ${r.match}${r.unit === "folder" ? "  (folder)" : ""}`);
      console.log(`${String(u.byFolder).padStart(5)}  in the folder of their kind, which needs no rule`);
    }));

  cmd.command("open").description("Write the Documents page to a file and open it (the dashboard shows the same page)").option("--no-open", "only write it and print its path")
    .action((o: { open: boolean }) => run("write", (ctx) => {
      const file = writePage(ctx);
      console.log(file);
      if (o.open) execFile(process.platform === "darwin" ? "open" : "xdg-open", [file], (e) => { if (e) console.error(`could not open it: ${e.message}`); });
    }));

  return cmd;
}

export const workspaceCommand = createWorkspaceCommand();
