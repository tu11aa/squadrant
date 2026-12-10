# Claude plugin control, stage 3: thread pane (#1196) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** When the captain is Claude and its module answers, `squadrant thread open` opens the thread as a fork inside the captain's own Claude Code session, drawn in a pane, instead of a new tab. Tab threads stay the fallback.

**Architecture:** The daemon owns the thread record (`mode: "fork"`, `surface: "pane"`, `agentId`, captain session id) and the exactly-once park. Three new registry verbs (`thread.open`, `thread.park`, `thread.close`) go to the captain's module; the module reports `thread.park` / `thread.lost` as events whose reply carries the daemon's verdict. The module draws the pane and band, answers a fork's permission asks in that pane, and observes the fork's actions. The CLI asks the daemon first (new RPCs) and falls to the tab path only on a positive "not opened" (rule P3 of stage 2: a timeout is "unknown", never a second open).

**Tech Stack:** TypeScript, vitest, Claude Code module API (`plugin/hooks`, 2.1.340), unix-socket HTTP registry from stages 1-2.

**Spec:** `docs/specs/2026-12-08-claude-plugin-control-design.md` §6, §4 row 9, Security, open items 4-6. Spike reference only (do not merge): local branch `crew/thread-pane`, `spike/thread-pane/hooks/register.tsx`; report `~/squadrant/workspace/squadrant/artifacts/research/2026-12-07-thread-pane-spike.md`. Plugin API types: `/private/tmp/claude-501/bundled-skills/2.1.340/7bba3360161e69899fca05782f1f2015/plugin-authoring/types/claude-code.d.ts` (grep it; if gone, load the plugin-authoring skill to regenerate and use the path it names).

## Global Constraints

- Branch `feat/claude-plugin-control-3-thread-pane`; draft PR base `integration/claude-plugin-control`; body has `Fixes #1196` and `Part of #1243`. Never touch CHANGELOG.md, versions, `~/.config/squadrant/*`, `~/.claude/settings.json`, side-session tab behaviour.
- No private project or company names anywhere. No AI co-author or generated-by trailers. No bare `git stash`.
- The tab path stays byte-for-byte when the pane path is not used (non-Claude captain, `pluginControl: off`, module not answering / not declaring `thread.open`, `thread resume`).
- Decisions 3 and 4 (spec): FULL captain functionality in a pane thread, no read-only guard; permission asks shown in the thread's own pane with **[Allow once] [Allow for the rest of this thread] [Deny] [Deny with a note]**; the thread grant is never saved to settings and ends on park/close.
- A broken module hook must never let a tool call through and never hang: `tool.check`/`tool.call` hooks for fork calls get a `.catch` that denies. Every other hook is guarded and never throws into the session.
- Module code cannot import `@squadrant/*`; it mirrors wire types in `plugin/hooks`. Sibling imports use the file extension. Pure logic lives in plain `.ts` files without a `claude-code` value import so vitest loads it.
- A forged or second `thread.park` delivers nothing. Park event accepted only from the captain module's *newest* handle for that thread's project, only for a record that is `surface: "pane"`, `state: "open"` and whose `agentId` equals the event's.
- Typed-path rule P3: the CLI falls back to the tab only on a positive "not opened". A lost reply after the request was sent is "unknown": print "unconfirmed, check `squadrant thread list`" and never open a tab.
- Live proof only on an isolated dev daemon (`squadrant dev up --from <worktree> --root /private/tmp/sqdev-<slug> --project pcx`), never the production daemon. Terminate every process started. Tests one-shot: `npx vitest run <files>`. Verify: `env -u SQUADRANT_CONFIG -u SQUADRANT_WORKSPACE_DIR squadrant verify > file 2>&1`.
- Regenerate `docs/generated/control-events.md` (`node scripts/control-event-table.mjs`) if lines shift.
- Docs, diagram, spec status and reference.md updated in the same PR.

## Rulings (provisional, recorded in the report)

