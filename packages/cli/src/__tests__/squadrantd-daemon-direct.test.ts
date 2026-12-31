import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, appendFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startSquadrantd, discoverCaptainSurface, reapDeadCrew } from "../squadrantd.js";
import { appendToMailbox, writeCursor, readCursor } from "@squadrant/core";
import { STALE_THRESHOLD_MS } from "@squadrant/core";
import { sendRequest } from "@squadrant/core";
import { crewPaneTitle } from "@squadrant/core";
import type { DaemonCmux } from "@squadrant/workspaces";
import type { PaneRef } from "@squadrant/shared";
import type { TaskRecord, ControlEvent } from "@squadrant/shared";

const TASK: TaskRecord = {
  id: "t1", project: "p", provider: "claude", mode: "interactive",
  state: "submitted", task: "x", createdAt: 1, lastHeartbeat: 1,
  lastEvent: "", heartbeatBudgetMs: 1000,
  name: "test-crew",
  attempts: [{ attemptId: "a0", startedAt: 1, lastHeartbeatAt: 1 }],
};

const EVENT: ControlEvent = { type: "task.done", id: "t1", resultRef: "/tmp/x" };

function fakeCmux(): DaemonCmux & { sent: Array<{ text: string }> } {
  const sent: Array<{ text: string }> = [];
  return {
    sent,
    send: async (_surface: PaneRef, text: string) => { sent.push({ text }); },
    listSurfaces: async () => [],
    readScreen: async () => null,
    isAvailable: async () => true,
    findWorkspaceId: async () => null, // cmux workspaces not available in test
  } as unknown as DaemonCmux & { sent: Array<{ text: string }> };
}

// A claude permission dialog (box-drawing chrome included) — classifyPaneTail
// recognises this as an approval wait. Copied from notify-relay-probe.test.ts.
const APPROVAL_TAIL = [
  "● I'll create the file now.",
  "╭──────────────────────────────────────────────────────╮",
  "│ Do you want to create newfile.txt?                     │",
  "│ ❯ 1. Yes                                               │",
  "│   2. No, and tell Claude what to do differently        │",
  "╰──────────────────────────────────────────────────────╯",
  "  accept edits on (shift+tab to cycle)                    ",
].join("\n");

/** #1178: captain liveness is the agent's own report — seed the tracker's persisted identity (restored on boot). */
function seedCaptain(stateRoot: string): void {
  writeFileSync(join(stateRoot, "activity.json"), JSON.stringify([{
    paneKey: "captain:p", agent: "claude", project: "p", role: "captain", sessionId: "s",
    pid: 424242, procStart: null, activity: "idle", source: "hook", at: 1,
  }]));
}
/** The captain's SessionEnd hook, as `squadrant hooks claude session-end` reports it. */
async function endCaptain(sock: string): Promise<void> {
  await sendRequest(sock, { kind: "session-activity", signal: {
    paneKey: "captain:p", agent: "claude", project: "p", role: "captain", event: "SessionEnd", sessionId: "s", at: Date.now(),
  } });
}

