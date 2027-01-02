// t73: the model a Claude session runs on, read from its conversation file.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { sessionModel } from "../interactive/claude.js";

const answer = (over: object = {}, model = "claude-fable-5-2") => ({ type: "assistant", requestedModel: model, effort: "medium", message: { role: "assistant", model, content: [] }, ...over });
const file = (...lines: unknown[]) => {
  const f = join(mkdtempSync(join(tmpdir(), "sm-")), "s.jsonl");
  writeFileSync(f, lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n"));
  return f;
};

it("is the one of the last answer, so a switch during the conversation counts", () => {
  expect(sessionModel(file(answer({ effort: "high" }, "claude-opus-5-6"), answer(), { type: "user", message: { role: "user", content: "hi" } }))).toEqual({ model: "claude-fable-5-2", effort: "medium" });
});
it("is the session's own choice: not a subagent's, not a line Claude Code wrote itself, not the one it fell back to", () => {
  const noise = [answer({ isSidechain: true }, "claude-haiku-5-5"), { type: "assistant", message: { model: "<synthetic>" } }];
  expect(sessionModel(file(answer(), ...noise))).toEqual({ model: "claude-fable-5-2", effort: "medium" });
  expect(sessionModel(file(answer({ message: { model: "claude-opus-5-6" } })))!.model).toBe("claude-fable-5-2");
});
it("an older file without the choice gives the model that answered, without an effort", () => {
  expect(sessionModel(file({ type: "assistant", message: { model: "claude-opus-5-6" } }))).toEqual({ model: "claude-opus-5-6" });
});
it("a half written last line is left out; no answer and no file give nothing", () => {
  expect(sessionModel(file(answer(), '{"type":"assistant","requestedMo'))!.model).toBe("claude-fable-5-2");
  expect([sessionModel(file({ type: "user" })), sessionModel("/nowhere/s.jsonl")]).toEqual([null, null]);
});