- P-A: `/discuss <topic>` (spec §6 mentions it) is **not** built: the entry stays `squadrant thread open`. Reason: acceptance names thread open/turns/band/permissions/park/re-attach/fallback only; `/discuss` needs `$.process.run` under the permission chain. Listed as a follow-up.
- P-B: the pane thread's first-turn prompt drops the tab rule "do not spawn crews / message crews / merge" (decision 3: full captain functionality). It says: act only when the operator asks, and the park lists every action taken.
- P-C: `thread resume` of a pane record always forks fresh into a **tab** (a pane record's `sessionId` is the captain's own session, never `--resume`d).
- P-D: park of a pane thread always runs in the daemon under a per-thread lock (CLI `thread park --decision-file` and the module event both reach it); the daemon closes the pane after the record is parked.
- P-E: daemon waits up to 120 s for `thread.open`'s result; later it is "unknown" for the CLI, but a late `done` still writes the record.

## Review Focus

1. Forged / second park: a park event from a non-newest handle, another project's captain, a non-pane or already-parked record, or a wrong `agentId` delivers nothing (Task 2, 3).
2. `thread open` reply lost after pickup: no tab opened, no duplicate fork (Task 3, 4).
3. Fork permission hook broken, slow or the pane closed with an ask pending: ask is denied, never allowed, never hangs (Task 6).
4. Fork `Stop` / `UserPromptSubmit` / idle notification (payload has `agent_id`) must not mark the captain idle/busy or ack its mailbox (Task 5).
5. Captain restart with the fork gone: record becomes `parked`, one captain message, `thread resume` still works (Task 2, 6).
6. Pane not placed (narrow terminal / no room): thread exists, band shows a button to reopen it (Task 6).

---

### Task 1: Wire types, registry verbs, event replies, hello threads

**Files:** Modify `packages/core/src/plugin-control/{types,registry,http}.ts`, `plugin/hooks/identity.ts`; tests under `packages/core/src/plugin-control/__tests__/` and `test/plugin-hooks/`.

**Interfaces:**
- Produces (core `types.ts`): `PluginVerb` adds `"thread.open" | "thread.park" | "thread.close"`. Requests: `{verb:"thread.open", args:{threadId:string, topic:string, prompt:string}}` (prompt ≤ `MAX_SUBMIT_TEXT`), `{verb:"thread.park", args:{threadId:string}}`, `{verb:"thread.close", args:{threadId:string}}`. Events add `{kind:"thread.park", threadId, agentId, decision:string}` (decision = raw JSON text, ≤ 64 KB) and `{kind:"thread.lost", threadId, agentId, reason:string}`. `PluginHello` unchanged; captain verbs in `identity.ts` become `["compact","submit","thread.open","thread.park","thread.close"]`.
- `PluginRegistryDeps` gains `threads?: { openPane(project:string): Array<{threadId:string; agentId:string; topic:string}>; onEvent(ev:{kind:"thread.park"|"thread.lost"; project:string; threadId:string; agentId:string; decision?:string; reason?:string; isNewest:boolean}): Promise<{ok:boolean; reason?:string}> }`.
- `registry.hello()` returns `{session, threads?: [...]}` (captain role only, from `deps.threads.openPane(project)`); `registry.event()` becomes async and returns `{ok:boolean; reason?:string}` (existing kinds return `{ok:true}`); `POST /v1/event` replies with that object (200 even when `ok:false`).
- `createPluginControl` accepts and passes `threads`.

- [ ] Tests first (registry): verb args validation (missing/oversized fields → `BadRequest`); a stage-1/2 module (verbs without `thread.*`) is never offered a thread verb (`answering` undefined); `thread.park`/`thread.lost` events from a captain handle call `threads.onEvent` with `isNewest` true only for the newest hello of that project; from a crew/side/thread handle → `BadRequest`; mode `off` → `{ok:false, reason:"off"}`; hello of a captain returns the `threads` list, other roles none.
- [ ] Implement; keep existing `event()` kinds and tests green (adapt the `await`). Update http tests for the reply body.
- [ ] Mirror types and the captain verb list in `plugin/hooks/identity.ts`; update its test.
- [ ] Run `npx vitest run packages/core/src/plugin-control test/plugin-hooks`; commit.

### Task 2: Thread record and daemon-side pane-thread logic (core)

**Files:** Modify `packages/core/src/threads.ts`; Create `packages/core/src/plugin-control/pane-threads.ts`; tests `packages/core/src/__tests__/threads.test.ts`, `packages/core/src/plugin-control/__tests__/pane-threads.test.ts`.

