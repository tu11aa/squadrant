import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { claudeMemDoctorLines } from "../claude-mem-doctor.js";

let home: string;
const mk = (opts: { db?: boolean; port?: string; bun?: boolean; log?: string }) => {
  const d = path.join(home, ".claude-mem");
  fs.mkdirSync(path.join(d, "logs"), { recursive: true });
  if (opts.port) fs.writeFileSync(path.join(d, "settings.json"), JSON.stringify({ CLAUDE_MEM_WORKER_PORT: opts.port }));
  if (opts.db) fs.writeFileSync(path.join(d, "claude-mem.db"), "");
  if (opts.bun) { fs.mkdirSync(path.join(home, ".bun", "bin"), { recursive: true }); fs.writeFileSync(path.join(home, ".bun", "bin", "bun"), ""); }
  if (opts.log) fs.writeFileSync(path.join(d, "logs", "a.log"), opts.log);
};
const probe = (up: boolean, urls: string[] = []) => ({
  home, env: { PATH: "" },
  health: async (u: string) => { urls.push(u); return up; },
});

beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), "cmem-")); });
afterEach(() => { fs.rmSync(home, { recursive: true, force: true }); });

describe("claudeMemDoctorLines (#884)", () => {
  it("healthy: no warnings", async () => {
    mk({ db: true, bun: true });
    expect(await claudeMemDoctorLines(probe(true))).toEqual([]);
  });
  it("no db: WARN naming the database", async () => {
    mk({ bun: true });
    const l = await claudeMemDoctorLines(probe(true));
    expect(l).toHaveLength(1);
    expect(l[0].label).toMatch(/no database/);
  });
  it("worker down on a custom port: WARN names that port and probes it", async () => {
    mk({ db: true, bun: true, port: "37701" });
    const urls: string[] = [];
    const l = await claudeMemDoctorLines(probe(false, urls));
    expect(urls).toEqual(["http://127.0.0.1:37701/api/health"]);
    expect(l[0].label).toMatch(/37701/);
  });
  it("missing Bun: WARN with install hint and last log error", async () => {
    mk({ db: true, log: "[INFO] x\n[ERROR] Bun runtime not found\n" });
    const l = await claudeMemDoctorLines(probe(true));
    expect(l[0].label).toMatch(/Bun/);
    expect(l[0].hint).toMatch(/bun.sh\/install/);
    expect(l[0].hint).toMatch(/Bun runtime not found/);
  });
  it("non-local host is never probed", async () => {
    mk({ db: true, bun: true });
    fs.writeFileSync(path.join(home, ".claude-mem", "settings.json"), JSON.stringify({ CLAUDE_MEM_WORKER_HOST: "example.com" }));
    const urls: string[] = [];
    await claudeMemDoctorLines(probe(true, urls));
    expect(urls).toEqual([]);
  });
});
