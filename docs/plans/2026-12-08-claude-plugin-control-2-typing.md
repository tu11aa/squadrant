# Claude plugin control, stage 2 (typed actions → `submit` + state events) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** For Claude sessions whose squadrant module answers, the daemon stops typing messages into panes: captain mailbox delivery, `crew send`, the crew first turn and side/thread sends go through a `submit` verb, and the module reports input state and session state that the daemon uses to defer typing and to decide idle (#1246, part of #1243).

**Architecture:** The stage 1 channel (`packages/core/src/plugin-control/`, module in `plugin/hooks/`) gains a second verb (`submit`), two more targets (side, thread), `POST /v1/event`, and per-session reported state. A daemon helper `offerSubmit` is the one place a caller tries the module before its typed path; CLI-side callers (crew send, side/thread send, crew spawn first turn) reach it through a new daemon RPC `plugin-submit`. Every typed path stays as the fallback and is unchanged when the module does not answer.

**Tech Stack:** TypeScript, node `http` over a unix socket, vitest, Claude Code hooks module API (`$.prompt.submit`, `$.prompt.read`, `session.state`).

**Spec:** `docs/specs/2026-12-08-claude-plugin-control-design.md` (§2 request channel, §3 fallback v1, §4 rows 3-8, Security). Stage 1 plan for the existing shapes: `docs/plans/2026-12-08-claude-plugin-control-1-compact.md`.

## Global Constraints

