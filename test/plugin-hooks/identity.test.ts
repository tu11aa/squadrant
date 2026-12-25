import { describe, expect, it } from "vitest";
import { buildHello, socketPathFrom } from "../../plugin/hooks/identity.ts";

const env = (o: Record<string, string>) => (k: string) => o[k];

describe("buildHello", () => {
  it("crew wins over captain role", () => {
    const h = buildHello(env({ SQUADRANT_CREW_TASK_ID: "t1", SQUADRANT_CREW_PROJECT: "p", SQUADRANT_ROLE: "captain" }), { sessionId: "s" });
    expect(h).toMatchObject({ role: "crew", taskId: "t1", project: "p", verbs: ["compact", "submit"], protocol: 1, sessionId: "s" });
  });
  it("crew declares compact and submit, captain adds the thread verbs", () => {
    expect(buildHello(env({ SQUADRANT_ROLE: "captain", SQUADRANT_PANE_KEY: "captain:p" }), {})?.verbs).toEqual(["compact", "submit", "thread.open", "thread.park", "thread.close"]);
    expect(buildHello(env({ SQUADRANT_CREW_TASK_ID: "t" }), {})?.verbs).toEqual(["compact", "submit"]);
  });
  it("side hello needs SQUADRANT_SIDE_PROJECT and SQUADRANT_SIDE_NAME", () => {
    expect(buildHello(env({ SQUADRANT_SIDE_SESSION: "1", SQUADRANT_SIDE_PROJECT: "p", SQUADRANT_SIDE_NAME: "s1" }), {})).toMatchObject({ role: "side", project: "p", side: "s1", verbs: ["submit"] });
    expect(buildHello(env({ SQUADRANT_SIDE_SESSION: "1", SQUADRANT_SIDE_PROJECT: "p" }), {})).toBeNull();
    expect(buildHello(env({ SQUADRANT_SIDE_SESSION: "1", SQUADRANT_SIDE_NAME: "s1" }), {})).toBeNull();
  });
  it("thread hello carries SQUADRANT_THREAD_PROJECT", () => {
    expect(buildHello(env({ SQUADRANT_ROLE: "thread", SQUADRANT_THREAD_ID: "th", SQUADRANT_THREAD_PROJECT: "p" }), {})).toMatchObject({ role: "thread", project: "p", threadId: "th", verbs: ["submit"] });
    expect(buildHello(env({ SQUADRANT_ROLE: "thread", SQUADRANT_THREAD_ID: "th" }), {})).toBeNull();
  });
  it("captain project from pane key", () => {
    expect(buildHello(env({ SQUADRANT_ROLE: "captain", SQUADRANT_PANE_KEY: "captain:proj" }), {})).toMatchObject({ role: "captain", project: "proj", verbs: ["compact", "submit", "thread.open", "thread.park", "thread.close"] });
  });
  it("a background or spare session says no hello, whatever role it inherited", () => {
    const bg = { CLAUDE_CODE_SESSION_KIND: "bg" };
    expect(buildHello(env({ ...bg, SQUADRANT_ROLE: "captain", SQUADRANT_PANE_KEY: "captain:p" }), {})).toBeNull();
    expect(buildHello(env({ ...bg, SQUADRANT_CREW_TASK_ID: "t" }), {})).toBeNull();
    expect(buildHello(env({ ...bg, SQUADRANT_SIDE_SESSION: "1", SQUADRANT_SIDE_PROJECT: "p", SQUADRANT_SIDE_NAME: "s1" }), {})).toBeNull();
    expect(buildHello(env({ ...bg, SQUADRANT_ROLE: "thread", SQUADRANT_THREAD_ID: "th", SQUADRANT_THREAD_PROJECT: "p" }), {})).toBeNull();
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
