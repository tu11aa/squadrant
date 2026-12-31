import { describe, it, expect, afterEach } from "vitest";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createDashboardSupervisor, dashboardDoctorLine, dashboardSetting, readDashboardState,
  DASHBOARD_PORT_TAKEN_EXIT, type DashboardSetting,
} from "../dashboard-child.js";

class Child extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  stdin = new PassThrough();
  killed = false;
  kill() { this.killed = true; return true; }
}

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function rig(setting: DashboardSetting = { enabled: true, port: 7878 }) {
  const stateRoot = mkdtempSync(join(tmpdir(), "dash-"));
  dirs.push(stateRoot);
  const children: (Child & { port: number })[] = [];
  const logs: string[] = [];
  const box = { setting, time: 0, code: "a" as string | undefined };
  const sup = createDashboardSupervisor({
    stateRoot,
    log: (m) => { logs.push(m); },
    setting: () => box.setting,
    now: () => box.time,
    code: () => box.code,
    spawn: (port) => { const c = Object.assign(new Child(), { port }); children.push(c); return c as never; },
  });
  return Object.assign(box, { stateRoot, children, logs, sup, tickAt(ms: number) { box.time = ms; sup.tick(); } });
}

const flush = () => new Promise((res) => setImmediate(res));

describe("dashboardSetting", () => {
  it("is on at 7878 when unset", () => expect(dashboardSetting(undefined, false)).toEqual({ enabled: true, port: 7878 }));
  it("takes off and an own port", () => {
    expect(dashboardSetting({ dashboard: "off", dashboardPort: 7979 }, false)).toEqual({ enabled: false, port: 7979 });
  });
  it("ignores a port that is not a port", () => expect(dashboardSetting({ dashboardPort: 70000 }, false).port).toBe(7878));
  it("never gives an isolated daemon a configured port", () => {
    expect(dashboardSetting({ dashboardPort: 7979 }, true)).toEqual({ enabled: true, port: 0 });
  });
});

describe("dashboard supervisor", () => {
  it("starts one child and records the address it prints", async () => {
    const r = rig();
    r.tickAt(0);
    r.tickAt(5000);
    expect(r.children.map((c) => c.port)).toEqual([7878]);
    r.children[0].stdout.write("✔ Squadrant system dashboard → http://127.0.0.1:7878\n");
    await flush();
    expect(readDashboardState(r.stateRoot)).toMatchObject({ status: "serving", url: "http://127.0.0.1:7878", daemonPid: process.pid });
  });

  it("starts it again when an update put another build there, not while the file is gone for a moment", () => {
    const r = rig();
    r.tickAt(0);
    r.code = undefined;
    r.tickAt(5000);
    r.code = "a";
    r.tickAt(10_000);
    expect(r.children).toHaveLength(1);
    r.code = "b";
    r.tickAt(15_000);
    r.tickAt(20_000);
    expect(r.children).toHaveLength(2);
    expect(r.children[0].killed).toBe(true);
  });

  it("brings a crashed child back, waiting longer each time it dies young", () => {
    const r = rig();
    r.tickAt(0);
    r.children[0].emit("exit", 1, null);
    r.tickAt(4000);
    expect(r.children).toHaveLength(1);
    r.tickAt(5000);
    expect(r.children).toHaveLength(2);
    r.children[1].emit("exit", null, "SIGKILL");
    r.tickAt(10_000);
    expect(r.children).toHaveLength(2);
    r.tickAt(15_000);
    expect(r.children).toHaveLength(3);
    // a long life resets the wait
    r.time = 200_000;
    r.children[2].emit("exit", 1, null);
    r.tickAt(205_000);
    expect(r.children).toHaveLength(4);
  });

  it("says a taken port in one line, however often it retries", () => {
    const r = rig();
    for (let t = 0; t <= 600_000; t += 5000) {
      r.tickAt(t);
      r.children.at(-1)!.emit("exit", DASHBOARD_PORT_TAKEN_EXIT, null);
    }
    expect(r.children.length).toBeGreaterThan(3);
    expect(r.logs.filter((l) => l.includes("7878"))).toHaveLength(1);
    expect(readDashboardState(r.stateRoot)).toMatchObject({ status: "port-taken", port: 7878 });
  });

  it("follows the setting: off stops the child, a new port restarts it at once", () => {
    const r = rig();
    r.tickAt(0);
    r.setting = { enabled: true, port: 7979 };
    r.tickAt(5000);
    expect(r.children[0].killed).toBe(true);
    expect(r.children[1].port).toBe(7979);
    r.children[0].emit("exit", null, "SIGTERM"); // the old one's exit is not a crash
    r.setting = { enabled: false, port: 7979 };
    r.tickAt(10_000);
    expect(r.children[1].killed).toBe(true);
    expect(r.children).toHaveLength(2);
    expect(readDashboardState(r.stateRoot)).toMatchObject({ status: "off" });
  });

  it("stops the child with the daemon and does not start it again", () => {
    const r = rig();
    r.tickAt(0);
    r.sup.stop();
    expect(r.children[0].killed).toBe(true);
    r.children[0].emit("exit", null, "SIGTERM");
    r.tickAt(60_000);
    expect(r.children).toHaveLength(1);
    expect(readDashboardState(r.stateRoot)).toBeNull();
  });
});

describe("dashboardDoctorLine", () => {
  const state = { daemonPid: 1, status: "port-taken" as const, port: 7878 };
  it("warns about a taken port", () => {
    expect(dashboardDoctorLine(state, () => true)).toMatchObject({ ok: false, label: expect.stringContaining("7878") });
  });
  it("shows the address when it serves", () => {
    expect(dashboardDoctorLine({ daemonPid: 1, status: "serving", port: 7878, url: "http://127.0.0.1:7878" }, () => true))
      .toMatchObject({ ok: true, label: expect.stringContaining("http://127.0.0.1:7878") });
  });
  it("says nothing without a live daemon behind the record", () => {
    expect(dashboardDoctorLine(state, () => false)).toBeNull();
    expect(dashboardDoctorLine(null, () => true)).toBeNull();
  });
});
