// A crew's tab (`crew attach`) holds one connection to the daemon for as long as it lives (t121).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sendRequest } from "@squadrant/core";
import { startSquadrantd } from "../squadrantd.js";

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** A driver whose lines are accepted, refused and finished by hand. */
function fakeDriver() {
  const lines: { text: string; accept: () => void; done: () => void; fail: (why: string) => void }[] = [];
  return {
    lines,
    dispatch: vi.fn(), steer: vi.fn(), interrupt: vi.fn(), close: vi.fn(),
    reattach: vi.fn(async () => {}),
    answer: vi.fn(async (_task: string, _payload: unknown) => {}),
    say: vi.fn((_task: string, text: string, onTaken?: () => void) => new Promise<void>((resolve, reject) => {
      lines.push({ text, accept: () => onTaken?.(), done: resolve, fail: (why) => reject(new Error(why)) });
    })),
    asks: vi.fn((_task: string) => false),
    stop: vi.fn(),
  };
}

describe("a daemon with a crew's tab connected", () => {
  let dir: string;
  let sock: string;
  let driver: ReturnType<typeof fakeDriver>;
  let handle: ReturnType<typeof startSquadrantd>;
  let stopped: Promise<void> | undefined;
  const open: Socket[] = [];
  const stop = () => (stopped ??= handle.stop("SIGTERM"));

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "cp-tab-"));
    sock = join(dir, "c.sock");
    driver = fakeDriver();
    stopped = undefined;
    handle = startSquadrantd({ stateRoot: join(dir, "state"), sockPath: sock, sweepMs: 0, codexDriver: driver } as never);
  });
  afterEach(async () => {
    for (const c of open.splice(0)) c.destroy();
    await stop();
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  async function connect() {
    const conn = createConnection(sock);
    open.push(conn);
    const frames: any[] = [];
    let closed = false;
    conn.setEncoding("utf-8");
    conn.on("data", (chunk: string) => { for (const l of chunk.split("\n")) if (l) frames.push(JSON.parse(l)); });
    conn.on("error", () => { closed = true; });
    conn.on("close", () => { closed = true; });
    await new Promise<void>((done) => conn.on("connect", () => done()));
    return { conn, frames, closed: () => closed, send: (m: unknown) => conn.write(JSON.stringify(m) + "\n") };
  }
  async function attach() {
    const tab = await connect();
    tab.send({ op: "attach", taskId: "t1" });
    await vi.waitFor(() => expect(tab.frames).toHaveLength(1));
    return tab;
  }
  const ends = (p: Promise<void>, ms: number) => Promise.race([p.then(() => "ended"), wait(ms).then(() => "still running")]);

  it("says when it attaches a tab that it gives receipts", async () => {
    expect((await attach()).frames).toEqual([{ type: "reattached", taskId: "t1", receipts: true }]);
  });

  it("ends at once when only the tab is connected", async () => {
    const err = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const tab = await attach();
    expect(await ends(stop(), 1_000)).toBe("ended");
    expect(err.mock.calls.map(([l]) => String(l)).join("")).toContain("exit-complete");
    await vi.waitFor(() => expect(tab.closed()).toBe(true));
  });

  it("is held by no other connection for more than about 2 seconds", async () => {
    const idle = await connect();
    expect(await ends(stop(), 4_000)).toBe("ended");
    await vi.waitFor(() => expect(idle.closed()).toBe(true));
  });

  it("confirms a line when codex took it, not when its turn is over", async () => {
    const tab = await attach();
    tab.send({ op: "say", taskId: "t1", text: "hello", n: 7 });
    await vi.waitFor(() => expect(driver.lines).toHaveLength(1));
    await wait(30);
    expect(tab.frames).toHaveLength(1);
    driver.lines[0]!.accept();
    await vi.waitFor(() => expect(tab.frames).toContainEqual({ type: "taken", taskId: "t1", n: 7 }));
    driver.lines[0]!.fail("the turn failed later");
    await wait(30);
    expect(tab.frames).toHaveLength(2);
  });

  it("refuses a line that codex did not take, with the reason", async () => {
    const tab = await attach();
    driver.answer.mockRejectedValueOnce(new Error("no pending server-request"));
    tab.send({ op: "answer", taskId: "t1", requestId: 3, payload: { text: "yes" }, n: 1 });
    await vi.waitFor(() => expect(tab.frames).toContainEqual({ type: "refused", taskId: "t1", n: 1, reason: "no pending server-request" }));
  });

  it("gives an older tab, which does not number its lines, no receipt", async () => {
    const tab = await attach();
    tab.send({ op: "say", taskId: "t1", text: "hello" });
    await vi.waitFor(() => expect(driver.lines).toHaveLength(1));
    driver.lines[0]!.accept();
    await wait(30);
    expect(tab.frames).toHaveLength(1);
  });

  it("on stop waits for a line on its way before it ends codex, and takes no new one", async () => {
    const tab = await attach();
    tab.send({ op: "say", taskId: "t1", text: "on its way", n: 1 });
    await vi.waitFor(() => expect(driver.lines).toHaveLength(1));
    const ended = stop();
    tab.send({ op: "say", taskId: "t1", text: "too late", n: 2 });
    await wait(100);
    expect(driver.stop).not.toHaveBeenCalled();
    driver.lines[0]!.accept();
    expect(await ends(ended, 1_000)).toBe("ended");
    expect(driver.stop).toHaveBeenCalledTimes(1);
    expect(driver.lines.map((l) => l.text)).toEqual(["on its way"]);
    expect(tab.frames.slice(1)).toEqual([{ type: "taken", taskId: "t1", n: 1 }]);
  });

  it("on stop does not wait for ever for a line codex never takes, and says nothing about it", async () => {
    const tab = await attach();
    tab.send({ op: "say", taskId: "t1", text: "stuck", n: 1 });
    await vi.waitFor(() => expect(driver.lines).toHaveLength(1));
    driver.stop.mockImplementation(() => driver.lines[0]!.fail("client closed"));
    expect(await ends(stop(), 4_000)).toBe("ended");
    expect(tab.frames).toHaveLength(1);
  });

  it("turns a tab away that connects while it stops", async () => {
    const first = await attach();
    first.send({ op: "say", taskId: "t1", text: "on its way", n: 1 });
    await vi.waitFor(() => expect(driver.lines).toHaveLength(1));
    const ended = stop();
    const late = await connect();
    late.send({ op: "attach", taskId: "t1" });
    await vi.waitFor(() => expect(late.closed()).toBe(true));
    expect(late.frames).toEqual([]);
    driver.lines[0]!.accept();
    await ended;
  });

  describe("crew send to a codex crew (t120)", () => {
    const say = (text: string) => {
      const out: { reply?: unknown; error?: string } = {};
      const settled = sendRequest(sock, { kind: "codex-say", taskId: "t1", text }).then((r) => { out.reply = r; }, (e: Error) => { out.error = e.message; });
      return { out, settled };
    };

    it("answers when codex took the message, not when its turn is over", async () => {
      const sent = say("go on");
      await vi.waitFor(() => expect(driver.lines.map((l) => l.text)).toEqual(["go on"]));
      await wait(30);
      expect(sent.out).toEqual({});
      driver.lines[0]!.accept();
      await sent.settled;
      expect(sent.out).toEqual({ reply: { taken: true } });
      driver.lines[0]!.fail("the turn failed later");
    });

    it("answers with the reason when codex did not take it", async () => {
      const sent = say("go on");
      await vi.waitFor(() => expect(driver.lines).toHaveLength(1));
      driver.lines[0]!.fail("no thread for task t1");
      await sent.settled;
      expect(sent.out).toEqual({ error: "no thread for task t1" });
    });

    it("refuses a message without a text or a task", async () => {
      await expect(sendRequest(sock, { kind: "codex-say", taskId: "t1" })).rejects.toThrow("codex-say");
      await expect(sendRequest(sock, { kind: "codex-say", text: "go on" })).rejects.toThrow("codex-say");
      expect(driver.lines).toHaveLength(0);
    });

    it("on stop waits for a message on its way, answers it, and takes no new one", async () => {
      const sent = say("on its way");
      await vi.waitFor(() => expect(driver.lines).toHaveLength(1));
      const late = await connect();
      const ended = stop();
      late.send({ kind: "codex-say", taskId: "t1", text: "too late" });
      await vi.waitFor(() => expect(late.frames).toEqual([expect.objectContaining({ ok: false, error: expect.stringContaining("stopping") })]));
      late.conn.destroy();
      expect(driver.stop).not.toHaveBeenCalled();
      driver.lines[0]!.accept();
      await sent.settled;
      expect(sent.out).toEqual({ reply: { taken: true } });
      expect(await ends(ended, 1_000)).toBe("ended");
      expect(driver.lines).toHaveLength(1);
    });

    it("says whether codex waits for an answer of this crew", async () => {
      driver.asks.mockImplementation((task) => task === "t1");
      expect(await sendRequest(sock, { kind: "codex-asks", taskId: "t1" })).toEqual({ asks: true });
      expect(await sendRequest(sock, { kind: "codex-asks", taskId: "t2" })).toEqual({ asks: false });
    });
  });
});
