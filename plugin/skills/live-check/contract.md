# The contract every live-check tool meets

1. **Cheapest first.** Each layer says what it does not cover.
2. **A process does the work; the session reads a digest.** One command. Exit 1 on a FAIL, and when zero checks ran.
3. **A FAIL line can be acted on:** expected, found, where, and the likely fix when the check knows it.
4. **`doctor` before anything starts:** read-only, says what blocks a run.
5. **No clicking where a URL or a parameter can set the state.**
6. **General checks before per-screen checks:** page errors, failed requests, requests leaving the machine, placeholder text, overflow of the page and of its cards, blank cells.
7. **Each check is marked measured or judged.** A judged PASS never looks like a measured one.
8. **A step asserts the outcome** (a saved row, a changed count), never only that something is visible.
9. **Checks are proven able to fail:** `selftest` for the general checks; for per-screen steps one planted fault (the change reverted, or the fixture broken) must turn them FAIL.
10. **The checker is not the builder, and does not excuse.** It reports everything; severity is a separate pass. Before raising a gap it looks for a recorded decision on it.
11. **The check list exists before the build**, in the brief, so the builder knows what will be checked.
12. **Stable check ids; one run, one folder;** a re-run is a new take. Each take starts from clean state and says what it reused.
13. **The tool writes the report:** `log.md`, and always one `review.html`, with its pictures and the log inside the file (`pictures` and `files` in the data block): the board and the Documents tab show a page without the folder beside it. Before and after sit on a fixed row. A picture name is never reused. A FAIL keeps a bundle: picture, the log lines, the command to repeat it.
14. **Never harm what is shared.** Record first, stop only what you recorded, restore.
15. **A hard step goes to the person** after two failures for a tool reason.
16. **Pitfalls carry a date and a source.**
17. **Every take writes its numbers** ([metrics.md](metrics.md)), and the tool may be fixed at any time, with the fix counted.

## Commands

| Command | Does |
|---|---|
| `doctor` | what blocks a run, one line each. `--setup`: the six rows of SKILL.md |
| `selftest` | plants a fault for every general check and fails unless each one catches it |
| `run` | one take; `--only <check id>` repeats one check |
| `note` | adds the numbers only the session knows |
| `stats` | one short table over the last runs |

## The run folder

One folder per run, inside the folder of the live check; an earlier run is never written over. On squadrant: `squadrant live-check run <that folder>` makes and prints it.

On squadrant, create it with `squadrant workspace new --kind live-check --meta pr=<n>` when that command exists. Otherwise `tools/live-check/runs/<date>-<change>/`.

```
log.md  review.html  data.json  metrics.json  shots/  debug/
```

- `data.json` is the page's data for all takes so far, without the pictures. Each take updates it and rebuilds `review.html` from the tool's copy of the template.
- Put it in the page as the template's comment says, with every `<` escaped. Page text, log lines and notes are untrusted input.
- Keep secrets out of what is collected: no tokens, cookies or passwords in logs or pictures.
