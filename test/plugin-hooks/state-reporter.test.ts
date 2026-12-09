import { describe, expect, it } from "vitest";
import { createStateReporter } from "../../plugin/hooks/state-reporter.ts";

const setup = (fail = false) => {
  const posts: any[] = [];
  const r = createStateReporter({ post: async (b) => { if (fail) throw new Error("down"); posts.push(b); return true; } });
  const flush = () => new Promise((res) => setTimeout(res, 0));
  return { r, posts, flush };
};

/** Each post waits until the test settles it, with the HTTP outcome it chooses. */
const gated = () => {
  const posts: Array<{ body: any; settle(ok: boolean): void }> = [];
  const r = createStateReporter({ post: (body) => new Promise<boolean>((res) => posts.push({ body, settle: res })) });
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
  it("a post that throws is swallowed and re-posted on the next tick", async () => {
    let fail = true;
    const posts: any[] = [];
    const r = createStateReporter({ post: async (b) => { if (fail) throw new Error("down"); posts.push(b); return true; } });
    const flush = () => new Promise((res) => setTimeout(res, 0));
    expect(() => { r.input("x"); r.session("busy"); r.rehello(); }).not.toThrow();
    await flush();
    fail = false;
    r.input("x"); await flush();
    expect(posts).toEqual([{ kind: "input", state: "draft" }, { kind: "session", status: "busy" }]);
  });

  describe("one post at a time (I2)", () => {
    it("busy → idle → busy ends on busy: the later state waits for the earlier post", async () => {
      const { r, posts, flush } = gated();
      r.input(""); await flush();
      posts[0].settle(true); await flush();
      r.session("busy"); await flush();
      expect(posts).toHaveLength(2);
      posts[1].settle(true); await flush();
      r.session("idle"); await flush();
      r.session("busy"); await flush();
      expect(posts).toHaveLength(3); // "busy" is not sent while "idle" is in flight
      expect(posts[2].body).toEqual({ kind: "session", status: "idle" });
      posts[2].settle(true); await flush();
      expect(posts).toHaveLength(4);
      expect(posts[3].body).toEqual({ kind: "session", status: "busy" });
      posts[3].settle(true); await flush();
      r.input(""); await flush();
      expect(posts).toHaveLength(4);
    });
    it("only the latest pending value is sent", async () => {
      const { r, posts, flush } = gated();
      r.input("a"); await flush();
      r.input(""); r.input("b"); r.input(""); await flush();
      expect(posts).toHaveLength(1);
      posts[0].settle(true); await flush();
      expect(posts.map((p) => p.body)).toEqual([{ kind: "input", state: "draft" }, { kind: "input", state: "empty" }]);
    });
    it("a non-200 post is not counted as posted: the next tick sends it again", async () => {
      const { r, posts, flush } = gated();
      r.session("idle"); await flush();
      posts[0].settle(true); await flush(); // input empty
      posts[1].settle(false); await flush(); // session idle refused (404)
      expect(posts).toHaveLength(2);
      r.input(""); await flush();
      expect(posts).toHaveLength(3);
      expect(posts[2].body).toEqual({ kind: "session", status: "idle" });
    });
    it("a post that lands after a re-hello is not counted: the state is sent again to the new handle", async () => {
      const { r, posts, flush } = gated();
      r.input("x"); await flush();
      r.rehello(); await flush();
      expect(posts).toHaveLength(1);
      posts[0].settle(true); await flush();
      expect(posts).toHaveLength(2);
      expect(posts[1].body).toEqual({ kind: "input", state: "draft" });
    });
  });
});