**Interfaces:**
- `ThreadRecord` gains `surface?: "tab" | "pane"`, `agentId?: string`, `captainSessionId?: string`. `buildThreadPrompt(rec, {seeded, pane?: boolean})`: pane variant per ruling P-B and tells the thread to park with the pane's `/park` (or the `squadrant thread park` command). `planResume` returns `"fresh"` for `surface === "pane"` (P-C); `resumeThread` clears `surface`/`agentId`/`captainSessionId`; `parkThread`/`closeThread` keep tab behaviour.
- Produces in `pane-threads.ts`:
  - `openPaneThread(input:{project,topic,crews:string[],captainSessionId:string|null}, deps:{route:PluginRoute; stateRoot:string; maxThreads:number; now():Date; newId?():string; log(l:string):void; resultWaitMs?:number}): Promise<{opened:true; thread:ThreadRecord} | {opened:false; why:string} | {opened:"unknown"}>`. Order: `assertThreadCap` (throws like the tab path), id via `threadIdFor`, `route.offer({role:"captain",project},{verb:"thread.open",args})`; `picked:false` → `{opened:false, why}`; picked: wait for the result up to `resultWaitMs` (default 120000); `done` with `detail.agentId` string → write record (state open, mode fork, surface pane, agentId, captainSessionId, sessionId from `detail.sessionId` when a string) and return it; `failed`/`rejected` → `{opened:false, why}`; timeout → `{opened:"unknown"}` while a late `done` still writes the record (P-E).
  - `parkPaneThread(project,id,decisionRaw:string,deps:{route; stateRoot; runtime?; workspaceId?; workspaceDir; now(); log}): Promise<{parked:true; seq:number} | {parked:false; reason:string}>`: per-`project/id` in-process lock; `parseDecisionRecord` error → `{parked:false, reason}`; record must be pane+open else `{parked:false, reason:"not open"}`; runs the existing `parkThread` (handoff line, record, ONE captain.message) then offers `thread.close` to the module (failure is logged, never throws).
  - `closePaneThread(project,id,deps)`: marks closed (existing `closeThread`) and offers `thread.close`.
  - `markPaneThreadLost(project,id,agentId,reason,deps)`: only for a pane+open record with that agentId: state → `parked` (no decision), one captain message `💬 Thread <id> (<topic>) lost its pane: <reason>. Resume it with: squadrant thread resume <project> <id>`; otherwise no-op.
  - `threadEventHandler(deps): (ev)=>Promise<{ok,reason?}>` implementing the registry's `threads.onEvent` with the Security checks (newest handle, record pane+open, agentId equal) and `openPaneRecords(stateRoot, project)` for `threads.openPane`.

- [ ] Tests first: open happy path writes the record; `why` passthrough for off / not-answering / not-picked; failed result → not opened and no record; cap reached throws; timeout → unknown and late done writes record; park once → one handoff line + one captain message, the second park and the forged variants (wrong agentId, not newest, other project, tab record, parked record) deliver nothing; concurrent double park → one delivery; lost → parked + message, resume plan is fresh.
- [ ] Implement; run `npx vitest run packages/core/src/__tests__/threads.test.ts packages/core/src/plugin-control`; commit.

### Task 3: Daemon wiring and RPCs

**Files:** Modify `packages/core/src/daemon/{start,server,context}.ts`, `packages/core/src/protocol.ts` (request kinds); Create a `createPluginThread` handler beside `createPluginSubmit`; tests next to the existing plugin-submit RPC tests.

**Interfaces:** RPC kinds `{kind:"plugin-thread-open", project, topic, crews, captainSessionId}` → `openPaneThread` result (project captain notices not needed); `{kind:"plugin-thread-park", project, id, decision}` → `parkPaneThread`; `{kind:"plugin-thread-close", project, id}` → `closePaneThread`. `ctx.pluginThread` set in `start.ts` with `maxThreads` from config, `stateRoot`, workspace dir; `createPluginControl` gets `threads` (Task 1) built from `threadEventHandler`. The captain workspace for closing a tab record is not needed (pane only). Log lines `plugin-control: thread <id> opened|parked|lost|park refused (<reason>)`.

- [ ] Tests first: each RPC kind routes to the handler; an unknown-reply error is not turned into success; `pluginControl: off` → open returns `{opened:false, why:"off"}`.
- [ ] Implement; vitest the touched files; commit.

