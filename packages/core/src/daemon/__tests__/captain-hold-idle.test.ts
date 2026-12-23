// #1179: the one hold and the one idle check shared by captain compact and restart.
import { describe, it, expect, vi } from "vitest";
import { createCaptainHold } from "../captain-hold.js";
import { captainIdleVerdict } from "../captain-idle.js";

describe("captain hold", () => {
  it("records its reason; release only lifts its own reason", () => {
    const h = createCaptainHold();
    h.set("p", "restart");
    expect(h.reason("p")).toBe("restart");
    expect(h.release("p", "compact")).toBe(false);
    expect(h.held("p")).toBe(true);
    expect(h.release("p", "restart")).toBe(true);
    expect(h.held("p")).toBe(false);
  });

  it("a hold with a deadline lapses once and reports it; a restart hold (no deadline) never does", () => {
    let t = 0;
    const h = createCaptainHold({ now: () => t });
    const lapse = vi.fn();
    h.set("a", "compact", 100, lapse);
    h.set("b", "restart");
    t = 1_000_000;
    expect(h.held("a")).toBe(false);
    expect(h.held("a")).toBe(false);
    expect(lapse).toHaveBeenCalledTimes(1);
    expect(h.held("b")).toBe(true);
  });

  it("#1225: a compact hold never replaces a restart hold; a restart replaces a compact hold", () => {
    const h = createCaptainHold();
    expect(h.set("p", "restart")).toBe(true);
    expect(h.set("p", "compact", Number.MAX_SAFE_INTEGER)).toBe(false);
    expect(h.reason("p")).toBe("restart");
    const q = createCaptainHold();
    expect(q.set("q", "compact", Number.MAX_SAFE_INTEGER)).toBe(true);
    expect(q.set("q", "restart")).toBe(true);
    expect(q.reason("q")).toBe("restart");
  });
});

describe("captain idle verdict", () => {
  const IDLE = "╭──╮\n│ > │\n╰──╯";
  it("native activity first: ended/gone exited; busy/waiting/starting not idle; background-only busy idle", () => {
    expect(captainIdleVerdict({ activity: { activity: "ended" }, screen: IDLE })).toEqual({ idle: true, exited: "ended" });
    expect(captainIdleVerdict({ activity: { activity: "gone" }, screen: null })).toEqual({ idle: true, exited: "gone" });
    expect(captainIdleVerdict({ activity: { activity: "busy" }, screen: IDLE })).toEqual({ idle: false, reason: "activity:busy" });
    expect(captainIdleVerdict({ activity: { activity: "waiting" }, screen: IDLE })).toEqual({ idle: false, reason: "activity:waiting" });
    expect(captainIdleVerdict({ activity: { activity: "starting" }, screen: IDLE })).toEqual({ idle: false, reason: "activity:starting" });
    expect(captainIdleVerdict({ activity: { activity: "busy", backgroundWork: true }, screen: IDLE })).toEqual({ idle: true });
  });
  it("#1246: module session state is the verdict; the screen is not consulted", () => {
    expect(captainIdleVerdict({ screen: null, module: { status: "idle" } })).toEqual({ idle: true });
    expect(captainIdleVerdict({ screen: IDLE, module: { status: "busy" } })).toEqual({ idle: false, reason: "module:busy" });
    expect(captainIdleVerdict({ screen: IDLE, module: { status: "waiting", waitingFor: "permission prompt" } })).toEqual({ idle: false, reason: "module:waiting:permission prompt" });
    expect(captainIdleVerdict({ screen: IDLE, module: { status: "waiting" } })).toEqual({ idle: false, reason: "module:waiting:?" });
    expect(captainIdleVerdict({ screen: "✻ Working… (3s · esc to interrupt)", module: { status: "idle" } })).toEqual({ idle: true });
    expect(captainIdleVerdict({ activity: { activity: "gone" }, screen: null, module: { status: "busy" } })).toEqual({ idle: true, exited: "gone" });
  });
  it("no (or unknown) native report → the pane check alone", () => {
    expect(captainIdleVerdict({ screen: IDLE })).toEqual({ idle: true });
    expect(captainIdleVerdict({ activity: { activity: "unknown" }, screen: IDLE })).toEqual({ idle: true });
    expect(captainIdleVerdict({ screen: "✻ Working… (3s · esc to interrupt)" })).toEqual({ idle: false, reason: "turn-in-flight" });
    expect(captainIdleVerdict({ activity: { activity: "idle" }, screen: null })).toEqual({ idle: false, reason: "unreadable" });
  });
});
