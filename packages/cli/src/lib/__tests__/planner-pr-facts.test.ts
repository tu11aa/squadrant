// What GitHub's own words mean for "finished": only a clear "there is none" counts as none.
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DaemonContext } from "@squadrant/core";
import { afterEach, describe, expect, it } from "vitest";
import { buildPlannerHost } from "../planner-host.js";

const PATH = process.env.PATH;
afterEach(() => { process.env.PATH = PATH; });

/** `view`, `required`, `all`: what gh does for each, as a shell line. */
function facts(gh: { view: string; required?: string; all?: string } | undefined) {
  const dir = mkdtempSync(join(tmpdir(), "gh-")), bin = join(dir, "bin");
  mkdirSync(bin);
  if (gh) {
    writeFileSync(join(bin, "gh"), `#!/bin/sh\ncase "$*" in\n"pr view"*) ${gh.view};;\n*--required*) ${gh.required ?? "exit 9"};;\n*) ${gh.all ?? "exit 9"};;\nesac\n`);
    chmodSync(join(bin, "gh"), 0o755);
  }
  process.env.PATH = bin; // nothing else: a build machine may have a real gh in /usr/bin
  return buildPlannerHost({} as DaemonContext, { cliBin: "", projects: () => ({}) }).prFacts!(dir);
}
const OPEN = `echo '{"url":"u","state":"OPEN","headRefOid":"abc"}'`;
const none = (w = "") => `echo "no ${w}checks reported on the 'x' branch" >&2; exit 1`;
const buckets = (...b: string[]) => `echo '${JSON.stringify(b.map((bucket) => ({ bucket })))}'`;

describe("the pull request of a branch, as GitHub tells it", () => {
  it.each([
    ["no pull request", `echo 'no pull requests found for branch "x"' >&2; exit 1`],
    ["no login at all", `echo 'To get started with GitHub CLI, please run:  gh auth login' >&2; exit 4`],
    ["no GitHub remote", `echo 'none of the git remotes configured for this repository point to a known GitHub host.' >&2; exit 1`],
  ])("%s is none", async (_n, view) => { expect(await facts({ view })).toBeUndefined(); });
  it("without gh there is none", async () => { expect(await facts(undefined)).toBeUndefined(); });
  it.each([
    ["a login that ran out", `printf 'HTTP 401: Bad credentials (https://api.github.com/graphql)\\nTry authenticating with:  gh auth login -h github.com\\n' >&2; exit 1`],
    ["no network", `echo 'error connecting to api.github.com' >&2; exit 1`],
  ])("%s is no answer", async (_n, view) => { await expect(facts({ view })).rejects.toThrow("GitHub could not say"); });

  it.each([
    ["the required checks decide", { required: buckets("pass", "skipping"), all: buckets("fail") }, "green"],
    ["one that failed is red", { required: buckets("pass", "fail", "pending") }, "red"],
    ["one that was cancelled is red", { required: buckets("cancel") }, "red"],
    ["one that runs is running", { required: `${buckets("pass", "pending")}; exit 8` }, "running"],
    ["none required: all of them decide", { required: none("required "), all: buckets("fail") }, "red"],
    ["no checks at all", { required: none("required "), all: none() }, "none"],
  ])("%s", async (_n, checks, ci) => { expect(await facts({ view: OPEN, ...checks })).toEqual({ url: "u", state: "open", head: "abc", ci }); });
  it("checks that cannot be read are no answer", async () => {
    await expect(facts({ view: OPEN, required: "echo 'HTTP 502' >&2; exit 1" })).rejects.toThrow("GitHub could not say");
  });
  it("a merged one needs no checks", async () => {
    expect(await facts({ view: `echo '{"url":"u","state":"MERGED","headRefOid":"abc"}'` })).toEqual({ url: "u", state: "merged", head: "abc", ci: "none" });
  });
});
