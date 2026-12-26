// #1317: `squadrant status` asks the daemon for every session at once; one it has no task record for must not fail it.
import { mkdtempSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ActivityTracker } from "../../session-activity.js";
import type { DaemonContext } from "../context.js";
import { createServer } from "../server.js";

it("names a captain without a task after its tab, also where the commander is off", async () => {
  const sockPath = join(mkdtempSync(join(tmpdir(), "act-")), "s.sock");
  const activity = new ActivityTracker();
  for (const [paneKey, project] of [["side:calm/ideas", "calm"], ["task:shop/t1", "shop"]]) activity.applyHook({ kind: "hook", at: 1, paneKey, agent: "claude", project, role: "task", event: "SessionStart", source: "startup", sessionId: paneKey });
  const planner = { task: (p: string) => { if (p === "calm") throw new Error("the commander is off for calm"); return undefined; } };
  const server = createServer({ store: { get: () => undefined }, log: () => {}, attachConns: new Map(), sockPath, activity, planner } as unknown as DaemonContext, {} as never);
  try {
    const reply = await new Promise<{ ok: boolean; reply: { label: string }[]; error?: string }>((done, fail) => {
      const c = createConnection(sockPath);
      let buf = "";
      c.on("error", fail);
      c.on("connect", () => c.write(`${JSON.stringify({ kind: "activity" })}\n`));
      c.on("data", (d) => { buf += d; if (buf.includes("\n")) { c.destroy(); done(JSON.parse(buf)); } });
    });
    expect(reply.error).toBeUndefined();
    expect(reply.reply.map((r) => r.label)).toEqual(["⚓ calm:ideas", "shop/t1"]);
  } finally { await (await server as unknown as { close(): unknown }).close(); }
});