describe("squadrantd daemon-direct (#332)", () => {
  let stop: (() => Promise<void>) | undefined;
  let dir: string;
  afterEach(async () => { await stop?.(); if (dir) rmSync(dir, { recursive: true, force: true }); });

  it("daemon delivers queued captain messages via DaemonCmux + CaptainDelivery", async () => {
    dir = mkdtempSync(join(tmpdir(), "cp-dd-"));
    const sock = join(dir, "c.sock");
    const stateRoot = join(dir, "state");
    mkdirSync(join(stateRoot, "inbox"), { recursive: true });

    // Seed the mailbox directly.
    await appendToMailbox({ stateRoot, project: "p", taskRecord: TASK, event: EVENT, message: "CREW DONE [claude/t1] — build the widget" });
    // Write cursor for the "captain" subscriber starting at seq 0.
    await writeCursor({ stateRoot, project: "p", subscriber: "captain", lastAckedSeq: 0 });

    const cmux = fakeCmux();
    const handle = startSquadrantd({
      stateRoot,
      sockPath: sock,
      sweepMs: 0,
      daemonCmux: cmux,

      captainSurfaces: { p: { workspaceId: "ws:1", surfaceId: "surface:1", title: "captain" } },
    });
    stop = handle.stop;

    if (handle.tickDelivery) await handle.tickDelivery();

    expect(cmux.sent.length).toBe(1);
    expect(cmux.sent[0].text).toMatch(/→ done[\s\S]*build the widget/);
  });

  // BUG 3 (#332 storm): the daemon-direct delivery loop lacked the relay's
  // STALE_THRESHOLD_MS silent-ack, so a fresh/empty cursor re-delivered the
  // entire historical backlog (the same CREW DONE events fired dozens of times).
  // Entries older than sessionStart - STALE_THRESHOLD_MS must be silently acked
  // (cursor advanced) WITHOUT being delivered.
  it("daemon silently acks stale backlog entries without delivering them", async () => {
    dir = mkdtempSync(join(tmpdir(), "cp-dd-stale-"));
    const sock = join(dir, "c.sock");
    const stateRoot = join(dir, "state");
    const inbox = join(stateRoot, "inbox");
    mkdirSync(inbox, { recursive: true });

    // Seed two STALE non-terminal entries followed by one FRESH terminal entry,
    // written directly so we control timestamps and kinds.
    // Non-terminal stale entries (task.started) are silently acked (#332 storm).
    // Terminal stale entries would bypass the skip (#474 D1) — tested separately.
    const staleTs = new Date(Date.now() - STALE_THRESHOLD_MS - 60_000).toISOString();
    const freshTs = new Date().toISOString();
    const mkLine = (seq: number, ts: string, kind: string, message: string) =>
      JSON.stringify({ seq, ts, taskId: "t1", name: "test-crew", kind, provider: "claude", payload: {}, message }) + "\n";
    appendFileSync(join(inbox, "p.log"),
      mkLine(1, staleTs, "task.started", "crew started stale-1") +
      mkLine(2, staleTs, "task.started", "crew started stale-2") +
      mkLine(3, freshTs, "task.done", "CREW DONE fresh-3"),
      "utf-8");
    await writeCursor({ stateRoot, project: "p", subscriber: "captain", lastAckedSeq: 0 });

    const cmux = fakeCmux();
    const handle = startSquadrantd({
      stateRoot,
      sockPath: sock,
      sweepMs: 0,
      daemonCmux: cmux,

      captainSurfaces: { p: { workspaceId: "ws:1", surfaceId: "surface:1", title: "captain" } },
    });
    stop = handle.stop;

    if (handle.tickDelivery) await handle.tickDelivery();

    // Only the fresh entry is delivered; the two stale ones are skipped.
    expect(cmux.sent.length).toBe(1);
    expect(cmux.sent[0].text).toMatch(/fresh-3/);
    // The cursor advanced past all three (stale ones silently acked).
    const c = await readCursor({ stateRoot, project: "p", subscriber: "captain" });
    expect(c?.lastAckedSeq).toBe(3);
  });

  it("discoverCaptainSurface finds the matching captain pane by title", () => {
    const surfaces: PaneRef[] = [
      { workspaceId: "ws:1", surfaceId: "s9", title: "⚓ squadrant-captain" },
      { workspaceId: "ws:1", surfaceId: "s10", title: "🔧 squadrant:crew-1" },
    ];
    expect(discoverCaptainSurface(surfaces, "⚓ squadrant-captain")?.surfaceId).toBe("s9");
    expect(discoverCaptainSurface(surfaces, "nonexistent")).toBeNull();
  });

  it("reaps the captain as closed after K consecutive sweeps with no captain surface", async () => {
    dir = mkdtempSync(join(tmpdir(), "cp-dd-reap-"));
    const sock = join(dir, "c.sock");
    const stateRoot = join(dir, "state");
    mkdirSync(join(stateRoot, "inbox"), { recursive: true });

    // Seed first message (delivered on tick 1). A second message is appended
    // after the reap (before tick 5) to prove delivery resumes.
    await appendToMailbox({ stateRoot, project: "p", taskRecord: TASK, event: EVENT, message: "CREW DONE #1" });
    await writeCursor({ stateRoot, project: "p", subscriber: "captain", lastAckedSeq: 0 });
    mkdirSync(join(stateRoot, "p"), { recursive: true });
    writeFileSync(join(stateRoot, "p", `${TASK.id}.json`), JSON.stringify(TASK));

    const captainTitle = "p-captain";
    let surfCall = 0;
    // Index 0 is consumed by d.reconcile() on boot (checks surface liveness).
    // Then tick 1 uses index 1, tick 2 uses index 2, etc.
    const surfResults: PaneRef[][] = [
      [{ workspaceId: "ws:1", surfaceId: "s0", title: captainTitle }],     // reconcile (boot): found
      [{ workspaceId: "ws:1", surfaceId: "s1", title: captainTitle }],    // tick 1: found → deliver #1
      [{ workspaceId: "ws:1", surfaceId: "s2", title: "some-other-pane" }], // tick 2: gone
      [{ workspaceId: "ws:1", surfaceId: "s2", title: "some-other-pane" }], // tick 3: gone
      [{ workspaceId: "ws:1", surfaceId: "s2", title: "some-other-pane" }], // tick 4: gone → reap
      [{ workspaceId: "ws:1", surfaceId: "s1", title: captainTitle }],      // tick 5: un-reap + deliver #2
    ];
    const cmux = {
      sent: [] as Array<{ text: string }>,
      send: async (_surface: PaneRef, text: string) => { (cmux as any).sent.push({ text }); },
      listSurfaces: async () => surfResults[surfCall++],
      readScreen: async () => null,
      isAvailable: async () => true,
      findWorkspaceId: async (name: string | string[]) => [name].flat().includes(captainTitle) ? "ws:1" : null,
    } as unknown as DaemonCmux & { sent: Array<{ text: string }> };

    const handle = startSquadrantd({
      stateRoot, sockPath: sock, sweepMs: 0,
      daemonCmux: cmux,

    });
    stop = handle.stop;

    // Tick 1: captain found → message delivered.
    if (handle.tickDelivery) await handle.tickDelivery();
    expect(cmux.sent.length).toBe(1);

    // Tick 2-4: captain gone → streak builds to K=3 → project reaped.
    if (handle.tickDelivery) await handle.tickDelivery(); // streak=1
    expect(cmux.sent.length).toBe(1);
    if (handle.tickDelivery) await handle.tickDelivery(); // streak=2
    expect(cmux.sent.length).toBe(1);
    if (handle.tickDelivery) await handle.tickDelivery(); // streak=3 → reaped
    expect(cmux.sent.length).toBe(1);

    // Append a second message to prove delivery resumes.
    await appendToMailbox({ stateRoot, project: "p", taskRecord: TASK, event: EVENT, message: "CREW DONE #2" });
    if (handle.tickDelivery) await handle.tickDelivery(); // tick 5: deliver #2
    expect(cmux.sent.length).toBe(2);
  });

  it("reap is NON-terminal: resume on reappearance, re-enter after K on fresh cycle", async () => {
    dir = mkdtempSync(join(tmpdir(), "cp-dd-reap2-"));
    const sock = join(dir, "c.sock");
    const stateRoot = join(dir, "state");
    mkdirSync(join(stateRoot, "inbox"), { recursive: true });

    // Seed first message (delivered on tick 1). Second message appended after
    // reap (before tick 5) to prove delivery resumes.
    await appendToMailbox({ stateRoot, project: "p", taskRecord: TASK, event: EVENT, message: "CREW DONE #1" });
    await writeCursor({ stateRoot, project: "p", subscriber: "captain", lastAckedSeq: 0 });
    mkdirSync(join(stateRoot, "p"), { recursive: true });
    writeFileSync(join(stateRoot, "p", `${TASK.id}.json`), JSON.stringify(TASK));

    const captainTitle = "p-captain";
    let surfCall = 0;
    // Index 0 is consumed by d.reconcile() on boot. Then tick 1 uses index 1, etc.
    const surfResults: PaneRef[][] = [
      [{ workspaceId: "ws:1", surfaceId: "s0", title: captainTitle }],     // reconcile (boot): found
      [{ workspaceId: "ws:1", surfaceId: "s1", title: captainTitle }],    // tick 1: found → deliver
      [{ workspaceId: "ws:1", surfaceId: "s2", title: "other" }],          // tick 2: gone    streak=1
      [{ workspaceId: "ws:1", surfaceId: "s2", title: "other" }],          // tick 3: gone    streak=2
      [{ workspaceId: "ws:1", surfaceId: "s2", title: "other" }],          // tick 4: gone    streak=3 → reap fires (once)
      [{ workspaceId: "ws:1", surfaceId: "s1", title: captainTitle }],    // tick 5: found   → un-reap + deliver
      [{ workspaceId: "ws:1", surfaceId: "s2", title: "other" }],          // tick 6: gone    streak=1 (fresh cycle)
      [{ workspaceId: "ws:1", surfaceId: "s2", title: "other" }],          // tick 7: gone    streak=2
      [{ workspaceId: "ws:1", surfaceId: "s2", title: "other" }],          // tick 8: gone    streak=3 → reap fires again
    ];
    const cmux = {
      sent: [] as Array<{ text: string }>,
      send: async (_surface: PaneRef, text: string) => { (cmux as any).sent.push({ text }); },
      listSurfaces: async () => surfResults[surfCall++],
      readScreen: async () => null,
      isAvailable: async () => true,
      findWorkspaceId: async (name: string | string[]) => [name].flat().includes(captainTitle) ? "ws:1" : null,
    } as unknown as DaemonCmux & { sent: Array<{ text: string }> };

    const handle = startSquadrantd({
      stateRoot, sockPath: sock, sweepMs: 0,
      daemonCmux: cmux,

    });
    stop = handle.stop;

    // Phase 1: present → absent → reap.
    if (handle.tickDelivery) await handle.tickDelivery(); // tick 1: deliver
    expect(cmux.sent.length).toBe(1);
    if (handle.tickDelivery) await handle.tickDelivery(); // tick 2: streak=1
    expect(cmux.sent.length).toBe(1);
    if (handle.tickDelivery) await handle.tickDelivery(); // tick 3: streak=2
    expect(cmux.sent.length).toBe(1);
    if (handle.tickDelivery) await handle.tickDelivery(); // tick 4: streak=3 → reap
    expect(cmux.sent.length).toBe(1);

    // Phase 2: append second message, then reappear → resume delivery.
    await appendToMailbox({ stateRoot, project: "p", taskRecord: TASK, event: EVENT, message: "CREW DONE #2" });
    if (handle.tickDelivery) await handle.tickDelivery(); // tick 5: deliver #2
    expect(cmux.sent.length).toBe(2);

    // Phase 3: absent again → fresh streak → reap again.
    if (handle.tickDelivery) await handle.tickDelivery(); // tick 6: streak=1
    expect(cmux.sent.length).toBe(2);
    if (handle.tickDelivery) await handle.tickDelivery(); // tick 7: streak=2
    expect(cmux.sent.length).toBe(2);
    if (handle.tickDelivery) await handle.tickDelivery(); // tick 8: streak=3 → reap again
    expect(cmux.sent.length).toBe(2);
    // If tick 9 had captain found, delivery would resume to 3.
  });

  // #565: reaping is destructive (it terminalizes live crew tasks), so the
  // contract changed on purpose — "absent from the runtime snapshot" is no
  // longer sufficient to reap on its own. The daemon now requires POSITIVE
  // evidence the captain's pid is actually dead. A genuine close (user closes
  // the workspace) kills the pid too, so this fixture simulates both: the
  // snapshot going empty AND the tracked pid dying. Absence alone (the old
  // contract, asserted by this test pre-#565) would silently reap crews that
  // are still working the moment cmux's snapshot merely glitches — that's
  // exactly what cost the user 3 live crews the morning of the incident.
  it("reaps the stopped project's orphaned interactive crews to 'cancelled' (captain-stopped) — genuine close: snapshot empty AND pid confirmed dead", async () => {
    dir = mkdtempSync(join(tmpdir(), "cp-dd-orphan-"));
    const sock = join(dir, "c.sock");
    const stateRoot = join(dir, "state");
    mkdirSync(join(stateRoot, "inbox"), { recursive: true });

    // A live interactive crew running in the captain's workspace.
    const crew: TaskRecord = {
      id: "orphan-1", project: "p", provider: "claude", mode: "interactive",
      state: "working", task: "build", createdAt: 1, lastHeartbeat: 1,
      lastEvent: "task.started", heartbeatBudgetMs: 1000,
      name: "orphan",
      attempts: [{ attemptId: "a0", startedAt: 1, lastHeartbeatAt: 1 }],
    };
    await appendToMailbox({ stateRoot, project: "p", taskRecord: crew, event: EVENT, message: "CREW DONE #1" });
    await writeCursor({ stateRoot, project: "p", subscriber: "captain", lastAckedSeq: 0 });
    mkdirSync(join(stateRoot, "p"), { recursive: true });
    writeFileSync(join(stateRoot, "p", `${crew.id}.json`), JSON.stringify(crew));

    const captainTitle = "p-captain";
    const crewPane = crewPaneTitle("p", "orphan");
    // Ground-truth liveness (Task 4): the registry decides CAPTAIN presence,
    // driven by cmux's hook-session files — a separate signal from the
    // workspace container cmux tracks by title (findWorkspaceId/listSurfaces).
    // #595: captain-liveness alone is no longer sufficient to reap — the
    // crew's own pane must also be confirmed gone. Modeled realistically here:
    // the workspace CONTAINER (resolved by its stable title, independent of
    // which process/pane is currently alive inside it) still resolves, but the
    // crew's own pane entry disappears from its surface list once genuinely
    // closed — that is what lets the probe report "gone" instead of "unknown".
    let captainPresent = true;
    let captainPidAlive = true; // genuine close kills the pid too, not just the snapshot entry
    const cmux = {
      sent: [] as Array<{ text: string }>,
      send: async (_surface: PaneRef, text: string) => { (cmux as any).sent.push({ text }); },
      listSurfaces: async () => captainPresent
        ? [
            { workspaceId: "ws:1", surfaceId: "s1", title: captainTitle },
            { workspaceId: "ws:1", surfaceId: "sc", title: crewPane },
          ]
        : [
            // Crew pane gone; the workspace's surface list must stay non-empty
            // or the probe reads "unknown" (empty-list fail-safe), not "gone".
            { workspaceId: "ws:1", surfaceId: "s1", title: captainTitle },
          ],
      readScreen: async () => null,
      isAvailable: async () => true,
      findWorkspaceId: async (name: string | string[]) => [name].flat().includes(captainTitle) ? "ws:1" : null,
    } as unknown as DaemonCmux & { sent: Array<{ text: string }> };

    seedCaptain(stateRoot);
    const handle = startSquadrantd({ stateRoot, sockPath: sock, sweepMs: 0, daemonCmux: cmux, isPidAlive: () => captainPidAlive });
    stop = handle.stop;

    // Let boot reconcile settle before the manual ticks.
    await new Promise((r) => setTimeout(r, 20));

    // Crew is still live (working) before the captain goes away.
    const before = await sendRequest(sock, { kind: "status", project: "p", id: "orphan-1" }) as TaskRecord;
    expect(before.state).toBe("working");

    if (handle.tickDelivery) await handle.tickDelivery(); // captain present → deliver, crew untouched
    captainPresent = false; // captain workspace closed — its surfaces (incl. the crew pane) tear down with it
    await endCaptain(sock); // ...and its SessionEnd hook fired
    captainPidAlive = false; // ...and the process is confirmed dead (genuine close)
    if (handle.tickDelivery) await handle.tickDelivery(); // registry sees captain gone + pid dead + crew surface gone → reap

    // The orphaned crew is reaped to a terminal state with the captain-stopped marker.
    const after = await sendRequest(sock, { kind: "status", project: "p", id: "orphan-1" }) as TaskRecord;
    expect(after.state).toBe("cancelled");
    expect(after.lastEvent).toBe("captain-stopped");
  });

  // #595/#697: the captain's own liveness read can false-positive (looks
  // stopped/gone) while it is still alive and the crew is still working. This
  // reproduces that split: the registry sees the captain as gone (snapshot
  // empty, pid confirmed dead — same trigger as the genuine-close test above),
  // but the crew's own pane is STILL listed as a live surface (e.g. a
  // partial/inconsistent teardown, or the captain-liveness signal is simply
  // wrong). The crew's task record must not be terminalized while its surface
  // is provably still alive.
  it("does NOT reap an orphaned crew whose own surface is still present, even when the captain reads as stopped/gone (#595)", async () => {
    dir = mkdtempSync(join(tmpdir(), "cp-dd-orphan-live-"));
    const sock = join(dir, "c.sock");
    const stateRoot = join(dir, "state");
    mkdirSync(join(stateRoot, "inbox"), { recursive: true });

    const crew: TaskRecord = {
      id: "orphan-2", project: "p", provider: "claude", mode: "interactive",
      state: "working", task: "build", createdAt: 1, lastHeartbeat: 1,
      lastEvent: "task.started", heartbeatBudgetMs: 1000,
      name: "orphan",
      attempts: [{ attemptId: "a0", startedAt: 1, lastHeartbeatAt: 1 }],
    };
    await appendToMailbox({ stateRoot, project: "p", taskRecord: crew, event: EVENT, message: "CREW DONE #1" });
    await writeCursor({ stateRoot, project: "p", subscriber: "captain", lastAckedSeq: 0 });
    mkdirSync(join(stateRoot, "p"), { recursive: true });
    writeFileSync(join(stateRoot, "p", `${crew.id}.json`), JSON.stringify(crew));

    const captainTitle = "p-captain";
    const crewPane = crewPaneTitle("p", "orphan");
    let captainPresent = true;
    let captainPidAlive = true;
    const cmux = {
      sent: [] as Array<{ text: string }>,
      send: async (_surface: PaneRef, text: string) => { (cmux as any).sent.push({ text }); },
      // The crew's own pane stays listed regardless of captain presence —
      // the crew surface is confirmed alive independent of the captain signal.
      listSurfaces: async () => [
        { workspaceId: "ws:1", surfaceId: "sc", title: crewPane },
      ],
      readScreen: async () => null,
      isAvailable: async () => true,
      findWorkspaceId: async () => "ws:1",
    } as unknown as DaemonCmux & { sent: Array<{ text: string }> };

    seedCaptain(stateRoot);
    const handle = startSquadrantd({ stateRoot, sockPath: sock, sweepMs: 0, daemonCmux: cmux, isPidAlive: () => captainPidAlive });
    stop = handle.stop;

    await new Promise((r) => setTimeout(r, 20));

    if (handle.tickDelivery) await handle.tickDelivery();
    captainPresent = false;
    captainPidAlive = false;
    await endCaptain(sock);
    if (handle.tickDelivery) await handle.tickDelivery(); // captain reads as gone, but crew surface still alive

    const after = await sendRequest(sock, { kind: "status", project: "p", id: "orphan-2" }) as TaskRecord;
    expect(after.state).toBe("working");
  });

  // #565 — the actual incident: the captain vanishes from the runtime
  // snapshot (a cmux store glitch, e.g. a degraded launchCommand losing its
  // role marker) but its pid is still very much alive. The crew must NOT be
  // reaped — absence-from-snapshot alone is no longer positive evidence of
  // death.
  it("captain session ended but pid still alive → crew is NOT reaped, task stays 'working' (#565)", async () => {
    dir = mkdtempSync(join(tmpdir(), "cp-dd-orphan-alive-"));
    const sock = join(dir, "c.sock");
    const stateRoot = join(dir, "state");
    mkdirSync(join(stateRoot, "inbox"), { recursive: true });

    const crew: TaskRecord = {
      id: "orphan-1", project: "p", provider: "claude", mode: "interactive",
      state: "working", task: "build", createdAt: 1, lastHeartbeat: 1,
      lastEvent: "task.started", heartbeatBudgetMs: 1000,
      name: "orphan",
      attempts: [{ attemptId: "a0", startedAt: 1, lastHeartbeatAt: 1 }],
    };
    await appendToMailbox({ stateRoot, project: "p", taskRecord: crew, event: EVENT, message: "CREW DONE #1" });
    await writeCursor({ stateRoot, project: "p", subscriber: "captain", lastAckedSeq: 0 });
    mkdirSync(join(stateRoot, "p"), { recursive: true });
    writeFileSync(join(stateRoot, "p", `${crew.id}.json`), JSON.stringify(crew));

    const captainTitle = "p-captain";
    const crewPane = crewPaneTitle("p", "orphan");
    let captainPresent = true;
    const cmux = {
      sent: [] as Array<{ text: string }>,
      send: async (_surface: PaneRef, text: string) => { (cmux as any).sent.push({ text }); },
      listSurfaces: async () => [
        { workspaceId: "ws:1", surfaceId: "s1", title: captainTitle },
        { workspaceId: "ws:1", surfaceId: "sc", title: crewPane },
      ],
      readScreen: async () => null,
      isAvailable: async () => true,
      findWorkspaceId: async (name: string | string[]) => [name].flat().includes(captainTitle) ? "ws:1" : null,
    } as unknown as DaemonCmux & { sent: Array<{ text: string }> };

    seedCaptain(stateRoot);
    const handle = startSquadrantd({ stateRoot, sockPath: sock, sweepMs: 0, daemonCmux: cmux, isPidAlive: () => true });
    stop = handle.stop;

    await new Promise((r) => setTimeout(r, 20));

    const before = await sendRequest(sock, { kind: "status", project: "p", id: "orphan-1" }) as TaskRecord;
    expect(before.state).toBe("working");

    if (handle.tickDelivery) await handle.tickDelivery(); // captain present → deliver, crew untouched
    captainPresent = false; // SessionEnd fired (e.g. /clear) but the process is still alive
    await endCaptain(sock);
    if (handle.tickDelivery) await handle.tickDelivery(); // pid still alive → must NOT infer death

    const after = await sendRequest(sock, { kind: "status", project: "p", id: "orphan-1" }) as TaskRecord;
    expect(after.state).toBe("working");
  });

  it("does NOT reap on a single transient empty sweep (K>1)", async () => {
    dir = mkdtempSync(join(tmpdir(), "cp-dd-transient-"));
    const sock = join(dir, "c.sock");
    const stateRoot = join(dir, "state");
    mkdirSync(join(stateRoot, "inbox"), { recursive: true });

    await appendToMailbox({ stateRoot, project: "p", taskRecord: TASK, event: EVENT, message: "CREW DONE [claude/t1]" });
    await writeCursor({ stateRoot, project: "p", subscriber: "captain", lastAckedSeq: 0 });
    mkdirSync(join(stateRoot, "p"), { recursive: true });
    writeFileSync(join(stateRoot, "p", `${TASK.id}.json`), JSON.stringify(TASK));

    // Mock: reconcile consumes index 0, then tick 1 uses index 1, tick 2 uses index 2
    let callIdx = 0;
    const results: PaneRef[][] = [
      [{ workspaceId: "ws:1", surfaceId: "s0", title: "p-captain" }],      // reconcile (boot): found
      [{ workspaceId: "ws:1", surfaceId: "s2", title: "some-other-pane" }], // tick 1: gone
      [{ workspaceId: "ws:1", surfaceId: "s1", title: "p-captain" }],       // tick 2: found
    ];
    const captainTitle = "p-captain";
    const cmux = {
      sent: [] as Array<{ text: string }>,
      send: async (_surface: PaneRef, text: string) => { (cmux as any).sent.push({ text }); },
      listSurfaces: async () => results[callIdx++],
      readScreen: async () => null,
      isAvailable: async () => true,
      findWorkspaceId: async (name: string | string[]) => [name].flat().includes(captainTitle) ? "ws:1" : null,
    } as unknown as DaemonCmux & { sent: Array<{ text: string }> };

    const handle = startSquadrantd({
      stateRoot, sockPath: sock, sweepMs: 0,
      daemonCmux: cmux,

    });
    stop = handle.stop;

    // Tick 1: transient absence → streak=1, no delivery.
    if (handle.tickDelivery) await handle.tickDelivery();
    expect(cmux.sent.length).toBe(0);

    // Tick 2: captain found → message delivered, streak reset.
    if (handle.tickDelivery) await handle.tickDelivery();
    expect(cmux.sent.length).toBe(1);
  });

  it("without injected daemonCmux: constructs DaemonCmux via makeDaemonCmux and wires delivery (prod path)", async () => {
    dir = mkdtempSync(join(tmpdir(), "cp-dd-prod-"));
    const sock = join(dir, "c.sock");
    const stateRoot = join(dir, "state");
    mkdirSync(join(stateRoot, "inbox"), { recursive: true });

    await appendToMailbox({ stateRoot, project: "p", taskRecord: TASK, event: EVENT, message: "CREW DONE [claude/t1]" });
    await writeCursor({ stateRoot, project: "p", subscriber: "captain", lastAckedSeq: 0 });

    const sent: Array<{ text: string }> = [];
    const handle = startSquadrantd({
      stateRoot,
      sockPath: sock,
      sweepMs: 0,

      makeDaemonCmux: () => ({
        send: async (_surface: PaneRef, text: string) => { sent.push({ text }); },
        listSurfaces: async () => [],
        readScreen: async () => null,
        isAvailable: async () => true,
        findWorkspaceId: async () => null,
      } as unknown as DaemonCmux),
      captainSurfaces: { p: { workspaceId: "ws:1", surfaceId: "surface:1", title: "captain" } },
    });
    stop = handle.stop;

    expect(handle.tickDelivery).toBeDefined();
    if (handle.tickDelivery) await handle.tickDelivery();
    expect(sent.length).toBe(1);
    expect(sent[0].text).toMatch(/CREW DONE/);
  });

  // #332 storm BUG (re-entrancy): each deliveryTick does multiple slow cmux
  // subprocess calls and can exceed the 1s interval. Without a re-entrancy guard,
  // the interval fires again while the previous tick is still mid-flight; both
  // ticks read the SAME cursor seq and both deliver the entries after it →
  // duplicate/storm delivery. The guard must skip an overlapping tick so every
  // mailbox entry is delivered EXACTLY ONCE even when ticks overlap.
  it("overlapping delivery ticks deliver each entry exactly once (re-entrancy guard)", async () => {
    dir = mkdtempSync(join(tmpdir(), "cp-dd-reentrancy-"));
    const sock = join(dir, "c.sock");
    const stateRoot = join(dir, "state");
    mkdirSync(join(stateRoot, "inbox"), { recursive: true });

    // One fresh mailbox entry. Both ticks would (without a guard) read cursor=0
    // and deliver this same seq.
    await appendToMailbox({ stateRoot, project: "p", taskRecord: TASK, event: EVENT, message: "CREW DONE [claude/t1] — only once" });
    await writeCursor({ stateRoot, project: "p", subscriber: "captain", lastAckedSeq: 0 });

    // A send that blocks on a controllable gate, so tick #1 is still in-flight
    // (cursor not yet advanced) when we fire tick #2.
    let releaseSend!: () => void;
    const sendGate = new Promise<void>((resolve) => { releaseSend = resolve; });
    // Resolved the first time send is entered, so the test can await tick #1
    // being in-flight instead of guessing with a sleep.
    let sendEntered!: () => void;
    const sendEnteredP = new Promise<void>((resolve) => { sendEntered = resolve; });
    const sent: Array<{ text: string }> = [];
    const cmux = {
      sent,
      send: async (_surface: PaneRef, text: string) => { sent.push({ text }); sendEntered(); await sendGate; },
      listSurfaces: async () => [],
      readScreen: async () => null,
      isAvailable: async () => true,
      findWorkspaceId: async () => null,
    } as unknown as DaemonCmux & { sent: Array<{ text: string }> };

    const handle = startSquadrantd({
      stateRoot, sockPath: sock, sweepMs: 0,
      daemonCmux: cmux,

      captainSurfaces: { p: { workspaceId: "ws:1", surfaceId: "surface:1", title: "captain" } },
    });
    stop = handle.stop;

    // Fire tick #1 (does not resolve — blocked inside send awaiting the gate).
    const tick1 = handle.tickDelivery!();
    // Let tick #1 reach the blocked send.
    await sendEnteredP;
    // Fire tick #2 while tick #1 is still in-flight → guard must skip it.
    await handle.tickDelivery!();
    // tick #2 returned immediately (skipped); only tick #1's send is pending.
    expect(sent.length).toBe(1);

    // Release the gate and let tick #1 finish + advance the cursor.
    releaseSend();
    await tick1;

    // Exactly one delivery total, cursor advanced once.
    expect(sent.length).toBe(1);
    const c = await readCursor({ stateRoot, project: "p", subscriber: "captain" });
    expect(c?.lastAckedSeq).toBe(1);

    // A subsequent (non-overlapping) tick must NOT re-deliver the already-acked entry.
    await handle.tickDelivery!();
    expect(sent.length).toBe(1);
  });

  // #474 D1: must-deliver events (task.done / task.blocked / task.failed)
  // enqueued >5min before the daemon started must be DELIVERED, not stale-acked.
  // task.blocked is especially critical: a dropped one leaves the captain waiting
  // forever on a crew question. Today delivery-loop.ts:158 acks ALL stale entries
  // regardless of kind — this test MUST FAIL until the D1 fix.
  it("delivers stale must-deliver events (task.done + task.blocked) despite age on daemon restart (#474 / D1)", async () => {
    dir = mkdtempSync(join(tmpdir(), "cp-dd-474-"));
    const sock = join(dir, "c.sock");
    const stateRoot = join(dir, "state");
    const inbox = join(stateRoot, "inbox");
    mkdirSync(inbox, { recursive: true });

    // Two must-deliver entries enqueued >5min before this daemon session:
    //   seq 1 — task.done    (CREW DONE): terminal transition
    //   seq 2 — task.blocked (CREW BLOCKED): crew waiting for captain input
    const staleTs = new Date(Date.now() - STALE_THRESHOLD_MS - 60_000).toISOString();
    const mkEntry = (seq: number, kind: string, message: string) =>
      JSON.stringify({ seq, ts: staleTs, taskId: "t1", name: "test-crew", kind, provider: "claude", payload: {}, message }) + "\n";
    appendFileSync(join(inbox, "p.log"),
      mkEntry(1, "task.done",    "CREW DONE stale-terminal") +
      mkEntry(2, "task.blocked", "CREW BLOCKED stale-blocked"),
      "utf-8");
    await writeCursor({ stateRoot, project: "p", subscriber: "captain", lastAckedSeq: 0 });

    const cmux = fakeCmux();
    const handle = startSquadrantd({
      stateRoot, sockPath: sock, sweepMs: 0,
      daemonCmux: cmux,
      captainSurfaces: { p: { workspaceId: "ws:1", surfaceId: "surface:1", title: "captain" } },
    });
    stop = handle.stop;

    if (handle.tickDelivery) await handle.tickDelivery();

    // Both must-deliver events reach the captain regardless of staleness.
    expect(cmux.sent.length).toBe(2);
    expect(cmux.sent[0].text).toMatch(/CREW DONE stale-terminal/);
    expect(cmux.sent[1].text).toMatch(/CREW BLOCKED stale-blocked/);
  });

  // #1073 (a): a stale task.review must deliver too, but coalescing (#890) still
  // drops a review superseded by a later review/done.
  it("delivers a stale task.review but coalesces a superseded one (#1073)", async () => {
    dir = mkdtempSync(join(tmpdir(), "cp-dd-1073-"));
    const sock = join(dir, "c.sock");
    const stateRoot = join(dir, "state");
    const inbox = join(stateRoot, "inbox");
    mkdirSync(inbox, { recursive: true });

    const staleTs = new Date(Date.now() - STALE_THRESHOLD_MS - 60_000).toISOString();
    const mkEntry = (seq: number, taskId: string, kind: string, message: string) =>
      JSON.stringify({ seq, ts: staleTs, taskId, name: "test-crew", kind, provider: "claude", payload: {}, message }) + "\n";
    appendFileSync(join(inbox, "p.log"),
      mkEntry(1, "t1", "task.review", "CREW REVIEW stale-superseded") +
      mkEntry(2, "t1", "task.review", "CREW REVIEW stale-latest") +
      mkEntry(3, "t2", "task.review", "CREW REVIEW stale-other-task"),
      "utf-8");
    await writeCursor({ stateRoot, project: "p", subscriber: "captain", lastAckedSeq: 0 });

    const cmux = fakeCmux();
    const handle = startSquadrantd({
      stateRoot, sockPath: sock, sweepMs: 0,
      daemonCmux: cmux,
      captainSurfaces: { p: { workspaceId: "ws:1", surfaceId: "surface:1", title: "captain" } },
    });
    stop = handle.stop;

    if (handle.tickDelivery) await handle.tickDelivery();

    expect(cmux.sent.length).toBe(2);
    expect(cmux.sent[0].text).toMatch(/stale-latest/);
    expect(cmux.sent[1].text).toMatch(/stale-other-task/);
  });

  it("daemon-direct probe emits task.blocked when interactive crew pane shows a permission prompt", async () => {
    dir = mkdtempSync(join(tmpdir(), "cp-dd-probe-"));
    const sock = join(dir, "c.sock");
    const stateRoot = join(dir, "state");
    mkdirSync(join(stateRoot, "inbox"), { recursive: true });

    // Seed a working interactive task that is quiet enough to be probed.
    const worker: TaskRecord = {
      id: "probe-1", project: "p", provider: "claude", mode: "interactive",
      state: "working", task: "x", createdAt: 1, lastHeartbeat: 1,
      lastEvent: "", heartbeatBudgetMs: 1000,
      name: "worker",
      attempts: [{ attemptId: "a0", startedAt: 1, lastHeartbeatAt: 1 }],
    };

    const cmux = {
      sent: [] as Array<{ text: string }>,
      send: async () => {},
      listSurfaces: async () => [
        { workspaceId: "ws:1", surfaceId: "s1", title: crewPaneTitle("p", "worker") },
      ],
      readScreen: async () => APPROVAL_TAIL,
      readPaneScreen: async () => APPROVAL_TAIL,
      isAvailable: async () => true,
      findWorkspaceId: async () => "ws:1",
    } as unknown as DaemonCmux & { sent: Array<{ text: string }> };

    const handle = startSquadrantd({
      stateRoot, sockPath: sock, sweepMs: 0,
      daemonCmux: cmux,

    });
    stop = handle.stop;

    // Seed the task into the daemon's store.
    await sendRequest(sock, { kind: "seed", record: worker });

    // Wait for boot reconcile to settle, then trigger the probe tick.
    await new Promise((r) => setTimeout(r, 20));
    if ((handle as any).tickProbe) await (handle as any).tickProbe();

    // Verify task transitioned to blocked. lastEvent is "task.blocked"
    // (the event type); reason is protocol/logging-only per state-machine.ts.
    const updated = await sendRequest(sock, { kind: "status", project: "p", id: "probe-1" }) as TaskRecord;
    expect(updated.state).toBe("blocked");
  });
});

