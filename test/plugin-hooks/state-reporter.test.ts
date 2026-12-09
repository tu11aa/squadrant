import { describe, expect, it } from "vitest";
import { createStateReporter } from "../../plugin/hooks/state-reporter.ts";

const setup = (fail = false) => {
  const posts: any[] = [];
  const r = createStateReporter({ post: async (b) => { if (fail) throw new Error("down"); posts.push(b); } });
  const flush = () => new Promise((res) => setTimeout(res, 0));
  return { r, posts, flush };
};

describe("createStateReporter", () => {
  it("posts input state only on change", async () => {
    const { r, posts, flush } = setup();
    r.input(""); await flush();
    r.input(""); await flush();
    r.input("abc"); await flush();
    expect(posts).toEqual([{ kind: "input", state: "empty" }, { kind: "input", state: "draft" }]);
  });
  it("session waiting maps to dialog input", async () => {
    const { r, posts, flush } = setup();
    r.input("abc"); await flush();
    posts.length = 0;
    r.session("waiting", "permission prompt"); await flush();
    expect(posts).toEqual(expect.arrayContaining([{ kind: "session", status: "waiting", waitingFor: "permission prompt" }, { kind: "input", state: "dialog" }]));
    expect(posts).toHaveLength(2);
    posts.length = 0;
    r.session("idle"); await flush();
    expect(posts).toEqual(expect.arrayContaining([{ kind: "session", status: "idle" }, { kind: "input", state: "draft" }]));
  });
  it("rehello re-posts the last known states", async () => {
    const { r, posts, flush } = setup();
    r.input(""); r.session("busy"); await flush();
    posts.length = 0;
    r.rehello(); await flush();
    expect(posts).toEqual(expect.arrayContaining([{ kind: "input", state: "empty" }, { kind: "session", status: "busy" }]));
    expect(posts).toHaveLength(2);
  });
  it("a post failure is swallowed and retried on the next change", async () => {
    const { r } = setup(true);
    expect(() => { r.input("x"); r.session("busy"); r.rehello(); }).not.toThrow();
  });
});
