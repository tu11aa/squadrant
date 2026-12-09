import { describe, expect, it } from "vitest";
import { buildHello, socketPathFrom } from "../../plugin/hooks/identity.ts";

const env = (o: Record<string, string>) => (k: string) => o[k];

describe("buildHello", () => {
  it("crew wins over captain role", () => {
    const h = buildHello(env({ SQUADRANT_CREW_TASK_ID: "t1", SQUADRANT_CREW_PROJECT: "p", SQUADRANT_ROLE: "captain" }), { sessionId: "s" });
    expect(h).toMatchObject({ role: "crew", taskId: "t1", project: "p", verbs: ["compact"], protocol: 1, sessionId: "s" });
  });
  it("thread", () => {
    expect(buildHello(env({ SQUADRANT_ROLE: "thread", SQUADRANT_THREAD_ID: "th" }), {})).toMatchObject({ role: "thread", threadId: "th", verbs: [] });
  });
  it("captain project from pane key", () => {
    expect(buildHello(env({ SQUADRANT_ROLE: "captain", SQUADRANT_PANE_KEY: "captain:proj" }), {})).toMatchObject({ role: "captain", project: "proj", verbs: ["compact"] });
  });
  it("side", () => {
    expect(buildHello(env({ SQUADRANT_SIDE_SESSION: "1" }), {})).toMatchObject({ role: "side", verbs: [] });
  });
  it("none => null", () => {
    expect(buildHello(env({}), {})).toBeNull();
  });
});

describe("socketPathFrom", () => {
  const tail = "/plugin-control/control.sock";
  it("default", () => {
    expect(socketPathFrom(env({ HOME: "/h" }))).toBe("/h/.local/state/squadrant" + tail);
  });
  it("XDG_STATE_HOME", () => {
    expect(socketPathFrom(env({ HOME: "/h", XDG_STATE_HOME: "/x" }))).toBe("/x/squadrant" + tail);
  });
  it("default config path is not isolated", () => {
    expect(socketPathFrom(env({ HOME: "/h", SQUADRANT_CONFIG: "/h/.config/squadrant/config.json" }))).toBe("/h/.local/state/squadrant" + tail);
  });
  it("isolated config", () => {
    expect(socketPathFrom(env({ HOME: "/h", SQUADRANT_CONFIG: "/dev/x/config.json" }))).toBe("/dev/x/state" + tail);
  });
  it("SQUADRANT_STATE_DIR wins", () => {
    expect(socketPathFrom(env({ HOME: "/h", SQUADRANT_STATE_DIR: "/s", SQUADRANT_CONFIG: "/dev/x/config.json" }))).toBe("/s" + tail);
  });
});
