import { describe, expect, it } from "vitest";
import { patrolActor } from "../patrol.js";

describe("who uses `squadrant patrol`", () => {
  it("a captain is one with a task, without one, and in the captain's own slot, as for the MCP tools", () => {
    const agent = { CLAUDE_CODE_SESSION_ID: "s" };
    expect(patrolActor({ ...agent, SQUADRANT_ROLE: "captain" }).role).toBe("captain");
    expect(patrolActor({ ...agent, SQUADRANT_SIDE_ROLE: "captain", SQUADRANT_SIDE_SESSION: "1" }).role).toBe("captain");
    expect(patrolActor({ ...agent, SQUADRANT_PLANNER_TASK: "t1", SQUADRANT_PLANNER_ROLE: "captain" }).role).toBe("captain");
    expect(patrolActor({ ...agent, SQUADRANT_ROLE: "captain", SQUADRANT_COMMANDER: "1" }).role).toBe("commander");
  });
  it("others stay what they are", () => {
    expect(patrolActor({ CLAUDE_CODE_SESSION_ID: "s" }).role).toBe("session");
    expect(patrolActor({ CLAUDE_CODE_SESSION_ID: "s", SQUADRANT_SIDE_SESSION: "1", SQUADRANT_SIDE_ROLE: "research" }).role).toBe("session");
    expect(patrolActor({ SQUADRANT_CREW_TASK_ID: "c", SQUADRANT_ROLE: "captain" }).role).toBe("crew");
    expect(patrolActor({ SQUADRANT_PLANNER_TASK: "t1", SQUADRANT_PLANNER_ROLE: "crew" }).role).toBe("crew");
    expect(patrolActor({}).role).toBe("operator");
  });
});
