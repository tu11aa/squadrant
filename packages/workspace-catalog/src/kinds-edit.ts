// What the dashboard changes in kinds.yaml. Each change rewrites only the lines it is about, so comments and order stay;
// the new text is then read again, and anything but the change that was meant refuses it.
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import yaml from "js-yaml";
import type { Ctx } from "./catalog.js";
import { compare, live, place, readLive, ruleLine, uncovered, type Replace } from "./kinds-change.js";
import { behindDefaults, classify, DEFAULT_KINDS_YAML, folderOf, kindsFile, parseKinds, type GroupDef, type KindDef, type Kinds, type Retention, type Rule } from "./kinds.js";

const HAND = "kinds.yaml is written in a way this page cannot change; change it by hand";

/** Documents would get a delete date, or an earlier one; the operator has not said yes to that number of them. */
export class NeedsYes extends Error {
  constructor(readonly deletes: number) {
    super(`${deletes} document${deletes === 1 ? " gets" : "s get"} a date for the delete list, or an earlier one. Nothing is deleted until you run the sweep yourself.`);
  }
}

/** Stands for the kinds.yaml a page shows, so that a change made from an old page is refused. */
export const kindsMark = (text = readLive()) => createHash("sha256").update(text).digest("hex").slice(0, 12);

export interface Yes { seen: string; allowDelete?: number; }

/** A name as YAML text: "on" or "12" would be read as something else than a word. */
const word = (s: string) => (yaml.load(s) === s ? s : JSON.stringify(s));
const flowRetention = (r: Retention) => (r === "keep" ? "keep"
  : `{ ${r.closed_days === undefined ? "" : `closed_days: ${r.closed_days}, `}fallback_days: ${r.fallback_days}, then: ${r.then}${r.delete_days === undefined ? "" : `, delete_days: ${r.delete_days}`} }`);
const flowKind = (d: KindDef) => `{ ${[d.group && `group: ${word(d.group)}`, d.folder && `folder: ${word(d.folder)}`, d.unit && `unit: ${d.unit}`,
  `describe: ${JSON.stringify(d.describe)}`, `retention: ${flowRetention(d.retention)}`].filter(Boolean).join(", ")} }`;
const flowGroup = (g: GroupDef) => `{ label: ${JSON.stringify(g.label)}, color: ${JSON.stringify(g.color)}, icon: ${word(g.icon)} }`;

