import { describe, expect, it, vi } from "vitest";
import { offerSubmit, createPluginSubmit, notDeliveredNotice } from "../submit.js";
import { REGISTRY_CLOSED, type PluginOffer, type PluginResult, type PluginRoute, type PluginTarget } from "../types.js";

const target: PluginTarget = { role: "crew", taskId: "t1" };
const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };

function route(offer: PluginOffer | (() => Promise<PluginOffer>), answering: () => string | undefined = () => "s1"): PluginRoute & { offer: ReturnType<typeof vi.fn> } {
  return {
    offer: vi.fn(async () => (typeof offer === "function" ? offer() : offer)),
    answering: vi.fn(answering),
    moduleState: () => undefined,
  } as never;
}
function picked() {
  let settle!: (r: PluginResult) => void;
  let drop!: (r: string) => void;
  const offer: PluginOffer = {
    picked: true,
    result: new Promise<PluginResult>((r) => { settle = r; }),
    dropped: new Promise<string>((r) => { drop = r; }),
  };
  return { offer, settle, drop };
}
function harness(r: PluginRoute | undefined, extra: { waitAnsweringMs?: number; sleep?: (ms: number) => Promise<void> } = {}) {
  const logs: string[] = [];
  const notices: string[] = [];
  const run = () => offerSubmit(r, target, "hello", { label: "demo:crew-1", log: (l) => logs.push(l), notify: (t) => { notices.push(t); }, ...extra });
  return { logs, notices, run };
}

describe("notDeliveredNotice", () => {
  it("has the exact text and strips the trailing period", () => {
    expect(notDeliveredNotice("demo:crew-1", "the session ended.")).toBe(
      "MESSAGE NOT DELIVERED [demo:crew-1] — the session ended. Nothing was typed into the session; send it again if it is still needed.",
    );
  });
});

describe("offerSubmit", () => {
  it("no route is not-answering and logs the typed path", async () => {
    const h = harness(undefined);
    expect(await h.run()).toEqual({ sent: false, why: "not-answering" });
    expect(h.logs).toEqual(["demo:crew-1: plugin not-answering — typed path"]);
  });

  it("picked is sent and logged; a done result sends no notice", async () => {
    const p = picked();
    const r = route(p.offer);
    const h = harness(r);
    expect(await h.run()).toEqual({ sent: true });
    expect(r.offer).toHaveBeenCalledWith(target, { verb: "submit", args: { text: "hello" } });
    expect(h.logs).toContain("demo:crew-1: sent via plugin");
    p.settle({ status: "done" });
    await flush();
    expect(h.notices).toEqual([]);
  });

  it.each(["off", "not-answering", "not-picked"] as const)("%s is sent:false with its why, logged", async (why) => {
    const h = harness(route({ picked: false, why }));
    expect(await h.run()).toEqual({ sent: false, why });
    expect(h.logs).toEqual([`demo:crew-1: plugin ${why} — typed path`]);
  });

  it("an offer that throws is error, logged with the message", async () => {
    const h = harness(route(async () => { throw new Error("boom"); }));
    expect(await h.run()).toEqual({ sent: false, why: "error" });
    expect(h.logs).toEqual(["demo:crew-1: plugin error (boom) — typed path"]);
  });

  it.each(["rejected", "failed"] as const)("a %s result notifies once", async (status) => {
    const p = picked();
    const h = harness(route(p.offer));
    await h.run();
    p.settle({ status, reason: "input box busy." });
    await flush();
    expect(h.notices).toEqual([notDeliveredNotice("demo:crew-1", "input box busy")]);
  });

  it("a registry-closed result sends no notice", async () => {
    const p = picked();
    const h = harness(route(p.offer));
    await h.run();
    p.settle({ status: "failed", reason: REGISTRY_CLOSED });
    await flush();
    expect(h.notices).toEqual([]);
    expect(h.logs.some((l) => l.includes("plugin control closed"))).toBe(true);
  });

  it("a queued submit sends no notice, then one when it is dropped", async () => {
    const p = picked();
    const h = harness(route(p.offer));
    await h.run();
    p.settle({ status: "done", detail: { queued: true } });
    await flush();
    expect(h.notices).toEqual([]);
    p.drop("the turn ended without entering it");
    await flush();
    expect(h.notices).toEqual([notDeliveredNotice("demo:crew-1", "the turn ended without entering it")]);
  });

  it("a drop after a rejected result sends no second notice", async () => {
    const p = picked();
    const h = harness(route(p.offer));
    await h.run();
    p.settle({ status: "rejected", reason: "busy" });
    await flush();
    p.drop("late");
    await flush();
    expect(h.notices).toHaveLength(1);
  });

  it("a drop after a plain done result sends no notice", async () => {
    const p = picked();
    const h = harness(route(p.offer));
    await h.run();
    p.settle({ status: "done" });
    await flush();
    p.drop("late");
    await flush();
    expect(h.notices).toEqual([]);
  });

  it("without notify (captain target) a failure is logged only", async () => {
    const p = picked();
    const logs: string[] = [];
    await offerSubmit(route(p.offer), { role: "captain", project: "demo" }, "x", { label: "captain:demo", log: (l) => logs.push(l) });
    p.settle({ status: "failed", reason: "nope" });
    await flush();
    expect(logs.some((l) => l.includes("plugin failed (nope)"))).toBe(true);
  });

  it("waitAnsweringMs polls answering until true, then offers", async () => {
    const answers = [undefined, undefined, "s1"];
    const r = route({ picked: false, why: "not-picked" }, () => answers.shift());
    const sleep = vi.fn(async () => {});
    const h = harness(r, { waitAnsweringMs: 5000, sleep });
    await h.run();
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(500);
    expect(r.offer).toHaveBeenCalledTimes(1);
  });

  it("gives up after the wait and reports not-answering without offering", async () => {
    const r = route({ picked: false, why: "not-picked" }, () => undefined);
    const sleep = vi.fn(async () => {});
    const h = harness(r, { waitAnsweringMs: 1500, sleep });
    expect(await h.run()).toEqual({ sent: false, why: "not-answering" });
    expect(sleep).toHaveBeenCalledTimes(3);
    expect(r.offer).not.toHaveBeenCalled();
    expect(h.logs).toEqual(["demo:crew-1: plugin not-answering — typed path"]);
  });
});

