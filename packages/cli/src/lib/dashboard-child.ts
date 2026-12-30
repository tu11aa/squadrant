// The daemon keeps `squadrant dashboard --web` running in a process of its own (#1301),
// so a dashboard crash never takes the daemon down.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { reportFault, reportDamaged } from "@squadrant/shared";

export const DASHBOARD_DEFAULT_PORT = 7878;
/** The child's exit code for "the port is in use". */
export const DASHBOARD_PORT_TAKEN_EXIT = 75;
/** Set on the child: it leaves when its stdin closes, that is when the daemon is gone. */
export const DASHBOARD_SUPERVISED_ENV = "SQUADRANT_DASHBOARD_SUPERVISED";
export const DASHBOARD_TICK_MS = 5000;
const MAX_WAIT_MS = 60_000;

export interface DashboardSetting { enabled: boolean; port: number }

/** An isolated (dev) daemon takes a free port, so it never holds the real one. */
export function dashboardSetting(defaults: { dashboard?: string; dashboardPort?: number } | undefined, isolated: boolean): DashboardSetting {
  const p = defaults?.dashboardPort;
  const own = typeof p === "number" && Number.isInteger(p) && p > 0 && p < 65536 ? p : DASHBOARD_DEFAULT_PORT;
  return { enabled: defaults?.dashboard !== "off", port: isolated ? 0 : own };
}

export interface DashboardState {
  daemonPid: number;
  status: "serving" | "off" | "port-taken" | "failing";
  port: number;
  url?: string;
  detail?: string;
}

const statePath = (stateRoot: string) => join(stateRoot, "dashboard.json");

export function readDashboardState(stateRoot: string): DashboardState | null {
  try {
    return JSON.parse(readFileSync(statePath(stateRoot), "utf-8")) as DashboardState;
  } catch (e) {
    reportDamaged("dashboard", statePath(stateRoot), e, { stateRoot, torn: true });
    return null;
  }
}

export function spawnDashboard(cli: string, port: number): ChildProcess {
  return spawn(process.execPath, [cli, "dashboard", "--web", "--port", String(port)], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, [DASHBOARD_SUPERVISED_ENV]: "1", SQUADRANT_DAEMON_SKIP: "1" },
  });
}

/** Another value when the file is another one; nothing while it is swapped. */
export function changedAt(file: string): string | undefined {
  try { const s = statSync(file); return `${s.ino} ${s.mtimeMs}`; } catch { /* harmless: gone for a moment while an update swaps it; looked at again in the next tick */ return undefined; }
}

/** `tick` makes the running child match the setting; `stop` ends it with the daemon. Neither throws. */
export function createDashboardSupervisor(d: {
  stateRoot: string;
  log: (m: string) => void;
  setting: () => DashboardSetting;
  spawn: (port: number) => ChildProcess;
  /** What the child runs: it is started again when an update put another file there. */
  code?: () => string | undefined;
  now?: () => number;
}): { tick(): void; stop(): void } {
  const now = d.now ?? Date.now;
  let child: ChildProcess | null = null;
  let port: number | null = null; // the port the last start used
  let startedAt = 0;
  let notBefore = 0;
  let failures = 0;
  let said = ""; // a failure that repeats is logged once
  let stopped = false;
  let code: string | undefined;

  const record = (s: Omit<DashboardState, "daemonPid">) => {
    try {
      mkdirSync(d.stateRoot, { recursive: true });
      writeFileSync(statePath(d.stateRoot), JSON.stringify({ daemonPid: process.pid, ...s }));
    } catch (e) { d.log(`dashboard: state not written: ${(e as Error).message}`); }
  };
  const once = (m: string) => { if (m !== said) d.log((said = m)); };

  function kill(): void {
    const c = child;
    child = null;
    c?.kill();
  }

  function failed(status: "port-taken" | "failing", detail: string): void {
    child = null;
    failures = now() - startedAt > MAX_WAIT_MS ? 1 : failures + 1;
    notBefore = now() + Math.min(DASHBOARD_TICK_MS * 2 ** (failures - 1), MAX_WAIT_MS);
    record({ status, port: port!, detail });
    if (status === "failing") reportFault({ area: "dashboard", what: "the dashboard stopped by itself", error: new Error(detail) });
    once(status === "port-taken"
      ? `dashboard: port ${port} is taken, so the page is not served. Stop the other program or set defaults.dashboardPort; retrying.`
      : `dashboard: stopped (${detail}); starting it again`);
  }

  function start(p: number): void {
    port = p;
    startedAt = now();
    const c = d.spawn(p);
    child = c;
    let lastError = "";
    c.stdin?.on("error", () => {});
    c.stderr?.on("data", (b: Buffer) => { lastError = String(b).trim().split("\n").pop() || lastError; });
    c.stdout?.on("data", (b: Buffer) => {
      const url = /http:\/\/127\.0\.0\.1:\d+/.exec(String(b))?.[0];
      if (!url || child !== c) return;
      said = "";
      record({ status: "serving", port: p, url });
      d.log(`dashboard: serving ${url}`);
    });
    c.on("error", (e) => { if (child === c) failed("failing", e.message); });
    c.on("exit", (code, signal) => {
      if (child !== c) return; // we stopped it
      if (code === DASHBOARD_PORT_TAKEN_EXIT) failed("port-taken", "port in use");
      else failed("failing", [signal ?? `exit ${code}`, lastError].filter(Boolean).join(": "));
    });
  }

  return {
    tick() {
      if (stopped) return;
      try {
        const s = d.setting();
        if (!s.enabled) {
          if (port !== null || said !== "off") record({ status: "off", port: s.port });
          kill();
          port = null; failures = 0; notBefore = 0; said = "off";
          return;
        }
        const seen = d.code?.();
        if (child && seen !== undefined && seen !== code) { d.log("dashboard: another build is installed; starting it again"); kill(); }
        if (seen !== undefined) code = seen;
        if (port !== s.port) { kill(); failures = 0; notBefore = 0; }
        if (!child && now() >= notBefore) start(s.port);
      } catch (e) {
        once(`dashboard: ${(e as Error).message}`);
      }
    },
    stop() {
      stopped = true;
      kill();
      rmSync(statePath(d.stateRoot), { force: true });
    },
  };
}

/** The doctor's line, from what the running daemon last recorded. Null when there is nothing to say. */
export function dashboardDoctorLine(state: DashboardState | null, isAlive: (pid: number) => boolean): { ok: boolean; label: string; hint?: string } | null {
  if (!state || state.status === "off" || !isAlive(state.daemonPid)) return null;
  if (state.status === "serving") return { ok: true, label: `dashboard: ${state.url}` };
  if (state.status === "port-taken") {
    return {
      ok: false, label: `dashboard not served: port ${state.port} is taken`,
      hint: "stop the other program, or: squadrant config set defaults.dashboardPort <port>",
    };
  }
  return { ok: false, label: `dashboard keeps stopping: ${state.detail}`, hint: "see the daemon log, or run: squadrant dashboard --web --port 0" };
}
