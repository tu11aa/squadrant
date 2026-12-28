---
name: take-task
description: Give this running session a task of a squadrant project and make it that task's captain or crew. Use when an ordinary session, or a captain without a task, is told "take this task", "make this a task", "become the captain of t12", "/take-task", or a task id to work on here. To become a captain without any task, use the join skill.
---

# Take a task in this session

The project must run the commander (`squadrant commander status`). If it does not, there are no tasks to take: say so and stop.

1. **Which task?** Run `squadrant task status`.
   - The operator named one, or one in the list is clearly what this conversation is about: use its id.
   - Otherwise look once more, with a few words of the work: `squadrant task find <words>` lists cards and GitHub issues that could be the same. A card that is the same work: use its id. Not sure: name both and ask.
   - Nothing there: it is a new task, a short title, and in `--text` what the operator wants, with what was already settled in this conversation. The text must be enough for someone who has not read the chat. Put the address of its ticket in the text when it has one.
   - Another session holds it: say which one and stop.
2. **Hard or easy?** The operator's word wins. Otherwise judge it yourself:
   - **hard**: several parts, a design choice, more than one reasonable way, or unclear requirements. You become its **captain**.
   - **easy**: one clear change with one obvious result. You become its **crew**.
3. **Take it**, with one line on why:
   ```bash
   squadrant task take <id> --captain --why "<one line>"
   squadrant task take --title "<title>" --text "<the whole task>" --crew --why "<one line>"
   ```
4. Tell the operator in one line what you took and as what, then **end your turn at once**. The session restarts by itself in this tab, with the same conversation, and comes back in its role. Do not start on the task before that. It comes back in the task's own worktree (a new one when the task has none yet; that can take a few minutes when dependencies are installed). Files that are not committed here are not moved; you are told their names afterwards.

If the command is refused, tell the operator the reason as it is printed. Do not try another way to take the task.

A task that was already in planning: after the restart, read its plan and check it against the code. If it holds, ask the operator to accept it; if not, say what must change.
