// #1327: the look before a card is made, with a gh of our own.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DaemonContext } from "@squadrant/core";
import type { PlannerBoard } from "@squadrant/shared";

const repo = mkdtempSync(join(tmpdir(), "find-repo-"));
vi.mock("@squadrant/shared", async (real) => ({ ...(await real<typeof import("@squadrant/shared")>()), loadConfig: () => ({ projects: { shop: { path: repo } } }) }));
const { plannerFind } = await import("../planner-find.js");
const { buildPlannerHost } = await import("../planner-host.js");

const board = async () => ({ tasks: [{ id: "t4", project: "shop", title: "Orders export", text: "", stage: "backlog", column: "backlog" }] }) as unknown as PlannerBoard;
const PATH = process.env.PATH;
let bin: string;
const gh = (script: string) => { writeFileSync(join(bin, "gh"), `#!/bin/sh\n${script}\n`); chmodSync(join(bin, "gh"), 0o755); };
beforeEach(() => { bin = join(mkdtempSync(join(tmpdir(), "find-bin-")), "bin"); mkdirSync(bin); process.env.PATH = `${bin}:/bin:/usr/bin`; });
afterEach(() => { process.env.PATH = PATH; });

it("asks gh in the project's folder for the open issues and the newest closed ones", async () => {
  gh(`echo "$PWD $*" >> ${bin}/asked
case "$*" in *"--state open"*) echo '[{"number":7,"title":"Export orders","body":"x","url":"https://github.com/o/r/issues/7"}]';; *) echo '[{"number":3,"title":"Old export","body":"","url":"https://github.com/o/r/issues/3"}]';; esac`);
  const text = await plannerFind("shop", "orders export", board);
  expect(text).toMatch(/t4 "Orders export" \(backlog\)[^]*#7 "Export orders" \(open\)[^]*#3 "Old export" \(closed\)/);
  const asked = readFileSync(join(bin, "asked"), "utf-8");
  expect(asked).toContain("--state open --limit 1000");
  expect(asked).toContain("--state closed --limit 100 ");
  expect(asked.trim().split("\n").every((l) => l.includes(repo.split("/").at(-1)!))).toBe(true);
});

it("lists the cards and says why the issues are missing when gh fails or is not there", async () => {
  gh('echo "none of the git remotes point to a known GitHub host" >&2; exit 1');
  expect(await plannerFind("shop", "export", board)).toMatch(/t4 [^]*not searched: none of the git remotes/);
  process.env.PATH = "/nowhere";
  expect(await plannerFind("shop", "export", board)).toContain("not searched: gh is not installed");
});

it("reads title and state of one ticket for its card, and nothing when gh cannot say", async () => {
  const issue = (url: string) => buildPlannerHost({} as DaemonContext, { cliBin: "", projects: () => ({}) }).issue!(url);
  gh(`[ "$1 $2 $3" = "issue view https://github.com/o/r/issues/7" ] && echo '{"state":"CLOSED","title":"Export orders"}'`);
  expect(await issue("https://github.com/o/r/issues/7")).toEqual({ title: "Export orders", state: "closed" });
  expect(await issue("https://github.com/o/r/issues/8")).toBeUndefined();
});
