---
name: done-workflow
description: Set up, change or switch off what runs before the operator is asked to review a finished squadrant task, and what runs when they mark it done (push, draft pull request, wait for CI, a review, merge). Use when asked to "set up the done workflow", "what should done do", "what runs before review", "change what done does", or after the commander asked the operator about it.
---

# What runs before review, and what "done" does, in a project

In a project that runs the commander, a task passes three stages on its way out: the local gate (squadrant's own check of the work), the steps **before review**, and the steps of **Done**. The last two are the operator's, in `<planner folder>/<project>/done.yaml`, as the lists `pre-done:` and `done:`. The planner folder is `~/squadrant/planner/` (`squadrant task workflow --project <project>` prints the exact path). This skill writes that file with the operator. The format, the variables and complete examples are in `README.md` in the planner folder; read it first.

The file decides what reaches other people. Write it only after a clear yes to the steps you showed.

## Steps

1. **Look at what is there.** `squadrant task workflow --project <project>`: lists of steps mean you are changing it, so start from the file. A file with `steps:` is the old form: that list is `done:`. If the operator already told you what they want, do not ask it again in step 3.
2. **Look at the repo**, so that you propose what fits it:
   - the base branch: `base` in `.squadrant/verify.json`; without that file, write `base:` into `done.yaml`;
   - CI: `gh pr checks <a recent PR> --required`, and the workflow files. No required checks: the wait must not use `--required`. No CI at all: no such step;
   - how earlier pull requests were merged: `gh pr list --state merged --limit 5 --json number,title,mergeCommit`, and which ways the repo allows;
   - does somebody else merge, so that a goal would stand still between its phases? Then the stack step below is worth offering;
   - who reviews, and whether a skill or a script of the operator already does a review or the request for one;
   - is the repo public? A draft pull request before review shows the work before the operator looked at it. Say so.
3. **Ask two things in one message**, each with your pick for this repo first:
   - "What should run **before you are asked to review** a task in `<project>`?" Offer: push, open a draft pull request and wait for CI; the same plus a review step; nothing.
   - "What should happen when you **mark it done**?" Offer: merge it into `<base>`; make the pull request ready and ask someone for a review; nothing, only mark it done.
4. **Show the whole file** you would write, and say in one line each what then happens without asking again ("Before review: push, draft pull request, CI. Done merges into develop."). Wait for the yes.
5. **Write it** to the path from step 1 and check it: `squadrant task workflow --project <project>`. It reads the file and runs nothing. Never run a step to try it out.
6. Say what is set, and that this skill changes it later.

`running: <command>` beside the lists is optional and runs nothing at Done: it prints the version or commit of the product that runs on this machine, so that the board and the report of Automatic can say if a goal's work runs here. Propose it only when such a command exists.

"Nothing" for both is a file with one line, `workflow: ignore`. It is usually there already. A list that is left out runs nothing.

## Which list a step belongs to

- **`pre-done:`** what should be true before the operator spends time on the work, and what finds problems early: push, a draft pull request, the wait for CI, a review by a script or an agent. When a step fails, the task's session is told and solves it; the operator is not asked, unless it is the fourth failure in a row, or a blocker of the standard review is still open after three tries.
- **`done:`** what only the operator's "done" may cause: marking the pull request ready, merging, asking a person for a review. Keep it short: after the steps before review it should take seconds.
- With steps before review the local gate no longer looks at the pull request or its checks; these steps do. So a project that has CI should wait for it in `pre-done:`.

## Rules for the steps

- `run` for everything a command can do. `session` only for what needs a skill or judgement, with a `check` that proves the result.
- Every command must be safe to run twice: after a failure all steps before review run again from the start, and "Try again" repeats the step that failed. Open a pull request only if none is open.
- Nobody can answer a command. No prompts, no editors.
- The review by a fresh agent is one standard step, `squadrant commander add-review --project <project>` (the operator's word). It runs `squadrant task review`, first under `pre-done:`, marked `review: true`; its findings are blockers, bugs or minor ones, each with its own tries, and what stays open of the bugs becomes follow-up cards. Automatic mode does not switch on without such a step. Its agent and model: `defaults.roles.reviewer` in the config, else those that built the work, else the crew's; the verdict names them.
- **Stacked pull requests**, for a project where another person merges: one more step in `pre-done:`, `run: "\"${SQUADRANT_CLI:-squadrant}\" task stack"`, marked `stack: true`. It switches on that a later phase of a goal starts from the branch of the phase before it, and puts both pull requests in one `gh stack`. Place: after the step that opens the pull request, before the wait for CI. Check first that `gh extension list` shows `github/gh-stack`, that the repository has stacked pull requests, and that the `--base` of the step that opens the pull request is `"$SQUADRANT_BASE"`. GitHub refuses `gh pr merge` in a stack, so do not offer it where `done:` merges that way. Say what it changes for the operator: a card that is done can come back by itself for a fix below it. The README beside the file has the rest.
- A review step of the operator's own exits with an error when it has findings and prints them: the end of what it printed is what the session gets.
- Variables in double quotes, always: `"$SQUADRANT_PR_TITLE"`. They hold text other people and agents wrote.
- Merge with `--match-head-commit "$SQUADRANT_SHA"`, so that only the checked commit can go in. A draft must be marked ready first: `test "$(gh pr view --json isDraft --jq .isDraft)" = false || gh pr ready`.
- Never `--admin`, never a forced push, never `--no-verify`. No step merges the base into the branch or rebases it: on a conflict the session does the merge.
- Give the wait for CI a `timeout` above its usual time.
