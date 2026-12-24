// The delivery loop finds the slot's tab under every title it may have, and never takes a crew, side or task tab for it.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { unframe } from "./unframe.js";

const loadConfigMock = vi.hoisted(() => vi.fn());
vi.mock("@squadrant/shared", async (importOriginal) => ({ ...(await importOriginal<typeof import("@squadrant/shared")>()), loadConfig: loadConfigMock }));

import { createDelivery } from "../daemon/delivery-loop.js";
import { LivenessRegistry } from "../daemon/liveness-registry.js";
import { appendCaptainMessage } from "../mailbox.js";
import { createStore } from "../store.js";

const OTHERS = ["🔧 shop:api", "⚓ shop:t1-captain", "🔍 shop:captain"];

async function deliver(proj: object, wsTitle: string, slotTab: string | null) {
  loadConfigMock.mockReturnValue({ projects: { shop: proj }, commandName: "command", delivery: { maxDeferDeliveries: 300, stableProbePolls: 999 } });
  const stateRoot = mkdtempSync(join(tmpdir(), "deliv-titles-"));
  await appendCaptainMessage({ stateRoot, project: "shop", text: "hello", source: "cli" });
  const got: string[] = [];
  const cmux = {
    findWorkspaceId: async (names: string | readonly string[]) => ([names].flat().includes(wsTitle) ? "w1" : null),
    listSurfaces: async () => [...OTHERS, ...(slotTab ? [slotTab] : [])].map((title, i) => ({ workspaceId: "w1", surfaceId: `s${i}`, title })),
    readPaneScreen: async () => "",
    send: async (s: { title: string }, text: string) => { got.push(`${s.title} <- ${unframe(text)}`); },
  };
  const loop = createDelivery({
    stateRoot, store: createStore(stateRoot), livenessRegistry: new LivenessRegistry({ path: join(stateRoot, "live.json") }),
    log: () => {}, isPidAlive: () => true, opts: {},
  } as never, cmux as never);
  await loop.deliveryTick!();
  return got;
}

describe("delivery to the slot's tab", () => {
  it.each([
    ["new titles, commander on", { captainName: "⚓ shop-workspace", commander: true }, "⚓ shop-workspace", "⚓ shop:commander"],
    ["switched on, not restarted yet", { captainName: "⚓ shop-workspace", commander: true }, "⚓ shop-workspace", "⚓ shop:captain"],
    ["switched off, not restarted yet", { captainName: "⚓ shop-captain" }, "⚓ shop-workspace", "⚓ shop:commander"],
    ["open since before the update", { captainName: "⚓ shop-captain" }, "⚓ shop-captain", "⚓ shop-captain"],
    ["the same without the prefix", { captainName: "⚓ shop-captain", commander: true }, "shop-captain", "shop-captain"],
    ["between the two renames", { captainName: "⚓ shop-captain" }, "⚓ shop-captain", "⚓ shop:captain"],
    ["a title the operator chose", { captainName: "Shop" }, "Shop", "⚓ shop:captain"],
    ["the same, open since before the update", { captainName: "Shop" }, "Shop", "Shop"],
  ])("%s", async (_what, proj, ws, tab) => {
    expect(await deliver(proj, ws, tab)).toEqual([`${tab} <- hello`]);
  });
  it("with no slot tab nothing is typed anywhere", async () => {
    expect(await deliver({ captainName: "⚓ shop-captain" }, "⚓ shop-workspace", null)).toEqual([]);
  });
});
