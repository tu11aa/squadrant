---
name: join
description: Turn this running session into a squadrant captain without a task, with the conversation so far, to go on with the project's rules, wiki, documents and captain skills. Use when an ordinary session is told "join squadrant", "make this a captain", "upgrade this to a captain", "become a captain", "/join". Not when a task is named; that is take-task.
---

# Join squadrant as a captain

You become a captain that holds no task: for research, brainstorming, specs and documents. You start no crews and change no code. When the talk becomes work, the session takes a task as a second step (`take-task`).

**A task id or a piece of work was named?** Use the `take-task` skill instead.

## In Claude Code

1. Pick a short name for the tab from what this conversation is about: two or three words, letters, digits and dashes, such as `pricing-ideas`. The operator's own name for it wins.
2. Run:
   ```bash
   squadrant captain join --name <name>
   ```
3. Tell the operator in one line what it printed, then **end your turn at once**. The session restarts by itself in this tab, with the same conversation. If it printed a command for the operator to run, give them that command unchanged.

## In any other agent (opencode, Codex, Gemini)

This session cannot be restarted in place. A new captain starts from a file you write:

1. `squadrant workspace new --kind brief --project <project> --title "handoff <topic>"` prints where to write it. `squadrant projects list` shows the projects.
2. Write it for someone who has not read this conversation, in plain words. Leave out a part with nothing in it:
   - what the operator wants, and why
   - what was decided, by whom, and the reason
   - what was rejected, and why not
   - what is still open, and the next step
   - files, links and commands that matter
3. Run:
   ```bash
   squadrant captain open <project> --name <name> --brief-file <the file>
   ```
4. Tell the operator the name of the new tab. This session stays as it is.

If a command is refused, tell the operator the reason as it is printed. Do not try another way.
