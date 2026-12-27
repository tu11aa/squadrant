// t35: a large, idle commander is compacted before a patrol message wakes it.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { CompactFirst } from "../captain-compact.js";
import { wakeCommander } from "../planner.js";

function setup(o: { tokens?: number; activity?: string; canCompact?: boolean } = {}) {
  const file = join(mkdtempSync(join(tmpdir(), "wake-")), "s.jsonl");
  writeFileSync(file, `${JSON.stringify({ type: "assistant", message: { id: "m1", role: "assistant", model: "claude-x", usage: { input_tokens: 1, cache_read_input_tokens: (o.tokens ?? 150_000) - 1, cache_creation_input_tokens: 0, output_tokens: 5 } } })}\n`);
  const s = { sent: 0, asked: [] as { focus?: string; first?: CompactFirst }[] };
  const ctx = {
    log: () => {}, activity: { get: () => ({ activity: o.activity ?? "idle" }) },
    opts: { captainTranscript: () => (o.tokens === undefined ? null : file) },
    ...(o.canCompact === false ? {} : { requestCaptainCompact: (_p: string, focus?: string, first?: CompactFirst) => { s.asked.push({ focus, first }); return { queued: true as const }; } }),
  } as unknown as Parameters<typeof wakeCommander>[0];
  return { s, wake: () => wakeCommander(ctx, "alpha", async () => { s.sent++; return 7; }) };
}

describe("waking the commander", () => {
  it("from 100k on: compacted first, and the message with its place in the mailbox comes after", async () => {
    const x = setup({ tokens: 100_000 });
    const done = x.wake();
    expect(x.s.sent).toBe(0);
    expect(x.s.asked[0].focus).toMatch(/task records hold everything/);
    x.s.asked[0].first!.after();
    expect(await done).toBe(7);
    expect(x.s.sent).toBe(1);
  });

  it.each([
    ["small", { tokens: 99_000 }], ["at work", { tokens: 300_000, activity: "busy" }], ["in a dialog", { tokens: 300_000, activity: "waiting" }],
    ["of unknown size (not Claude)", {}], ["not to be compacted by this daemon", { tokens: 300_000, canCompact: false }],
  ])("at once when it is %s", async (_what, o) => {
    const x = setup(o);
    expect(await x.wake()).toBe(7);
    expect(x.s.asked).toEqual([]);
  });
});
