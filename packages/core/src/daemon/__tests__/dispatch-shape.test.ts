import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { sendRequest } from "../../protocol.js";
import { createServer } from "../server.js";
import type { DaemonContext } from "../context.js";

const good = { id: "a", project: "p", provider: "claude", mode: "interactive", state: "submitted", task: "x", createdAt: 1, lastHeartbeat: 1, lastEvent: "dispatch", heartbeatBudgetMs: 1, attempts: [] };

it("refuses a dispatch whose record would break the daemon later, and stores nothing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cp-dsp-"));
  const handle = vi.fn(async () => good);
  const server = createServer(
    { sockPath: join(dir, "s.sock"), store: {}, log: vi.fn(), attachConns: new Map(), d: { handle } } as unknown as DaemonContext,
    { buildHealth: () => [], gatherSnapshotInputs: vi.fn(), cancelPromotionsFor: vi.fn(), broadcast: vi.fn() },
  );
  const ask = (record: unknown) => sendRequest(join(dir, "s.sock"), { kind: "dispatch", record });
  try {
    await expect(ask({ ...good, attempts: "x" })).rejects.toThrow(/attempts is missing or not valid/);
    await expect(ask(undefined)).rejects.toThrow(/id, project/);
    expect(handle).not.toHaveBeenCalled();
    await expect(ask(good)).resolves.toMatchObject({ id: "a" });
  } finally { server.close(); rmSync(dir, { recursive: true, force: true }); }
});
