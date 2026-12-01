import { describe, it, expect } from "vitest";
import { execSource } from "../runner.js";

const src = (script: string, opts?: { timeoutMs?: number; log?: (m: string) => void }) =>
  execSource("x", "X", [process.execPath, "-e", script], opts);
const input = { topics: ["t"], live: ["t"], state: null };

describe("execSource", () => {
  it("round-trips stdin/stdout JSON", async () => {
    const s = src(`let b="";process.stdin.on("data",d=>b+=d).on("end",()=>{
      process.stdout.write(JSON.stringify({events:[{id:"a",topic:"t",summary:"s"}],state:{n:1,input:JSON.parse(b)}}));})`);
    const r = await s.poll(input);
    expect(r.events).toEqual([{ id: "a", topic: "t", summary: "s" }]);
    expect((r.state as any).n).toBe(1);
    expect((r.state as any).input).toEqual({ source: "x", topics: ["t"], live: ["t"], state: null, config: {} });
  });

  it("passes through valid errors, rejects invalid errors", async () => {
    const ok = await src(`process.stdout.write(JSON.stringify({events:[],state:1,errors:[{message:"m",topic:"t",kind:"rate_limit"}]}))`).poll(input);
    expect(ok.errors).toEqual([{ message: "m", topic: "t", kind: "rate_limit" }]);
    await expect(src(`process.stdout.write(JSON.stringify({events:[],state:1,errors:[{x:1}]}))`).poll(input)).rejects.toThrow();
    await expect(src(`process.stdout.write(JSON.stringify({events:[],state:1,errors:"no"}))`).poll(input)).rejects.toThrow();
  });

  it("rejects on non-zero exit", async () => {
    await expect(src("process.exit(3)").poll(input)).rejects.toThrow(/exit 3/);
  });

  it("rejects on non-JSON stdout", async () => {
    await expect(src('process.stdout.write("not json")').poll(input)).rejects.toThrow();
  });

  it("rejects when an event lacks summary", async () => {
    await expect(
      src('process.stdout.write(JSON.stringify({events:[{id:"a",topic:"t"}],state:1}))').poll(input),
    ).rejects.toThrow();
  });

  it("kills and rejects on timeout", async () => {
    const started = Date.now();
    const logs: string[] = [];
    await expect(
      src('console.error(process.pid);setInterval(()=>{},1000)', { timeoutMs: 300, log: (m) => logs.push(m) }).poll(input),
    ).rejects.toThrow(/timeout/);
    expect(Date.now() - started).toBeLessThan(2000);
    await new Promise((r) => setTimeout(r, 100));
    const pid = Number(logs[0]?.replace("reactor:x: ", ""));
    expect(pid).toBeGreaterThan(0);
    expect(() => process.kill(pid, 0)).toThrow();
  });

  it("reads a large (>200 KB) result whole when the child ends naturally", async () => {
    const r = await src(`
      const big = JSON.stringify({events:[{id:"a",topic:"t",summary:"x".repeat(300000)}],state:{}});
      process.stdout.write(big);
      process.exitCode = 0;`).poll(input);
    expect(r.events[0].summary.length).toBe(300000);
  });

  it("logs stderr with the source prefix", async () => {
    const logs: string[] = [];
    await src('console.error("boom");process.stdout.write(JSON.stringify({events:[],state:1}))', { log: (m) => logs.push(m) }).poll(input);
    expect(logs).toContain("reactor:x: boom");
  });
});
