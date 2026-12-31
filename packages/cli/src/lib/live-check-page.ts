// packages/cli/src/lib/live-check-page.ts
//
// t100: one live check, one page. The checker writes review.json into the folder of the run; this makes review.html
// from it and the skill's template. Pictures and logs go into the file itself: the planner board and the Documents tab
// show a page without the folder beside it.
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join, resolve, sep } from "node:path";
import { RUN_NAME, runDir } from "@squadrant/shared";

/** Plain text, or [english, vietnamese]. */
export type Text = string | [string, string];
export const STATUSES = ["pass", "fail", "unsure", "ask", "fixed", "deferred"] as const;
type Status = (typeof STATUSES)[number];
const KINDS = ["measured", "judged", "person"];

export interface ReviewCheck {
  title: Text;
  status: Status;
  area?: Text;
  /** What was seen. */
  saw?: Text;
  /** Files in the folder of the run. */
  pictures?: string[];
  fail?: { expected: string; found: string; where?: string; repeat?: string };
  kind?: string;
  /** The defects it belongs to, counted from 1. */
  defects?: number[];
  debug?: { console?: string[]; network?: string[]; server?: string[]; steps?: string[] };
}
/** review.json, as a checker writes it. */
export interface Review {
  title: Text; build: string; result: Text; checks: ReviewCheck[];
  setup?: Text; at?: string; pr?: string | number; card?: string; defects?: Text[]; notCovered?: Text[]; files?: string[];
}

/** The board serves a page of up to 64 MB. */
const MAX_BYTES = 60_000_000;
const MIME: Record<string, string> = { ".png": "png", ".jpg": "jpeg", ".jpeg": "jpeg", ".webp": "webp", ".gif": "gif" };
const DATA_OPEN = '<script type="application/json" id="data">';

const isText = (x: unknown): x is Text => (typeof x === "string" && !!x.trim()) || (Array.isArray(x) && x.length === 2 && x.every((p) => typeof p === "string" && !!p.trim()));
const first = (x: Text) => (typeof x === "string" ? x : x[0]);
const isList = (x: unknown): x is unknown[] => Array.isArray(x);
const mimeOf = (f: string) => MIME[extname(f).toLowerCase()];

/** Everything that keeps the page from being made, said at once. */
export class NoPage extends Error {
  constructor(readonly why: string[]) { super(`No review.html was written:\n${why.map((w) => `- ${w}`).join("\n")}`); }
}

function readReview(dir: string): Review {
  const file = join(dir, "review.json");
  if (!existsSync(file)) throw new NoPage([`${file} is not there. Write what was checked into it; squadrant live-check page --help shows the format.`]);
  let r: unknown;
  try { r = JSON.parse(readFileSync(file, "utf-8")); } catch (e) { throw new NoPage([`${file} is no JSON: ${(e as Error).message}`]); }
  if (!r || typeof r !== "object" || Array.isArray(r)) throw new NoPage([`${file} is no JSON object.`]);
  return r as Review;
}

/**
 * Makes review.html in the folder of a live check; given the folder that holds its runs, in the newest one. Throws NoPage
 * with everything that is wrong.
 */
