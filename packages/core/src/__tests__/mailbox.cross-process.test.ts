import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { appendCaptainMessage } from "../mailbox.js";

// The daemon, the crew CLI, ping and others append from separate processes (needs `pnpm build`).
const built = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "../../dist/mailbox.js")).href;

describe("mailbox seq across processes", () => {
  let stateRoot: string;
  beforeEach(async () => { stateRoot = await fs.mkdtemp(path.join(os.tmpdir(), "sq-mbox-")); });
  afterEach(async () => { await fs.rm(stateRoot, { recursive: true, force: true }); });
  const seqs = async () => (await fs.readFile(path.join(stateRoot, "inbox", "p.log"), "utf-8")).trim().split("\n").map((l) => JSON.parse(l).seq as number);

  it("gives concurrent writers distinct seqs", async () => {
    const script = `const { appendCaptainMessage } = await import(${JSON.stringify(built)});
      for (let i = 0; i < 25; i++) await appendCaptainMessage({ stateRoot: ${JSON.stringify(stateRoot)}, project: "p", text: "x", source: "cli" });`;
    await Promise.all([1, 2, 3, 4].map(() => promisify(execFile)(process.execPath, ["--input-type=module", "-e", script])));
    const all = await seqs();
    expect(all).toHaveLength(100);
    expect(new Set(all).size).toBe(100);
  }, 30_000);

  it("takes over a lock left by a dead process", async () => {
    const lock = path.join(stateRoot, "inbox", "p.log.lock");
    await fs.mkdir(lock, { recursive: true });
    const old = new Date(Date.now() - 60_000);
    await fs.utimes(lock, old, old);
    const got = await Promise.all([1, 2, 3].map(() => appendCaptainMessage({ stateRoot, project: "p", text: "x", source: "cli" })));
    expect(got.sort()).toEqual([1, 2, 3]);
    await expect(fs.stat(lock)).rejects.toThrow();
  });
});
