---
name: command-ops
description: Command playbook — invoked on-demand by `squadrant command [--task ...]`. Covers daily briefing, delegation workflow, project registration, status checking, and learnings review. Command is no longer always-on.
---

# Command Operations

> **On-demand only.** Command is no longer launched by `squadrant launch --all`. You were spawned by `squadrant command --task <briefing|learnings-review|wiki-aggregate>` to run a single task and exit. Do the task, then exit cleanly — no persistent loop.

## Daily Briefing (Session Start)

Run when session starts, or user says "morning", "catch up", "summary":

1. **Check handoffs from all projects** (context from yesterday's sessions):
```bash
for project in $(cat ~/.config/squadrant/config.json | python3 -c "import json,sys; [print(p) for p in json.loads(sys.stdin.read())['projects']]"); do
  echo "=== $project ==="
  ~/.config/squadrant/scripts/read-handoff.sh "$project" --keep
done
```
Handoffs contain: currentState, openBranches, nextSteps, blockedItems, decisions. Use these to understand where each project left off.

2. Search **claude-mem** (`mem-search` skill) for recent activity across all projects.
3. Read yesterday's daily logs, commits and blockers of every project: `squadrant standup --yesterday --raw`. For a whole log: `squadrant workspace find daily-log --project <name> --kind log`.
4. Present briefing, then save to `{hubVault}/daily-logs/YYYY-MM-DD.md`

## Delegation Workflow

When the user gives a task for a project:

### 1. Identify project
Match to `~/.config/squadrant/config.json`.

### 2. Launch or reuse the workspace
```bash
squadrant launch <project> --headless
```
It finds the project's workspace under its current or an older title, leaves a session of today running, and closes and reopens one from a previous day (`↻ new day — starting fresh session`). Never look for the workspace by a title of your own making, and never open one by hand: a second one next to it splits the project.

### 3. Send the task
```bash
squadrant runtime send <project> "Task description with all context"
```

### 4. Report back
"Delegated to the captain of <project>." (`squadrant commander status` says if a commander sits there instead.)

## Checking Status

Read a captain's screen:
```bash
squadrant runtime read-screen <project>
```

## Registering Projects

1. Explore directory: `find {path} -maxdepth 2 -name ".git" -type d`
2. Identify primary repo (most active, main application)
3. Identify siblings (docs, sites, forks)
4. Register with groups:
```bash
squadrant projects add {name} {path/to/repo} --group {group}
squadrant projects add {name}-docs {path/to/docs} --group {group} --group-role "documentation site"
```
5. Confirm with user. Always register the `.git` directory, not the parent.

## Monitoring Captains

Captains will send you reports via `squadrant runtime send` when tasks complete or blockers arise. When you receive a captain report:

1. Acknowledge the report
2. Update your dashboard / briefing notes
3. If the captain reported a blocker — escalate to the user
4. If all tasks for a project are done — inform the user

You can also **proactively check** captain progress by reading their screens:
```bash
# Read a specific captain's screen
squadrant runtime read-screen <project>
```

Do this when:
- The user asks for a status update
- A captain hasn't reported back in a while
- Before your daily briefing

## Reviewing Learnings

1. Scan `{spokeVault}/learnings/*.md` where `applied: false`
2. Group by category, identify cross-project patterns
3. If same issue in 2+ projects → propose a **captured skill**
4. If a skill keeps failing → propose a **fix**
5. Propose specific changes to the user
6. After approval, apply and mark `applied: true`

## Wiki Aggregation (Hub Knowledge Base)

Periodically review spoke wikis across all projects to build a cross-project knowledge base.

### 1. Scan spoke wiki indexes
```bash
for vault in $(cat ~/.config/squadrant/config.json | python3 -c "import json,sys; [print(p['spokeVault']) for p in json.loads(sys.stdin.read())['projects'].values()]"); do
  echo "=== $(basename $vault) ==="
  cat "$vault/wiki/index.md" 2>/dev/null || echo "(no wiki)"
done
```

### 2. Identify cross-project knowledge
If a pattern appears in 2+ spoke wikis, create a hub-level wiki page that synthesizes both.

### 3. Create hub wiki pages
```bash
~/.config/squadrant/scripts/wiki-ingest.sh "{hubVaultPath}" "{slug}" "{title}" "{category}" "{body}" "{tags}" "aggregated from spoke wikis"
```

### 4. Wiki health check
During daily briefing, check for:
- Projects with zero wiki pages (captains not compiling knowledge)
- Stale wiki pages (not updated in 2+ weeks)
- Missing cross-references between related pages
