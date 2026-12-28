// Patrol's own job in launchd: outside the daemon, so that it sees a daemon that is down or keeps crashing. The label,
// the folder of the plist, the script and the state it looks at (by env) are all handed in, so a test uses its own.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const PATROL_LABEL = "com.squadrant.patrol";
export const PATROL_EVERY_SECONDS = 60;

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
  <key>ProcessType</key><string>Background</string>
  <key>StandardErrorPath</key><string>${xml(j.log)}</string>
  <key>StandardOutPath</key><string>${xml(j.log)}</string>
</dict>
</plist>
`;
}

const isLoaded = (j: JobTarget): boolean => {
  try { (j.launchctl ?? real)(["print", `${domain()}/${j.label}`]); return true; } catch { return false; }
};
const quietly = (j: JobTarget, args: string[]) => { try { (j.launchctl ?? real)(args); } catch { /* not loaded, or loaded already */ } };

/** Write and load it; nothing is touched when it is there as it should be. */
export function installPatrolJob(j: JobTarget): void {
  const file = patrolPlistPath(j);
  const want = renderPatrolPlist(j);
  const same = existsSync(file) && readFileSync(file, "utf-8") === want;
  const loaded = isLoaded(j);
  if (same && loaded) return;
  if (!same) {
    mkdirSync(j.dir, { recursive: true });
    mkdirSync(dirname(j.log), { recursive: true });
    writeFileSync(file, want);
  }
  if (loaded) quietly(j, ["bootout", `${domain()}/${j.label}`]);
  quietly(j, ["bootstrap", domain(), file]);
}

export function removePatrolJob(j: Pick<JobTarget, "dir" | "label" | "launchctl">): void {
  const t = j as JobTarget;
  if (isLoaded(t)) quietly(t, ["bootout", `${domain()}/${j.label}`]);
  rmSync(patrolPlistPath(j), { force: true });
}
