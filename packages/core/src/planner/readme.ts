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
| Reports of automatic mode, one per run | \`<project>/runs/\` |

## Before review, and Done

A task passes three stages on its way out. The project's \`done.yaml\` says what the second and the third do.

| | 1. Local gate | 2. Before review (\`pre-done:\`) | 3. Done (\`done:\`) |
|---|---|---|---|
| Starts when | the session reports its work finished | the local gate passed | you mark the task done |
| Does | checks the work on this machine | your steps: push, open a draft pull request, wait for the checks, a review | your steps: merge |
| The card | In progress | dashed in "Waiting for you", with the steps; it does not count there yet | dashed in the Done column, with the steps |
| Passed | the steps before review start | the card turns solid: now you are asked to look at it | the task is done and its session closes |

The easy way to set it up or change it: say "set up the done workflow" in a session of the project. It asks what you want and writes the file.

No file, or a file that says \`workflow: ignore\`: nothing runs before review, and Done only marks the task done. A list you leave out runs nothing.

### Example: a project of your own, checks first, merge at Done

\`\`\`yaml
base: develop
pre-done:
  - name: Push the branch
    run: git push -u origin HEAD
  - name: Open a draft pull request
    run: |
      test "$(gh pr view --json state --jq .state 2>/dev/null)" = OPEN ||
        gh pr create --draft --base "$SQUADRANT_BASE" --title "$SQUADRANT_PR_TITLE" --body-file "$SQUADRANT_PR_BODY"
  - name: Wait for CI
    # GitHub needs a moment after a push before it lists the checks.
    run: |
      for i in 1 2 3 4 5 6 7 8 9 10 11 12; do
        gh pr checks --required 2>&1 | grep -q "checks reported" || break; sleep 5
      done
      gh pr checks --required --watch --fail-fast
    timeout: 30m
done:
  - name: Merge
    run: |
      test "$(gh pr view --json isDraft --jq .isDraft)" = false || gh pr ready
      gh pr merge --merge --match-head-commit "$SQUADRANT_SHA"
\`\`\`

So the pull request and its checks are there before you look, a conflict shows early, and Done takes seconds.

### Example: a review before you look

A reviewer with fresh eyes fits as a step before review. As a command it exits with an error when it has findings, and what it printed goes to the task's session:

\`\`\`yaml
pre-done:
  - name: Review
    run: ./scripts/review.sh "$SQUADRANT_BASE"
    timeout: 20m
\`\`\`

### The standard review step

\`squadrant commander add-review --project <project>\` puts it first under \`pre-done:\` and keeps the file as it was in \`done.yaml.bak\`:

\`\`\`yaml
pre-done:
  - name: Review by a fresh agent
    run: "\\"\${SQUADRANT_CLI:-squadrant}\\" task review"
    timeout: 20m
    review: true
\`\`\`

A fresh agent without a tab reads the diff against the base, the card, its "done when", its plan and the recorded decisions. It fails the step only for a requirement that is not met or a real defect. It is \`defaults.roles.reviewer\` in the config, else the agent and model that built the work (Claude, Codex or OpenCode), else the crew's. Its verdict line names it, and says when it is weaker than the builder's.

The first review reads the whole diff; a large one is split by file between several agents. The next one checks whether the earlier findings are solved and reads only what changed since, starting from the notes of the one before. After a rebase everything is read again. What you let pass has to stand on the card: the review follows the card.

### Example: a team project, ask for a review at Done

\`\`\`yaml
pre-done:
  - name: Push the branch
    run: git push -u origin HEAD
  - name: Open a draft pull request
    run: |
      test "$(gh pr view --json state --jq .state 2>/dev/null)" = OPEN ||
        gh pr create --draft --base "$SQUADRANT_BASE" --title "$SQUADRANT_PR_TITLE" --body-file "$SQUADRANT_PR_BODY"
done:
  - name: Ready, and ask for a review
    session: |
      Mark this pull request ready, request the usual reviewer, and send them a short message.
      Show me the message before you send it.
    check: test "$(gh pr view --json isDraft --jq .isDraft)" = false
\`\`\`

### Stacked pull requests, when somebody else merges

A goal need not stand still until the pull requests of a phase are merged. With one more step, marked \`stack: true\`, a card of a later phase starts from the branch of the card before it, and both pull requests stand in one stack ([gh stack](https://github.com/github/gh-stack), a preview feature of GitHub) that goes into the base:

\`\`\`yaml
pre-done:
  # review, push and "Open a draft pull request" come first, as above
  - name: Put it in the stack
    run: "\\"\${SQUADRANT_CLI:-squadrant}\\" task stack"
    stack: true
  # then the wait for CI: checks that only run for pull requests into the base start for an upper one when it is in the stack
\`\`\`

It needs \`gh extension install github/gh-stack\` on this machine and stacked pull requests switched on for the repository. The step does nothing for a card that builds on no other one, and marks nothing ready. The mark is the whole switch: without it nothing here applies.

- **A stack is one line.** Cards of the first phase still run side by side; a later card then waits until only one of them is not merged, and says so. \`goal order\` tells you when you write such a plan. Later cards of one phase run one after the other while something below them is not merged. A card that you pull back to the backlog holds nobody; started again, it goes on top of what was built before it meanwhile.
- **\`SQUADRANT_BASE\`** is the branch below while that one is not merged, so the review, the conflict check and the pull request see only the card's own changes. \`SQUADRANT_TRUNK\` is always the branch the whole stack goes into.
- **A fix on a lower one** goes up by itself: when its steps passed, the session of the card above merges it in, verifies and reports again. Never a rebase, never a forced push. A card that is done already comes back for this and is done again after it; the steps of Done do not run a second time.
- **When the lower one is merged**, the card above goes into the base. After a squash or a rebase its session takes the new commit in first, and before that what the lower one had more than it when it was merged.
- **A follow-up** that you move into the goal goes onto the pull request it came from while that is not merged.
- **Merging:** the button on GitHub or \`gh stack merge\`. GitHub refuses \`gh pr merge\` for a pull request in a stack, so a \`done:\` list that merges with it does not go together with this step.

### The file

\`pre-done:\` and \`done:\` are the two lists. \`steps:\` is the old name of \`done:\` and still works. \`base: <branch>\` beside them names the branch the work goes into; without it squadrant takes the one in \`.squadrant/verify.json\`, else the shared branch (the remote's default, develop, main, master) the work is nearest to. When two are equally near, it asks for \`base:\`.

\`running: <command>\` is optional: a command that prints the version or commit of the product that runs on this machine, for example \`curl -s localhost:3000/version\`. It runs in the project's folder, every five minutes while a goal is in the run of Automatic, and must be quick and change nothing. With it the goal and the report say if the work runs here; without it they say "not known".

The steps before review do not run for work without commits, nor for a crew of a captain: its work goes to its captain.

### A step

| Field | Meaning |
|---|---|
| \`name\` | What the card shows |
| \`run\` | A shell command. It runs in the task's worktree. Exit 0 means it worked. Nobody can answer it, so it must not ask |
| \`session\` | Instead of \`run\`: an instruction for the task's session, for work that needs a skill or judgement. The session reports when it is done, and can ask you |
| \`check\` | Only with \`session\`: a command that proves the result |
| \`timeout\` | \`90s\`, \`30m\`, \`2h\`. Without it a command has 10 minutes |
| \`review\` | \`true\` on the step under \`pre-done:\` that is the review by a fresh agent. Automatic mode says "done" in your place and does not switch on without one |
| \`stack\` | \`true\` on the step under \`pre-done:\` that puts the pull request in the stack of its goal. A later phase then starts before the merge |

A command can use these variables. Always put them in double quotes.

| Variable | Value |
|---|---|
| \`SQUADRANT_PROJECT\`, \`SQUADRANT_TASK\` | The project and the task id |
| \`SQUADRANT_BRANCH\`, \`SQUADRANT_BASE\` | The task's branch, and the branch it goes into; in a stack, the branch below |
| \`SQUADRANT_TRUNK\` | The branch the work goes into in the end; the same as \`SQUADRANT_BASE\` outside a stack |
| \`SQUADRANT_SHA\` | The commit that was checked when the work was reported finished |
| \`SQUADRANT_PR\` | The address of the open pull request, or of the one these steps merged; else empty |
| \`SQUADRANT_PR_TITLE\`, \`SQUADRANT_PR_BODY\` | The title, and a file with the body, as the session wrote them. Empty when it wrote none because a pull request was open already |

### When a step fails

The same before review and at Done: the task's session is told, with the step, the end of its output, the file with all of it, and the files that conflict when the base moved. The card is In progress again and says what is being solved. The session solves it and reports finished again; then the local gate and the steps before review run from the start. Write each command so that it can run twice.

After a failed Done your word stands: when the work passed again, Done goes on by itself. Send the work back, drop it or move the card, and you are asked again.

You decide only when the session cannot: it asks or gives up, a step it was given itself failed, or a step failed the fourth time in a row: its session solves up to three, and at the fourth it changes nothing, explains it in its tab and waits for your answer. A review counts for itself: its findings are blockers, bugs or minor ones. Minor ones are only written down. A blocker or a bug goes back to the session, three times each; a bug that is still open then gets a card of its own in the backlog and the work goes on, a blocker waits for you. After five reviews nothing goes back any more. Every review is a file on the card, \`review-<n>.md\`. Whatever waits for you is in "Waiting for you", with what stopped. "Try again" goes on from that step and reads the steps that are not done yet from the file again, so you can correct it first. "Redo" sends the work back to its session. "Just mark done" leaves the steps out.

No step runs when the branch is not as it was checked: other commits, files that are not committed, another branch. Only a \`session\` step may add commits. Nothing ever runs from develop, main, master, the remote's default branch or the base itself.

When the pull request of the branch is merged already, with exactly the checked commit, there is nothing to run.

### Conflicts with the base

squadrant looks for a conflict when the work is reported finished, before the first step of each list, after a step failed, and while a card waits for you: every five minutes, and right after another task's Done went through. It asks git only and changes nothing in the worktree. On a conflict the session merges the base into its branch and reports again. It never rebases and never forces a push.

### Test your file

\`squadrant task workflow --project <project>\` reads the file and shows both lists. It runs nothing.

## The local gate

A session can report its work finished only when it is committed, \`squadrant verify\` is green for that commit (in a project that uses it), it was checked on the running product or the session says why not, and it does not conflict with the base. In a project without steps before review, the checks of its pull request must have passed too, if there is one; with them, those steps push and wait for the checks. What the gate misses is told to the session and stands on the card. Work without commits, such as research, is not checked and runs no steps.
`;

/** What the commander is told, once per project. */
export const ASK_ABOUT_DONE = `This project has no Done workflow yet: nothing runs before the operator is asked to look at finished work, and marking a task done only marks it done. Ask the operator once, now or with your next answer: "What should run before you are asked to review a task here, and what when you mark it done?" Offer: before review, push it, open a draft pull request and wait for the checks, then merge at Done; only merge at Done; make the pull request ready and ask someone for a review; nothing. If they choose one, use the skill squadrant:done-workflow to write the project's done.yaml (this is the one file you may write). If they say nothing about it or "nothing", do nothing: the choice is recorded as "ignore" already, and they are not asked again.`;

export function writeReadme(docsRoot: string): void {
  const file = join(docsRoot, "README.md");
  try { if (readFileSync(file, "utf-8") === README) return; } catch { /* harmless: it is not there yet and is written below */ }
  mkdirSync(docsRoot, { recursive: true });
  writeFileAtomicSync(file, README);
}
