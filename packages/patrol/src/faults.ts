// The records: one file per fault and a folder of evidence per fault. No index and no database: a fault that repeats
// is one record, so the list grows by faults, not by runs.
import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { patrolRoot, reportDamaged, writeFileAtomicSync, type Fault, type FaultEntry, type FaultEvidence, type FaultLook } from "@squadrant/shared";
import { faultId, kindOf, placeOf } from "./fingerprint.js";
import { countsAtOnce } from "./rules.js";

const DAY_MS = 86_400_000;
const EVIDENCE_KEPT = 10;
const HISTORY_KEPT = 50;
const WORTH: Record<FaultLook, string> = {
  cards: "worth a look: many cards hear the same", line: "worth a look: the same line in the log 500 times or more in a day",
  "no-answer": "worth a look: the other side gave no answer. No fault of squadrant, but it can be a setting of this Mac",
};
const ID = /^f-[0-9a-f]{10}$/;

export interface Extra { lines?: string[]; version?: string }

export function createFaults(stateRoot: string) {
  const readJson = <T>(file: string): T | undefined => {
    try { return JSON.parse(readFileSync(file, "utf-8")) as T; } catch (e) { reportDamaged("patrol", file, e, { stateRoot }); return undefined; }
  };
  const dir = join(patrolRoot(stateRoot), "faults");
  const file = (id: string) => join(dir, `${id}.json`);
  const evidenceDir = (id: string) => join(patrolRoot(stateRoot), "evidence", id);

  const get = (id: string): Fault | undefined => (ID.test(id) ? readJson<Fault>(file(id)) : undefined);
  const need = (id: string): Fault => { const f = get(id); if (!f) throw new Error(`no fault '${id}'`); return f; };
  function put(f: Fault): Fault {
    f.history = f.history.slice(-HISTORY_KEPT);
    mkdirSync(dir, { recursive: true });
    writeFileAtomicSync(file(f.id), JSON.stringify(f), 0o600);
    return f;
  }

  function keepEvidence(id: string, e: FaultEvidence): void {
    const d = evidenceDir(id);
    mkdirSync(d, { recursive: true });
    const name = String(e.at).padStart(15, "0");
    // Two can happen at the same moment.
    const n = readdirSync(d).filter((f) => f.startsWith(name)).length;
    writeFileAtomicSync(join(d, `${name}-${String(n).padStart(3, "0")}.json`), JSON.stringify(e), 0o600);
    for (const old of readdirSync(d).sort().slice(0, -EVIDENCE_KEPT)) rmSync(join(d, old), { force: true });
  }

  return {
    get,
    all(): Fault[] {
      let names: string[];
      try { names = readdirSync(dir).filter((n) => n.endsWith(".json")); } catch { /* harmless: no fault was recorded yet */ return []; }
      return names.flatMap((n) => readJson<Fault>(join(dir, n)) ?? []);
    },
    /** Newest first. */
    evidence(id: string): FaultEvidence[] {
      if (!ID.test(id)) return [];
      let names: string[];
      try { names = readdirSync(evidenceDir(id)).sort().reverse(); } catch { /* harmless: this fault has no evidence folder yet */ return []; }
      return names.flatMap((n) => readJson<FaultEvidence>(join(evidenceDir(id), n)) ?? []);
    },
    /** One occurrence. */
    add(e: FaultEntry, extra: Extra = {}): Fault {
      const id = faultId(e);
      const f: Fault = get(id) ?? {
        id, area: e.area, title: e.what, kind: kindOf(e), ...(placeOf(e.error?.stack) ? { place: placeOf(e.error?.stack) } : {}),
        state: "seen", count: 0, firstAt: e.at, lastAt: e.at, times: [], projects: [], history: [],
      };
      f.count++;
      f.firstAt = Math.min(f.firstAt, e.at);
      f.lastAt = Math.max(f.lastAt, e.at);
      f.times = [...f.times, e.at].slice(-10);
      if (e.project && !f.projects.includes(e.project)) f.projects.push(e.project);
      if (e.task) f.task = e.task;
      if (e.raw || (e.said && !e.project)) f.raw = true;
      if (e.asked) f.asked = true; else delete f.asked;
      const often = f.times.filter((t) => t > e.at - DAY_MS && t <= e.at).length >= 3;
      const counts = countsAtOnce(e) || often;
      // What is worth a look is no fault, however often it comes.
      if (e.look) f.look = e.look;
      const open = e.look ? "look" as const : "fault" as const;
      if (f.state === "ignored") {
        if (f.count >= Math.max(f.ignored!.count * 2, f.ignored!.count + 3)) {
          f.state = open;
          f.history.push({ at: e.at, text: `came back: it got worse since it was ignored (${f.ignored!.count} → ${f.count} times)` });
          delete f.ignored;
        }
      } else if (f.state === "repaired") {
        if (e.at > f.repaired!.at) {
          f.state = "fault";
          f.history.push({ at: e.at, text: "came back after the repair" });
        }
      } else if (f.state === "seen" && e.look) {
        f.state = "look";
        f.history.push({ at: e.at, text: WORTH[e.look] });
      } else if (f.state === "seen" && counts) {
        f.state = "fault";
        f.history.push({ at: e.at, text: countsAtOnce(e) ? "a fault at the first time" : "a fault: three times within 24 hours" });
      }
      keepEvidence(id, {
        at: e.at, what: e.what, ...(e.error ? { error: e.error } : {}), ...(e.project ? { project: e.project } : {}), ...(e.task ? { task: e.task } : {}),
        ...(extra.lines?.length ? { lines: extra.lines } : {}), ...(extra.version ? { version: extra.version } : {}),
      });
      return put(f);
    },
    repaired(id: string, how: string, at: number): Fault {
      const f = need(id);
      if (f.state === "ignored") return f;
      f.state = "repaired";
      f.repaired = { at, how };
      f.history.push({ at, text: `repaired by script: ${how}` });
      return put(f);
    },
    ignore(id: string, why: string, by: string, at: number): Fault {
      const f = need(id);
      if (!why.trim()) throw new Error("say why it is ignored");
      f.state = "ignored";
      f.ignored = { why: why.trim(), at, by, count: f.count };
      f.history.push({ at, text: `ignored by ${by}: ${why.trim()}` });
      return put(f);
    },
  };
}
export type Faults = ReturnType<typeof createFaults>;
