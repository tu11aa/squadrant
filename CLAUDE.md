<!-- squadrant:start -->
## Project Direction: Multi-Agent

Squadrant is a **multi-agent orchestration layer**, not a Claude-Code-only tool. Claude Code is the reference implementation today; Codex, Cursor, and Gemini CLI are supported (or in progress) through the runtime driver abstraction and the upcoming cross-agent projection layer (issue #31).

When working on squadrant:
- Prefer **`AGENTS.md`** as the canonical instruction format. `CLAUDE.md` is becoming a thin wrapper.
- When adding agent-facing features, ask: *"does this work for non-Claude agents too?"* If not, file a follow-up issue to generalize it.
- Don't add Claude-only surface area without a migration path. The three plugin slots (runtime / workspace / notifier) exist specifically to avoid this.
- Skills in `plugin/skills/` are portable markdown — Claude Code reads them via the Skill tool; other agents read them via `AGENTS.md` inclusion.

Full direction statement: [`docs/specs/2026-04-24-multi-agent-direction.md`](docs/specs/2026-04-24-multi-agent-direction.md).

## Repository layout

Eight packages in a one-way DAG: `shared ◄ patrol ◄ core ◄ {agents, workspaces, web} ◄ cli`, and `shared ◄ workspace-catalog ◄ cli`

| Package | Owns |
|---|---|
| `@squadrant/shared` | Config schema, types, constants — leaf, zero internal deps |
| `@squadrant/workspace-catalog` | Document catalog behind `squadrant workspace` (imports `shared` only) |
| `@squadrant/patrol` | Faults of squadrant, the run that keeps it running and the rules of its healers, `squadrant patrol` (imports `shared` only) |
| `@squadrant/core` | Daemon, state-machine, protocol, `AgentDriver` interface |
| `@squadrant/agents` | AI driver seam: claude / codex / opencode / gemini |
| `@squadrant/workspaces` | Runtime (cmux), workspace (obsidian), notifier drivers |
| `@squadrant/web` | Observability dashboard (bundled HTML/JS) |
| `@squadrant/cli` | Commands, bin entry, daemon host — root package |

Build outputs: `dist/index.js` (CLI bin) · `dist/squadrantd.js` (daemon) · `dist/patrol.js` (Patrol's run). See [architecture diagram](docs/diagrams/2026-08-22-squadrant-architecture.html).

## A new module reports its failures (Patrol)

A new module reports its failures to Patrol (`reportFault` from `@squadrant/shared`, its name in `FAULT_AREAS`) and never swallows an error silently. A catch that is right to say nothing says in a comment why it is harmless. Patrol is one switch for the machine; hanging work is its job in both planner modes. Its healer fixes a fault without asking only when the fix is safe: a file that stores data, approves something or starts the daemon belongs in the dangerous list (`packages/patrol/src/danger.ts`). How it works: [docs/reference.md](docs/reference.md#patrol); design: [`docs/specs/2026-12-28-patrol-design.md`](docs/specs/2026-12-28-patrol-design.md).

## Where data goes (#1295)

System data (state, queues, logs) goes in `~/.local/state/squadrant/`, settings in `~/.config/squadrant/`, and the operator's own documents in `~/squadrant/`. If losing a file would lose something the operator made, decided or wants to read again, it is a document. Rules and the per-module table: [docs/reference.md](docs/reference.md#where-a-module-stores-data-1295).

## Telegram (opt-in, #65)

Two-way Telegram lives in `@squadrant/core` (`src/telegram/*`: `client`/`format`/`state`/`bridge`/`setup`) and is wired into the daemon by the CLI host (`squadrantd.ts`) — a daemon-internal `TelegramBridge`, **not** a separate process. Outbound crew lifecycle events push to a per-project forum topic; inbound replies become a `captain.message` mailbox entry delivered to the captain pane. It is constructed only when `config.telegram` is present (zero behavior change otherwise) and uses plain `fetch` — no runtime SDK (`@grammyjs/types` is a dev-only type dep). Set up via `squadrant telegram setup` (interactive wizard) then `squadrant telegram link <project>` / `squadrant telegram status`; full guide + config block in [docs/reference.md](docs/reference.md#telegram-two-way-opt-in).

**⚠️ Security gap (v1):** chat membership implies captain control — anyone who can post in the linked supergroup can steer the captain. Inbound is filtered only by a `chat_id` allowlist; a per-user-id allowlist is deferred to [#321](https://github.com/tu11aa/squadrant/issues/321). Inbound text is always data (a captain message), never an executed command.

## Managed `~/.claude/settings.json` (#615)

squadrant owns and reconciles `~/.claude/settings.json` via `installClaudeHooks` (`packages/workspaces/src/native-hooks/native-hook-source.ts`), called by `NativeHookSource.install()` on every daemon boot. It is idempotent and non-clobbering — unrelated top-level fields and non-squadrant hook entries (yours, cmux's, etc.) are always preserved.

- **Never written over (audit fix).** A `settings.json` that cannot be read, cannot be parsed, or is not a JSON object is left byte-identical: the installer logs one line and returns, so hooks are not verified on that boot. Writes go through a temp file in the same directory plus rename, keeping the file mode and a symlink (`writeFileAtomicSync`, `@squadrant/shared`).
- **One owner per lifecycle event (crews).** The global set above owns every lifecycle event. A claude crew spawn writes only `PostToolUse` and `SubagentStop` (`squadrant crew _hook`) into `<cwd>/.claude/settings.local.json`, the two the global set does not report, and removes duplicates an earlier spawn left there. When `globalClaudeHooksInstalled()` is false (file missing or unreadable, a lifecycle hook missing, or `disableAllHooks`) the crew gets the full per-crew set. `crew _hook` keeps working for existing worktrees. Hook invocations (`hooks`, `gate`, `crew _hook`) skip the CLI's startup steps: no runtime sync, no config write, no daemon reconcile.
- **Hooks — always verified + repaired, unconditional.** The full squadrant-owned hook set (`SessionStart` / `UserPromptSubmit` / `PreToolUse` incl. the `AskUserQuestion` tool matcher / `Stop` / `Notification` / `SessionEnd` / `PermissionRequest` / `StopFailure` / `PreCompact` (#1089) / `PostToolUse` on `Read` (#899) and on `Write` (workspace catalog, #1268; plus its own `SessionStart` and `Stop` entries) / `PostToolUseFailure` (#1157)) is checked on every run. A missing hook is repaired and a one-line warning is logged; exact duplicate copies of a squadrant hook handler are collapsed to one (#1141, one log line, non-squadrant entries untouched). The `AskUserQuestion` → `squadrant hooks claude ask-question` mapping is what makes crew-blocked signalling work (#560); a machine that never had it — or had it clobbered — used to lose blocked-signalling silently. It no longer does. `PermissionRequest` (#760) fires ~6s before the matching `Notification`, with `tool_name`/`tool_input` directly on the payload — a richer, earlier `task.blocked` source; `Notification` itself is classified by the structured `notification_type` field (not English substring matching) with the old substring test kept only as a fallback for clients that omit the field. `StopFailure` (#763) fires when a crew's turn dies on an API error (529/overload/etc) — previously invisible, surfacing only later as a misleading watchdog stall — and maps to `task.turn.failed`, never `task.failed` (anti-#2576: no hook may terminalize a task). A tool call denied at a permission prompt or cancelled with Esc fires no `PostToolUse`/`PostToolUseFailure` and no `Stop` (#1226); the only signal it leaves is the `idle_prompt` Notification (~60s after the input box goes idle), which maps to a `task.turn.completed` with `idlePrompt: true` — never `task.progress` (#1173). The reducer clears a stale `pendingTool` and a permission-raised `blocked` (`task.blocked.permission`, stored as `blockedOnPermission`) on it; a crew's own question-block, `review` and an armed Monitor stay sticky, and it is ignored while background tasks/crons run (#762). `PostToolUseFailure` (#1157) fires instead of `PostToolUse` when a tool call errors; it maps to `task.progress` (`posttoolusefailure`) and closes the `pendingTool` window `PreToolUse` opened, so a crew whose last tool failed and whose turn then ended is not vetoed by #492 and later false-stalled. Cancels and permission denials fire neither hook.
- **`env` overlay — opt-in only, `defaults.claudeEnv`.** Set `defaults.claudeEnv` in `~/.config/squadrant/config.json` to deep-merge extra keys into settings.json's `env` block. Absent ⇒ nothing is written to `env`. The merge is non-clobbering: a key already present with a different value is never overwritten, just logged.

  ```json
  { "defaults": { "claudeEnv": { "CLAUDE_AFK_TIMEOUT_MS": "240000", "CLAUDE_AFK_COUNTDOWN_MS": "30000" } } }
  ```

  Motivating example: Claude Code's AFK auto-continue mode (`CLAUDE_AFK_TIMEOUT_MS` / `CLAUDE_AFK_COUNTDOWN_MS`) auto-resolves prompts after an idle timeout — the same risk class as auto-answering approval prompts while unattended (#484/#516). squadrant does **not** enable this by default for anyone; it's opt-in per machine only, via `claudeEnv`. Approval-class prompts are guarded by the safe-option-only clause in the captain/crew templates (#616); the human-decides fix for answering while away is remote answer via Telegram (#486).
- **Captain-memory write gate (#556).** The unmatched `PreToolUse` entry (`squadrant hooks claude pre-tool-use`) fires for every tool call, so it also doubles as the crew memory guard: inside a crew session (`SQUADRANT_CREW_TASK_ID` set), a `Write`/`Edit`/`MultiEdit`/`NotebookEdit` targeting `~/.claude/projects/<encoded-cwd>/memory/*`, or a `Bash` command whose text references a path under it, is denied via `hookSpecificOutput.permissionDecision: "deny"` and logged to stderr — pure decision logic in `decideCaptainMemoryWrite` (`packages/agents/src/interactive/claude.ts`). Crews report, captains decide what's durable; captain/command sessions (no crew env vars) are unaffected.
- **Subagent signal guard (#1068).** The same `PreToolUse` entry denies `mcp__squadrant__crew_signal_*` calls and `squadrant crew signal` Bash commands from an Agent-tool subagent (payload carries `agent_id`); the main session, which has none, is unaffected — `decideSubagentCrewSignal` in `packages/agents/src/interactive/claude.ts`.
- **Attribution trailer guard (#1007).** The same `PreToolUse` entry denies `git commit`/`merge`/`rebase` and `gh pr create|edit|merge` Bash commands carrying an AI `Co-Authored-By:` / `Generated with Claude Code` line when `~/.claude/settings.json` disables attribution (`attribution.commit === ""` or `includeCoAuthoredBy: false`). Applies to captains and crews; fails open if settings are unreadable — `decideAttributionTrailer` in `packages/agents/src/interactive/claude.ts`.

## Captain/Control Channel (#667)

Squadrant is replacing screen-scraped liveness/delivery inference with native agent control APIs as ground truth. Lives in `@squadrant/core` (`src/captain-channel.ts`, `src/control-channel.ts`, `src/lifecycle-source.ts`), fed by the 5 `LifecycleSource` implementations (`CmuxStore`, `NativeHook`, `CodexAppServer`, `ClaudePeerRegistry`, `OpencodeControl` — #333) that already replaced the old title-sweep liveness model.

- **`controlChannel`** — per-agent-type setting (`off` / `shadow` / `on`). Both `claude` and `opencode` ship `on` by default: delivery verdicts for crew turns come from an agent receipt, not pane-scraping. `claude` was cut over 2026-08-20; `opencode` was live-proven 2026-09-19 (single-crew send + cross-worktree no-misroute) and is now on by default too. `off → shadow` needs a daemon bounce; `shadow → on` does not.
- **`captainChannel`** — defaults to `on` when unset (#887; existing captains must be relaunched to get the peer socket). `on` routes captain-bound delivery over the native peer socket, bypassing the pane-defer machine entirely. `shadow` probes but never sends: it logs and discards the probe result, provides no liveness of its own, and falls back to pane delivery — which re-enters draft/ghost/modal/`no-box` deferral. Prefer `on`; `shadow` is a verification aid, not a safe fallback. (Crew wrapper/receipt text visible in `on` mode is a sender-identity artifact tracked separately in #711, not an inherent property of the channel.) Design doc: [`docs/specs/2026-08-13-agent-control-channel-design.md`](docs/specs/2026-08-13-agent-control-channel-design.md). Diagram: [`docs/diagrams/2026-08-13-agent-control-channel.html`](docs/diagrams/2026-08-13-agent-control-channel.html).
- **`held` is not a delivery (#1266).** The mailbox keeps a held entry until it is approved, denied or offered again; it is never typed into the pane instead. A Claude session moved to the background (one `←` on an empty prompt) is followed to its new process. Details: [docs/reference.md](docs/reference.md#held-messages-and-moved-sessions-1266).
- Scope is deliberately fixed to `claude` and `opencode` only — both expose a native control API that's been exercised live; `pi`/`gemini`/ACP agents don't fit this model and are out of scope (see the design doc's Appendix A).

## Claude plugin control (#1243)

An in-session module in `plugin/hooks` lets the daemon run actions inside a Claude session instead of typing into its pane. Stage 1 (#1245) moves `compact` (crews and captains); stage 2 (#1246) adds a `submit` verb (captain delivery, `crew send` fallback, side/thread sends, crew first turn) plus input/session state events, so a `draft`/`dialog` defers typing and `empty` never authorises it. A picked-up submit that fails is reported to the captain (`MESSAGE NOT DELIVERED [<label>] — <reason>. Nothing was typed into the session; send it again if it is still needed.`), never retyped. New env: `SQUADRANT_SIDE_PROJECT`/`SQUADRANT_SIDE_NAME`, `SQUADRANT_THREAD_PROJECT`. `crew compact --cancel` on a module-owned compact says it is running in the session and cannot be cancelled. Stage 3 (#1196) adds pane threads: `squadrant thread open` runs the thread as a fork of the captain session in a Claude Code pane (verbs `thread.open`/`thread.park`/`thread.close`, events `thread.park`/`thread.lost`, hello `threads` re-attach, RPCs `plugin-thread-open|park|close|park-request`), with the fork's permission asks drawn in the pane (hooks matched on `agentId`; the asking hook waits on an `ask-<n>` pane opened with `wait: true`, which the engine counts as person time, so a card has no timeout while the thread is open; the whole command is shown up to 4000 chars; the thread-grant button names its scope; a prefix grant covers only a listed read/build/test subcommand such as `git status` or `npm test` with plain arguments (git also `--oneline`/`-s`/`--stat`/`--name-only`/`-n`), never `install`, and any other flag, `=` argument or shell operator makes it the exact command); a tab thread stays the fallback. The daemon writes a placeholder record before the offer (reserves the id, counts toward the cap); only the module's `rejected` is "not opened". Park, close and lost stop the fork (`TaskStop`); the fork never parks itself. The pane's button only hides it; end a thread with `/park` or `thread close`. `/discuss` is not built. Still typed: `/exit`, folder-trust key, `crew answer`. The daemon serves `<stateRoot>/plugin-control/control.sock` (`@squadrant/core`, `src/plugin-control/`, wired in `daemon/start.ts`); the module long-polls it. `defaults.pluginControl` (`off` | `on`, default `on`, read per request) is the switch. Fallback: the module must have polled within 30 s and pick a request up within 5 s, else the compact is typed; after pickup it is never typed. The module acts only on requests from the socket, never on `session.receive`. Spec: [`docs/specs/2026-12-08-claude-plugin-control-design.md`](docs/specs/2026-12-08-claude-plugin-control-design.md); reference: [docs/reference.md](docs/reference.md#claude-plugin-control-1243).

## Commander (#1298)

Off by default, per project (`projects.<p>.commander`, `squadrant commander on|off <p>`). On: the captain slot runs a small **commander** that saves tasks, starts one **captain** per hard task (a side session with role `captain`, own worktree) or a **crew** per easy one, and answers status from records. The daemon is the only writer; everything goes through one read (`planner-board`) and one door (`planner-do`), typed in `packages/shared/src/planner.ts`; the logic is `packages/core/src/planner/` (`engine.ts` decides, `runtime.ts` acts). Rules to keep when you change it: a task is saved before a session is touched; "waiting for you" and the session's light are computed, never stored; only the operator's word ends a task, checked in the daemon (the role comes from the session's environment, so this guards against mistakes, not against a hostile process); every change is an event; a finished report is checked in the daemon (`finish-check.ts`, the local gate), then the `pre-done` steps of the operator's `~/squadrant/planner/<project>/done.yaml` run before the operator is asked, and its `done` steps at their word (`workflow.ts`, skill `done-workflow`); a step that fails goes to the task's session first, and to the operator at the fourth failure in a row, when its session is told to explain it and to change nothing (#1357, t65); a completed review leaves its commit, findings and notes on the card (`lastReview`, written only by the daemon), and the next one reads only what changed since; with the switch off nothing differs, pinned by `packages/cli/src/__tests__/commander-switch.test.ts`; a planner hook leaves at once for a session that holds no task; workspace, tab and session names come only from `packages/shared/src/lib/workspace-names.ts` and `session-name.ts` (an open workspace may still have its old `⚓ <project>-captain` title). The board (#1269, `packages/web/src/planner/`, the Planner tab of `dashboard --web`) is a screen on that read and that door: it keeps no stage or holder of its own, sends every change as the operator `via: board`, and patches the page in place so a refresh never loses typed text, a drawer or a drag ([spec](docs/specs/2026-12-24-planner-board-design.md)). Who decides is a mode per project (`commander mode manual|automatic`, Manual by default; Automatic needs Patrol on): on Automatic the daemon starts, accepts plans, answers and says done for the goals in the run, by rule (`automatic.ts`, carried out in `auto-run.ts`) and through the same door as `via: "automatic"`, never as the operator's word; Patrol's run looks for hanging cards in both modes (rules in `@squadrant/patrol`, the check and repair in `patrol-run.ts`); on Manual nothing is decided (a patrol may repair; Patrol accepts and ends a safe fix on a card it made for a fault, `heal.ts`, as `via: "patrol"`), pinned by `packages/cli/src/__tests__/planner-mode-manual.test.ts` ([spec](docs/specs/2026-12-27-planner-automatic-mode-design.md)). A captain may also hold no task (#1317: `squadrant captain join|open`, a side session with role `captain`; the entry skills `join` and `take-task` are linked into `~/.claude/skills/squadrant` for every Claude session); a session that takes a task moves into the task's worktree. An agent that makes a card says which ticket it is for or that there is none (`planner_find` looks), a card shows every ticket on it, and two cards are merged with `task.merge`; squadrant only reads tickets (#1327, [spec](docs/specs/2026-12-28-cards-and-tickets-design.md)). Run `scripts/planner-gate-check.mjs` on a dev daemon after changing the read or the door. How it works: [docs/reference.md](docs/reference.md#commander-task-records-and-goals-1298); design: [`docs/specs/2026-12-24-commander-design.md`](docs/specs/2026-12-24-commander-design.md).

## Workspace catalog (#1268)

`squadrant workspace` catalogues the documents under the workspace root (`@squadrant/workspace-catalog`; files stay where they are): `find` before you write, `new` for the path, `supersede` instead of deleting, `move` to relocate. Never run `sweep --apply`: only the operator deletes. `kinds.yaml` holds the kinds, rules, `features` and outside `roots`; it changes only in a tidy the operator asked for ([`workspace-tidy`](plugin/skills/workspace-tidy/SKILL.md)). The dashboard's Documents tab shows and sorts the documents, and checks the disk itself when opened or on Refresh.

Claude sessions: a `Write` hook records files, a session-start hook gives the kinds and features, and a turn-end `Stop` hook asks once about a document without a place (off switches: `defaults.documentSuggestions`, `defaults.documentTurnCheck`). Other agents register files with `add`, or the daily scan finds them. How to use it: [`plugin/skills/workspace/SKILL.md`](plugin/skills/workspace/SKILL.md); how it works: [docs/reference.md](docs/reference.md#workspace-catalog-1268).

## Coding Discipline: Karpathy Principles

Every coding task in this repo (captain, crew, and direct edits) follows [`plugin/skills/karpathy-principles/SKILL.md`](plugin/skills/karpathy-principles/SKILL.md):

1. **Think before coding** — surface assumptions and tradeoffs; ask if ambiguous
2. **Simplicity first** — no speculative abstractions, no impossible-case error handling
3. **Surgical changes** — every changed line traces to the request; no drive-by refactors
4. **Goal-driven execution** — define verifiable success criteria before implementing

## Reporting squadrant bugs

Any session tells of one with `squadrant patrol report "<what happened>"`, so that it is in Patrol's list whether or not it is filed.

**Captain** (interactive — can search, decide, and file): If you or a crew hit an error or behavior that looks like a defect in *squadrant itself* — a `squadrant`/`squadrantd` command throwing a stack trace through `dist/`/`packages/`, a daemon/socket crash (`ECONNREFUSED`/`EADDRINUSE`), an `ENOENT` or wrong path in a path squadrant computed, a state-machine invariant throw, or a lifecycle signal that should have fired and didn't — and it is **not** one of the noise cases below, then search `tu11aa/squadrant`:

```
gh issue search --repo tu11aa/squadrant --state all "<short signature>"
```

- **Already fixed** in a release newer than the running version? → tell the user to update (`npm i -g squadrant@latest`); don't file.
- **Open duplicate?** → don't file; optionally mention "+1, already tracked as #NNN."
- **New?** → offer the user a one-line **y/n** to file (semi-auto — prompt, don't nag). On yes, file with title `[agent-report] <signature>`, label `bug`, and a body containing what happened, best-effort repro, environment (squadrant version + agent + version + OS + node), and a **redacted** error excerpt (banner + top few stack frames only — strip tokens like `ANTHROPIC_API_KEY`/`gh[pousr]_…`/Telegram `\d+:…`, and rewrite `/Users/<name>/…` → `~`).
- If the fix looks small, offer to draft a **PR** instead of / in addition to the issue (see `CONTRIBUTING.md`).

**Never file** (noise — the failures you hit most are not squadrant defects):
- transient model-infra: `API Error: 529`, `Overloaded`, `429`, `retrying 7/10`, `retries exhausted`
- network: DNS/timeout/TLS to the model API
- user/config error: bad project name, a token the user must set, not-a-git-repo
- expected failure: a red TDD test, a lint/type error in the crew's *target* repo
- known flakiness: the relay-proxy tests (baseline = 3 fails)

When any signal is ambiguous, **don't file** — silence beats spam. Cap: at most one new issue per session by judgment; recurring known bugs get a mention, not a re-file.

**Crew** (headless — can't prompt the user, so it routes up): If a task failed because of a defect in *squadrant itself* (not infra/config/an expected failure), say so in your `signal blocked`/`done` message so the captain can check the repo and file it. **Don't file from the crew.**
<!-- squadrant:end -->