/** `  name: { … }   # comment`: what stands before the map and after it. null when the map does not end on this line. */
function around(line: string): { head: string; tail: string } | null {
  const open = line.indexOf("{");
  let quote = "", depth = 0;
  for (let i = open; i >= 0 && i < line.length; i++) {
    const c = line[i];
    if (quote) { if (c === "\\" && quote === '"') i++; else if (c === quote) quote = ""; }
    else if ((c === '"' || c === "'") && /[:,{[]\s*$/.test(line.slice(0, i))) quote = c;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return { head: line.slice(0, open), tail: line.slice(i + 1) };
  }
  return null;
}

const UNSORTED = (l: string) => /^ *- *\{? *kind: *["']?unsorted\b/.test(l);

type Section = "groups" | "kinds";

/** The live text and what it means, changed together; put() compares the two. */
class Draft {
  readonly base = readLive();
  readonly kinds: Kinds = parseKinds(this.base, kindsFile());
  readonly replace: Replace = {};
  private readonly lines = this.base.split("\n");

  text() { return this.lines.join("\n"); }

  /** From the first line of a section to the one after its last. */
  private span(section: string): [number, number] {
    const top = this.lines.findIndex((l) => l.startsWith(`${section}:`));
    if (top < 0) throw new Error(HAND);
    const next = this.lines.findIndex((l, i) => i > top && /^[^\s#-]/.test(l));
    return [top + 1, next < 0 ? this.lines.length : next];
  }
  private find(section: string, test: (line: string) => boolean): number {
    const [from, to] = this.span(section), n = this.lines.slice(from, to).findIndex(test);
    return n < 0 ? -1 : from + n;
  }
  private entry(section: Section, name: string): number {
    const n = this.find(section, (l) => l.trimStart().startsWith(`${name}:`) && /^ /.test(l));
    if (n < 0) throw new Error(HAND);
    return n;
  }
  private write(section: Section, name: string, def: KindDef | GroupDef): string {
    return section === "kinds" ? flowKind(this.kinds.kinds[name] = def as KindDef) : flowGroup(this.kinds.groups[name] = def as GroupDef);
  }

  /** Writes an entry again, under another name when `as` is given; the comment behind it stays. */
  set(section: Section, name: string, def: KindDef | GroupDef, as = name): void {
    const n = this.entry(section, name), at = around(this.lines[n]);
    if (!at) throw new Error(HAND);
    if (as !== name) delete this.kinds[section][name];
    this.lines[n] = at.head.replace(name, () => as) + this.write(section, as, def) + at.tail;
  }

  /** A new entry goes where the defaults have it, seen from the default entries that are there; one of the operator's own above "unsorted". */
  add(section: Section, name: string, def: KindDef | GroupDef): void {
    const names = Object.keys(defaults()[section]), at = names.indexOf(name), has = (k: string) => k !== "unsorted" && Object.hasOwn(this.kinds[section], k);
    const before = at < 0 ? undefined : names.slice(0, at).reverse().find(has), after = at < 0 ? undefined : names.slice(at + 1).find(has);
    const end = Object.hasOwn(this.kinds[section], "unsorted") ? "unsorted" : undefined, next = after ?? end;
    const last = Object.keys(this.kinds[section]).at(-1);
    const n = before ? this.entry(section, before) + 1 : next ? this.entry(section, next) : last ? this.entry(section, last) + 1 : -1;
    if (n < 0) throw new Error(HAND);
    const indent = /^ */.exec(this.lines[before || !next ? n - 1 : n])![0];
    this.lines.splice(n, 0, `${indent}${name}: ${this.write(section, name, def)}`);
  }

  drop(section: Section, name: string): void {
    this.lines.splice(this.entry(section, name), 1);
    delete this.kinds[section][name];
  }

  /** The rules and outside folders of a kind go to another one; to null, its rules go. */
  point(from: string, to: string | null): void {
    const named = new RegExp(`(\\bkind: *)(["']?)${from}\\2(?=\\s*(?:[,}#]|$))`);
    for (const section of ["rules", "roots"]) {
      if (!this.kinds[section as "rules" | "roots"].some((r) => r.kind === from)) continue;
      const [start, end] = this.span(section);
      for (let n = end - 1; n >= start; n--) {
        if (/^\s*#/.test(this.lines[n]) || !named.test(this.lines[n])) continue;
        if (to === null) this.lines.splice(n, 1);
        else this.lines[n] = this.lines[n].replace(named, (_, key) => key + word(to));
      }
    }
    if (to === null) this.kinds.rules = this.kinds.rules.filter((r) => r.kind !== from);
    for (const r of [...this.kinds.rules, ...this.kinds.roots]) if (r.kind === from && to !== null) r.kind = to;
  }

  /** A rule above the first "unsorted" one; false when an earlier rule still decides `rel`. */
  rule(r: Rule, rel: string): boolean {
    const n = this.find("rules", UNSORTED), at = this.kinds.rules.findIndex((x) => x.kind === "unsorted");
    if (n < 0 || at < 0) throw new Error(HAND);
    this.lines.splice(n, 0, /^ */.exec(this.lines[n])![0] + ruleLine(r));
    this.kinds.rules.splice(at, 0, r);
    return classify(rel, false, this.kinds)?.kind === r.kind;
  }

  /** Rules that stand in for a home folder, where it counted: before every rule (old), or only before the "unsorted" ones. */
  home(rules: Rule[], old: boolean): void {
    const n = this.find("rules", old ? (l) => /^ *- /.test(l) : UNSORTED), at = old ? 0 : this.kinds.rules.findIndex((x) => x.kind === "unsorted");
    if (n < 0 || at < 0) throw new Error(HAND);
    this.lines.splice(n, 0, ...rules.map((r) => /^ */.exec(this.lines[n])![0] + ruleLine(r)));
    this.kinds.rules.splice(at, 0, ...rules);
  }
}

const defaults = () => parseKinds(DEFAULT_KINDS_YAML, "default kinds");

/** Reads the text again, asks for a yes to new delete dates, and puts it in place the way a tidy does: backup, documents, scan. */
function put(ctx: Ctx, d: Draft, allowDelete: number | "any" = 0): void {
  const text = d.text();
  if (!isDeepStrictEqual(parseKinds(text, kindsFile()), d.kinds)) throw new Error(HAND);
  const { toDelete } = compare(ctx, d.kinds, d.replace);
  if (allowDelete !== "any" && toDelete.length !== allowDelete) throw new NeedsYes(toDelete.length);
  place(ctx, d.kinds, { now: d.base, text, replace: d.replace });
}

function open(yes: Yes): Draft {
  const d = new Draft();
  if (kindsMark(d.base) !== yes.seen) throw new Error("kinds.yaml has changed since this page was opened. Refresh, then change it again");
  return d;
}

/**
 * What squadrant's own code saves by name, beside the kinds a module declares for its folder: a saved link, a parked
 * thread's decision, daily logs, side handoffs, the check of a goal. A new such place in the code belongs here.
 */
const SAVED_BY_NAME = ["link", "decision", "log", "report", "live-check"];
/** Kinds squadrant itself files documents under: they keep their name. */
export const namedBySquadrant = (ctx: Pick<Ctx, "roots">): Set<string> => new Set([...SAVED_BY_NAME, ...ctx.roots.flatMap((r) => r.files?.map((f) => f.kind) ?? [])]);
function mayGo(ctx: Ctx, name: string): void {
  if (namedBySquadrant(ctx).has(name)) throw new Error(`squadrant itself saves documents as ${name}, so this kind keeps its name and stays`);
}

/** Adds one kind. Documents that proposed it are sorted into it by the scan that follows. */
export function addKind(ctx: Ctx, name: string, def: KindDef, yes: Yes): void {
  const d = open(yes);
  d.add("kinds", name, def);
  put(ctx, d, yes.allowDelete);
}

export type KindEdit = Required<Pick<KindDef, "describe" | "retention" | "group">> & { name: string };

/** Changes one kind. Another name takes its documents, rules and outside folders along; its folder stays the one it has. */
export function editKind(ctx: Ctx, was: string, to: KindEdit, yes: Yes): void {
  const d = open(yes), old = d.kinds.kinds[was], { name, ...def } = to;
  if (name === was) d.set("kinds", was, { ...old, ...def });
  else {
    mayGo(ctx, was);
    d.set("kinds", was, { ...old, folder: folderOf(d.kinds, was), ...def }, name);
    follow(ctx, d, was, name);
  }
  put(ctx, d, yes.allowDelete);
}

/** Takes a kind out. to: the kind its documents, rules and folder go to; null when it has none. */
export function removeKind(ctx: Ctx, name: string, to: string | null, yes: Yes): void {
  const d = open(yes);
  mayGo(ctx, name);
  d.drop("kinds", name);
  if (to === null) {
    if (live(ctx).some((i) => i.kind === name)) throw new Error(`There are documents of the kind ${name}; pick the kind they become`);
    if (d.kinds.roots.some((r) => r.kind === name)) throw new Error(`A folder outside the workspace is of the kind ${name}; pick the kind it becomes`);
    d.point(name, null);
  } else follow(ctx, d, name, to);
  put(ctx, d, yes.allowDelete);
}

function follow(ctx: Ctx, d: Draft, from: string, to: string): void {
  d.point(from, to);
  d.replace[from] = to;
  const homes = uncovered(ctx, d.kinds, from, to);
  for (const old of [true, false]) {
    const rules = new Map(homes.filter((h) => h.old === old).flatMap((h) => h.rules).map((r) => [ruleLine(r), r]));
    if (rules.size) d.home([...rules.values()], old);
  }
}

export function saveGroup(ctx: Ctx, id: string, def: GroupDef, yes: Yes): void {
  const d = open(yes);
  if (Object.hasOwn(d.kinds.groups, id)) d.set("groups", id, def);
  else d.add("groups", id, def);
  put(ctx, d);
}

export function removeGroup(ctx: Ctx, id: string, yes: Yes): void {
  const d = open(yes);
  if (Object.values(d.kinds.kinds).some((k) => k.group === id)) throw new Error("Kinds are still in this group; move them to another one first");
  d.drop("groups", id);
  put(ctx, d);
}

/**
 * Takes over what the default kinds have and the file lacks or has differently: one difference, or all of them, and
 * then a group that ends up empty goes too. What a kind of the operator's says beyond that stays.
 */
export function useDefaults(ctx: Ctx, one: { label: string; name: string } | null, yes: Yes): void {
  const d = open(yes), def = defaults(), used = new Set(Object.values(d.kinds.kinds).map((k) => k.group));
  const group = (id: string | undefined) => { if (id && !Object.hasOwn(d.kinds.groups, id)) d.add("groups", id, def.groups[id]); };
  const todo = behindDefaults(d.kinds).flatMap((b) => b.entries.map((e) => ({ label: b.label, name: e.name }))).filter((x) => !one || (x.label === one.label && x.name === one.name));
  if (!todo.length) throw new Error("That is as in the defaults already; refresh the page");
  for (const { label, name } of todo) {
    const mine = d.kinds.kinds[name], theirs = def.kinds[name];
    if (label === "Missing groups") group(name);
    else if (label === "Groups named differently") d.set("groups", name, { ...d.kinds.groups[name], label: def.groups[name].label });
    else if (label === "Missing kinds") { group(theirs.group); d.add("kinds", name, theirs); }
    else if (label === "Kept differently") d.set("kinds", name, { ...mine, retention: theirs.retention });
    else { group(theirs.group); d.set("kinds", name, { ...mine, group: theirs.group }); }
  }
  if (!one) for (const id of used) if (id && id !== "unsorted" && !Object.hasOwn(def.groups, id) && !Object.values(d.kinds.kinds).some((k) => k.group === id)) d.drop("groups", id);
  put(ctx, d, yes.allowDelete);
}

/**
 * Adds a file rule above the first "unsorted" rule. false: nothing was written, because an earlier rule
 * would still decide `rel`, a file the new rule is meant for.
 */
export function addRule(ctx: Ctx, kind: string, match: string, rel: string): boolean {
  const d = new Draft();
  if (!d.rule({ kind, unit: "file", match }, rel)) return false;
  put(ctx, d, "any");
  return true;
}
