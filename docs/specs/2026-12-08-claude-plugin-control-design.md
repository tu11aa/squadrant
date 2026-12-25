# Claude plugin control: design (#1244, epic #1243)

Date: 2026-12-08 · Status: design; stage 1 (compact), stage 2 (typed actions) and stage 3 (thread pane) implemented · Issues: [#1243](https://github.com/tu11aa/squadrant/issues/1243) (epic), [#1244](https://github.com/tu11aa/squadrant/issues/1244) (this design), [#1245](https://github.com/tu11aa/squadrant/issues/1245) (stage 1: compact), [#1246](https://github.com/tu11aa/squadrant/issues/1246) (stage 2: other typed actions), [#1196](https://github.com/tu11aa/squadrant/issues/1196) (stage 3: thread pane)

Diagram: [`docs/diagrams/2026-12-08-claude-plugin-control.html`](../diagrams/2026-12-08-claude-plugin-control.html).

## Names

| Name | Meaning |
|---|---|
| the module | squadrant's Claude Code hooks module ("mod"): `plugin/hooks/register.ts`, shipped in the existing squadrant plugin |
| control socket | the daemon's new HTTP-over-unix-socket endpoint for the module: `<stateRoot>/plugin-control/control.sock` |
| request | one daemon → module job: `{ id, verb, args }` |
| verb | the closed list of things a request can ask: `compact`, `submit`, `thread.*` (below) |
| answering | the module polled the control socket within the last 30 s and declared the verb in its hello |
| pickup | the module's `ack` of a request. Before pickup the daemon may withdraw it; after pickup only the module acts |
| typed path | today's pane typing through cmux (`cmux.send`, `pasteToPane`, `sendKeyToPane`, the #302 backspace probe) |
| pane thread | a thread (#1196) run as a fork of the captain session, shown in a Claude Code pane beside the captain chat |
| tab thread | today's thread: its own cmux tab with its own session (`packages/core/src/threads.ts`) |
| #1087 | "pane sends outside crew send skip confirmed submit: /compact Enter lands as newline" |
| #1124 | "crew send drops a middle chunk of a long multi-line message (typed delivery)" |
| #1237 | "probe a stable screen-parsed draft like mailbox delivery" (ghost suggestion read as a draft) |
| #1089 | "crew task stays 'working' after /compact" (compact turn closed from `SessionStart(compact)`) |
| #1181 | "Captain delivery shape" (one shape for captain-bound messages) |
| #675 | "Secure local control surfaces" (attest peer-socket senders) |

## Why

For Claude sessions squadrant still drives several actions by typing into the cmux pane and guessing what the screen shows. Each guess has produced a bug: a ghost prompt suggestion read as a draft (#1237), Enter landing as a newline (#1087), a dropped chunk of a long message (#1124), and on 2026-12-07 a daemon-typed `/compact <keep>` over ~800 characters that Claude Code 2.1.337 wrapped in `<pasted_content>`, so it never ran; the daemon only logged "hold lapsed".

The thread-pane spike (`artifacts/research/2026-12-07-thread-pane-spike.md`, local branch `crew/thread-pane`) proved on Claude Code 2.1.337 that a module running inside the session can do these things without typing: `$.session.compact({ instructions })` compacts between turns and leaves a draft untouched; `$.prompt.read()` returns the box text, with the ghost suggestion arriving separately on `prompt.suggest`; `$.prompt.submit` starts a turn without touching the box; `$.agent.spawn({ subagentType: "fork" })` plus a pane runs a side discussion with one decision back.

## Goals, non-goals, anti-goals

**Goals**
- Every pane-typing action for a Claude captain / crew / side session goes through the module when it is loaded and answering.
- The typed path stays, unchanged, as the fallback: for opencode/codex/gemini, and for a Claude session whose module is absent, off or not answering.
- Threads move into a Claude Code pane in the captain session, with full captain functionality (operator decisions 2-5).
- A compact that did not run is reported to the captain, never only logged.

**Non-goals**
- Other agents. They keep their native channels or the typed path (multi-agent direction: this is Claude's tier within #1029, behind the same fallback seam).
- Replacing the Claude peer socket. Crew sends and captain delivery already go over it (`controlChannel: on`, `captainChannel: on`); the module covers what the socket cannot do (slash commands, input state, forks, panes).
- Shell launch lines (`cd … && claude …` typed into a fresh shell). They are not Claude input.

**Anti-goals** (failure even if it works)
- The module types over, or loses, a draft.
- An action runs twice (module and typed path both act on one request).
- Something other than the daemon can make a session act through the module (peer message, file another tool drops).
- A permission prompt hangs where nobody can see it.
- Auto-compaction of any kind (decision 6): the module compacts only on an explicit `crew compact` / `captain compact`.

## Operator decisions (settled)

1. For Claude sessions, replace every pane-typing action with the module; the typed path stays as fallback for other agents and when the module is not loaded / not answering (2026-12-08).
2. Threads move into a Claude Code pane; side sessions stay their own tabs; tab threads stay as fallback (non-Claude captain, no room for a pane).
3. A pane thread has full captain functionality: same tools, permissions and rules. No read-only guard (the spike's read-only gate, commit `88e58d04`, is rejected).
4. A permission prompt raised by a pane thread shows in that thread's pane and is answered there.
5. Park goes through squadrant's thread park path (daemon guarantees exactly-once); thread records live in squadrant's thread store with the fork's `agentId`, not in `$.state`. The decision lists the actions the thread took.
6. Never auto-compact.

Answered for this design (2026-12-09, via the captain): Q1 request channel = long-poll a daemon-owned unix socket in squadrant's own state dir; Q2 module ships in the existing plugin, switch `defaults.pluginControl: off | on` (no shadow mode); Q3 fallback rule as below, recorded as v1; Q4 in-pane permission prompt as below, including "Allow for the rest of this thread".

## Approaches considered

**Request channel** (Q1)

| Approach | Trade-off | Verdict |
|---|---|---|
| A. Daemon serves HTTP on its own private unix socket; the module long-polls with `$.http.fetch({ socketPath })` | Small HTTP listener in the daemon; push latency; "answering" falls out of the poll; no extra process | **Chosen** |
| B. Daemon-owned request file per session; the module polls it every 1 s (`$.clock.every` + `$.fs`) and writes result + heartbeat files | No listener; ≤1 s slower; file cleanup; liveness via heartbeat mtime | Rejected |
| C. The module starts a long-lived `squadrant plugin bridge` child (`$.process.open`) on the existing JSON-lines daemon socket | Reuses the protocol; one more node process (~50 MB) per Claude session | Rejected |
| D. Daemon sends requests as peer messages; the module consumes `session.receive` | Already wired | Rejected: peer sender identity is a claim (any same-user session can send) |

The existing daemon socket speaks JSON lines, not HTTP, and `$.http.fetch` only speaks HTTP, so A needs a second listener.

**Loading** (Q2): ship in the existing squadrant plugin dir (chosen) vs. a separate plugin installed into `~/.claude` via a marketplace (rejected: touches the operator's global Claude config, and a second install to keep in step).

**Thread permission prompt** (Q4): the module draws the ask in the thread's pane and answers `tool.check` itself (chosen) vs. leaving it to Claude Code (rejected: Claude Code draws permission dialogs only in the main prompt area, and a fork's dialog did not show at all in the spike; it hung 1.5 min).

## Design

### 1. Loading and versioning

- **Where it ships.** `plugin/hooks/hooks.json` (`{ "modules": ["./register.ts"] }`) and `plugin/hooks/register.ts` in the existing squadrant plugin (`plugin/.claude-plugin/plugin.json`, skills-only today). No separate install, nothing written to `~/.claude`.
- **How sessions get it.** Every Claude session squadrant launches already passes `--plugin-dir`: captains and command (`packages/agents/src/drivers/launch-cmd.ts`, `~/.config/squadrant/plugin`), side sessions and tab threads (`drivers/claude.ts`, `plugin`), crews (`drivers/claude.ts`, `plugin-crew`). `ensureRuntimeSynced` (`packages/shared/src/lib/runtime-sync.ts`) mirrors `plugin/` whole; the crew subset (`mirrorPluginSubset`) copies only `.claude-plugin/` and allow-listed skills, so it must also mirror `hooks/`. A dev daemon (`squadrant dev up`) uses its own isolated config dir, and its sessions load `<isolated dir>/plugin*` through `runtimeDir()` (#1245), so a branch build's module is tested without touching production.
- **Identity.** The module reads its role from the env squadrant already sets (`SQUADRANT_ROLE`, `SQUADRANT_CREW_TASK_ID` / `SQUADRANT_CREW_PROJECT`, `SQUADRANT_THREAD_ID`, the side marker) and its Claude session id from `$.session.id()`. The captain's project comes from `SQUADRANT_PANE_KEY` (`captain:<project>`); no new env var was added. A background or spare session (`CLAUDE_CODE_SESSION_KIND=bg`) says no hello: the background supervisor keeps the env of the session that started it, so these inherit another session's identity and, as the newest hello, would take over its requests.
- **Hello and versions.** On `session.start` the module sends `hello { protocol: 1, claudeVersion, sessionId, role, project, taskId?, threadId?, side?, verbs: [...] }`. The v1 hello carries the protocol number and the Claude Code version but no plugin version: the protocol number is the gate. The daemon uses only verbs that module declared, under a protocol version it knows; anything else goes the typed path. A module that cannot reach the daemon retries with backoff and stays idle; it never falls back to acting on its own.
- **Switch.** `defaults.pluginControl: "off" | "on"`, default `on` (the typed fallback covers every miss). `off` makes the daemon offer nothing; the module still loads (skills) and stays idle. Read per request, so a config reload applies it without a daemon bounce. No shadow mode.
- **Non-Claude agents.** No change. The fallback seam is one daemon check, "is there an answering module for this session that declared this verb?", before the existing typed call.

### 2. Request channel

**Socket.** `<stateRoot>/plugin-control/control.sock` (`stateRoot()` from `packages/shared/src/lib/state-paths.ts`, so a dev daemon gets its own). Dir `0700`, socket `0600`, created by the daemon at boot (stale socket removed first, as `protocol.ts` does for `squadrant.sock`). It lives in squadrant's own state dir, not Claude Code's cc-socks dir, so nothing depends on Claude Code internals. The module finds it from `SQUADRANT_CONFIG` (isolated) or the default state root, and gives up quietly when it is missing.

**Wire** (HTTP/1.1 over the unix socket, JSON bodies, all under `/v1`):

| Call | From → to | Meaning |
|---|---|---|
| `POST /v1/hello` | module → daemon | register this session (above); returns `{ session }`, a handle for the calls below, and, for a captain, its open pane threads (stage 3 re-attach) |
| `GET /v1/next?session=…` | module → daemon | long-poll, held up to 25 s; returns one request `{ id, verb, args }` or 204. A poll in flight or ended in the last 30 s is what "answering" means |
| `POST /v1/ack { id }` | module → daemon | pickup. Returns `{ ok: true }`, or `{ withdrawn: true }` when the daemon already gave up on it; the module then drops it |
| `POST /v1/result { id, status, reason?, detail? }` | module → daemon | `status`: `done` / `rejected` (the action refused, e.g. "Not enough messages to compact") / `failed` (an error) |
| `POST /v1/event?session=<handle> { kind, … }` | module → daemon | module-originated reports. Stage 2 bodies: `{ kind: "input", state: "empty" \| "draft" \| "dialog" }`, `{ kind: "session", status: "busy" \| "waiting" \| "idle" }`, `{ kind: "submit.dropped", id, reason }`. Stage 3: thread open/park/permission |

Ack and withdraw are decided in the daemon's single event loop, so exactly one of "module acts" or "typed path acts" happens for a request.

**Verbs** (closed list, args validated by the daemon before offering and by the module before acting; no free shell):

| Verb | Args | Module action | Stage |
|---|---|---|---|
| `compact` | `{ instructions? }` | waits until between turns, then `$.session.compact({ instructions })`; result carries tokens before/after | 1 |
| `submit` | `{ text }` (max 100 000 chars) | `$.prompt.submit({ text })` (waits for idle, never touches the box). Declared by crew, captain, side and thread modules. Framed, not `asUser`: the text keeps its squadrant sender frame (open item 7). A submit not entered within 30 s (`SUBMIT_QUEUED_MS`) is reported `done` with `detail.queued: true`; if it is later discarded the module posts `submit.dropped` | 2 |
| `thread.open` / `thread.send` / `thread.close` | `{ threadId, topic?, text? }` | fork + pane, send to the fork, close the pane | 3 |

### 3. Fallback rule (v1)

- **Answering** = the module's hello declared the verb, and it polled within the last 30 s.
- A request offered to an answering module and not picked up within 5 s is withdrawn, and the typed path runs. Safe: the module never acted on it.
- Once picked up, the module owns it. The typed path never runs for it as well (no double compact, no double send).
- The module's result goes back to whoever asked. For compacts: `done` ends the hold (see §5); `rejected` / `failed` / no result within the compact timeout become a captain mailbox line ("CREW COMPACT NOT RUN [project:crew]: <reason>"), never a typed retry: the reasons a module compact is refused (a turn is running past the deadline, not enough messages) would refuse a typed one too.
- **Timing rule.** The module waits at most 2 min for the session to go idle (`COMPACT_WAIT_MS`), which is less than the compact hold (3 min), which is less than the result timeout (10 min, from the ack). A picked compact therefore usually settles while its hold is still active; the late notice covers a compaction that runs past the hold. A result that still arrives after the hold lapsed or was released gets one correction notice: `done` → "CREW COMPACT DONE (late) [project:crew] — the module finished after the hold lapsed." (captain: "CAPTAIN COMPACT DONE (late) …"), `rejected` / `failed` → the NOT RUN text. A `done` that follows a `SessionStart(compact)` which already released the hold sends nothing (no duplicate DONE). When the daemon itself stops (registry closed) no notice is sent.
- Not answering, `pluginControl: off`, a non-Claude agent, or a verb the module did not declare → typed path, exactly as today, logged on each fallback attempt ("<project>:<crew>: plugin <why> — typed path").

- **`submit` pickup is handing over.** For a captain mailbox entry the daemon acks the entry when the module picks the submit up, so it is not delivered a second time. A submit that is refused, fails, or is dropped after a queued `done` tells the project's captain: `MESSAGE NOT DELIVERED [<label>] — <reason>. Nothing was typed into the session; send it again if it is still needed.` (a captain target has no one to tell and only logs). A `submit.dropped` after a plain `done`, `rejected` or `failed` sends no second notice.
- **Hello fields (stage 2).** A side session's hello carries `side` and its project, from `SQUADRANT_SIDE_PROJECT` / `SQUADRANT_SIDE_NAME` (with `SQUADRANT_SIDE_SESSION=1`); a thread's from `SQUADRANT_THREAD_ID` / `SQUADRANT_THREAD_PROJECT`. Both declare only `submit`; crews and captains declare `compact` and `submit`.
- **Waiting for a module that is booting.** The `plugin-submit` RPC may ask the daemon to wait for the module to become answering (`waitAnsweringMs`, capped at 120 000 ms in the RPC). The CLI waits for the daemon's reply for that wait plus the 5 s pickup window plus a 10 s margin. The crew first-turn fallback uses 60 s (`FIRST_TURN_PLUGIN_WAIT_MS`), and only when the launch-arg init prompt was not written and the peer path fell back: a module that never says hello costs up to 60 s before the pane send.
- **A CLI sender types only on a positive "not taken".** That is a `sent: false` reply, an unreachable daemon, or a daemon error (an older daemon that does not know `plugin-submit` included). A timeout, or a connection lost after the request was written, means the module may have it: `crew send` / `side send` / `thread park` fail with "delivery unconfirmed — the message may have reached the session; check it before re-sending", and the crew first turn is not pasted (the daemon's #466 first-turn resend covers a real miss). Typing then would risk one message typed and submitted.

**Open item, future work.** This rule (30 s answering window, 5 s pickup, then typed) is v1. A better rule may replace it later, e.g. a liveness signal from Claude Code itself, or a per-verb window. The rule sits in one daemon function so it can be swapped without touching callers.

### 4. Action list: what moves, in what order

| # | Action today | Where (file) | Claude with the module | Stage |
|---|---|---|---|---|
| 1 | `crew compact` types `/compact <keep>` | `packages/core/src/daemon/crew-compact.ts` (`tryOne` → `cmux.send`) | `compact` verb | 1 |
| 2 | `captain compact` types `/compact <focus>` | `packages/core/src/daemon/captain-compact.ts` | `compact` verb | 1 |
| 3 | Draft / dialog check before typing: screen parse, cmux `input_state`, the #302 backspace probe | `packages/workspaces/src/runtimes/cmux.ts` (`sendToSurface`), `crew-pane.ts` (`confirmedSendToPane`), `delivery/defer-delivery.ts` | **implemented** (`plugin-control/input-defer.ts` `moduleInputDefer`, used by `daemon/delivery-loop.ts`, `captain-restart.ts` and both compact paths): module reports input state (`$.prompt.read()` text, which leaves out the ghost suggestion, and `session.state` waiting-for-dialog) as a `/v1/event`; the daemon uses it as the `inputState` answer for that pane. Only `draft` and `dialog` defer, and only the daemon's own typing (the CLI's pane fallbacks and the typed first-turn resend do not read it); `empty` never authorises typing. No keystroke, no backspace | 2 |
| 4 | Idle check by screen spinner (`CC_WORKING_RE`) for compact and restart | `daemon/captain-idle.ts`, `crew-compact.ts` | **implemented**: `captainIdleVerdict` in `daemon/captain-idle.ts` reads the module's session state when live (used by `captain-compact.ts` and `captain-restart.ts`, which then skip the pane read); crew compact's module path never reads the screen. The screen check stays for the typed path | 2 |
| 5 | Captain mailbox delivery by pane (when the peer channel is off or gone) | `delivery/captain-delivery.ts` | **implemented**: `daemon/delivery-loop.ts` `sendFn` offers a `submit` after the channel falls through, before the pane send | 2 |
| 6 | `crew send` pane fallback (channel gone / unsupported / no task record) | `crew-spawn.ts` (`runCrewSend`, `pluginSubmit` dep) | **implemented**: `submit` verb, tried after the `on` channel falls through (skipped in shadow mode and when held) | 2 |
| 7 | Crew first-turn paste fallback and the daemon's first-turn resend | `crew-pane.ts` (`sendFirstTurnWhenReady`, `resendCrewFirstTurn`) | **implemented**: `crew-spawn.ts` `sendFirstTurnPlugin` and the daemon resend `cli/src/lib/first-turn-resend.ts` submit through the module once it answers; the launch-arg init prompt and today's path stay | 2 |
| 8 | Side / thread sends to unpinned sessions | `session-delivery.ts` (`deliverToSession`, `pluginSubmit` dep; side and thread CLI bind it for Claude records) | **implemented**: `submit` verb, before the pane and before the pinned-no-channel / peer-gone errors | 2 |
| 9 | Thread opened as a tab | `threads.ts` (`spawnThreadTab`) | **implemented**: pane thread (§6), `thread.open` / `thread.park` / `thread.close` verbs; `plugin-control/pane-threads.ts`, `plugin/hooks/thread-controller.ts`; the tab path stays for non-Claude captains, `pluginControl: off` and a module that is not answering | 3 |
| — | Captain restart types `/exit` | `daemon/captain-restart.ts` | **stays typed**: the module API has no exit; SIGTERM fallback already exists | — |
| — | Folder-trust keypress at boot | `cli/src/lib/first-turn-peer.ts` | **stays**: it happens before the module loads | — |
| — | `crew answer` (AskUserQuestion / permission dialog) | `crew-answer.ts` | **stays** (#918 structured answer, then keys): Claude Code draws its own consent dialogs alone; a module cannot answer one | — |

Each moved action keeps its typed fallback; stages 1-2 add one failing-then-passing test per action. `crew compact --cancel` for a compact the module already picked up prints: `Compact for <project>:<crew> is already running in the session — it cannot be cancelled.`

### 5. Lifecycle tracking keeps working

- **Compact hold.** Unchanged in shape: crew sends wait while a crew compact is queued-and-idle or running (`holdsCrew`); captain delivery is frozen from the idle check until the compact ends (`captain-hold.ts`, shared with restart, #1179/#1225). With the module the hold starts when the request is offered and ends on the first of: `SessionStart(source=compact)` (as today), the module's `done` result, or the hold lapse (3 min). The module's own compact wait (2 min) is shorter than the hold, so its result normally lands first; see the timing rule in §3.
- **Settings hooks.** `PreCompact` (#1089) and `SessionStart` are Claude Code *settings* hooks squadrant installs in `~/.claude/settings.json`, not module hooks, so the managed plugin that skipped the module's own `session.compact` hook in the spike does not apply to them. The spike transcript records a module compact as `compact_boundary` with `trigger: "manual"`, the same as a typed `/compact`; that `PreCompact(manual)` and `SessionStart(compact)` both fire for it is **to be proved live in stage 1**. If either does not, the module's `done` result calls the same daemon paths (`compactBegin` / `compactDone` / the #1089 turn close), which are idempotent.
- **Captain resume message.** #1038 queues "Compact finished — continue from the handoff nextSteps." right after typing `/compact`. With the module it is sent after the `done` result.
- **No draft guard needed** for a module compact: `$.session.compact` does not touch the box (spike: text and cursor identical before and after). The draft guard and `DraftStability` stay for the typed path.
- **Failure report.** A compact that did not run (rejected, failed, timed out, or a typed hold that lapsed with no `SessionStart(compact)`) is a captain mailbox line for crews (as #1227 already does for the lapse) and, new, for the captain's own compact too, which today only logs "hold lapsed".

### 6. Thread pane (stage 3)

**Status: implemented (#1196).** Built as written below, with these rulings and deviations:

- **P-A. `/discuss <topic>` is not built.** The open path is `squadrant thread open` (CLI / MCP) only. Follow-up issue.
- **P-B. The pane prompt drops the "do not spawn crews / message crews / merge" rule** of the tab prompt: the fork has full captain functionality (decision 3). Park lists the actions the fork took (§ Park), so the captain sees them.
- **P-C. Resume of a pane record forks fresh into a tab.** `thread resume` of a record with `surface: "pane"` opens a tab thread from its decisions; the old fork is not re-entered.
- **P-D. Park of a pane thread runs in the daemon under a per-thread lock** (`pane-threads.ts`, one lock per project and thread id), so the `open → parked` guard and the handoff line stay exactly-once whether the park came from the module's `thread.park` event, `squadrant thread park` with a decision, or a double press.
- **P-E. The daemon waits 120 s for `thread.open`'s result** (`resultWaitMs`). A `done` that arrives later still fills the record (the thread is not lost to a slow spawn) and is logged (`thread <id>: opened late, in the captain's pane …`).
- **Placeholder record (fix wave).** Before the offer, under a per-project lock, the daemon writes the record with `state: "open"`, `surface: "pane"` and no `agentId`. It reserves the id and counts toward the thread cap, so a concurrent or retried open can neither reuse the id nor slip past the cap. `thread list` shows it as `[pane, opening]`. Only a module result of `rejected` (no fork was started: bad arguments, a threadId it already holds, a refused spawn) is "not opened": the placeholder is removed and the CLI opens a tab. Anything after pickup that is not `done` (`failed`, `registry closed` from a daemon bounce, the 120 s wait running out) is **unknown**: the placeholder stays, a late `done` fills its `agentId`, and the operator parks or closes it with `squadrant thread` if no fork turns up. A `done` for a placeholder the operator parked or closed meanwhile asks the module to close the fork. Hello re-attach and the `thread.park` / `thread.lost` checks ignore a record with no `agentId`; the module's park of one is refused with its own reason, `pane thread has no agent recorded` (not read as parked elsewhere), so the pane stays open and shows the decision record with `squadrant thread park <project> <id> --decision-file -`. That CLI park carries no agentId, parks the placeholder and offers `thread.close`, and the module's close of a thread it holds stops that fork. The CLI's unconfirmed text for an open says to end a `[pane, opening]` thread that never shows a pane with `squadrant thread close <project> <id>`.
- **P-F. The pane button is "Hide pane" and only hides the pane.** The thread stays open in the daemon and in the band (a button reopens the pane). Ending a thread is `/park` or `squadrant thread close`. The module has no event that closes a record without a decision, and `thread.lost` would send a misleading captain message.
- **Permission card wait (fix wave).** A hook's own time is capped at 10 s (40 s in a build without JIT), and awaiting a promise of the module's own counts as own time, so the first build's card was denied after about 10 s. Now the asking `tool.check` / `tool.judge` hook opens a pane of its own for the ask (`ask-<n>`) with its own `$` and `wait: true`; the engine counts that wait as the person's time, as for `$.ui.ask`, so the hook's clock stops and the card waits for as long as the thread is open (item 5 below holds). The card is drawn in the thread's pane and in the ask pane; a press in either closes the ask pane with the answer, which ends the hook's wait. The person closing the ask pane by hand denies the call. Where no surface places panes the wait answers at once and the call is denied with that reason. An unasked pane is drawn only from 144 columns, so on a narrower terminal the ask pane waits undrawn and the card in the thread's pane answers it. The 45 s proof cannot run under `claude plugin test` (the kit's own hooks have the same budget and make no `$` call); live proof owed.
- **Fork lifetime (fix wave).** Park, close and lost stop the fork (`TaskStop` on its agent id, through `$.tool.call`, waited on for at most 5 s, after which the pane closes anyway and a debug line is logged) and retire its agent id in the module: a retired fork's later `agent.report` is still consumed (it never reaches the main conversation), and its `tool.check` / `tool.judge` / `tool.call` are denied. The pane prompt tells the fork to ask the operator to park (Park decision button or `/park` in its pane) and never to run `squadrant thread park` or `close` itself: a park stops it, so it would be cut off inside that call.
- **Card text and grant scope (fix wave).** The card shows the whole call as it will run (a Bash command as written) up to 4000 characters; past that it says `truncated, N more chars` and offers no thread grant (Allow once and the denies only). The thread button names what it grants. Bash gets a prefix grant ("any `git status` command") only for these subcommands: `git status|diff|log|show|add|commit|branch|fetch`, `npm|pnpm|yarn test|ls`, `cargo build|test|check`, `go build|test|vet`, `gh pr view|list|status`, `squadrant thread|crew list|read|status`. The grant then covers that subcommand with any plain arguments and, for `git` only, the flags `--oneline`, `-s`, `--stat`, `--name-only` and `-n`. Any other flag (anything starting with `-`: `--force`, `-m`, `-exec`, `-toolexec`, `--upload-pack`, `--output`, `-c`, `--`), any argument with `=`, and any shell operator make the grant the exact command only. Every other command (`git push`, `npm|pnpm|yarn install`, `gh api`, `docker`, `kubectl`, `make`, `npx`, `run`) is granted only as the exact command. `WebFetch` is granted per host, `WebSearch` never, file tools per path, any other tool only for the exact call.
- **Subagent matcher.** The pane-thread hooks are registered with `{ agentId: /./ }`, so the main conversation (no `agentId`) never reaches them; a call by a fork's own sub-subagent has another `agentId` and is not drawn in the pane. Auto mode: `$.tool.judge` does not exist in the module API (2.1.340), so `tool.check` returns Claude Code's own ask for the classifier to run, and a `tool.judge` hook draws the card only when the classifier gave no verdict. Same order (grant, classifier, person).
- **Extra RPC kinds** (CLI → daemon, `squadrantd.sock`): `plugin-thread-open`, `plugin-thread-park`, `plugin-thread-close` and `plugin-thread-park-request` (a park with no decision file: the daemon offers `thread.park` to the captain module, which asks the fork and posts the decision as an event). Module events: `thread.park { threadId, agentId, decision }` and `thread.lost { threadId, agentId, reason }`; both are accepted only from a captain module, and `/v1/event` now answers `{ ok, reason? }`.
- **Re-attach.** The captain's hello reply carries `threads: [{ threadId, agentId, topic }]`: every open pane record of the **project** that has an `agentId`, not filtered by captain session. So a second captain-role process that says hello becomes the newest handle, re-attaches nothing of the first one's (its forks are not in its session) and reports them lost; the first one's later parks are refused as not newest. A thread-dir error at hello is logged and the hello goes on with no threads, so it cannot turn plugin control off. The module re-attaches each by `agentId` after checking `$.agent.list()`. A thread whose fork is gone posts `thread.lost`: the daemon marks the record **parked** (no decision) and sends the captain one message; `thread resume` opens it fresh.
- **CLI.** `thread open` uses the RPC only for a Claude captain with a known session id; `opened: false`, an unreachable daemon or an older daemon falls back to a tab, but a call whose outcome is unknown ("unconfirmed") never opens a tab. `thread park` / `close` of a pane record go through the daemon; unconfirmed is never retried through another path. `thread list` marks pane threads `[pane]` (`[pane, opening]` for a placeholder); `thread show` prints surface and agent id. When the module opened the pane undrawn (`placed: false`), `thread open` adds `note: opened, but not drawn: press its button in the band above the prompt, or widen the terminal`. The squadrantd client retries only while the socket is unreachable; once the daemon answered (an error included) the request is never re-sent.
- **`pluginControl: off` strands open pane threads.** With the switch off the daemon refuses the module's `thread.park` and `thread.lost` events (`off`), so `/park` in an open pane keeps answering "Park not recorded: off" and a re-attach cannot report a lost fork. Park such a thread with `squadrant thread park <project> <id> --decision-file …` or close it with `squadrant thread close` (the CLI path does not depend on the switch), or turn the switch back on.

**When a pane, when a tab.** `squadrant thread open` (CLI / MCP, unchanged entry) opens a pane thread when the captain is Claude, `pluginControl` is on, and the captain's module is answering and declared `thread.open`. Otherwise a tab thread, as today. A narrow terminal counts as room: below 110 columns Claude Code seats the pane inline above the prompt (crew call, accepted). A `/discuss <topic>` command in the captain calls the same daemon open path, so the thread cap (`DEFAULT_MAX_THREADS`) and the record are the daemon's.

**Shape.**
- `thread.open` → module: `$.agent.spawn({ subagentType: "fork", prompt: firstTurn })`, then `$.ui.open({ id, title, focus: true })`. It reports `{ agentId }` and the daemon writes the ThreadRecord with `mode: "fork"`, a new `surface: "pane"`, `agentId` and the captain session id. `squadrant thread list` shows pane threads too.
- Turns: the pane's input → `$.session.send({ to: { agentId } })`; the fork's answer arrives at `turn.complete` keyed by `agentId` and is drawn with `Markdown`; `agent.report` returns `{ consumed }` so main never gets the fork's report.
- Full captain functionality (decision 3): the fork inherits the captain's tools, permission mode, rules and env (`SQUADRANT_ROLE=captain`). There is no read-only gate.
- Layout: sized from `e.props.scroll.bodyRows`, input pinned at the bottom, Esc returns focus to the prompt. One pane shows at a time; a second pane becomes a tab behind it.
- Band: an `AbovePrompt` row lists open threads with a button per thread that reopens its pane, plus "thread <topic> waits for your OK" when a permission ask is pending. The band shows at any width.

**Permission prompts in the pane (decision 4).** A `tool.check` hook on calls whose `agentId` is an open pane thread:
1. `await next(e)` for Claude Code's own verdict. `allow` / `deny` pass through unchanged; managed / organization denies still win (`ceiling`).
2. On `ask` in auto mode, the module first asks the auto-mode classifier (`$.tool.judge`), as the main chat would.
3. What still needs a person is drawn in that thread's pane: tool, the whole command or file (up to 4000 characters, see "Card text and grant scope"), Claude Code's reason, and buttons **[Allow once] [Allow … for the rest of this thread] [Deny] [Deny with a note]**, the second naming its scope. The hook waits on its ask pane (see "Permission card wait") and returns `allow` or `deny` (with the note as the reason the model reads).
4. "Allow for the rest of this thread" is held by the module for that thread only (keyed as in "Card text and grant scope"), never saved to settings, and gone when the thread parks or closes. A press that lands after the thread was cancelled stores nothing.
5. No timeout while the thread is open. A pending ask is denied when the thread is parked, closed or lost, or the engine abandons the call. The hook's `.catch` denies, so a broken hook never lets a call through and never hangs.

An allow from the module counts as consent for that call, the same as a press in Claude Code's own dialog; this is the one place the module answers a permission, and only for pane-thread calls.

**Park (decision 5).** The pane's `/park` or park button, or the captain's `squadrant thread park`:
1. The module asks the fork for the decision record (`question`, `decision`, `why`, `rejected`, `actions`).
2. It merges the actions it saw the fork take, from a `tool.call` observer on the fork's `agentId` (crews spawned or sent to, `squadrant` / MCP calls, files written or edited, messages sent), so the captain does not repeat them.
3. It posts `/v1/event { kind: "thread.park", threadId, decision }`. The daemon runs the existing `parkThread` (`open → parked` is the exactly-once guard, handoff line, `captain.message` in the #1181 shape over the peer socket) and replies; then the module stops the fork and closes the pane. A second park answers "not open" and delivers nothing.
4. A captain-run `thread park` with a decision file parks directly and offers `thread.close` to the module, which stops the fork. The fork itself never runs it (its prompt says so).

**Restart.** `$.state` is not durable, so the daemon's record is the source: the captain module's hello returns the open pane threads of its project, and the module re-attaches each by `agentId` (proved in the spike after `claude --continue`) and restores the band. A thread whose fork is gone (e.g. the session was moved to the background and the fork orphaned) is reported to the captain, and `thread resume` opens it fresh from its decisions, as today.

## Security

- **Only the daemon creates requests.** The module takes control only from the control socket. It never acts on peer messages (`session.receive`), files dropped elsewhere, or anything in a transcript.
- **Boundary.** Socket `0600` in a `0700` dir under squadrant's state root: the same OS-user boundary as `squadrant.sock` today, where any process of the same user can already queue a compact, send to a crew or park a thread. No per-session secret in v1. Inside that boundary a same-user process that is not the module can:
  - poll as a session, take a request and drop it (shows up as a not-run report);
  - post a forged `/v1/result` (e.g. a fake `done` that ends a compact hold early);
  - post a forged `/v1/event`: a fake "empty box" input state that would lead the typed path to type over a draft (stage 2), or a forged `thread.park` decision (stage 3).

  It cannot make a session act: only the daemon creates requests, and the module acts only on requests it pulled itself. How the design limits forgeries:
  - `ack`, `result` and `event` are accepted only with the session handle returned by that module's `hello`, only for requests offered to that handle, and only once per request id. A newer `hello` for the same target (crew task or captain project) replaces the older handle for routing, and the daemon logs it.
  - An input state from the module is never on its own a licence to type over a draft. It may only defer typing ("draft" / "dialog"). "Empty" still goes through the existing typed-path guard (screen parse and the #302 probe) before any keystroke.
  - A `thread.park` event is accepted only from the **newest** captain handle of the project (a re-hello after a restart changes the handle, so "the handle that opened the thread" would refuse every park after a restart), and only for an open pane record whose `agentId` is the event's, checked again inside the per-thread park lock. The daemon's `open → parked` transition still allows one park.
  - The CLI's `plugin-thread-park` RPC (`squadrant thread park … --decision-file`) checks only that the record is an open pane record: it is the operator's path, over the same-user `squadrant.sock` boundary, so it carries no handle or `agentId`.

  Implemented in stage 2 (registry): `ack`, `result` and `event` are bound to the handle; the newest handle per target wins; `empty` is never a licence to type; `submit.dropped` is accepted only for a request that was picked, and only once, and the daemon listens for it only after a `done` that carried `queued: true` (a late drop after any other outcome does nothing). A `thread.park` check is settled in stage 3.
- **Closed verbs.** No shell, no free tool calls. `submit` carries text the typed path would have typed anyway.
- **Permission answers** only for pane-thread calls (above). Managed denies always win; "allow for this thread" is never persisted.
- **#675** (attest peer-socket senders) is unaffected: this channel does not use the peer socket.

## Constraints and known limits

- Claude Code ≥ the version that ships these APIs (2.1.337 tested). The hello carries the Claude Code version (`$.session.version()`); the daemon logs it.
- A managed (organization-tier) plugin can skip a module hook on some events (seen on `session.compact` and once on `tool.check`). The design does not rely on the module's `session.compact` hook. A skipped `tool.check` for a fork would fall back to Claude Code's invisible ask; the module watches `session.state` (`waitingFor: "permission prompt"`) while a fork call is open and says so in the pane and band.
- `$.state` is not durable: records live in the daemon.
- One pane seat; an unasked `$.ui.open` seats only from 144 columns, so a daemon-initiated open may wait undrawn until the operator presses the band button.
- `$.session.compact` runs between turns only and refuses right after a compact.

## Testing

- **Unit (vitest):** daemon side: request queue, ack-vs-withdraw race, answering window, verb/version gating, compact routing (module answering / not answering / rejected / picked-up-then-silent), failure notices, hold end on `done` or `SessionStart(compact)`. Module side: pure logic (request handling, between-turns queue, permission state, decision/actions merge) in plain functions with a `claude plugin test` suite for hooks. `claude plugin validate` and `tsc` on the module in CI.
- **Live, dev daemon only** (`squadrant dev up --root /private/tmp/sqdev-<slug>`), per the brief: stage 1: crew compact with a >1500-char keep runs via the module with a draft in the box (draft kept); module absent → typed fallback; a failed compact reported to the captain; `PreCompact(manual)` and `SessionStart(compact)` fire. Stages 2/3: evidence per moved action, quoted in the report.

## Open items

1. **Fallback rule is v1** (§3): may be replaced by a better liveness signal later.
2. Whether `PreCompact` / `SessionStart(compact)` settings hooks fire for a module compact (stage 1 proof; fallback designed in).
3. Whether Claude Code hot-reloads a `--plugin-dir` module after `npm i -g squadrant` replaces the files, or a session keeps the old module until restart. The versioned hello makes either safe; stage 1 measures it.
4. Which events a managed (organization-tier) plugin skips for user modules (list before relying on `tool.check` for pane threads). **Stage 3:** `claude plugin validate` lists the pane-thread `tool.check` / `tool.judge` / `tool.call` hooks as gating hooks with `.catch`, and they fail closed (deny) if they throw. Live (Claude Code 2.1.341, dev daemon, this machine's managed plugins loaded): every fork call we made (about ten Bash asks) reached the module's `tool.check` hook and its card; the deny message names the three plugins that answered in the chain (`cc-plugin-sec-default`, `squadrant`, `cc-plugin-privacy`). No skipped `tool.check` was seen, but the full list of events a managed plugin skips is not enumerated.
5. Pane threads and squadrant's own Claude hooks: the fork raises `SubagentStart`/`SubagentStop` and its own `PreToolUse`/`Stop` with `agent_id`. **Verified in code (stage 3):** the captain receipts (`recordCaptainHook`, `packages/core/src/receipts.ts`) ignore every payload with a non-empty string `agent_id` except `pre-tool-use` (which only refreshes busy, never the prompt mark) and `permission-request` (a subagent's permission dialog shows on the captain's screen, so it still opens the #1218 prompt mark), and session activity reporting already drops `agent_id`; the #1068 guard (`decideSubagentCrewSignal`) denies only `crew_signal` calls (tests pin `thread park`, `crew spawn` and other `mcp__squadrant__*` calls as allowed); the module's pane hooks match on `agentId` so the main conversation is untouched. Live: a fork ran an allowed Bash command, and the main conversation's own Bash asks still showed Claude Code's native dialog on the main screen (the agentId-matched hooks do not hear main calls). Not observed live: that a fork's own `Stop` payload carries `agent_id` (the receipts guard rests on the engine's documented `agent_id` marker and unit tests).
6. Cost: each pane-thread turn re-sends the captain's context as the fork's prefix; cheap while the prompt cache is warm. Live: a fork turn on a 53k-token captain showed `↓ 55.6k tokens` for its first turn.
7. `submit` framing: `$.prompt.submit` frames text as "The squadrant plugin sent a message"; squadrant messages already carry a sender frame. Resolved in stage 2: submit is framed, not `asUser`.

## Left to the builder

File layout inside `plugin/hooks/`; HTTP server details (node `http` on a unix path); exact request timeouts within the rules above; how the module locates the state root under an isolated config; the env var added for the captain/side project; band and pane styling; test fixtures.
