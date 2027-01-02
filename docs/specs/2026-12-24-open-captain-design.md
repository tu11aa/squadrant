# Captain without a task, and entry skills in every Claude session

Date: 2026-12-24. Status: built ([#1317](https://github.com/tu11aa/squadrant/issues/1317)).
How to use it: [reference](../reference.md#a-captain-without-a-task-1317). Picture: [commander diagram](../diagrams/2026-12-24-commander.html), scene "a captain without a task".

## Problem

The operator opens an ordinary Claude session next to the commander and starts to brainstorm. Halfway they want the project's rules, wiki and captain skills. That session has no squadrant skill at all, and the only way in, `task take`, needs a task and a project that runs the commander.

## Decisions

1. **Only the entry skills go into every session** (`join`, `take-task`). The full set costs about 2,100 tokens in sessions that have nothing to do with squadrant; these two cost about 180. The rest comes with the role.
2. **They get there as a plugin folder linked into `~/.claude/skills/`.** Claude Code loads it without a flag or an install. The plugin keeps the name `squadrant`, so names stay `/squadrant:…`, and `--plugin-dir` wins over it, so nothing shows twice. Single links per skill lose the prefix and show twice; a marketplace install has an update path of its own. The folder has no hooks: squadrant's module must not run in a session that is not squadrant's.
3. **A captain without a task is a side session with role `captain`.** Records, names, messages and resume exist there. Not a second captain of the project: mailbox, compact and restart key on `captain:<project>`, so two would get each other's messages.
4. **It starts no crews and changes no code.** Crew reports go to the project's captain or to the task that started the crew; it is neither. It also sits in a shared folder. Both come with a task.
5. **The conversation comes along by a restart in place, not by a summary.** A summary loses what was rejected and why. A handoff file is the route where a restart is not possible: other agents, and a captain opened by the commander.
6. **A worktree comes with the task.** The one the task has, else a new one; prepared before the old process is ended, so the tab is never an empty shell for minutes. This holds for every session that takes a task. Before, such a session stayed in the main checkout and its role text asked it to make a worktree.
7. **It does not ask if the commander is on.** The restart is the captain restart, keyed `side:<project>/<name>` instead of `<project>/<task>`.
8. **It keeps its model** (t73, 2027-01-02). The restart used to take the configured captain model, so a brainstorm on Fable went on with Opus. Model and thinking level are read from the conversation file at each start. A captain is never weaker than Opus: Haiku and Sonnet become Opus. Rejected: the SessionStart hook (its payload has no model), the arguments of the process (absent unless a flag was typed), and a field on the record (old after `/model`).

## Not built here

- Giving a task to an open captain from the board or the commander: the operator says it in the captain's tab.
- Crews of a captain without a task.
- Restart in place for agents other than Claude.
