---
name: daily-log
description: Write an end-of-day log to your project workspace. Use when session ends or user says "end of day" / "wrap up".
---

# Daily Log

Write a daily log before your session ends.

## Where

```bash
squadrant workspace find daily-log --project {project-name} --kind log   # newest first; if today's is there, update it
squadrant workspace new --kind log --project {project-name} --title "daily log"   # else: prints the path; write there
```

Keep the title "daily log": `squadrant standup` and `squadrant retro` find the log by it.

## Write

```markdown
---
date: YYYY-MM-DD
project: {project-name}
---

# {project-name} — Daily Log

## Completed
- [tasks completed today]

## In Progress
- [tasks still being worked on]

## Blocked
- [anything stuck]

## Key Decisions
- [important decisions made today]

## Tomorrow
- [what should be picked up next]
```

This log is read by the command session to generate the morning briefing. Keep it concise — bullet points, not paragraphs.
