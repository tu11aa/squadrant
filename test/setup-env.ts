// Hermetic operator dirs: no test may touch the operator's real
// ~/.local/state/squadrant, ~/.config/squadrant or ~/squadrant (#983 6b, #1295).
// HOME is a temp dir, so a path built from the home dir stays there even after a
// test unsets one of the overrides below; guard-real-home refuses the rest.
// Tests that need a specific dir still override these env vars themselves.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach } from "vitest";
import { violations } from "./guard-real-home.js";

// Inherited overrides would beat the temp HOME.
for (const env of ["SQUADRANT_CONFIG", "XDG_STATE_HOME", "XDG_CONFIG_HOME"]) delete process.env[env];

const dirs = {
  HOME: "squadrant-test-home-",
  SQUADRANT_AUDIT_DIR: "squadrant-test-audit-",
  SQUADRANT_WORKSPACE_DIR: "squadrant-test-workspace-",
  SQUADRANT_ARCHIVE_DIR: "squadrant-test-archive-",
  // #983 6a: the daemon state root (~/.local/state/squadrant): mailboxes, task
  // store, results and sessions.json must never land in the live state.
  SQUADRANT_STATE_DIR: "squadrant-test-state-",
  // #982: the operator profile KB and the Claude native-memory root the bridge reads.
  SQUADRANT_USER_KB_DIR: "squadrant-test-user-kb-",
  SQUADRANT_NATIVE_MEMORY_ROOT: "squadrant-test-native-memory-",
  // #979 K8: the compiled rules index cache (~/.cache/squadrant/index).
  SQUADRANT_INDEX_CACHE_DIR: "squadrant-test-index-cache-",
  // #979 phase 2: the default KB parent dir (~/squadrant/kb) and the per-machine verdicts dir.
  SQUADRANT_KB_ROOT: "squadrant-test-kb-root-",
  SQUADRANT_VERDICTS_DIR: "squadrant-test-verdicts-",
};
const made: string[] = [];
for (const [env, prefix] of Object.entries(dirs)) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  process.env[env] = dir;
  made.push(dir);
}
process.on("exit", () => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* best effort */ } } });
function assertNoRealWrites(): void {
  if (violations.length) throw new Error(`tests wrote into real operator folders:\n${violations.splice(0).join("\n")}`);
}
afterEach(assertNoRealWrites);
afterAll(assertNoRealWrites);
// #979: a test may point SQUADRANT_AUDIT_DIR at its own tmp dir, but must not leave it unset or outside the tmp dir
// when its file ends: unset, every audit write lands in the real log (how 181 `kb: "t"` lines got there).
afterAll(() => {
  const d = process.env.SQUADRANT_AUDIT_DIR;
  if (!d || path.relative(os.tmpdir(), path.resolve(d)).startsWith("..")) throw new Error(`SQUADRANT_AUDIT_DIR left at '${d ?? ""}': tests must keep the audit log hermetic`);
});
