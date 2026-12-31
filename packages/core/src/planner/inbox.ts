// What the hooks of a session saw, kept on disk until the daemon has applied it: a daemon that is down or slow
// loses nothing. One file per entry, named so that reading them in name order is the order they happened.
import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { reportFault, writeFileAtomicSync, type PlannerActor } from "@squadrant/shared";

export type PlannerHookEntry = { project: string; task?: string; crewTaskId?: string; at: number } & (
  /** A prompt typed or relayed, an answer picked in a dialog, a prompt the session scheduled for itself. */
  | { kind: "prompted" | "answered" | "scheduled"; text: string }
  /** The session ended; `text` is the agent's reason. */
  | { kind: "ended"; text: string }
  /** Squadrant is about to close the session; with no task named, every one of the project. */
  | { kind: "closing" }
  | { kind: "stopped"; waits: boolean }
  /** Tickets and pull requests the session created, each with the time it did. */
  | { kind: "made"; links: { url: string; at: number }[] }
  | { kind: "carried" }
  /** A captain's message has gone to its crew (`at`: when it was sent). `crew`: its name, when its id could not be looked up. */
  | { kind: "sent"; text: string; by: PlannerActor; crew?: string }
);

const inbox = (stateRoot: string) => join(stateRoot, "_planner", "_inbox");
let n = 0;

export function keepHookEntry(stateRoot: string, entry: PlannerHookEntry): void {
  mkdirSync(inbox(stateRoot), { recursive: true });
  writeFileAtomicSync(join(inbox(stateRoot), `${entry.at}-${process.pid}-${String(n++).padStart(4, "0")}.json`), JSON.stringify(entry));
}

export function readHookEntries(stateRoot: string): { file: string; entry: PlannerHookEntry }[] {
  let names: string[];
  try { names = readdirSync(inbox(stateRoot)).filter((f) => f.endsWith(".json")).sort(); } catch { /* harmless: no hook ever left an entry */ return []; }
  return names.flatMap((name) => {
    const file = join(inbox(stateRoot), name);
    try { return [{ file, entry: JSON.parse(readFileSync(file, "utf-8")) as PlannerHookEntry }]; }
    catch (error) { // written atomically, so this is damage, not a write in progress
      reportFault({ area: "planner", what: "a damaged hook entry was dropped", error, first: true }, { stateRoot });
      rmSync(file, { force: true });
      return [];
    }
  });
}
