import { mkdtempSync, rmSync, existsSync, writeFileSync, mkdirSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPluginControl } from "../../plugin-control/index.js";

let root: string;
let sock: string;
const logs: string[] = [];

function post(path: string, obj: unknown): Promise<{ status: number; json: any }> {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath: sock, method: "POST", path }, (res) => {
      let s = "";
      res.on("data", (c) => (s += c));
      res.on("end", () => resolve({ status: res.statusCode!, json: JSON.parse(s) }));
    });
    req.on("error", reject);
    req.end(JSON.stringify(obj));
  });
}

describe("createPluginControl", () => {
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "pcw-"));
    sock = join(root, "plugin-control", "control.sock");
    logs.length = 0;
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("serves hello on the socket, logs the path, and close stops the listener", async () => {
    const pc = createPluginControl({ socketPath: sock, log: (l) => logs.push(l), mode: () => "on" });
    await pc.ready;
    expect(existsSync(sock)).toBe(true);
    expect(logs.join("\n")).toContain(sock);
    const r = await post("/v1/hello", { protocol: 1, role: "crew", taskId: "t1", verbs: ["compact"] });
    expect(r.status).toBe(200);
    expect(typeof r.json.session).toBe("string");
    await pc.close();
    await expect(post("/v1/hello", {})).rejects.toBeDefined();
  });

  it("logs a listen failure and still returns a usable registry", async () => {
    mkdirSync(join(root, "plugin-control"), { recursive: true });
    // a directory at the socket path cannot be unlinked as a file, so listen fails
    mkdirSync(sock);
    writeFileSync(join(sock, "x"), "");
    const pc = createPluginControl({ socketPath: sock, log: (l) => logs.push(l), mode: () => "on" });
    await pc.ready;
    expect(logs.join("\n")).toContain("cannot listen");
    expect(typeof pc.registry.hello).toBe("function");
    await pc.close();
  });
});
