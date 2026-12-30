import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, vi, afterEach } from "vitest";
import type { PaneRef, RuntimeDriver } from "@squadrant/shared";
import { isHeldError, type ControlChannel, type DeliveryOutcome } from "../control-channel.js";
import { deliverToSession, markSidePinned, sideSocketPath, threadSocketPath, type SessionDeliveryDeps } from "../session-delivery.js";
import { runSideSend } from "../side-session.js";
import { sideStateDir } from "../first-turn-init.js";
import { stateRoot } from "@squadrant/shared";

const pane: PaneRef = { workspaceId: "workspace:1", surfaceId: "surface:2" };

function deps(outcome: DeliveryOutcome | undefined, pasted: { delivered: boolean; blockedByModal?: boolean } = { delivered: true }) {
  const send = vi.fn(async () => outcome as DeliveryOutcome);
  const sendToPane = vi.fn(async () => pasted);
  const d: SessionDeliveryDeps = {
    ...(outcome ? { channel: { name: "claude-peer", agent: "claude", send, probe: vi.fn() } as ControlChannel } : {}),
    sendToPane,
  };
  return { d, send, sendToPane };
}

describe("socket paths", () => {
  afterEach(() => vi.unstubAllEnvs());

  // #1404: the socket folder is shared by the whole machine.
  it.each([["side", sideSocketPath], ["thread", threadSocketPath]] as const)("a %s of an isolated config never has the path of the real one", (_kind, pathOf) => {
    const under = (config: string) => { vi.stubEnv("SQUADRANT_CONFIG", config); return pathOf("app", "x"); };
    const real = under("");
    const dev = under("/tmp/dev-a/config.json");
    expect(dev).not.toBe(real);
    expect(under("/tmp/dev-b/config.json")).not.toBe(dev);
    expect(under("/tmp/dev-a/config.json")).toBe(dev);
  });

  it("are stable, distinct per kind/project/name, and short enough for a unix socket", () => {
    expect(sideSocketPath("app", "side-1")).toBe(sideSocketPath("app", "side-1"));
    expect(sideSocketPath("app", "side-1")).not.toBe(sideSocketPath("app", "side-2"));
    expect(sideSocketPath("app", "x")).not.toBe(threadSocketPath("app", "x"));
    expect(sideSocketPath("a-very-long-project-name".repeat(5), "weird name/∆").length).toBeLessThan(100);
  });
});

describe("deliverToSession — in-session module (#1246)", () => {
  const withPlugin = (outcome: DeliveryOutcome | undefined, plugin: boolean) => {
    const base = deps(outcome);
    const pluginSubmit = vi.fn(async (_text: string) => plugin);
    return { ...base, pluginSubmit, d: { ...base.d, pluginSubmit } as SessionDeliveryDeps };
  };

  it("unpinned + module takes it: via plugin, pane untouched", async () => {
    const { d, pluginSubmit, sendToPane } = withPlugin(undefined, true);
    const r = await deliverToSession(pane, "/s", false, "hi", d);
    expect(r).toEqual({ via: "plugin", detail: "in-session module" });
    expect(pluginSubmit).toHaveBeenCalledWith("hi");
    expect(sendToPane).not.toHaveBeenCalled();
  });

  it("unpinned + module declines: pane as today", async () => {
    const { d, sendToPane } = withPlugin(undefined, false);
    expect((await deliverToSession(pane, "/s", false, "hi", d)).via).toBe("pane");
    expect(sendToPane).toHaveBeenCalledOnce();
  });

  it("pinned + no channel: module tried before throwing", async () => {
    const yes = withPlugin(undefined, true);
    expect((await deliverToSession(pane, "/s", true, "hi", yes.d)).via).toBe("plugin");
    const no = withPlugin(undefined, false);
    await expect(deliverToSession(pane, "/s", true, "hi", no.d)).rejects.toThrow(/peer channel is unavailable/);
    expect(no.sendToPane).not.toHaveBeenCalled();
  });

  it("pinned + peer gone: module tried; false keeps today's error", async () => {
    const yes = withPlugin({ status: "gone" }, true);
    expect((await deliverToSession(pane, "/s", true, "hi", yes.d)).via).toBe("plugin");
    const no = withPlugin({ status: "gone" }, false);
    await expect(deliverToSession(pane, "/s", true, "hi", no.d)).rejects.toThrow(/no longer running/);
    expect(no.sendToPane).not.toHaveBeenCalled();
  });

  it("pinned + peer accepted: module not tried", async () => {
    const { d, pluginSubmit } = withPlugin({ status: "accepted", via: "claude-peer", confirmed: true }, true);
    expect((await deliverToSession(pane, "/s", true, "hi", d)).via).toBe("peer");
    expect(pluginSubmit).not.toHaveBeenCalled();
  });

  it("held is not delivered: throws, and never tries the module or the pane (#1266)", async () => {
    const { d, pluginSubmit } = withPlugin({ status: "held", via: "claude-peer", reason: "approval", msgId: "m" }, true);
    const err = await deliverToSession(pane, "/s", true, "hi", d).catch((e: Error) => e);
    expect((err as Error).message).toMatch(/not delivered: the message is held: approval/);
    expect(isHeldError(err)).toBe(true);
    expect(pluginSubmit).not.toHaveBeenCalled();
    expect(d.sendToPane).not.toHaveBeenCalled();
  });
});