export function writeReviewPage(folder: string, template: string, maxBytes = MAX_BYTES): { page: string; checks: number; pictures: number; others: number; bytes: number } {
  const given = resolve(folder);
  if (!existsSync(given) || !statSync(given).isDirectory()) throw new NoPage([`${given} is no folder.`]);
  const dir = runDir(given);
  const r = readReview(dir), wrong: string[] = [];

  /** A file of this run, by its name in the folder; undefined, and said, when it cannot be used. */
  const own = (name: unknown, who: string): string | undefined => {
    const path = typeof name === "string" ? resolve(dir, name) : "";
    if (!path.startsWith(dir + sep)) wrong.push(`${who} names ${JSON.stringify(name)}, which is not in the folder.`);
    else if (!existsSync(path) || !statSync(path).isFile()) wrong.push(`${who} names ${String(name)}, which is not there.`);
    else return path.slice(dir.length + 1);
    return undefined;
  };

  for (const [field, value] of [["title", r.title], ["build", r.build], ["result", r.result]] as const) if (!isText(value)) wrong.push(`review.json has no "${field}".`);
  if (r.setup !== undefined && !isText(r.setup)) wrong.push(`"setup" is no text.`);
  for (const field of ["defects", "notCovered", "files"] as const) if (r[field] !== undefined && !(isList(r[field]) && r[field].every(isText))) wrong.push(`"${field}" is no list of texts.`);
  const checks = isList(r.checks) ? r.checks : [];
  if (!checks.length) wrong.push(`review.json has no checks.`);
  const defects = isList(r.defects) ? r.defects : [];

  // Other runs inside an old folder that was checked before there were runs are not part of its page.
  const all = readdirSync(dir, { recursive: true }).map(String).filter((f) => !RUN_NAME.test(f.split(sep)[0]) && statSync(join(dir, f), { throwIfNoEntry: false })?.isFile()).sort();
  const pictures: Record<string, string> = {}, used = new Set<string>(), areas = new Map<string, Text>();
  let bytes = 0;
  const embed = (f: string) => {
    if (pictures[f] !== undefined || bytes > maxBytes) return;
    pictures[f] = `data:image/${mimeOf(f)};base64,${readFileSync(join(dir, f)).toString("base64")}`;
    bytes += pictures[f].length;
  };

  const shown = checks.map((c, i) => {
    const who = isText(c?.title) ? `Check ${i + 1} "${first(c.title)}"` : `Check ${i + 1}`;
    if (!c || typeof c !== "object") { wrong.push(`${who} is no object.`); return undefined; }
    if (!isText(c.title)) wrong.push(`${who} has no title.`);
    if (!STATUSES.includes(c.status)) wrong.push(`${who} has the status ${JSON.stringify(c.status)}. One of: ${STATUSES.join(", ")}.`);
    if (c.kind !== undefined && !KINDS.includes(c.kind)) wrong.push(`${who} has the kind ${JSON.stringify(c.kind)}. One of: ${KINDS.join(", ")}.`);
    if (c.status === "fail" && !(isText(c.fail?.expected) && isText(c.fail?.found))) wrong.push(`${who} failed, and "fail" does not say what was expected and what was found.`);
    for (const [k, lines] of Object.entries(c.debug ?? {})) if (!isList(lines)) wrong.push(`${who}: "debug.${k}" is no list of lines.`);
    if (c.pictures !== undefined && !isList(c.pictures)) wrong.push(`${who}: "pictures" is no list.`);
    const files = [...new Set((isList(c.pictures) ? c.pictures : []).map((p) => {
      const f = own(p, who);
      if (f && !mimeOf(f)) { wrong.push(`${who} names ${f}, which is no picture (${Object.keys(MIME).map((m) => m.slice(1)).join(", ")}).`); return undefined; }
      return f;
    }).filter((f) => f !== undefined))];
    files.forEach((f) => { used.add(f); embed(f); });
    const ids = (isList(c.defects) ? c.defects : []).map((n) => { if (!defects[n - 1]) wrong.push(`${who} belongs to defect ${n}, and there are ${defects.length}.`); return `D${n}`; });
    const area = isText(c.area) ? c.area : "Checks";
    if (!areas.has(first(area))) areas.set(first(area), area);
    // Its name says what a picture shows; two of one name in a check go by their paths.
    const name = (f: string) => basename(f, extname(f)).replace(/[-_]+/g, " ");
    const labels = files.map((f) => ({ file: f, label: files.filter((o) => name(o) === name(f)).length > 1 ? f : name(f) }));
    return {
      id: `c${i + 1}`, area: first(area), kind: c.kind ?? (c.status === "ask" ? "person" : "measured"), findings: ids, title: c.title,
      runs: [{ take: "t1", status: c.status, text: c.saw ?? "", ...(labels.length ? { pictures: labels } : {}),
        ...(c.fail ? { fail: { ...c.fail, where: c.fail.where ?? "", repeat: c.fail.repeat ?? "" } } : {}), ...(c.debug ? { debug: c.debug } : {}) }],
    };
  });

  const others = all.filter((f) => mimeOf(f) && !used.has(f));
  others.forEach(embed);
  const named = (isList(r.files) ? r.files : []).map((f) => own(f, `"files"`)).filter((f) => f !== undefined);
  const files = [...new Set([...named, ...all.filter((f) => /\.md$/i.test(f))])].map((name) => ({ name, text: readFileSync(join(dir, name), "utf-8") }));

  /** A defect is fixed when a check of it says so, and none of its checks says anything else than fixed or passed. */
  const fixedIn = (n: number) => {
    const its = checks.filter((c) => isList(c?.defects) && c.defects.includes(n)), done = its.find((c) => c.status === "fixed");
    if (!done || its.some((c) => c.status !== "fixed" && c.status !== "pass")) return {};
    const shot = shown[checks.indexOf(done)]?.runs[0].pictures?.[0].file;
    return { fixed: { take: "t1", sha: r.build, text: done.saw ?? "", ...(shot ? { shot } : {}) } };
  };

  const at = r.at ?? new Date(statSync(join(dir, "review.json")).mtimeMs).toLocaleString("sv-SE").slice(0, 16);
  const data = {
    report: { title: r.title, ...(r.pr ? { pr: String(r.pr) } : {}), tool: r.card ?? "", result: r.result, ...(r.setup ? { setup: r.setup } : {}) },
    variants: [], areas: [...areas], takes: [{ id: "t1", name: "Run 1", at, sha: r.build, metrics: null }], checks: shown,
    findings: defects.map((d, i) => ({ id: `D${i + 1}`, title: d, found: { take: "t1", text: "" }, ...fixedIn(i + 1) })), deferred: [], not_covered: r.notCovered ?? [], files, others, pictures,
  };
  const html = readFileSync(template, "utf-8"), from = html.indexOf(DATA_OPEN) + DATA_OPEN.length, to = html.indexOf("</script>", from);
  if (from < DATA_OPEN.length || to < 0) throw new Error(`no data block in ${template}`);
  // No title, note or log line can close the script tag.
  const page = `${html.slice(0, from)}\n${JSON.stringify(data).replace(/</g, "\\u003c")}\n${html.slice(to)}`, size = Buffer.byteLength(page);
  if (size > maxBytes) wrong.push(`The page would be over ${Math.round(maxBytes / 1e6)} MB, more than the board can show. Make the pictures smaller, or leave out the ones that show nothing.`);
  if (wrong.length) throw new NoPage(wrong);
  const file = join(dir, "review.html");
  writeFileSync(file, page);
  return { page: file, checks: checks.length, pictures: Object.keys(pictures).length, others: others.length, bytes: size };
}
