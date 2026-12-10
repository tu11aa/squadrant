# Claude plugin control, stage 1: control socket + compact — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `crew compact` and `captain compact` run through squadrant's in-session Claude module when it is loaded and answering, with the typed `/compact` path as the fallback, and every compact that did not run is reported to the captain.

**Architecture:** The daemon gets a second listener: HTTP over a private unix socket (`<stateRoot>/plugin-control/control.sock`). A pure in-memory registry behind it holds module sessions (hello), long-polls (next), pickups (ack) and results. crew-compact / captain-compact ask an injected `PluginRoute` before typing. The module (`plugin/hooks/`) long-polls with `$.http.fetch({ socketPath })` and runs `$.session.compact`.

**Tech Stack:** TypeScript, node `http` on a unix socket, vitest; Claude Code hooks module API (2.1.337+, tested 2.1.340).

**Spec:** `docs/specs/2026-12-08-claude-plugin-control-design.md` (§1 loading, §2 channel, §3 fallback v1, §4 rows 1-2, §5 lifecycle). Issue #1245, epic #1243.

## Global Constraints

- Socket `<stateRoot>/plugin-control/control.sock`: dir mode `0700`, socket `0600`, stale socket removed at listen. Path from `stateRoot()` (dev daemon gets its own).
- Wire under `/v1`: `POST /v1/hello`, `GET /v1/next?session=<handle>` (held ≤ 25 000 ms, 204 when empty), `POST /v1/ack`, `POST /v1/result`. JSON bodies. Unknown handle ⇒ HTTP 404 `{ error: "unknown session" }`.
- Protocol number `1`. Verbs this stage: `compact` only, args `{ instructions?: string }`, instructions ≤ 20 000 chars (else the offer is refused and the typed path is not used either: request() throws as for any bad input).
- Fallback v1: answering = hello declared the verb, protocol 1, and a poll in flight or ended ≤ 30 000 ms ago. Pickup window 5 000 ms, then withdraw → typed path. After pickup: never typed.
- `defaults.pluginControl: "off" | "on"`, unset/invalid ⇒ `"on"`; read per offer (no daemon bounce). Not added to `getDefaultConfig()` (no drift banner).
- The module acts only on requests it pulled from the control socket; never on `session.receive`.
- Never auto-compact. No CHANGELOG/version edits. No private project/company names. No install into `~/.claude`.

## Review Focus

1. Daemon restarted while a session's module is polling → module gets 404 / connection refused → it must re-hello and keep working (Task 6 test `re-hellos after 404`).
2. Two sessions claim the same crew task id (resumed crew, old process still alive) → newest hello wins; offers go to the newest handle only (Task 2 test `newest hello for a target wins`).
3. A late ack after the 5 s withdraw → `{ withdrawn: true }` and the module drops it; the typed path ran once (Task 2 test `late ack is withdrawn`).
4. Result for a request offered to another handle, or a second result for the same id → refused (400) and ignored (Task 2 test `result only from the offered handle, once`).
5. Compact keep over 1 500 chars with a draft in the box → the module path passes it through unchanged, no typed paste (Task 4 test `long keep goes to the module verbatim`; live check Task 8).

---

### Task 1: Shared config, socket path, crew plugin subset mirrors hooks/

**Files:**
- Modify: `packages/shared/src/config.ts` (defaults type + resolver), `packages/shared/src/lib/state-paths.ts`, `packages/shared/src/lib/runtime-sync.ts` (`mirrorPluginSubset`), `packages/shared/src/index.ts` if exports are listed there
- Test: `packages/shared/src/__tests__/plugin-control-config.test.ts` (new), existing `runtime-sync.test.ts`

