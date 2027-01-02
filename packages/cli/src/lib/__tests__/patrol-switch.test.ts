import { describe, expect, it } from "vitest";
import type { PlannerActor, SquadrantConfig } from "@squadrant/shared";
import { setPatrol, switchPatrol, type SwitchDeps } from "../patrol-switch.js";

const OP: PlannerActor = { role: "operator", via: "cli" };
const setup = (automatic: string[] = []) => {
  const s = { config: { defaults: {} } as unknown as SquadrantConfig, manual: [] as string[], synced: 0, forgot: 0, wentOn: 0 };
  const d: SwitchDeps = {
    config: () => s.config, save: (c) => { s.config = c; }, automatic: () => automatic,
    toManual: async (p) => { s.manual.push(p); }, sync: () => { s.synced++; }, forget: () => { s.forgot++; }, goOn: () => { s.wentOn++; },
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
  it("updating by itself is on unless switched off; on again also ends a stop after a take back", () => {
    const { s, d } = setup();
    expect(() => setPatrol({ updates: false }, { role: "captain", via: "mcp" }, d)).toThrow(/operator/);
    expect(() => setPatrol({ updates: "off" as never }, OP, d)).toThrow(/true or false/);
    setPatrol({ updates: false }, OP, d);
    expect([s.config.defaults.patrolUpdates, s.wentOn]).toEqual(["off", 0]);
    expect(setPatrol({ updates: true }, OP, d).message).toMatch(/updates itself/);
    expect([s.config.defaults.patrolUpdates, s.wentOn]).toEqual([undefined, 1]);
  });
  it("auto fix goes off and on, and the limit of a day stays as it was", () => {
    const { s, d } = setup();
    setPatrol({ perDay: 3 }, OP, d);
    expect(() => setPatrol({ autoFix: false }, { role: "captain", via: "mcp" }, d)).toThrow(/operator/);
    expect(() => setPatrol({ autoFix: "off" as never }, OP, d)).toThrow(/true or false/);
    expect(setPatrol({ autoFix: false }, OP, d).message).toMatch(/No new healer.*at work finish/);
    expect(s.config.defaults).toMatchObject({ patrolAutoFix: "off", patrolHealsPerDay: 3 });
    setPatrol({ autoFix: true }, OP, d);
    expect(s.config.defaults.patrolAutoFix).toBeUndefined();
    expect(s.config.defaults.patrolHealsPerDay).toBe(3);
  });
  it("changes the minutes under the same rule, in their range", () => {
    const { s, d } = setup();
    expect(() => setPatrol({ every: 45 }, { role: "session", via: "cli" }, d)).toThrow(/operator/);
    expect(() => setPatrol({ every: 1 }, OP, d)).toThrow(/from 5 to 240/);
    setPatrol({ every: 45 }, OP, d);
    expect(s.config.defaults.patrolEveryMinutes).toBe(45);
  });
  it("changes the limits of the healers, the operator's too, and all or none of one call", () => {
    const { s, d } = setup();
    expect(() => setPatrol({ healers: 2 }, { role: "captain", via: "mcp" }, d)).toThrow(/operator/);
    expect(() => setPatrol({ healers: 2 }, { role: "commander", via: "mcp" }, d)).toThrow(/operator/);
    expect(() => setPatrol({ perDay: 3, healers: 4 }, OP, d)).toThrow(/from 1 to 3/);
    expect(s.config.defaults.patrolHealsPerDay).toBeUndefined();
    expect(() => setPatrol({ perDay: 1.5 }, OP, d)).toThrow(/whole number/);
    expect(() => setPatrol({}, OP, d)).toThrow(/say what to set/);
    expect(setPatrol({ healers: 2, perDay: 0 }, { role: "commander", via: "mcp", word: "two, and none a day" }, d).message).toMatch(/2 healers.*No healer/);
    expect(s.config.defaults).toMatchObject({ patrolHealers: 2, patrolHealsPerDay: 0 });
  });
});