- Fallback rule v1 unchanged: answering = hello declared the verb + protocol 1 + a poll in flight or ended ≤30 s ago; pickup window 5 s, then withdraw and use the typed path; **after pickup the typed path never runs for that request.**
- Not answering, `defaults.pluginControl: "off"`, a non-Claude agent, or a verb the module did not declare → typed path exactly as today, logged once per attempt as `<label>: plugin <why> — typed path` (`why` ∈ `off` | `not-answering` | `not-picked` | `error`).
- The module acts only on requests it pulled from the control socket; never on `session.receive`.
- **An input state reported by the module may only defer typing** (`draft` → defer, `dialog` → defer as a modal). `empty` never authorises typing: the existing guard (screen parse, cmux `input_state`, #302 probe) still runs before any keystroke.
- `ack`/`result`/`event` are accepted only with the handle from that module's `hello`; a `submit.dropped` event only for a request that handle picked, once.
- `submit` text: non-empty string, at most `MAX_SUBMIT_TEXT = 100_000` chars (daemon rejects larger before offering; module checks again).
- `submit` is framed (no `asUser`): the model reads "The squadrant plugin sent a message: …". This settles spec open item 7 (squadrant text already carries its 📨 sender frame; a plugin frame is more truthful than posing as the person).
- Module timing: a submit not entered within `SUBMIT_QUEUED_MS = 30_000` is reported `done` with `detail: { queued: true }`; if it is later dropped the module posts `{ kind: "submit.dropped", id, reason }`.
- Notices to the captain (mailbox + Telegram via the existing `captainNotify`), exact text: `MESSAGE NOT DELIVERED [<label>] — <reason>. Nothing was typed into the session; send it again if it is still needed.` (trailing period of `<reason>` stripped, as in stage 1). Sent for crew/side/thread targets on `rejected`/`failed` results and on `submit.dropped`; never for `REGISTRY_CLOSED`; never for a captain target (logged only).
- New env vars set at launch, shell-quoted: side sessions `SQUADRANT_SIDE_PROJECT`, `SQUADRANT_SIDE_NAME`; threads `SQUADRANT_THREAD_PROJECT`.
- Never type over a draft; fail closed to the typed path. No change to non-Claude drivers beyond the fallback seam. No private project/company names anywhere. Never touch CHANGELOG.md, versions or `~/.config/squadrant/*`.
- Tests one-shot (`npx vitest run <files>`), never watch mode.

## Review Focus

1. A long-busy crew (turn running for an hour) gets a `crew send` through the module: the CLI must return "sent" at pickup and no false NOT DELIVERED may follow (submit reports `queued` after 30 s; the 10-min result timeout must not fire a notice for a queued submit). → Task 1 (registry: a `done` result settles the timer) + Task 3 test `queued submit sends no notice`.
2. A captain with a real draft in the box while the daemon wants to type `/exit` (restart) or a mailbox line after a not-picked offer: the module's `draft` must defer; the module's `empty` must not skip the probe. → Task 4 tests.
3. A stage 1 module (hello `verbs: ["compact"]`) still running in a session after the upgrade: submits to it must go typed (`not-answering`), never be offered. → Task 1 test.
4. Two hellos for one side/thread (relaunch): the newest handle wins; events from the older handle never change what the daemon reports for the target. → Task 1 test.
5. Daemon unreachable or older daemon without `plugin-submit` while the CLI sends: the CLI must fall through to today's path, not fail the send. → Task 3 CLI helper test.

---

### Task 1: Wire types, side/thread targets, per-verb validation, `/v1/event`, reported state

**Files:**
- Modify: `packages/core/src/plugin-control/types.ts`, `registry.ts`, `http.ts`, `index.ts` (re-exports)
- Test: `packages/core/src/plugin-control/__tests__/registry.test.ts`, `http.test.ts`

**Interfaces (Produces):**
```ts
export const MAX_SUBMIT_TEXT = 100_000;
export type PluginVerb = "compact" | "submit";
export type PluginTarget =
  | { role: "crew"; taskId: string }
  | { role: "captain"; project: string }
  | { role: "side"; project: string; name: string }
  | { role: "thread"; project: string; threadId: string };
export type PluginRequest =
  | { id: string; verb: "compact"; args: { instructions?: string } }
  | { id: string; verb: "submit"; args: { text: string } };
export type InputState = "empty" | "draft" | "dialog";
export interface ModuleState { input?: InputState; session?: { status: "busy" | "waiting" | "idle"; waitingFor?: string } }
export type PluginOffer =
  | { picked: false; why: "off" | "not-answering" | "not-picked" }
  | { picked: true; result: Promise<PluginResult>; dropped: Promise<string> };
export interface PluginRoute {
  offer(target: PluginTarget, req: DistributiveOmit<PluginRequest, "id">): Promise<PluginOffer>;
  answering(target: PluginTarget, verb: PluginVerb): string | undefined;
  moduleState(target: PluginTarget): ModuleState | undefined;
}
// PluginHello gains: side?: string (side name). Registry gains event(session, body): void.
```
`PluginHello.side` already exists (name); `project` is reused for side/thread.

- [ ] **Step 1: Failing tests** in `registry.test.ts`:
  - `hello for side/thread requires project and name/threadId` → `hello({role:"side", project:"p", verbs:["submit"], protocol:1})` throws `BadRequest`; same for crew without `taskId`, captain without `project`, thread without `threadId` or `project`.
  - `side and thread targets match their own hello only` → a side hello `{project:"p", side:"a"}` answers `{role:"side",project:"p",name:"a"}` and not `name:"b"` nor `{role:"thread",project:"p",threadId:"a"}`.
  - `submit offered only to a module that declared it` → hello `verbs:["compact"]`: `offer(crewTarget, {verb:"submit",args:{text:"hi"}})` resolves `{picked:false, why:"not-answering"}`.
  - `submit args validated before offering` → empty text, non-string text, and `"x".repeat(MAX_SUBMIT_TEXT+1)` reject with `BadRequest`; unknown verb rejects with `BadRequest`.
  - `event records input and session state for the newest handle` → after `event(h, {kind:"input", state:"draft"})` and `event(h, {kind:"session", status:"waiting", waitingFor:"permission prompt"})`, `moduleState(target)` equals `{ input:"draft", session:{status:"waiting", waitingFor:"permission prompt"} }`.
  - `older handle's events do not change the target's state` → two hellos for one crew; event from the first handle; `moduleState` reflects only the second handle (`undefined` fields until it reports).
  - `moduleState is undefined when the module is not live` → last poll ended 31 s ago and no poll in flight ⇒ `undefined`.
  - `bad events are rejected` → unknown `kind`, `state:"typing"`, `status:"sleeping"` ⇒ `BadRequest`; unknown handle ⇒ `UnknownSession`.
  - `submit.dropped settles dropped once, only for a request this handle picked` → offer submit, next, ack, result `{status:"done", detail:{queued:true}}`, then `event(h,{kind:"submit.dropped", id, reason:"a Stop stands"})` resolves the offer's `dropped` with `"a Stop stands"`; a second one throws `BadRequest`; one from another handle throws `BadRequest`; one for a never-picked id throws `BadRequest`.
  - `a done result clears the result timer` (fake timers): after `result(done)`, advancing `RESULT_TIMEOUT_MS` does not re-settle (already pinned in stage 1 — extend to submit).
- [ ] **Step 2:** `npx vitest run packages/core/src/plugin-control/__tests__/registry.test.ts` → the new tests FAIL.
- [ ] **Step 3: Implement.** One `targetKey` for a hello and for a target (`crew:<taskId>`, `captain:<project>`, `side:<project>\0<name>`, `thread:<project>\0<threadId>`) used by `matches`, the "hello replaced" log and `moduleState`. `hello()` validates required fields per role (`command` role needs none and is never a target). `offer()` validates per verb (compact: existing `MAX_COMPACT_INSTRUCTIONS`; submit: non-empty string ≤ `MAX_SUBMIT_TEXT`; other verb: `BadRequest`). `moduleState(target)`: the newest handle for the key, `undefined` unless polling or last poll ≤ `ANSWERING_WINDOW_MS`; returns only fields that handle reported. `event(handle, body)`: kinds `input` / `session` / `submit.dropped` as above. The offer's `dropped` promise never resolves unless a valid `submit.dropped` arrives (and is not settled by `close()`). The hello log line names the target key's readable form (side `<project>/<name>`, thread `<project>/<threadId>`).
- [ ] **Step 4: `/v1/event` in `http.ts`** — `POST /v1/event?session=` → `registry.event`; 200 `{ok:true}`, 404 unknown session, 400 bad body, 413 oversized (same helpers as `/v1/result`). Test in `http.test.ts`: `event round trip over the socket` (200 then `moduleState` shows it) and `event with unknown session is 404`.
- [ ] **Step 5:** run both test files → PASS. Also `npx tsc -p packages/core --noEmit` → no errors (fix callers that narrowed `PluginTarget`/`PluginRequest`, e.g. `crew-compact.ts`, `captain-compact.ts`, wiring test mocks of `PluginRoute`).
- [ ] **Step 6: Commit** `feat(#1246): submit verb, side/thread targets and /v1/event in the plugin control registry`.

### Task 2: Module: concurrent polling, submit handler, state reporter, side/thread identity

**Files:**
- Modify: `plugin/hooks/identity.ts`, `plugin/hooks/control-loop.ts`, `plugin/hooks/register.ts`
- Create: `plugin/hooks/state-reporter.ts`
- Modify: `packages/core/src/side-session.ts` (launch line ~285), `packages/core/src/threads.ts` (`spawnThreadTab` env ~366)
- Test: `test/plugin-hooks/identity.test.ts`, `control-loop.test.ts`, create `test/plugin-hooks/state-reporter.test.ts`, `submit-handler.test.ts`; existing side/thread spawn tests for the env.

**Interfaces:**
- Consumes: wire shapes from Task 1 (event bodies, `submit` args).
- Produces:
```ts
// identity.ts
buildHello(env, extra): PluginHello | null   // crew & captain verbs ["compact","submit"]; side {role:"side", project, side, verbs:["submit"]}; thread {role:"thread", project, threadId, verbs:["submit"]}; side/thread missing their env → null
// control-loop.ts
LoopDeps.onHello?(session: string): void      // called after every successful hello
export const SUBMIT_QUEUED_MS = 30_000;
export function makeSubmitHandler(d: { submit(a: { text: string }): Promise<{ drop?: string } | unknown>; sleep(ms: number): Promise<void>; postDropped(reason: string): void; queuedMs?: number }): (args: { text?: unknown }) => Promise<PluginResult>
// state-reporter.ts
export function createStateReporter(d: { post(body: object): Promise<void> }): { input(text: string): void; session(status: string, waitingFor?: string): void; rehello(): void }
```

- [ ] **Step 1: Failing tests.**
  - identity: `crew and captain declare compact and submit`; `side hello needs SQUADRANT_SIDE_PROJECT and SQUADRANT_SIDE_NAME` (both set → `{role:"side", project, side, verbs:["submit"]}`; either missing → `null`); `thread hello carries SQUADRANT_THREAD_PROJECT` (missing → `null`).
  - control-loop: `polls again while a handler runs` — a handler that never resolves until released; the fake `request` sees a second `GET /v1/next` before release; after release the result is posted once. `two handlers can run at once and each posts its own result`. `onHello is called with the handle after each hello, including a re-hello after 404`.
  - submit handler: `entered submit is done` (`submit` resolves `{text}` → `{status:"done"}`); `drop is rejected with its reason` (`{drop:"blocked by a hook"}` → `{status:"rejected", reason:"blocked by a hook"}`); `throw is failed`; `empty or non-string text is failed without calling submit`; `slow submit reports queued after 30 s` (fake sleep: result `{status:"done", detail:{queued:true}}` while `submit` is pending) and `a drop after queued posts submit.dropped once` (`postDropped("…")` called exactly once); `an entered submit after queued posts nothing more`.
  - state reporter: `posts input state only on change` (`input("")` → `{kind:"input", state:"empty"}`; `input("")` again → no post; `input("abc")` → `draft`); `session waiting maps to dialog input` (`session("waiting","permission prompt")` posts `{kind:"session", status:"waiting", waitingFor:"permission prompt"}` and `{kind:"input", state:"dialog"}`; back to idle re-posts the box state from the last `input()`); `rehello re-posts the last known states`; `a post failure is swallowed`.
- [ ] **Step 2:** `npx vitest run test/plugin-hooks` → new tests FAIL.
- [ ] **Step 3: Implement.** `runControlLoop` starts each picked handler without awaiting it (keep an in-flight set; `stopped()` still ends the loop; results still post with one retry). `makeSubmitHandler` races `submit` against `sleep(queuedMs)`; on queued it keeps awaiting and calls `postDropped(reason)` if the late outcome is a drop or a throw. `createStateReporter` derives `InputState`: `waiting` session → `dialog`; else non-empty box text → `draft`; else `empty`; it posts `{kind:"session",…}` and `{kind:"input",…}` only when the value changed since the last successful post.
- [ ] **Step 4: Wire `register.ts`.** Read the new env names (literal `$.env.get` calls). Handlers `{ compact, submit }` with `submit: a => $.prompt.submit({ text: a.text })`. Keep `session.state` tracking `busy` and also feed `reporter.session(e.status, e.waitingFor)`. Box text: a `$.clock` interval every 1000 ms calling `$.prompt.read()` → `reporter.input(text)`, retired with the loop's generation. `onHello` stores the handle and calls `reporter.rehello()`; `post` is `POST /v1/event?session=<handle>` (no handle yet → skip). `postDropped` posts `{kind:"submit.dropped", id, reason}` — so the submit handler factory takes the request id: pass it through by making handlers `(args, ctx: { id: string }) => …` in `LoopDeps`. Every hook body stays inside try/catch.
- [ ] **Step 5: Launch env.** `side-session.ts` launch line adds `SQUADRANT_SIDE_PROJECT=<q(project)> SQUADRANT_SIDE_NAME=<q(name)>` beside `SQUADRANT_SIDE_SESSION=1`; `threads.ts` `spawnThreadTab` adds `SQUADRANT_THREAD_PROJECT=<q(rec.project)>`. Use the existing `shellQuote`. Extend the existing launch-line tests to assert the new names.
- [ ] **Step 6:** `npx vitest run test/plugin-hooks <side/thread spawn test files>` → PASS. `claude plugin validate plugin` reports no errors (warning TS5097 for `.ts` imports is known, ruling R6).
- [ ] **Step 7: Commit** `feat(#1246): module polls while handlers run, submit handler, input/session state events`.

### Task 3: Daemon `offerSubmit`, the `plugin-submit` RPC, notices, CLI helper, cancel message

**Files:**
- Create: `packages/core/src/plugin-control/submit.ts`; `packages/cli/src/lib/plugin-submit.ts`
- Modify: `packages/core/src/daemon/server.ts` (new `kind`), `packages/core/src/daemon/context.ts` (ctx field), `packages/core/src/daemon/start.ts` (wiring), `packages/core/src/daemon/crew-compact.ts` (`cancel` return), `packages/cli/src/commands/crew.ts` (~528 cancel line)
- Test: create `packages/core/src/plugin-control/__tests__/submit.test.ts`, `packages/cli/src/__tests__/plugin-submit.test.ts`; extend `plugin-control-wiring.test.ts`, crew-compact tests, the CLI crew compact cancel test.

**Interfaces (Produces):**
```ts
// core/plugin-control/submit.ts
export type SubmitOutcome = { sent: true } | { sent: false; why: "off" | "not-answering" | "not-picked" | "error" };
export async function offerSubmit(
  route: PluginRoute | undefined, target: PluginTarget, text: string,
  o: { label: string; log(l: string): void; notify?(text: string): void; waitAnsweringMs?: number; sleep?(ms: number): Promise<void> },
): Promise<SubmitOutcome>
export function notDeliveredNotice(label: string, reason: string): string
// daemon RPC: { kind: "plugin-submit", target: PluginTarget, text: string, label: string, waitAnsweringMs?: number } → SubmitOutcome
// ctx.pluginSubmit?(target, text, label, waitAnsweringMs?): Promise<SubmitOutcome>
// cli/lib/plugin-submit.ts
export async function pluginSubmitViaDaemon(call: (msg: object) => Promise<unknown>, target: PluginTarget, text: string, label: string, waitAnsweringMs?: number): Promise<boolean>
```

- [ ] **Step 1: Failing tests** (`submit.test.ts`, fake route):
  - `no route → not-answering, typed path logged` (log line `<label>: plugin not-answering — typed path`).
  - `picked → sent, logs "<label>: sent via plugin"`.
  - `not-picked / off → sent:false with why, logged`.
  - `offer throws → sent:false why "error", logged with the message`.
  - `rejected/failed result → notify(notDeliveredNotice(label, reason))`; `REGISTRY_CLOSED → no notify`; `done → no notify`; `queued submit sends no notice` (done + `detail.queued`; then `dropped` resolves → notify once with the drop reason).
  - `waitAnsweringMs polls answering until true, then offers` (fake sleep; gives up after the wait → `not-answering`).
  - `notDeliveredNotice` exact text from Global Constraints, reason's trailing period stripped.
  - wiring test: RPC `plugin-submit` reaches `offerSubmit` with the daemon's registry; crew/side/thread targets notify via `captainNotify` for the target's project (crew: the task's project), captain target passes no `notify`; a malformed target/text returns an error (no offer).
  - CLI helper: `daemon returns {sent:true} → true`; `daemon throws / returns an error / returns unknown kind → false`.
  - cancel: daemon `cancel()` returns `{ cancelled: false, running: true }` when only a module-owned compact exists; CLI prints `Compact for <project>:<name> is already running in the session — it cannot be cancelled.` (dim), and the old `No compact queued for <project>:<name>.` only when nothing is queued or running.
- [ ] **Step 2:** run the new/extended test files → FAIL.
- [ ] **Step 3: Implement** `offerSubmit` (uses `route.answering(target,"submit")` for the optional wait, default step 500 ms), the RPC branch in `server.ts` (validate target shape + text before calling ctx; mirror the `crew-compact` branch style), the `start.ts` wiring (`ctx.pluginSubmit` with `notify` for non-captain targets using the existing `captainNotify`), the CLI helper (one `call` with `.catch(() => false)`), and the cancel change.
- [ ] **Step 4:** tests PASS; `npx tsc -p packages/core --noEmit` and `-p packages/cli` clean.
- [ ] **Step 5: Commit** `feat(#1246): daemon offerSubmit, plugin-submit RPC, not-delivered notice; crew compact --cancel names a running compact`.

### Task 4: Captain mailbox delivery via `submit` (row 5) and module input state before daemon typing (row 3)

**Files:**
- Modify: `packages/core/src/daemon/delivery-loop.ts` (`sendFn`, ~line 570-660), its ctx type; `packages/core/src/daemon/captain-restart.ts` (~224); `packages/core/src/daemon/crew-compact.ts` and `captain-compact.ts` typed sends; `start.ts` (pass the registry to the delivery loop and restart)
- Create: `packages/core/src/plugin-control/input-defer.ts`
- Test: `packages/core/src/daemon/__tests__/delivery-loop*.test.ts` (the existing captain-delivery loop test file), captain-restart tests, `plugin-control/__tests__/input-defer.test.ts`

**Interfaces:**
- Consumes: `offerSubmit` (Task 3), `PluginRoute.moduleState` (Task 1).
- Produces: `export function moduleInputDefer(route: PluginRoute | undefined, target: PluginTarget): DeferDelivery | undefined` — `draft` → `new DeferDelivery(null, "draft")`; `dialog` → `new DeferDelivery(null, "modal")`; `empty`/unknown/not live → `undefined`.

- [ ] **Step 1: Failing tests.**
  - input-defer: the three mappings above; `null` draft on the DeferDelivery (a native verdict is never probed).
  - delivery loop, claude captain: `channel gone → submit via module, no pane send, entry acked on pickup`; `channel off (no channel, mode off) → submit via module`; `no channel, mode on → module tried before the no-channel defer` (picked ⇒ delivered; not answering ⇒ still `DeferDelivery(null,"no-channel")` as today); `module not answering → pane send exactly as today`; `opencode captain never offered`.
  - delivery loop: `module reports draft → pane send deferred without reading the screen` (cmux.send not called, reason `draft`); `module reports empty → pane send still goes through cmux.send's guard` (cmux.send called with the same opts as today).
  - restart: `module reports draft → /exit not typed, idle polls reset`; `module reports dialog → /exit not typed`.
  - crew/captain compact typed path: `module draft defers the typed /compact` (one test each).
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3: Implement.** In `sendFn`, for a claude (or legacy, `agent` undefined) captain, after the channel attempt falls through and before the `no-channel` throw / pane send: `offerSubmit(ctx.plugin, {role:"captain", project}, text, {label: `captain ${project}`, log})`; `sent` ⇒ `ackNow = true; return` (ruling: ack on pickup — after pickup the typed path never runs, and a re-offer would submit twice). Before each daemon `cmux.send` into a Claude pane listed above, `const d = moduleInputDefer(route, target); if (d) throw d;` (restart: handled like its existing `DeferDelivery` branch).
- [ ] **Step 4:** tests PASS, plus the whole existing delivery-loop, captain-restart, crew-compact, captain-compact test files unchanged and green.
- [ ] **Step 5: Commit** `feat(#1246): captain delivery submits through the module; module draft/dialog defers daemon typing`.

### Task 5: Idle from module session state (row 4)

**Files:**
- Modify: `packages/core/src/daemon/captain-idle.ts`, `captain-compact.ts` (3 verdict calls ~138/169/223), `captain-restart.ts` (~204)
- Test: `packages/core/src/daemon/__tests__/captain-idle.test.ts`, captain-compact and captain-restart tests, crew-compact tests

**Interfaces:**
- Produces: `captainIdleVerdict(o: { activity?; screen: string | null; module?: { status: "busy" | "waiting" | "idle"; waitingFor?: string } }): IdleVerdict` — `gone`/`ended` activity still first; then, when `module` is given: `idle` ⇒ `{idle:true}`, `busy` ⇒ `{idle:false, reason:"module:busy"}`, `waiting` ⇒ `{idle:false, reason:\`module:waiting:${waitingFor ?? "?"}\`}`; the screen and native activity are not consulted. Without `module`: unchanged.

- [ ] **Step 1: Failing tests.**
  - captain-idle: the three module mappings; `module idle wins over a CC_WORKING_RE footer on screen` (screen `"… esc to interrupt …"`, module idle ⇒ idle); `gone activity still wins over module busy`.
  - captain compact: `answering module: idle from session state, screen never read` (a `readPaneScreen` spy not called while `moduleState` has `session`); `module busy keeps the compact queued`.
  - captain restart: `module waiting holds the restart`.
  - crew compact (backlog N-compact-idle-screen): `module path ignores a working-spinner footer on screen` — crew task idle, module answering, pane screen matches `CC_WORKING_RE` ⇒ offered to the module (not dropped as `turn-in-flight`).
- [ ] **Step 2:** run → FAIL (the crew-compact one may already pass: then keep it as the pin and note it in the report).
- [ ] **Step 3: Implement**: callers pass `module: route?.moduleState({role:"captain", project})?.session` and skip `readPaneScreen` when it is present (pass `screen: null`).
- [ ] **Step 4:** tests PASS with the existing captain-compact/restart suites.
- [ ] **Step 5: Commit** `feat(#1246): captain compact and restart read idle from the module's session state`.

### Task 6: `crew send` (row 6) and side/thread sends (row 8) through `plugin-submit`

**Files:**
- Modify: `packages/core/src/crew-spawn.ts` (`runCrewSend` deps + pane fallback), `packages/core/src/session-delivery.ts` (`SessionDeliveryDeps`, `deliverToSession`), `packages/core/src/side-session.ts` (~467) and `threads.ts` (`requestPark` and the other `deliverToSession` callers: pass the target), CLI wiring: `packages/cli/src/commands/crew.ts` (crew send deps), `packages/cli/src/lib/session-delivery-factory.ts`
- Test: `packages/core/src/__tests__/session-delivery.test.ts`, the `runCrewSend` test file, CLI wiring tests if present

**Interfaces:**
- Consumes: `pluginSubmitViaDaemon` (Task 3).
- Produces: `runCrewSend` deps `pluginSubmit?(target: { role: "crew"; taskId: string }, text: string, label: string): Promise<boolean>`; `SessionDeliveryDeps.pluginSubmit?(text: string): Promise<boolean>` bound per session by the caller (side: `{role:"side", project, name}`, thread: `{role:"thread", project, threadId}`); `SessionDelivery.via` gains `"plugin"` with detail `"in-session module"`.

- [ ] **Step 1: Failing tests.**
  - runCrewSend, claude task: `channel gone → plugin submit, no pane paste, returns normally`; `channel mode off → plugin submit tried first`; `plugin false → pane path exactly as today`; `no task record → plugin not tried` (no taskId); `non-claude provider → plugin not tried`; `channel held → still throws held (plugin not tried)`; the framed text is what the plugin receives.
  - deliverToSession: `unpinned + pluginSubmit true → via plugin, pane untouched`; `unpinned + false → pane as today`; `pinned + no channel → plugin tried before throwing` (true ⇒ via plugin; false ⇒ today's error); `pinned + peer outcome gone → plugin tried, false ⇒ today's error`; `no pluginSubmit dep → unchanged`.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3: Implement.** In `runCrewSend` the plugin attempt sits after the `on` channel block falls through (and when mode is `off`), before `deliver(crew, framed)`, only when `task && task.provider === "claude"`. Shadow mode unchanged. CLI wiring binds `pluginSubmit` to `pluginSubmitViaDaemon(squadrantdCall, …)` with label `<project>:<name>` (crew), `side <project>/<name>`, `thread <project>/<id>`; only for claude sessions (side/thread record `agent === "claude"`).
- [ ] **Step 4:** tests PASS with the existing crew send / session-delivery suites.
- [ ] **Step 5: Commit** `feat(#1246): crew send and side/thread sends try the in-session module before the pane`.

### Task 7: Crew first turn (row 7)

**Files:**
- Modify: `packages/core/src/crew-spawn.ts` (claude branch, the `peerResult.kind === "fallback"` pane send ~826-830; deps type ~212), `packages/cli/src/commands/crew.ts` (deps wiring ~110), `packages/cli/src/squadrantd.ts` (`ctx.resendFirstTurn` ~446) or the daemon module it delegates to
- Test: `packages/core/src/__tests__/crew-spawn*.test.ts` (claude first-turn fallback tests), the daemon resend wiring test

**Interfaces:**
- Consumes: `pluginSubmitViaDaemon` (Task 3), `offerSubmit` (Task 3).
- Produces: `CrewSpawnDeps.sendFirstTurnPlugin?(o: { taskId: string; project: string; message: string }): Promise<boolean>`; constant `FIRST_TURN_PLUGIN_WAIT_MS = 60_000` (how long the spawn waits for the new crew's module to say hello).

- [ ] **Step 1: Failing tests.**
  - spawn, claude, init prompt written: `plugin not used` (the launch-arg init prompt stays the first turn).
  - spawn, claude, init prompt NOT written, peer `fallback`: `plugin submit delivers the framed brief; pane first-turn send not called`; `plugin false → pane sendFirstTurn exactly as today`; the message the plugin gets equals the one the peer path would send (whole brief + completion protocol, no spill).
  - daemon resend (#466 self-heal): `answering crew module → submit, resendCrewFirstTurn not called, {delivered:true}`; `not answering → resendCrewFirstTurn as today`.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3: Implement.** CLI wiring: `sendFirstTurnPlugin: o => pluginSubmitViaDaemon(call, {role:"crew", taskId:o.taskId}, o.message, \`${o.project}:<name>\`, FIRST_TURN_PLUGIN_WAIT_MS)`. Daemon resend: `offerSubmit(registry, {role:"crew", taskId: rec.id}, message, {label, log, notify})` first; `sent` ⇒ `{delivered:true}`.
- [ ] **Step 4:** tests PASS with the existing spawn and resend suites.
- [ ] **Step 5: Commit** `feat(#1246): crew first-turn fallback and daemon resend submit through the module`.

### Task 8: Docs

**Files:** `docs/specs/2026-12-08-claude-plugin-control-design.md`, `docs/reference.md` (section "Claude plugin control (#1243)"), `CLAUDE.md` (section "Claude plugin control (#1243)"), `docs/diagrams/2026-12-08-claude-plugin-control.html`, `docs/generated/control-events.md` (regenerate with the repo script if any listed line moved).

- [ ] **Step 1:** Spec: status line "stage 2 (typed actions) implemented"; §2 verbs table `submit` row (framed, queued after 30 s, `submit.dropped`), `/v1/event` bodies (`input`, `session`, `submit.dropped`), side/thread hello fields and env names; §3: `submit` pickup = handed (captain mailbox acked on pickup), NOT DELIVERED notice text; §4 rows 3-8 marked implemented with the exact seams; open item 7 resolved (framed); Security: the implemented checks (handle-bound events, newest handle per target, `empty` never authorises, dropped only for a picked id).
- [ ] **Step 2:** reference.md + CLAUDE.md: what moved in stage 2, the notice text, the new env vars, `crew compact --cancel` message.
- [ ] **Step 3:** Diagram: action-list rows 3-8 show stage 2 as implemented; verbs line unchanged otherwise.
- [ ] **Step 4:** regenerate control-events if needed (`git grep -n "control-events" package.json scripts` names the command); `git diff --stat` shows only doc files.
- [ ] **Step 5: Commit** `docs(#1246): stage 2 plugin control — submit, state events, moved typed actions`.