**Interfaces — Produces:**
- `type PluginControlMode = "off" | "on"`; `defaults.pluginControl?: PluginControlMode` (doc comment: #1245, read per offer).
- `resolvePluginControlMode(defaults: { pluginControl?: string } | undefined): PluginControlMode`
- `pluginControlSocketPath(): string` = `join(stateRoot(), "plugin-control", "control.sock")`

- [ ] Step 1: failing tests: `resolvePluginControlMode(undefined) === "on"`, `({pluginControl:"off"}) === "off"`, `({pluginControl:"bogus"}) === "on"`; with `SQUADRANT_STATE_DIR=/x`, `pluginControlSocketPath() === "/x/plugin-control/control.sock"`; runtime-sync: a source plugin with `hooks/hooks.json` + `hooks/register.ts` is mirrored into the `subset` target, and a stale `hooks/old.ts` in dest is pruned.
- [ ] Step 2: run `pnpm vitest run packages/shared` → those fail.
- [ ] Step 3: implement; in `mirrorPluginSubset` mirror `hooks/` with `mirrorDir` when the source has it (remove dest `hooks/` when it does not).
- [ ] Step 4: tests pass. Step 5: commit `feat(#1245): pluginControl switch, control socket path, crew plugin mirrors hooks/`.

### Task 2: Plugin-control registry (pure)

**Files:**
- Create: `packages/core/src/plugin-control/registry.ts`, `packages/core/src/plugin-control/types.ts`
- Test: `packages/core/src/plugin-control/__tests__/registry.test.ts`

**Interfaces — Produces** (in `types.ts`, exported from `packages/core/src/index.ts`):
```ts
export const PLUGIN_PROTOCOL = 1;
export const ANSWERING_WINDOW_MS = 30_000, PICKUP_MS = 5_000, POLL_HOLD_MS = 25_000, RESULT_TIMEOUT_MS = 10 * 60_000;
export type PluginRole = "crew" | "captain" | "side" | "thread" | "command";
export interface PluginHello { protocol: number; role: PluginRole; project?: string; taskId?: string; threadId?: string; side?: string; sessionId?: string; claudeVersion?: string; verbs: string[] }
export type PluginTarget = { role: "crew"; taskId: string } | { role: "captain"; project: string };
export interface PluginRequest { id: string; verb: "compact"; args: { instructions?: string } }
export interface PluginResult { status: "done" | "rejected" | "failed"; reason?: string; detail?: Record<string, unknown> }
export type PluginOffer = { picked: false; why: "off" | "not-answering" | "not-picked" } | { picked: true; result: Promise<PluginResult> };
export interface PluginRoute { offer(target: PluginTarget, req: Omit<PluginRequest, "id">): Promise<PluginOffer> }
```
`createPluginRegistry(deps: { now?: () => number; setTimer?: (fn, ms) => unknown; clearTimer?: (t) => void; newId?: () => string; log?: (l: string) => void; mode?: () => PluginControlMode })` returns `PluginRoute & { hello(h: PluginHello): { session: string }; next(session: string, holdMs?: number): Promise<PluginRequest | null>; ack(session, id): { ok: true } | { withdrawn: true }; result(session, id, r: PluginResult): void; answering(target, verb): string | undefined; close(): void }`. `next`/`ack`/`result` throw `UnknownSession` (exported class) for an unknown handle and `BadRequest` for an id not offered to that handle or already resulted.

- [ ] Step 1: failing tests (fake clock + timers):
  - `hello returns a handle; next resolves with an offered request; ack ⇒ {ok:true}; result resolves offer.result`
  - `offer when mode() is "off" ⇒ {picked:false, why:"off"}`, `no hello / verb not declared / protocol 2 / last poll ended 30 001 ms ago ⇒ why:"not-answering"`
  - `a poll in flight counts as answering even after 30 s`
  - `not acked within 5 000 ms ⇒ {picked:false, why:"not-picked"}` and `late ack is withdrawn` (`ack` after that ⇒ `{withdrawn:true}`)
  - `newest hello for a target wins` (two crew hellos with the same taskId; offer reaches only the second handle)
  - `result only from the offered handle, once` (other handle ⇒ BadRequest; second result ⇒ BadRequest)
  - `no result within RESULT_TIMEOUT_MS ⇒ result resolves {status:"failed", reason:"no result from the module within 10 min"}`
  - `next with no request resolves null after holdMs`; `unknown handle ⇒ UnknownSession`
- [ ] Step 2: run, fail. Step 3: implement (one Map of sessions, one Map of requests; a request offered while no poll waits is queued and handed to the next poll). Step 4: pass. Step 5: commit `feat(#1245): plugin-control registry (hello/next/ack/result, fallback v1)`.

### Task 3: HTTP server on the private unix socket

**Files:**
- Create: `packages/core/src/plugin-control/http.ts`
- Test: `packages/core/src/plugin-control/__tests__/http.test.ts` (real socket in a tmp dir)

**Interfaces — Consumes:** Task 2 registry. **Produces:** `startPluginControlServer(o: { socketPath: string; registry: ReturnType<typeof createPluginRegistry>; log: (l: string) => void }): Promise<{ close(): Promise<void> }>`.

- [ ] Step 1: failing tests: dir created `0700` and socket `0600` (stat modes); a stale file at the path is replaced; `POST /v1/hello` ⇒ 200 `{session}`; `GET /v1/next` with an offered request ⇒ 200 request JSON; empty ⇒ 204 (registry holdMs injected short); `POST /v1/ack`, `/v1/result` ⇒ 200; unknown handle ⇒ 404; malformed JSON or bad hello (missing `protocol`/`role`/`verbs`) ⇒ 400; unknown route ⇒ 404; body > 64 KiB ⇒ 413.
- [ ] Steps 2-4: fail, implement with `node:http` `createServer` + `listen(socketPath)`, chmod in `listening` (as `protocol.ts` does), pass. Step 5: commit `feat(#1245): plugin-control HTTP server on a private unix socket`.

### Task 4: crew compact through the module

**Files:**
- Modify: `packages/core/src/daemon/crew-compact.ts`
- Test: `packages/core/src/daemon/__tests__/crew-compact.test.ts` (extend the existing harness with a fake `PluginRoute`)

**Interfaces — Consumes:** `PluginRoute`, `PluginOffer` (Task 2). New optional dep `plugin?: PluginRoute` on `CrewCompactDeps`.

Behaviour, in `tryOne` after the existing state / pendingTool gating and the idle-poll count, before the screen read: when `deps.plugin` and `p.agent === "claude"`: `offer({role:"crew", taskId}, {verb:"compact", args:{instructions:p.keep}})`.
- `picked` ⇒ `pending.delete`, `compactBegin(project, taskId)`, set the hold (same `holds.set` as the typed path), log `crew-compact <label>: sent via plugin`; when `result` settles: `done` ⇒ `compactDone(taskId)` (idempotent with the SessionStart hook); `rejected`/`failed` ⇒ release the hold (no lapse notice) and notify `CREW COMPACT NOT RUN [<label>] — <reason>. The crew was NOT compacted; re-run 'squadrant crew compact <project> <crew>' when you want it.`
- not picked ⇒ log `crew-compact <label>: plugin <why> — typed path` and continue into today's typed path in the same tick.
- The screen spinner check is skipped on the module path (the module waits between turns itself).

- [ ] Step 1: failing tests: `module path: no cmux.send, hold set, DONE notice after result done`; `long keep goes to the module verbatim` (1 600-char keep equals `args.instructions`); `rejected ⇒ NOT RUN notice, hold released, no typed send`; `not-picked ⇒ typed /compact in the same tick`; `not-answering ⇒ typed path unchanged`; `opencode crew never offered`; `#1089 turn closed after done even without PreCompact`.
- [ ] Steps 2-4. Step 5: commit `feat(#1245): crew compact through the in-session module, typed fallback`.

### Task 5: captain compact through the module + not-run reports

**Files:**
- Modify: `packages/core/src/daemon/captain-compact.ts`
- Test: `packages/core/src/daemon/__tests__/captain-compact.test.ts`

**Interfaces — Consumes:** `PluginRoute`. New optional deps on `CaptainCompactDeps`: `plugin?: PluginRoute`, `notify?: (project: string, text: string) => void | Promise<unknown>`.

Behaviour: at the point that today calls `cmux.send` (after hold, delivery-busy wait and the last restart check): `offer({role:"captain", project}, {verb:"compact", args:{instructions:p.focus}})`. `picked` ⇒ `pending.delete`, keep the hold, log `sent via plugin`; on `done` ⇒ `compactDone(project)` then `resume(project)` (#1038 resume moves from "right after typing" to "after done" on this path only); on `rejected`/`failed` ⇒ `dropCompact` + notify `CAPTAIN COMPACT NOT RUN — <reason>. Nothing was compacted.`. Not picked ⇒ typed path in the same tick. New notices also on the typed path: queue timeout (`CAPTAIN COMPACT NOT RUN — timed out after 10min waiting for an idle captain (last: <reason>)`) and hold lapse (`CAPTAIN COMPACT UNCONFIRMED — no finish signal within 3min; delivery resumes now.`).

- [ ] Step 1: failing tests: `module path: no cmux.send, hold kept until done, resume sent after done`; `rejected ⇒ NOT RUN notice, hold dropped, no resume`; `not-picked ⇒ typed`; `queue timeout notifies`; `hold lapse notifies`; `restart hold still wins (no offer while restart owns the captain)`.
- [ ] Steps 2-4. Step 5: commit `feat(#1245): captain compact through the module; report a compact that did not run`.

### Task 6: The module (plugin/hooks)

**Files:**
- Create: `plugin/hooks/hooks.json` (`{ "modules": ["./register.ts"] }`), `plugin/hooks/register.ts` (glue), `plugin/hooks/control-loop.ts` and `plugin/hooks/identity.ts` (pure, no `claude-code` import)
- Modify: `plugin/.claude-plugin/plugin.json` (add `"version"` only if `claude plugin validate` requires it), `vitest.config.ts` include `"test/**/*.test.ts"`
- Test: `test/plugin-hooks/control-loop.test.ts`, `test/plugin-hooks/identity.test.ts`

**Interfaces — Produces:**
- `identity.ts`: `buildHello(env: (k: string) => string | undefined, extra: { sessionId?: string; claudeVersion?: string }): PluginHello | null` — crew if `SQUADRANT_CREW_TASK_ID` (project `SQUADRANT_CREW_PROJECT`); else thread if `SQUADRANT_ROLE=thread`; else captain if `SQUADRANT_ROLE=captain` (project from `SQUADRANT_PANE_KEY` `captain:<project>`); else side if `SQUADRANT_SIDE_SESSION=1`; else `null` (not a squadrant session: the module stays idle). `verbs: ["compact"]` for crew and captain, `[]` otherwise. `socketPathFrom(env): string` mirroring `stateRoot()`: `SQUADRANT_STATE_DIR` > `dirname(SQUADRANT_CONFIG)/state` when `SQUADRANT_CONFIG` is set and not `$HOME/.config/squadrant/config.json` > `$XDG_STATE_HOME/squadrant` > `$HOME/.local/state/squadrant`, then `/plugin-control/control.sock`.
- `control-loop.ts`: `runControlLoop(d: { hello: PluginHello; request(method: "GET" | "POST", path: string, body?: unknown): Promise<{ status: number; json?: any }>; handlers: Record<string, (args: any) => Promise<PluginResult>>; sleep(ms: number): Promise<void>; log(l: string): void; stopped(): boolean }): Promise<void>` — hello → loop next; 204 ⇒ loop; 200 ⇒ ack, drop on `withdrawn`, run handler, post result; unknown verb ⇒ result `failed` "verb not supported"; 404 ⇒ re-hello; thrown/other status ⇒ backoff 1 s doubling to 30 s, reset on success.
- `register.ts`: on `session.start` (after `next(e)`): `buildHello`; null ⇒ return; else start `runControlLoop` with `request` = `$.http.fetch("http://squadrant" + path, { method, body, socketPath, timeoutMs: 35_000 })`; a module-level `stopped` flag set on `session.end` and at re-register. `compact` handler: track busy from `session.state` (`busy` vs `idle`/`waiting`); wait until not busy (deadline 10 min ⇒ `failed` "a turn never ended"), then `$.session.compact({ instructions })`; an error whose message contains "a turn is running" ⇒ wait for the next `turn.complete` and retry; a `skip` result or "Not enough messages" ⇒ `rejected` with that text; other errors ⇒ `failed`; success ⇒ `done` with `{ tokensBefore, tokensAfter }`.

- [ ] Step 1: failing tests: identity (crew/captain/thread/side/none precedence; isolated vs default socket path; captain project from pane key); loop (`acks then posts done`, `withdrawn request is not run`, `unknown verb ⇒ failed`, `re-hellos after 404`, `backs off on throw and recovers`, `stops when stopped()`).
- [ ] Steps 2-4 (vitest). Then `claude plugin validate plugin` exits 0 and lists hooks `session.start`, `session.state`, `turn.complete`, `session.end`; `tsc -p` with the engine-written types if they are laid. Step 5: commit `feat(#1245): squadrant Claude module: control loop + compact verb`.

### Task 6b: Dev (isolated) sessions load the branch's plugin and templates

Found while preparing the live check: under an isolated `SQUADRANT_CONFIG` (dev daemon) the CLI skips `ensureRuntimeSynced`, and every session launch hardcodes `~/.config/squadrant/{plugin,plugin-crew,templates}` (the production runtime copy). A dev crew would never load the branch's module, so the live check could not test it.

**Files:**
- Modify: `packages/shared/src/lib/state-paths.ts` (new `runtimeDir()`), `packages/cli/src/index.ts` (sync into `runtimeDir()` also when isolated; still skip under `dev` subcommand itself and VITEST rules as today), `packages/agents/src/drivers/claude.ts` (plugin dir), `packages/cli/src/commands/{launch,side,thread,command}.ts` (`TEMPLATES_DIR`)
- Test: `packages/shared/src/__tests__/plugin-control-config.test.ts` (or a new state-paths test), existing driver test for the `--plugin-dir` path

**Interfaces — Produces:** `runtimeDir(): string` = `isolatedConfigDir() ?? join(homedir(), ".config", "squadrant")`.

- [ ] Step 1: failing tests: with `SQUADRANT_CONFIG=/tmp/x/config.json`, `runtimeDir() === "/tmp/x"`; unset ⇒ `~/.config/squadrant`; the claude driver's crew command contains `--plugin-dir <runtimeDir()>/plugin-crew` and a captain/side one `<runtimeDir()>/plugin`.
- [ ] Steps 2-4. Production (non-isolated) paths are byte-identical to today. Step 5: commit `fix(#1245): dev sessions load the dev build's plugin and templates`.

### Task 7: Daemon wiring + docs

**Files:**
- Modify: `packages/core/src/daemon/start.ts` (create registry with `mode: () => resolvePluginControlMode(loadConfig().defaults)`, start the server at boot when `daemonCmux` exists, pass `plugin: registry` to both compacts and `notify` to captain compact (same mailbox+Telegram notify as restart), close server + registry in the shutdown path at `start.ts:589`)
- Docs: `docs/reference.md` (new section "Claude plugin control (#1243)": switch, socket, fallback v1, log lines, not-run notices), `CLAUDE.md` short section, spec status line → "stage 1 implemented" + note that the hello carries `protocol` + `claudeVersion` (no separate plugin version), diagram unchanged unless text drifted; regenerate `docs/generated/control-events.md` if it shifts.
- Test: `packages/core/src/daemon/__tests__/plugin-control-wiring.test.ts` (boot with a tmp stateRoot ⇒ socket exists; hello over the socket; shutdown removes nothing it should not and closes the listener).

- [ ] Steps: failing wiring test → implement → pass → `pnpm build && pnpm typecheck` (`pnpm lint`) → commit `feat(#1245): daemon serves the plugin control socket; docs`.

### Task 8: Live proof on a dev daemon (crew-run, not a subagent)

`squadrant dev up --root /private/tmp/sqdev-pc1`; all CLI calls under the dev env; production untouched.
- [ ] A. Claude crew with a draft typed (no Enter) in its box; `crew compact <p> <crew> --keep <1 600 chars>`; expect daemon log `sent via plugin`, transcript `compact_boundary`, draft unchanged (screen + module), `CREW COMPACT DONE` in the captain mailbox.
- [ ] B. Record whether `PreCompact(manual)` and `SessionStart(compact)` fired (daemon log `manual compact started` / `compact finished`) or the `done` fallback ended the hold.
- [ ] C. Module absent (`defaults.pluginControl: "off"`, then also a crew launched without `hooks/`) ⇒ log `plugin off`/`not-answering — typed path`, typed `/compact`.
- [ ] D. Failed compact: `crew compact` twice in a row with no turn between ⇒ second `rejected` "Not enough messages" ⇒ `CREW COMPACT NOT RUN` notice.
- [ ] E. Captain compact via the module on the dev captain.
- [ ] F. Module version pickup: edit `plugin/hooks` (log line), run `squadrant` (runtime sync), check whether the running session reloads it (debug log / behaviour) without restart.
- [ ] `squadrant dev down`; quote evidence in the report.