describe("deliverToSession (#1096)", () => {
  it.each<DeliveryOutcome>([
    { status: "accepted", via: "claude-peer", confirmed: true },
    { status: "accepted", via: "claude-peer", confirmed: false },
    { status: "queued", via: "claude-peer" },
  ])("pinned: a peer %j never touches the pane", async (outcome) => {
    const { d, send, sendToPane } = deps(outcome);
    const r = await deliverToSession(pane, "/tmp/cc-socks/x.sock", true, "hi", d);
    expect(r.via).toBe("peer");
    expect(send).toHaveBeenCalledWith("/tmp/cc-socks/x.sock", "hi");
    expect(sendToPane).not.toHaveBeenCalled();
  });

  it.each<DeliveryOutcome>([{ status: "gone" }, { status: "unsupported" }])("pinned + %j throws and never touches the pane", async (outcome) => {
    const { d, sendToPane } = deps(outcome);
    await expect(deliverToSession(pane, "/s", true, "hi", d)).rejects.toThrow(/no longer running/);
    expect(sendToPane).not.toHaveBeenCalled();
  });

  it("pinned with no channel throws and never touches the pane", async () => {
    const { d, sendToPane } = deps(undefined);
    await expect(deliverToSession(pane, "/s", true, "hi", d)).rejects.toThrow(/peer channel is unavailable/);
    expect(sendToPane).not.toHaveBeenCalled();
  });

  it("unpinned: goes through the chokepoint and never opens the channel", async () => {
    const { d, send, sendToPane } = deps({ status: "gone" });
    expect((await deliverToSession(pane, "/s", false, "hi", d)).via).toBe("pane");
    expect(sendToPane).toHaveBeenCalledWith(pane, "hi");
    expect(send).not.toHaveBeenCalled();
  });

  it("unpinned: a failed fallback throws instead of reporting a paste", async () => {
    await expect(deliverToSession(pane, "/s", false, "hi", deps(undefined, { delivered: false }).d)).rejects.toThrow(/not delivered/);
    await expect(deliverToSession(pane, "/s", false, "hi", deps(undefined, { delivered: false, blockedByModal: true }).d)).rejects.toThrow(/open dialog/);
  });

  it("unpinned: a pane with no agent reports that, not a draft (#1098)", async () => {
    const d = deps(undefined, { delivered: false, reason: "no-agent" } as never).d;
    await expect(deliverToSession(pane, "/s", false, "hi", d)).rejects.toThrow(/no agent input box is visible/);
  });

  it("says when the message went to a session in the background (#1266)", async () => {
    expect((await deliverToSession(pane, "/s", true, "hi", deps({ status: "queued", via: "claude-peer", moved: "new" }).d)).detail).toMatch(/moved to the background/);
  });

  it("reports an unconfirmed accept honestly", async () => {
    expect((await deliverToSession(pane, "/s", true, "hi", deps({ status: "accepted", via: "claude-peer", confirmed: false }).d)).detail).toMatch(/no turn observed/);
  });
});

describe("runSideSend", () => {
  const runtime = { listSurfaces: async () => [{ ...pane, title: "🗒 app:side-1" }] } as unknown as RuntimeDriver;
  const withRoot = async (pin: boolean, fn: () => Promise<void>) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "side-pin-"));
    const prev = process.env.SQUADRANT_STATE_DIR;
    process.env.SQUADRANT_STATE_DIR = root;
    try {
      if (pin) markSidePinned(sideStateDir(stateRoot(), "app", "side-1"), sideSocketPath("app", "side-1"));
      await fn();
    } finally {
      if (prev === undefined) delete process.env.SQUADRANT_STATE_DIR; else process.env.SQUADRANT_STATE_DIR = prev;
      fs.rmSync(root, { recursive: true, force: true });
    }
  };

  it("pinned: delivers the framed message over the socket", () => withRoot(true, async () => {
    const { d, send } = deps({ status: "accepted", via: "claude-peer", confirmed: true });
    const r = await runSideSend(runtime, "workspace:1", "app", "side-1", "follow-up", d);
    expect(r.via).toBe("peer");
    expect(send).toHaveBeenCalledWith(sideSocketPath("app", "side-1"), "📨 captain:app → side.send\nfollow-up");
  }));

  it("pinned + socket gone: throws and the pane is never touched", () => withRoot(true, async () => {
    const { d, sendToPane } = deps({ status: "gone" });
    await expect(runSideSend(runtime, "workspace:1", "app", "side-1", "$(touch /tmp/x)", d)).rejects.toThrow(/no longer running/);
    expect(sendToPane).not.toHaveBeenCalled();
  }));

  it("unpinned + gone: falls back through the chokepoint", () => withRoot(false, async () => {
    const ok = deps({ status: "gone" });
    expect((await runSideSend(runtime, "workspace:1", "app", "side-1", "m", ok.d)).via).toBe("pane");
    expect(ok.sendToPane).toHaveBeenCalledWith(expect.objectContaining(pane), "📨 captain:app → side.send\nm");
  }));

  it("errors on an unknown session", async () => {
    const rt = { listSurfaces: async () => [] } as unknown as RuntimeDriver;
    await expect(runSideSend(rt, "workspace:1", "app", "nope", "m", deps(undefined).d)).rejects.toThrow(/not found/);
  });
});
