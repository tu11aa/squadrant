---
name: done-workflow
description: Set up, change or switch off what happens when the operator marks a squadrant task done in a project (push, pull request, wait for CI, merge, ask for a review). Use when asked to "set up the done workflow", "what should done do", "change what done does", or after the commander asked the operator about it.
---

# What "done" does in a project

In a project that runs the commander, the operator marks a task done and squadrant runs the steps in `<planner folder>/<project>/done.yaml`. The planner folder is `~/squadrant/planner/` (`squadrant task workflow --project <project>` prints the exact path). This skill writes that file with the operator. The format, the variables and two complete examples are in `README.md` in the planner folder; read it first.

The file decides what reaches other people. Write it only after a clear yes to the steps you showed.

## Steps

1. **Look at what is there.** `squadrant task workflow --project <project>`: a list of steps means you are changing it, so start from the file. If the operator already told you what they want, do not ask it again in step 3.
2. **Look at the repo**, so that you propose what fits it:
   - the base branch: `base` in `.squadrant/verify.json`; without that file, write `base:` into `done.yaml`;
   - CI: `gh pr checks <a recent PR> --required`, and the workflow files. No required checks: the wait must not use `--required`. No CI at all: no such step;
   - how earlier pull requests were merged: `gh pr list --state merged --limit 5 --json number,title,mergeCommit`, and which ways the repo allows;
   - who reviews, and whether a skill of the operator already does the request (its name goes into a `session` step).
3. **Ask one question:** "What should happen when you mark a task done in `<project>`?" Offer these, with your pick for this repo first:
   - merge it into `<base>` (push, pull request, wait for CI, merge);
   - open a pull request and stop there;
   - make the pull request ready and ask someone for a review;
   - nothing, only mark it done.
4. **Show the whole file** you would write, and say in one line what the operator's Done will then do without asking again ("Done merges into develop"). Wait for the yes.
5. **Write it** to the path from step 1 and check it: `squadrant task workflow --project <project>`. It reads the file and runs nothing. Never run a step to try it out.
6. Say what is set, and that this skill changes it later.

"Nothing" is a file with one line, `workflow: ignore`. It is usually there already.

## Rules for the steps

- `run` for everything a command can do. `session` only for what needs a skill or judgement, with a `check` that proves the result.
- Every command must be safe to run twice: "Try again" repeats the step that failed. Open a pull request only if none is open.
- Nobody can answer a command. No prompts, no editors.
- Variables in double quotes, always: `"$SQUADRANT_PR_TITLE"`. They hold text other people and agents wrote.
- Merge with `--match-head-commit "$SQUADRANT_SHA"`, so that only the checked commit can go in.
- Never `--admin`, never a forced push, never `--no-verify`.
- Give the wait for CI a `timeout` above its usual time.
