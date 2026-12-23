# Operator cockpit: live feed + organizer (DRAFT, in discussion)

- **Status:** DRAFT. Brainstorm paused 2026-12-09 for a machine restart. Not approved; nothing decided unless marked *(Operator)*.
- **Side session:** cockpit-design.
- **Epics:** #1187 (operator cockpit), #1200 (web dashboard catch-up), #893 (knowledge architecture). Parent storage spec: [2026-11-12-knowledge-storage-model-design.md](2026-11-12-knowledge-storage-model-design.md).
- **Outputs still to write:** this spec (full version) and `docs/diagrams/2026-12-07-cockpit-feed.html` (interactive: flow player + hover details).

## 1. What the operator wants (settled)

1. *(Operator, 12-07)* A cockpit with live status so the operator does not have to ask the captain "where are we". Hooks and triggers append entries to a file (tasks with done/doing/todo, status, decisions, blockers, events); any UI reads it. Data path first, UI form secondary. Separate from the thread pane (#1196).
2. *(Operator, 12-08, scope widened)* "I'm not a tidy person. Handoffs, decisions, wiki, documents, communications, ideas and artifacts are saved anywhere, under any rules, and I don't manage them. I need a UI to manage and EDIT them and watch their status: not a board only, an organization." The live feed becomes one part (the status/event layer) of an operator organizer across projects.

## 2. Findings from recon (verified on disk 2026-12-08)

### 2.1 Building blocks that already exist
- **Reader prototype:** session-board spike on branch `crew/thread-pane` (`spike/session-board/hooks/register.tsx`) polls `board.json` mtime every 2s and renders tasks/blockers in a Claude Code pane.
- **Write pattern to copy:** status observer (`packages/core/src/daemon/status-observer.ts`): `status/incidents.jsonl` append-only log rotated at 1 MB + `status/current.json` atomic snapshot rebuilt from the log when corrupt.
- **Daemon tap for crew events:** `onEvent(record, event)` in `packages/core/src/daemon/reduce.ts:592`, called for every applied ControlEvent.
- **Unused task store:** `squadrant work` (`packages/core/src/work-store.ts`, `WorkItem` in `packages/shared/src/types/work.ts`, spec 2026-07-29-persisted-work-tracking). Shipped, never used (`~/.config/squadrant/work` does not exist). Must be absorbed or retired, never a third task system.
- **Web dashboard** already streams over SSE (`packages/web/src/web-server.ts`, `/events`, `/logs`).
- **Hooks:** squadrant installs PreToolUse (unmatched, sees every tool) but no PostToolUse (only PostToolUseFailure). Claude Code task tools hand out ids only after the call, and the captain does not use them today (it hand-writes board.json). → hook capture of the captain's task list is a later, optional, Claude-only enrichment; explicit `squadrant board …` CLI + MCP writes are the agent-neutral path.

### 2.2 Inventory: where each kind of item lives today (squadrant project unless noted)

| Kind | Where today | Notes |
|---|---|---|
| Tasks / status | `board.json` (hand-written), `handoff.json` + `handoffs/`, claude-mem work-state lists, `squadrant work` store | 4 task lists; `squadrant work` empty |
| Decisions | `artifacts/decision-log.md`, handoff `decisions`, `board.json` decisions, KB `shared/decisions/`, thread decision records | 5 places |
| Follow-ups / ideas | `artifacts/backlog.md`, handoff `nextSteps`, GitHub issues | no status lifecycle |
| Reports / docs | `artifacts/` root, `reports/`, `crew-reports/`, `research/`, `review-guides/`, `briefs/`, `specs/`, `daily-logs/`; repo `docs/specs` (4 untracked) and `docs/superpowers/specs` | same kind in 3–4 places |
| Session records | `captain-sessions.jsonl`, `side-handoffs/`, `~/.local/state/squadrant/<p>/side/`, `threads/`, inbox logs + `receipts.jsonl` | machine-written |
| Knowledge | `~/squadrant/kb` (rules, shared/decisions, `_user/profile`), `kb-work`, native memory, claude-mem | own review queues (`knowledge review`, `profile review`) |
| Hub vault `~/squadrant-hub/spokes` | learnings 2 + 3 files, everything else empty | effectively dead |
| Junk | 22 leaked dev/test project dirs in `~/squadrant/workspace` (one `captain-sessions.jsonl` each) | dev daemon writes into the real workspace (known bug) |
| Scale | one project workspace: ~5,700 artifact files, ~5,300 in one work folder; another ~2,400 | cannot be tidied by hand |
| Elsewhere | GitHub issues/PRs, Telegram / peer messages, `~/squadrant/archive` | |

### 2.3 Key finding
The knowledge storage model spec (2026-11-12, brainstormed with the operator) already decides *where* each kind belongs: KB = permanent, workspace = expiring by retention class (scratch / evidence / report / permanent) with promotion when something cites a file; decisions with tiers and provenance links. Mostly not built (#980, #981, #983). **Proposal:** the cockpit does not redesign storage. It is the missing front end of that model: one index over the files (files stay the source of truth, never a second copy), a status lifecycle per kind, edit in place, tidy actions, and the live feed as one panel.

## 3. Draft model (proposal, not agreed)

- **Item kinds** (draft): task, decision, idea/follow-up, blocker, report/doc, brief, handoff, session, knowledge item (rule/profile/wiki — surfaced, edited through their own review flows).
- **Lifecycle per kind** (draft): task/idea `idea → planned → doing → done | dropped`; decision `proposed → accepted → superseded`; blocker `open → resolved`; doc by retention class `scratch → report → promoted | archived`.
- **Common fields:** id, kind, project, title, status, owner (the operator / captain / crew), links (issue, PR, file, source), session tag, timestamps.
- **Source of truth stays in files;** the cockpit keeps an index (derived, rebuildable) + an append-only event log.

## 4. Live feed layer (from the first discussion)
- Per project: `feed.jsonl` (append-only, rotated) + `snapshot.json` (derived, atomic). Exact location TBD (state dir vs workspace).
- Writers: daemon (crew lifecycle via `onEvent`, PRs via the GitHub reactor, operator-waiting blockers, mailbox receipts); explicit captain writes for tasks/decisions/plans via `squadrant board …` CLI + MCP tool (works for non-Claude captains); hooks (AskUserQuestion → blocker; task-tool capture later, optional).
- Reader contract: read snapshot, then tail the log from the snapshot's sequence number. Same contract for a Claude Code pane, a TUI and the web dashboard.

## 5. Open questions (asked of the operator, not yet answered)

1. **Board lifetime: A (per captain session) vs B (durable per project, session as a tag).** Recommendation: **B**. In the organizer model B is clearly right: tasks/ideas outlive sessions, it serves the cross-project Now board (#1187), and it absorbs `squadrant work` + board.json + claude-mem lists into one task kind. Needs the operator's confirmation.
2. **Tidy for the operator (with approval) vs tools only.** Recommendation: **tidy for the operator with approval** — a sweep (daemon or captain) finds duplicates, misplaced reports, expired scratch, decisions only living in a handoff, leaked dev dirs; it proposes moves/archives/merges as a batch; the operator ticks approve/reject in the cockpit. Nothing moves without the operator's OK. Alternative: browse/search/edit/archive/move buttons only (simpler, the mess returns).

## 6. Next steps after resume
1. Get the operator's answers to §5.
2. Lay out approaches (UI home: web dashboard vs Claude pane vs TUI; index build: daemon-maintained vs on-demand scan).
3. Write the full spec + interactive diagram; builder check; side handoff to the captain.
