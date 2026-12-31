// The real `crew attach` program through a restart of the daemon (t121). Needs `pnpm build`.
import { afterEach, expect, it, vi } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { startSquadrantd } from "../squadrantd.js";
import { stripAnsi } from "../commands/crew-attach.js";

const cli = join(dirname(fileURLToPath(import.meta.url)), "../../../../dist/index.js");

const dir = mkdtempSync(join(tmpdir(), "cp-restart-"));
const sock = join(dir, "c.sock");
let tab: ChildProcess | undefined;
let daemon: ReturnType<typeof startSquadrantd> | undefined;
afterEach(async () => {
  tab?.kill("SIGKILL");
  await daemon?.stop();
  rmSync(dir, { recursive: true, force: true });
});

/** A daemon whose codex gets the lines and accepts them, or not. */
function start(accepts: boolean): string[] {
  const got: string[] = [];
  const driver = {
    dispatch: vi.fn(), reattach: vi.fn(async () => {}), steer: vi.fn(), interrupt: vi.fn(), answer: vi.fn(), close: vi.fn(),
    say: (_task: string, text: string, onTaken?: () => void) => { got.push(text); if (accepts) onTaken?.(); return new Promise<void>(() => {}); },
  };
  daemon = startSquadrantd({ stateRoot: join(dir, "state"), sockPath: sock, sweepMs: 0, codexDriver: driver } as never);
  return got;
}

it("a line typed while the daemon is away, and one it never confirmed, reach the next daemon once and in order", async () => {
  const first = start(true);
  let screen = "";
  tab = spawn(process.execPath, [cli, "crew", "attach", "t1"], {
    cwd: dir,
    env: { PATH: process.env.PATH, HOME: dir, SQUADRANT_CONFIG: join(dir, "config.json"), SQUADRANT_DAEMON_SKIP: "1", SQUADRANTD_SOCK: sock },
    stdio: ["pipe", "pipe", "pipe"],
  });
  tab.stdout!.on("data", (d) => { screen += stripAnsi(String(d)); });
  tab.stderr!.on("data", (d) => { screen += stripAnsi(String(d)); });
  const shows = (text: string) => vi.waitFor(() => expect(screen).toContain(text), 15_000);
  const type = (text: string) => tab!.stdin!.write(text + "\n");

  await shows("(attached)");
  type("taken by the first");
  await vi.waitFor(() => expect(first).toEqual(["taken by the first"]));
  await daemon!.stop("SIGTERM");
  await shows("connection lost");
  type("typed in the gap");
  await shows("your line is kept");

  const second = start(false);
  await shows("(reattached)");
  type("never confirmed");
  await vi.waitFor(() => expect(second).toEqual(["typed in the gap", "never confirmed"]));
  await daemon!.stop("SIGTERM");

  const third = start(true);
  await vi.waitFor(() => expect(third).toEqual(["typed in the gap", "never confirmed"]), 15_000);
  expect(screen).not.toContain("not sent");
}, 60_000);
