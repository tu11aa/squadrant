import { describe, expect, it } from "vitest";
import type { PlannerActor, SquadrantConfig } from "@squadrant/shared";
import { setPatrolEvery, switchPatrol, type SwitchDeps } from "../patrol-switch.js";

const OP: PlannerActor = { role: "operator", via: "cli" };
const setup = (automatic: string[] = []) => {
  const s = { config: { defaults: {} } as unknown as SquadrantConfig, manual: [] as string[], synced: 0, forgot: 0 };
  const d: SwitchDeps = {
    config: () => s.config, save: (c) => { s.config = c; }, automatic: () => automatic,
    toManual: async (p) => { s.manual.push(p); }, sync: () => { s.synced++; }, forget: () => { s.forgot++; },
  };
  return { s, d };
};

describe("Patrol's switch", () => {
  it("is the operator's, or the commander's with their words", async () => {
    const { d } = setup();
    for (const by of [{ role: "session", via: "mcp" }, { role: "captain", via: "cli" }, { role: "crew", via: "cli" }, { role: "commander", via: "mcp" }] as PlannerActor[]) {
      await expect(switchPatrol(false, { by }, d)).rejects.toThrow(/operator/);
    }
    expect((await switchPatrol(false, { by: { role: "commander", via: "mcp", word: "switch patrol off" } }, d)).ok).toBe(true);
  });
  it("switches off and on, and takes its job with it", async () => {
    const { s, d } = setup();
    await switchPatrol(false, { by: OP }, d);
    expect(s.config.defaults.patrol).toBe("off");
    await switchPatrol(true, { by: OP }, d);
    expect(s.config.defaults.patrol).toBeUndefined();
    expect(s.synced).toBe(2);
    expect(s.forgot).toBe(2);
    // On while it is on already: what waits in the inbox stays.
    await switchPatrol(true, { by: OP }, d);
    expect(s.forgot).toBe(2);
    expect(s.synced).toBe(3);
  });
  it("asks before it switches off under a project on Automatic, and then puts it on Manual", async () => {
    const { s, d } = setup(["alpha"]);
    expect(await switchPatrol(false, { by: OP }, d)).toMatchObject({ ok: false, open: ["alpha"] });
    expect(s.config.defaults.patrol).toBeUndefined();
    expect(await switchPatrol(false, { by: OP, confirm: true }, d)).toMatchObject({ ok: true });
    expect(s.manual).toEqual(["alpha"]);
    expect(s.config.defaults.patrol).toBe("off");
  });
  it("changes the minutes under the same rule, in their range", () => {
    const { s, d } = setup();
    expect(() => setPatrolEvery(45, { role: "session", via: "cli" }, d)).toThrow(/operator/);
    expect(() => setPatrolEvery(1, OP, d)).toThrow(/from 5 to 240/);
    setPatrolEvery(45, OP, d);
    expect(s.config.defaults.patrolEveryMinutes).toBe(45);
  });
});
