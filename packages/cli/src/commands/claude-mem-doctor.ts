import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** #884: health of an enabled claude-mem install. Every finding is a WARN (claude-mem is optional, #876). */
export interface ClaudeMemLine { label: string; hint: string }

export interface ClaudeMemProbe {
  home: string;
  env: NodeJS.ProcessEnv;
  /** GET <url>; resolves true on a 2xx answer. Only ever called with a loopback URL. */
  health: (url: string) => Promise<boolean>;
}

export const BUN_INSTALL_HINT = "install Bun: curl -fsSL https://bun.sh/install | bash  (or: brew install oven-sh/bun/bun), then restart Claude Code";
const DEFAULT_PORT = "37777";
const DEFAULT_HOST = "127.0.0.1";

export function workerEndpoint(home: string): { host: string; port: string } {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(home, ".claude-mem", "settings.json"), "utf-8"));
    return { host: s.CLAUDE_MEM_WORKER_HOST || DEFAULT_HOST, port: String(s.CLAUDE_MEM_WORKER_PORT || DEFAULT_PORT) };
  } catch {
    // harmless: without settings claude-mem uses its own defaults, and so do we
    return { host: DEFAULT_HOST, port: DEFAULT_PORT };
  }
}

/** Where claude-mem looks for Bun: $BUN / $BUN_PATH, $BUN_INSTALL/bin, ~/.bun/bin, homebrew, PATH. */
export function bunResolvable(home: string, env: NodeJS.ProcessEnv): boolean {
  const candidates = [
    env.BUN, env.BUN_PATH,
    env.BUN_INSTALL && path.join(env.BUN_INSTALL, "bin", "bun"),
    path.join(home, ".bun", "bin", "bun"),
    "/opt/homebrew/bin/bun", "/usr/local/bin/bun",
    ...(env.PATH ?? "").split(path.delimiter).filter(Boolean).map((d) => path.join(d, "bun")),
  ];
  return candidates.some((c) => !!c && fs.existsSync(c));
}

/** Last `[ERROR]` line of the newest log in ~/.claude-mem/logs, or undefined. */
export function lastClaudeMemError(home: string): string | undefined {
  const dir = path.join(home, ".claude-mem", "logs");
  try {
    const newest = fs.readdirSync(dir)
      .map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t)[0];
    if (!newest) return undefined;
    const errs = fs.readFileSync(path.join(dir, newest.f), "utf-8").split("\n").filter((l) => l.includes("[ERROR]"));
    return errs.at(-1)?.trim().slice(0, 200);
  } catch {
    // harmless: no log of claude-mem, so no error of it to show
    return undefined;
  }
}

const isLoopback = (h: string) => h === "127.0.0.1" || h === "localhost" || h === "::1";

export async function claudeMemDoctorLines(p: ClaudeMemProbe): Promise<ClaudeMemLine[]> {
  const lines: ClaudeMemLine[] = [];
  const cause = lastClaudeMemError(p.home);
  const withCause = (hint: string) => (cause ? `${hint} (last log error: ${cause})` : hint);

  if (!bunResolvable(p.home, p.env)) {
    lines.push({ label: "claude-mem: Bun runtime not found (the worker needs it)", hint: withCause(BUN_INSTALL_HINT) });
  }
  if (!fs.existsSync(path.join(p.home, ".claude-mem", "claude-mem.db"))) {
    lines.push({
      label: "claude-mem: no database at ~/.claude-mem/claude-mem.db (nothing has been recorded)",
      hint: withCause("start a new Claude Code session once the worker runs; 'squadrant handoff facts' has no claude-mem tier until then"),
    });
  }
  const { host, port } = workerEndpoint(p.home);
  if (!isLoopback(host)) {
    lines.push({ label: `claude-mem: worker host '${host}' is not local; health not probed`, hint: "squadrant only probes localhost" });
  } else if (!(await p.health(`http://${host === "::1" ? "[::1]" : host}:${port}/api/health`))) {
    lines.push({
      label: `claude-mem: worker not reachable on port ${port}`,
      hint: withCause("restart Claude Code to auto-start it; port comes from ~/.claude-mem/settings.json (CLAUDE_MEM_WORKER_PORT)"),
    });
  }
  return lines;
}

export const defaultProbe = (): ClaudeMemProbe => ({
  home: process.env.HOME || os.homedir(),
  env: process.env,
  health: async (url) => {
    try {
      return (await fetch(url, { signal: AbortSignal.timeout(2000) })).ok;
    } catch {
      // harmless: no answer is the answer: it does not run
      return false;
    }
  },
});

/** Opt-in fix (`doctor --fix claude-mem`): install Bun via Homebrew when present; otherwise the caller prints the command. */
export function fixClaudeMem(p: Pick<ClaudeMemProbe, "home" | "env">, log: (s: string) => void): void {
  if (bunResolvable(p.home, p.env)) { log("Bun already present; nothing to install. Restart Claude Code so the worker starts."); return; }
  let hasBrew = true;
  try { execFileSync("which", ["brew"], { stdio: "ignore" }); } catch { /* harmless: brew is not installed, and the doctor says so */ hasBrew = false; }
  if (!hasBrew) { log(`Homebrew not found; run it yourself: ${BUN_INSTALL_HINT}`); return; }
  log("Installing Bun: brew install oven-sh/bun/bun");
  execFileSync("brew", ["install", "oven-sh/bun/bun"], { stdio: "inherit" });
  log("Done. Restart Claude Code so the worker starts, then re-run: squadrant doctor");
}