describe("createPluginSubmit", () => {
  const setup = () => {
    const p = picked();
    const r = route(p.offer);
    const notes: Array<[string, string]> = [];
    const submit = createPluginSubmit({
      route: r,
      log: () => {},
      notify: (project, text) => { notes.push([project, text]); },
      projectOfTask: (id) => (id === "t1" ? "demo" : undefined),
    });
    return { p, r, notes, submit };
  };
  const fail = async (s: ReturnType<typeof setup>, t: PluginTarget) => {
    await s.submit(t, "hi", "lbl");
    s.p.settle({ status: "failed", reason: "x" });
    await flush();
  };

  it("crew target notifies the task's project", async () => {
    const s = setup();
    await fail(s, { role: "crew", taskId: "t1" });
    expect(s.notes).toEqual([["demo", notDeliveredNotice("lbl", "x")]]);
  });
  it("side and thread targets notify their project", async () => {
    const a = setup();
    await fail(a, { role: "side", project: "proj-a", name: "n" });
    expect(a.notes.map((n) => n[0])).toEqual(["proj-a"]);
    const b = setup();
    await fail(b, { role: "thread", project: "proj-b", threadId: "th" });
    expect(b.notes.map((n) => n[0])).toEqual(["proj-b"]);
  });
  it("captain target passes no notify", async () => {
    const s = setup();
    await fail(s, { role: "captain", project: "demo" });
    expect(s.notes).toEqual([]);
  });
  it("caps the RPC's waitAnsweringMs at 120 s (M4)", async () => {
    vi.useFakeTimers();
    try {
      const r = route({ picked: false, why: "not-picked" }, () => undefined);
      const submit = createPluginSubmit({ route: r, log: () => {}, notify: () => {}, projectOfTask: () => "demo" });
      let out: unknown;
      void submit({ role: "crew", taskId: "t1" }, "hi", "lbl", 600_000).then((o) => (out = o));
      await vi.advanceTimersByTimeAsync(119_500);
      expect(out).toBeUndefined();
      await vi.advanceTimersByTimeAsync(500);
      expect(out).toEqual({ sent: false, why: "not-answering" });
      expect(r.offer).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
  it("a crew target with no known task passes no notify", async () => {
    const s = setup();
    await fail(s, { role: "crew", taskId: "gone" });
    expect(s.notes).toEqual([]);
  });
});