// #1186 F1: kill -9 on a crew leaves its cmux tab (the shell) open; only the pid floor knows it died.
describe("reapDeadCrew (#1186 F1)", () => {
  const gone = { paneKey: "crew:t1", agent: "claude", project: "p", role: "crew" as const, sessionId: "S1", pid: 7, procStart: "T", activity: "gone" as const, source: "pid-floor" as const, at: 5 };
  const setup = (rec: TaskRecord) => {
    const sent: ControlEvent[] = [];
    const told: string[] = [];
    return {
      sent, told,
      deps: {
        list: () => [rec],
        handle: async (req: { event: ControlEvent }) => { sent.push(req.event); return { ...rec, state: "cancelled" } as TaskRecord; },
        notify: async (a: { message: string }) => { told.push(a.message); },
      },
    };
  };

  it("terminalizes the crew with an authoritative pid-floor session end and tells the captain", async () => {
    const s = setup({ ...TASK, state: "awaiting-input" });
    await reapDeadCrew(gone, s.deps);
    expect(s.sent).toEqual([{ type: "task.session.ended", id: "t1", source: "pid-floor" }]);
    expect(s.told).toHaveLength(1);
    expect(s.told[0]).toMatch(/^CREW GONE .*test-crew/);
  });

  it("ignores captains and crews that are already terminal", async () => {
    const s = setup({ ...TASK, state: "done" });
    await reapDeadCrew(gone, s.deps);
    await reapDeadCrew({ ...gone, role: "captain", paneKey: "captain:p" }, setup({ ...TASK, state: "working" }).deps);
    expect(s.sent).toHaveLength(0);
    expect(s.told).toHaveLength(0);
  });
});
