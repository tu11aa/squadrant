import * as fs from "node:fs/promises";
import * as path from "node:path";
import { readCursorFile, writeCursorFile } from "./delivery.js";
import { poolHead } from "./pool.js";
import type { GithubState, TopicState } from "./sources/github.js";

interface LegacyFile {
  initializedAt: string;
  prs: TopicState["prs"];
  pendingSeq?: number;
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Imports v1 <stateRoot>/github-reactor/<project>.json files into the reactor's source state and
 * project cursors so the upgrade does not re-baseline. Projects whose own repo is unresolved stay
 * untouched and are returned as blocked.
 */
export async function runMigration(o: {
  stateRoot: string;
  /** undefined: unresolved this tick; null: not a GitHub repo. */
  ownTopics: Record<string, string | null | undefined>;
  projects: string[];
  log: (m: string) => void;
}): Promise<{ blocked: Set<string> }> {
  const blocked = new Set<string>();
  const dir = path.join(o.stateRoot, "github-reactor");
  const stateFile = path.join(o.stateRoot, "reactor", "sources", "github.state.json");
  let state: GithubState | undefined;
  let stateChanged = false;

  for (const project of o.projects) {
    const file = path.join(dir, `${project}.json`);
    try {
      let raw: string;
      try {
        raw = await fs.readFile(file, "utf8");
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw e;
      }
      let legacy: LegacyFile;
      try {
        legacy = JSON.parse(raw) as LegacyFile;
      } catch {
        // Nothing to recover: quarantine it so it is not retried (or logged) every tick.
        await fs.rename(file, `${file.replace(/\.json$/, "")}.json.corrupt`);
        o.log(`${project}: legacy github-reactor file is not valid JSON; moved to ${project}.json.corrupt`);
        continue;
      }
      const topic = o.ownTopics[project];
      if (topic === undefined) {
        blocked.add(project);
        continue;
      }
      if (topic !== null) {
        if (!state) {
          try {
            state = JSON.parse(await fs.readFile(stateFile, "utf8")) as GithubState;
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
            state = { topics: {} };
          }
        }
        const existing = state.topics[topic];
        if (!existing || Date.parse(legacy.initializedAt) > Date.parse(existing.initializedAt)) {
          state.topics[topic] = { initializedAt: legacy.initializedAt, prs: legacy.prs };
          stateChanged = true;
        }
        if (!(await readCursorFile(o.stateRoot, project))) {
          const head = await poolHead(o.stateRoot, "github");
          await writeCursorFile(o.stateRoot, project, {
            acked: { github: head },
            since: { [`github:${topic}`]: head },
            ...(legacy.pendingSeq !== undefined
              ? { pending: { mailboxSeq: legacy.pendingSeq, upTo: { github: head } } }
              : {}),
          });
        }
      }
      // The state must be on disk before the legacy file is renamed away.
      if (stateChanged && state) {
        await fs.mkdir(path.dirname(stateFile), { recursive: true });
        await fs.writeFile(`${stateFile}.tmp`, JSON.stringify(state));
        await fs.rename(`${stateFile}.tmp`, stateFile);
        stateChanged = false;
      }
      await fs.rename(file, `${file}.migrated`);
      o.log(`${project}: migrated v1 github-reactor state`);
    } catch (e) {
      o.log(`${project}: migration failed: ${msg(e)}`);
      blocked.add(project);
    }
  }
  return { blocked };
}