### Task 4: CLI thread commands

**Files:** Modify `packages/cli/src/commands/thread.ts`, `packages/cli/src/lib/` (a `plugin-thread.ts` beside `plugin-submit.ts`), `packages/cli/src/squadrantd.ts` only if the call helper needs it; tests next to the thread tests.

- `runThreadOpen`: when `threadDeps` says agent is claude and a captain session id is known, call RPC `plugin-thread-open`; `opened:true` → return it (print line says "in a pane": update `formatOpened`); `opened:false` → existing tab path unchanged; `"unknown"` or a lost reply → throw `Thread open unconfirmed — check 'squadrant thread list <project>'; nothing was opened as a tab.`; daemon unreachable / old daemon "unknown request" → tab path (positive not-sent). Any other agent: no RPC at all.
- `runThreadPark` with a decision on a `surface: "pane"` record → RPC `plugin-thread-park` (unreachable daemon → direct `parkThread`; unknown reply → throw "unconfirmed"); without a decision on a pane record → offer `thread.park` (new RPC variant `{kind:"plugin-thread-park-request"}` returning picked or not; not picked → throw "the module is not answering; park from the pane with /park"). `runThread close` on a pane record → `plugin-thread-close`.
- [ ] Tests first for each branch including the P3 unknown cases; `thread list`/`show` print `surface` and agentId; commit.

### Task 5: Native hooks attribution (open item 5)

**Files:** Modify `packages/core/src/receipts.ts` (`recordCaptainHook`), `packages/cli/src/lib/captain-receipts.ts`, tests in the receipts/hooks test files.

- A payload with `agent_id` (a fork's or subagent's own `Stop`, `StopFailure`, `UserPromptSubmit`, idle `Notification`, `PermissionRequest`) must not clear or set the captain's busy mark, ack its mailbox, or open its open-prompt mark. `PreToolUse` with `agent_id` keeps today's behaviour (refreshes busy, never the prompt mark). `reportSessionActivity` already drops `agent_id`.
- Pin by test: `decideSubagentCrewSignal` allows `squadrant thread park …`, `squadrant crew spawn …` and `mcp__squadrant__*` non-signal calls from an `agent_id` payload; it still denies `crew_signal`. The #1068 guard only fires on crew signals, so a thread's captain commands pass.
- [ ] Tests first; implement; live capture of a real fork's hook payloads is part of Task 9's proof (record in the report whether Stop carries `agent_id`; if it does not, say so as a blocker for the captain rather than guessing).

### Task 6: Module pure logic

**Files:** Create `plugin/hooks/threads.ts` (no `claude-code` value import), tests `test/plugin-hooks/threads.test.ts`.

**Interfaces (all pure or dependency-injected):**
- `ThreadView = {id, topic, agentId, paneId, status:"starting"|"thinking"|"idle"|"parking"|"closing"|"lost", log:Turn[], activity?:string, asks:Ask[], grants:string[], actions:string[]}`; reducer-style helpers `addThread, say, setStatus, takeAction, addAsk, resolveAsk, addGrant`.
- `grantKey(tool:string, input:unknown): string`: Bash simple command (no `; & | > < \` $(`) → `Bash:<argv0>[ <argv1>]`; compound Bash → `Bash=<exact command>`; file tools → `<Tool>=<file_path>`; anything else → `<tool>`.
- `describeAction(tool:string, input:unknown): string | undefined`: the action log the park merges: `squadrant crew spawn|send|…` Bash, `mcp__squadrant__*`, `Write`/`Edit`/`MultiEdit`/`NotebookEdit` file paths, `SendMessage`; reads return undefined. Output is `{crew, action}` pairs (`crew` = crew name when parseable, else `"thread"`).
- `parseForkRecord(answer:string)` (tolerant of prose around one JSON object, as the spike) and `mergeDecision(rec, observed)` → a JSON string valid for `parseDecisionRecord` (question/decision required; fallback decision `"not decided: <topic>"`); actions de-duplicated.
- `makeAskDecider(deps:{judge?(e):Promise<{decision}>; present(ask):Promise<"once"|"thread"|"deny"|{deny:string}>})`: given Claude's verdict `ask`: a stored grant → allow; else `judge` if given (allow/deny pass through); else `present`; `"thread"` stores the grant. Any thrown error → deny. `cancelAsks(threadId)` resolves pending asks as deny.
- Verb handlers (dependency-injected like `makeSubmitHandler`): `makeThreadOpenHandler({spawn, openPane, add})` returns `{status:"done", detail:{agentId, sessionId, placed}}`, `failed` when the spawn was refused (no fork exists); the pane failing to place after the spawn is still `done` with `placed:false`. `makeThreadParkHandler({startPark})` and `makeThreadCloseHandler({close})`.

