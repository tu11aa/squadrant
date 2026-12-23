---
name: side-session
description: Spawn and manage side-sessions (research/debug) — dedicated fresh-context tabs off the captain's daemon lifecycle. Use when you want to research a topic, discuss an idea, or debug without polluting captain context.
---

# Side-Sessions

A side-session is a dedicated tab with **fresh context** running the captain model (opus), loaded with a role-specific template. It runs **outside the crew/daemon lifecycle** — no `CREW IDLE/DONE` noise back to the primary captain. Its only upward signal is an explicit, user-confirmed structured handoff.

## Spawn a side-session

```bash
# Research a topic, discuss an idea, produce a spec or GH issue
squadrant side spawn <project> "<topic>" --role research

# Debug a bug in an isolated scratch worktree
squadrant side spawn <project> "<topic>" --role debug
```

Options:
- `--name <name>` — custom tab name (default: auto `side-N`)
- `--direction <tab|right|down|left|up>` — placement (default: tab)
- `--agent <claude|opencode>` — agent to use (default: claude)
- `--topic-file <path>` — read topic from a file

## Manage side-sessions

```bash
squadrant side list <project> [--all]                       # live tabs + unfinished sessions (--all: finished too)
squadrant side send <project> <name> "<follow-up>"          # send a follow-up turn
squadrant side resume <project> <name>                      # reopen an unfinished session (its tab was closed)
squadrant side done <project> <name>                        # mark finished without a handoff (never auto-resumed)
squadrant side close <project> <name>                       # close when done (also marks it finished)
```

A side session stays **open** until it is ended on purpose: its handoff is sent, or `side close` / `side done` runs. Closing the tab by hand or closing the workspace does not finish it; `squadrant launch <project>` resumes unfinished sessions with their context when it recreates the workspace (opt out: `defaults.sideAutoResume: false`).

## Role: research

**Can:** Read code/docs, run read-only commands, create GH issues, write specs/plans.
**Cannot:** Edit source code, spawn crews, merge/ship changes.

For an idea, feature, tool or way of working, it loads `squadrant:research` first: what already exists, then options that build on your idea.

The session works in fresh context and produces artifacts (specs, GH issues, analysis). When done, it asks the user to confirm before sending a structured handoff to the primary captain.

## Role: debug

**Can:** Read code/docs, run code and tests, edit source — but **scratch only** in its isolated worktree (instrumentation, logging, a failing test to pinpoint the root cause).
**Cannot:** Edit source outside the scratch worktree, spawn crews, merge/ship changes.

The debug role creates an isolated scratch git worktree on spawn. Edits made there are never shipped — the draft patch lives on the scratch branch and is referenced in the handoff for a crew to implement cleanly. Close prunes the scratch worktree.

### Bug intake (required first step)

Before instrumenting, the debug session gathers from the user:
1. Repro steps
2. When/where the bug appears
3. Expected vs actual behavior
4. Recent changes that could be related

If the topic already contains all of this, it confirms and proceeds. Otherwise it asks.

## Handoff workflow

```
1. Side session produces a result (root cause / artifact).
2. Session asks: "Notify the primary captain now? (y/n)"
3. On yes:
   - Writes the full report into the project's workspace: `record-side-handoff.sh <workspace> <topic> <role> "<summary>" - <<'SIDE_REPORT'` (the script asks `squadrant workspace new` for the path and prints it)
   - Sends: squadrant runtime send <project> "🗒 Side handoff [<role>] — <topic> ..."
4. Primary captain receives handoff delivered daemon-direct via cmux (#332).
5. Captain does NOT auto-spawn a crew — waits for user's go.
```

### Structured handoff format (research)

```
🗒 Side handoff [research] — <topic>
Summary: <one-line summary>
Artifacts: <gh issue #NNN | spec: path/to/file.md | …>
Next: <recommended next action>
Report: <the path the script printed>
```

### Structured handoff format (debug)

```
🗒 Side handoff [debug] — <topic>
Root cause: <one-line root cause>
Artifacts: <failing test path | instrumentation: <file> | draft patch: scratch branch crew/<name> | issue #NNN>
Next: <what a crew should implement to fix this>
Report: <the path the script printed>
```

### The full report

The message above stays short; the report holds the whole result, so the operator can find later what was decided and where the documents are. Write it in plain words, not as a transcript, and leave out a section with nothing in it.

- Research: Decided (each decision with its reason, and who decided), Findings, Rejected options, Documents and issues (path or link, one line on each), Open questions, Next step.
- Debug: Root cause, Evidence, How to reproduce, Rejected causes, Documents, patches and issues, Next step.

## Spawn by the primary captain

When the user asks you to start a side session, spawn one:

```bash
# Research
squadrant side spawn <project> "<the research question or topic>" --role research

# Debug — creates a scratch worktree; pruned automatically on close
squadrant side spawn <project> "<the bug description>" --role debug
```

Note the session name from the output (e.g. `side-1`) and tell the user they can steer it with:

```bash
squadrant side send <project> side-1 "<follow-up>"
squadrant side close <project> side-1
```

When the session completes, its handoff is delivered daemon-direct via cmux (#332) with the `🗒 Side handoff` prefix.

## Key invariants

For claude, the topic reaches the session as its launch-time init prompt (a real user turn, file `<stateRoot>/<project>/side/<name>/init.md`), not as a pasted message; other agents keep the pane first turn.

`squadrant side spawn` does **NOT** create a daemon task record. There is no `CREW IDLE/DONE` event for side-sessions. The only signal path is the explicit `squadrant runtime send` the side-session sends on user confirmation.

`squadrant side close` on a debug session automatically prunes its scratch worktree (the branch is preserved so the draft patch survives). `side resume` recreates a pruned scratch worktree from that branch.

Each side session has a record at `<stateRoot>/<project>/side/<name>/record.json` (role, topic, agent, cwd/branch, claude session id, open/finished). Claude sessions resume with `claude --resume <id>`; other agents cannot be resumed yet and are refused clearly.
