// The guide beside the operator's planner documents, and the one question about it. squadrant owns the README and
// keeps it current; the `done.yaml` files are the operator's.
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomicSync } from "@squadrant/shared";

export const README = `# Planner documents

squadrant writes this file and keeps it current, so do not edit it. Everything else here is yours.

| What | Where |
|---|---|
| Goals | \`goals/\` |
| What Done does in a project | \`<project>/done.yaml\` |
| A task's own copies: brief, result, messages, pull request text | \`<project>/tasks/<id>/\` |
| Daily logs | \`<project>/daily/\` |

## What Done does

When you mark a task done, squadrant runs the steps in the project's \`done.yaml\`, one after the other. The card stands dashed in the Done column until the last one is through. Then the task is done and its session closes.

The easy way to set it up or change it: say "set up the done workflow" in a session of the project. It asks what you want and writes the file.

No file, or a file that says \`workflow: ignore\`: Done only marks the task done.

### Example: a project of your own, merge at once

\`\`\`yaml
steps:
  - name: Push the branch
    run: git push -u origin HEAD
  - name: Open the pull request
    run: |
      test "$(gh pr view --json state --jq .state 2>/dev/null)" = OPEN ||
        gh pr create --base "$SQUADRANT_BASE" --title "$SQUADRANT_PR_TITLE" --body-file "$SQUADRANT_PR_BODY"
  - name: Wait for CI
    # GitHub needs a moment after a push before it lists the checks.
    run: |
      for i in 1 2 3 4 5 6 7 8 9 10 11 12; do
        gh pr checks --required 2>&1 | grep -q "checks reported" || break; sleep 5
      done
      gh pr checks --required --watch --fail-fast
    timeout: 30m
  - name: Merge
    run: |
      test "$(gh pr view --json isDraft --jq .isDraft)" = false || gh pr ready
      gh pr merge --merge --match-head-commit "$SQUADRANT_SHA"
\`\`\`

### Example: a team project, ask for a review

\`\`\`yaml
steps:
  - name: Push the branch
    run: git push -u origin HEAD
  - name: Open a draft pull request
    run: |
      test "$(gh pr view --json state --jq .state 2>/dev/null)" = OPEN ||
        gh pr create --draft --base "$SQUADRANT_BASE" --title "$SQUADRANT_PR_TITLE" --body-file "$SQUADRANT_PR_BODY"
  - name: Ready, and ask for a review
    session: |
      Mark this pull request ready, request the usual reviewer, and send them a short message.
      Show me the message before you send it.
    check: test "$(gh pr view --json isDraft --jq .isDraft)" = false
\`\`\`

### The file

\`steps:\` is the list. \`base: <branch>\` beside it names the branch the work goes into; without it squadrant takes the one in \`.squadrant/verify.json\`, else the shared branch (the remote's default, develop, main, master) the work is nearest to. When two are equally near, it asks for \`base:\`.

### A step

| Field | Meaning |
|---|---|
| \`name\` | What the card shows |
| \`run\` | A shell command. It runs in the task's worktree. Exit 0 means it worked. Nobody can answer it, so it must not ask |
| \`session\` | Instead of \`run\`: an instruction for the task's session, for work that needs a skill or judgement. The session reports when it is done, and can ask you |
| \`check\` | Only with \`session\`: a command that proves the result |
| \`timeout\` | \`90s\`, \`30m\`, \`2h\`. Without it a command has 10 minutes |

A command can use these variables. Always put them in double quotes.

| Variable | Value |
|---|---|
| \`SQUADRANT_PROJECT\`, \`SQUADRANT_TASK\` | The project and the task id |
| \`SQUADRANT_BRANCH\`, \`SQUADRANT_BASE\` | The task's branch, and the branch it goes into |
| \`SQUADRANT_SHA\` | The commit that was checked when the work was reported finished |
| \`SQUADRANT_PR\` | The address of the open pull request, or of the one these steps merged; else empty |
| \`SQUADRANT_PR_TITLE\`, \`SQUADRANT_PR_BODY\` | The title, and a file with the body, as the session wrote them. Empty when it wrote none because a pull request was open already |

### When a step fails

The card goes to "Waiting for you" with the end of the output. "Try again" goes on from that step and reads the steps that are not done yet from the file again, so you can correct it first. Write each command so that it can run twice. "Redo" sends the work back to its session. "Just mark done" leaves the steps out.

No step runs when the branch is not as it was checked: other commits, files that are not committed, another branch. Send the work back then, and it is checked again. Only a \`session\` step may add commits. Nothing ever runs from develop, main, master, the remote's default branch or the base itself.

When the pull request of the branch is merged already, with exactly the checked commit, there is nothing to run and the task is done.

### Test your file

\`squadrant task workflow --project <project>\` reads the file and shows the steps. It runs nothing.

## When a task may wait for your Done

A session can report its work finished only when it is committed, \`squadrant verify\` is green for that commit (in a project that uses it), it was checked on the running product or the session says why not, and the checks of its pull request passed, if there is one. Work without commits, such as research, is not checked and runs no steps.
`;

/** What the commander is told, once per project. */
export const ASK_ABOUT_DONE = `This project has no Done workflow yet: marking a task done only marks it done. Ask the operator once, now or with your next answer: "What should happen when you mark a task done here?" Offer: merge it into the base branch; open a pull request; make the pull request ready and ask someone for a review; nothing. If they choose one, use the skill squadrant:done-workflow to write the project's done.yaml (this is the one file you may write). If they say nothing about it or "nothing", do nothing: the choice is recorded as "ignore" already, and they are not asked again.`;

export function writeReadme(docsRoot: string): void {
  const file = join(docsRoot, "README.md");
  try { if (readFileSync(file, "utf-8") === README) return; } catch { /* not there */ }
  mkdirSync(docsRoot, { recursive: true });
  writeFileAtomicSync(file, README);
}
