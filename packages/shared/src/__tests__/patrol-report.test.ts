import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { FAULT_AREAS, isCrash, patrolEveryMinutes, patrolOn, reportDamaged, reportFault, _resetReportCapForTest } from "../patrol.js";
import { getDefaultConfig } from "../config.js";

let root: string;
const inbox = () => { try { return fs.readdirSync(path.join(root, "patrol", "inbox")).filter((f) => f.endsWith(".json")); } catch { return []; } };
const entries = () => inbox().map((f) => JSON.parse(fs.readFileSync(path.join(root, "patrol", "inbox", f), "utf-8")));

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "patrol-report-"));
  _resetReportCapForTest();
});

describe("reportFault", () => {
  it("names the 21 modules of the spec", () => {
    expect(FAULT_AREAS).toHaveLength(21);
    expect(new Set(FAULT_AREAS).size).toBe(21);
  });

  it("writes one small file per report", () => {
    reportFault({ area: "hooks", what: "stop hook failed", error: new TypeError("x is undefined"), project: "p", task: "t1" }, { stateRoot: root });
    expect(entries()).toMatchObject([{ area: "hooks", what: "stop hook failed", project: "p", task: "t1", error: { name: "TypeError", message: "x is undefined" } }]);
  });

  it("says whether it was saved", () => {
    expect(reportFault({ area: "hooks", what: "x", said: true }, { stateRoot: root })).toBe(true);
    expect(entries()).toMatchObject([{ said: true }]);
    const file = path.join(root, "file");
    fs.writeFileSync(file, "");
    expect(reportFault({ area: "hooks", what: "y" }, { stateRoot: file })).toBe(false);
  });

  it("keeps when it counts, that the call left this Mac, and the cause of the error", () => {
    const error = new TypeError("fetch failed", { cause: Object.assign(new Error("getaddrinfo ENOTFOUND api.example.com"), { code: "ENOTFOUND" }) });
    reportFault({ area: "telegram", what: "a", error, outside: true, first: false }, { stateRoot: root });
    reportFault({ area: "telegram", what: "b" }, { stateRoot: root });
    const [a, b] = entries();
    expect(a).toMatchObject({ first: false, outside: true, error: { cause: "ENOTFOUND getaddrinfo ENOTFOUND api.example.com" } });
    expect(b).not.toHaveProperty("first");
    expect(b).not.toHaveProperty("outside");
  });

  it("leaves out what JSON.parse quotes", () => {
    for (const text of ["SECRET words", '{"a": SECRET and much more text after it so that it is cut}', `{"a":\n"b" SECRET "c"}`]) {
      try { JSON.parse(text); } catch (error) { reportFault({ area: "messages", what: `x${text.length}`, error }, { stateRoot: root }); }
    }
    expect(entries()).toHaveLength(3);
    expect(JSON.stringify(entries())).not.toContain("SECRET");
    expect(entries()[0].error.message).toContain("Unexpected token");
  });

  it("tells once an hour what says so, over all processes", () => {
    const tell = () => reportFault({ area: "config", what: "x", once: "/a/config.json" }, { stateRoot: root });
    expect([tell(), tell()]).toEqual([true, false]);
    const told = path.join(root, "patrol", "told");
    fs.utimesSync(path.join(told, fs.readdirSync(told)[0]), new Date(), new Date(Date.now() - 61 * 60_000));
    expect([tell(), tell()]).toEqual([true, false]);
  });

  it("a damaged file is told, a missing one is not", () => {
    const read = (error: unknown, o = {}) => reportDamaged("captains", path.join(os.homedir(), "x", "state.json"), error, { stateRoot: root, ...o });
    read(Object.assign(new Error("no such file"), { code: "ENOENT" }));
    expect(inbox()).toEqual([]);
    read(new SyntaxError("Unexpected end of JSON input"));
    read(new SyntaxError("Unexpected end of JSON input"));
    expect(entries()).toMatchObject([{ area: "captains", what: "a file cannot be read or parsed: ~/x/state.json", first: true }]);
    reportDamaged("captains", "/other.json", new SyntaxError("x"), { stateRoot: root, torn: true });
    expect(entries()[1]).toMatchObject({ first: false });
  });

  it("does nothing while Patrol is off", () => {
    const config = getDefaultConfig();
    config.defaults.patrol = "off";
    reportFault({ area: "hooks", what: "w" }, { stateRoot: root, config: () => config });
    expect(inbox()).toEqual([]);
  });

  it("never throws, also when the place cannot be written or the config cannot be read", () => {
    const file = path.join(root, "a-file");
    fs.writeFileSync(file, "");
    expect(() => reportFault({ area: "hooks", what: "w" }, { stateRoot: file })).not.toThrow();
    expect(() => reportFault({ area: "hooks", what: "w", error: 7 }, { stateRoot: root, config: () => { throw new Error("broken"); } })).not.toThrow();
    expect(inbox()).toHaveLength(1);
  });

  it("caps a loop: one process repeats one report a few times only", () => {
    for (let i = 0; i < 100; i++) reportFault({ area: "messages", what: "damaged line" }, { stateRoot: root });
    expect(inbox().length).toBeLessThanOrEqual(5);
  });

  it("caps the inbox, so that many processes cannot fill the disk", () => {
    for (let i = 0; i < 700; i++) reportFault({ area: "messages", what: `damaged line ${i}` }, { stateRoot: root });
    expect(inbox().length).toBe(500);
  });

  it("cuts a long text", () => {
    reportFault({ area: "hooks", what: "w".repeat(10_000), error: new Error("m".repeat(10_000)) }, { stateRoot: root });
    expect(JSON.stringify(entries()[0]).length).toBeLessThan(8_000);
  });
});

describe("isCrash", () => {
  it("is a programming or system error, never a plain sentence", () => {
    expect(isCrash(new TypeError("x"))).toBe(true);
    expect(isCrash(Object.assign(new Error("open failed"), { code: "EACCES", syscall: "open" }))).toBe(true);
    expect(isCrash(new Error("refused: only the operator"))).toBe(false);
    expect(isCrash("no such project")).toBe(false);
  });
  it("is not the network being away", () => {
    expect(isCrash(new TypeError("fetch failed"))).toBe(false);
    for (const code of ["ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "ETIMEDOUT", "ECONNRESET"]) expect(isCrash(Object.assign(new Error(code), { code, syscall: "read" }))).toBe(false);
    expect(isCrash(new TypeError("Cannot read properties of undefined (reading 'offline')"))).toBe(true);
  });
});

describe("the switch", () => {
  it("is on when absent", () => {
    const config = getDefaultConfig();
    expect(patrolOn(config)).toBe(true);
    config.defaults.patrol = "off";
    expect(patrolOn(config)).toBe(false);
  });

  it("reads the minutes of Patrol, else the planner's old value, else 30", () => {
    const config = getDefaultConfig();
    expect(patrolEveryMinutes(config)).toBe(30);
    config.defaults.planner = { patrol: { everyMinutes: 45 } };
    expect(patrolEveryMinutes(config)).toBe(45);
    config.defaults.patrolEveryMinutes = 15;
    expect(patrolEveryMinutes(config)).toBe(15);
  });
});
