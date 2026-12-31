// Patrol's own job in launchd: outside the daemon, so that it sees a daemon that is down or keeps crashing. The label,
// the folder of the plist, the script and the state it looks at (by env) are all handed in, so a test uses its own.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { patrolRoot } from "@squadrant/shared";

export const PATROL_LABEL = "com.squadrant.patrol";
export const PATROL_EVERY_SECONDS = 60;
/** The copy that launchd runs, outside the installed package: a build that breaks Patrol does not break this one. It is a module by its name, as nothing beside it says so. */
export const ownPatrolPath = (stateRoot: string): string => join(patrolRoot(stateRoot), "own", "patrol.mjs");
/** In the bundle of every build that knows of the copy, and so is built to run without the packages beside it (tsup.config.ts). */
export const RUNS_ALONE = "squadrant-patrol-runs-alone";

export interface JobTarget {
  label: string;
  /** Where the plist goes (~/Library/LaunchAgents). */
  dir: string;
  nodeBin: string;
  script: string;
  env: Record<string, string>;
  log: string;
  /** Tests play it. */
  launchctl?: (args: string[]) => void;
}

const real = (args: string[]) => { execFileSync("launchctl", args, { stdio: "ignore" }); };
const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const domain = () => `gui/${process.getuid?.() ?? 0}`;
export const patrolPlistPath = (j: Pick<JobTarget, "dir" | "label">): string => join(j.dir, `${j.label}.plist`);

export function renderPatrolPlist(j: JobTarget): string {
  const env = Object.entries(j.env).map(([k, v]) => `<key>${xml(k)}</key><string>${xml(v)}</string>`).join("");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${xml(j.label)}</string>
  <key>ProgramArguments</key>
  <array><string>${xml(j.nodeBin)}</string><string>${xml(j.script)}</string></array>
  <key>EnvironmentVariables</key>
  <dict>${env}</dict>
  <key>RunAtLoad</key><true/>
  <key>StartInterval</key><integer>${PATROL_EVERY_SECONDS}</integer>
  <key>StandardErrorPath</key><string>${xml(j.log)}</string>
  <key>StandardOutPath</key><string>${xml(j.log)}</string>
</dict>
</plist>
`;
}

const isLoaded = (j: JobTarget): boolean => {
  try { (j.launchctl ?? real)(["print", `${domain()}/${j.label}`]); return true; } catch { /* harmless: launchctl answers with an error when the job is not loaded */ return false; }
};
const quietly = (j: JobTarget, args: string[]) => { try { (j.launchctl ?? real)(args); } catch { /* harmless: not loaded, or loaded already */ } };

/** What launchd has to read again: the label, the program and the log. */
const loadedAs = (plist: string) => [/<key>Label<\/key><string>[^<]*<\/string>/, /<array>.*?<\/array>/s, /<key>StandardErrorPath<\/key><string>[^<]*<\/string>/].map((re) => re.exec(plist)?.[0]).join();
const pathIn = (plist: string) => /<key>PATH<\/key><string>([^<]*)<\/string>/.exec(plist)?.[1]?.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

/**
 * Write and load it. Each terminal gives the daemon's job another PATH, and a reload ends a run in the middle: the
 * PATH that is there is kept, and the job is loaded again only for another program, label or log.
 */
export function installPatrolJob(j: JobTarget): void {
  const file = patrolPlistPath(j);
  const had = existsSync(file) ? readFileSync(file, "utf-8") : undefined;
  const known = had !== undefined && loadedAs(had) === loadedAs(renderPatrolPlist(j));
  const path = known ? pathIn(had) : undefined;
  const want = renderPatrolPlist(path ? { ...j, env: { ...j.env, PATH: path } } : j);
  const loaded = isLoaded(j);
  if (had !== want) {
    mkdirSync(j.dir, { recursive: true });
    mkdirSync(dirname(j.log), { recursive: true });
    writeFileSync(file, want);
  }
  if (loaded && known) return;
  if (loaded) quietly(j, ["bootout", `${domain()}/${j.label}`]);
  quietly(j, ["bootstrap", domain(), file]);
}

export function removePatrolJob(j: Pick<JobTarget, "dir" | "label" | "launchctl">): void {
  const t = j as JobTarget;
  if (isLoaded(t)) quietly(t, ["bootout", `${domain()}/${j.label}`]);
  rmSync(patrolPlistPath(j), { force: true });
}