- [ ] Tests first for every helper above; especially: broken `present` → deny; `cancelAsks` → deny; grant matches only the same key and thread; compound command never matches a prefix grant; decision merge produces a record `parseDecisionRecord` accepts.
- [ ] Implement; `npx vitest run test/plugin-hooks`; commit.

### Task 7: Module hooks and pane UI

**Files:** Modify `plugin/hooks/register.ts`; Create `plugin/hooks/thread-pane.tsx` (rendering only), types file if `$.state` atoms are used (`plugin/types/index.d.ts` and `plugin.json` `"types"`); check `plugin/hooks/hooks.json`.

- Hooks, all guarded, all keyed on `e.agentId` being an open pane thread's agent (others: `next(e)` untouched):
  - `tool.check`: `next(e)` first; non-ask passes through unchanged (managed/ceiling denies win); ask → `makeAskDecider` (judge = `$.tool.judge` when the session mode is auto; present draws the card in the thread's pane with the four buttons; "Deny with a note" takes the pane input text). `.catch` → deny for fork calls.
  - `tool.call` observer: record `describeAction`, show activity in the pane; `.catch` for fork calls → deny (spec: fail closed).
  - `agent.report` for a thread's agent → `{consumed}`; `turn.complete` with a thread's `agentId` → draw the answer, status idle, or if status is parking → build the decision (Task 6) and post `thread.park` (reply `ok:true` or `reason:"not open"` → close the pane; any other failure → leave the pane open with a note).
  - `session.state` while a fork call is open and `waitingFor` says permission prompt (a skipped `tool.check`) → say so in the pane and band.
  - `ui.render` Pane for the thread's pane id (log newest turns sized from `e.props.scroll.bodyRows`, `Markdown` for fork turns, pending ask card, `Input` pinned bottom, [Park decision] [Close]; `/park` typed in the input parks) and `AbovePrompt` band (open threads with a reopen button; "thread <topic> waits for your OK" for pending asks).
  - Verb handlers `thread.open` (spawn `$.agent.spawn({subagentType:"fork", prompt})`, then `$.ui.open({id, title, focus:true})`), `thread.park` (ask the fork for its record via `$.session.send({to:{agentId}})`), `thread.close` (`cancelAsks`, `$.ui.close`, drop the thread).
  - Hello reply `threads`: re-attach each by `agentId` (add to state, `$.ui.open`); a thread whose fork cannot be reached (`$.session.send` not delivered, or not in `$.agent.list()`) → POST `thread.lost`.
- [ ] `claude plugin validate plugin` and `tsc` (types file header names the tsconfig) clean; a `claude plugin test` suite for the ask hook and fail-closed `.catch` if the harness supports it, else document that and rely on Task 6 + live proof; commit.

### Task 8: Docs

- [ ] Spec §6 status (implemented, deviations: P-A..P-E), open items 4/5/6 outcome, §4 row 9; `docs/reference.md` (verbs, events, hello `threads`, RPC kinds, CLI behaviour); `CLAUDE.md` plugin-control section; `docs/diagrams/2026-12-08-claude-plugin-control.html` (thread pane step); regenerate `docs/generated/control-events.md`. Commit.

### Task 9 (controller): final review, verify, live proof, PR, report, signal review

Not an SDD implementer task. Live proof checklist (isolated dev daemon, module is the only path): pane opens from `thread open`; a few turns; main chat untouched; ask shows in the pane and Allow once / Deny work; Allow for the rest of this thread applies only to that thread (second thread still asks); `/park` delivers exactly one decision and closes the pane; second park delivers nothing; captain restart re-attaches; `pluginControl: off` opens a tab. Quote evidence in the report.
