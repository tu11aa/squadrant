---
name: live-check
description: Use when a change has to be checked on the running product (a live check, a smoke test, "does it work in the browser"), when a project has no tool for that yet, or when its live-check tool is slow, costly or misses defects.
---

# Live check: build the tool that fits the project, then use it

A live check runs the changed product and looks at what a person would see. This skill builds a small tool for one project, runs it and improves it. It ships no runner, only the page every check ends in and a helper that fills it: use what you, the project and your other skills already know about driving it.

**The token rule.** A process does the work; a session only reads the digest.

| Work | Done by |
|---|---|
| Start the product, drive it, collect console, network and server logs, take pictures, run the fixed checks, write the report and the numbers | the tool's one command, a plain process. Everything goes to files in the run folder. No session watches a log. |
| Read the result | the session that asked: FAIL lines and one totals line. Open a file only for a FAIL, and only the part the line names (`log.txt:120-140`). |
| Judge what no fixed rule can (does this match the prototype, is this picture right) | a separate small session on a cheap model, one picture or pair and one question, answering PASS, FAIL or UNSURE with one line. Only when the tool plan lists judged checks. |
| Decide severity, fix, talk to the person | the main session |

## Start here every time: is the tool set up?

Answer from the files, not from memory. If `tools/live-check/` exists, run its `doctor --setup` first: it prints these six rows.

| Check | Set up when |
|---|---|
| Tool folder | `<project>/tools/live-check/README.md` (the tool plan) exists and names where the steps live |
| One command | the run command in that README starts, and `doctor` reports nothing blocking |
| Can fail | `selftest` passes |
| Review page | the tool's `review.html` has the same `live-check-template` version as this skill's |
| Numbers | `runs.jsonl` can be written |
| Layers | every layer in the tool plan has its part |

- **All yes:** go straight to **Use**.
- **Some no:** build only what is missing (a newer template is copied in), and say what you added.
- **Nothing there:** **Set up**.

## Set up

1. Answer the nine questions from the code and docs. Ask the person only what you cannot find.

   | # | Question | Decides |
   |---|---|---|
   | 1 | **Surface:** what does a person see and use? | what a check is |
   | 2 | **Layers:** which parts run alone (screens on fixtures, one server, the whole stack)? | the steps of the ladder: a separate one for each layer that is much cheaper than the next |
   | 3 | **Run and isolate:** how does each layer start, what does it need (ports, logins, data), what is shared? | start, cleanup and safety. A second instance is refused, never a fallback onto the main one. |
   | 4 | **Drive:** what is already there? | use what the project has; else a browser CLI; else the browser's DevTools port. No new dependency without a yes. |
   | 5 | **Observe:** which logs and outputs show what happened? | what the process collects |
   | 6 | **Reader:** who reads the result? | text only, or the review page too |
   | 7 | **Prototype:** is there one to compare with? | whether pairs and judged checks exist |
   | 8 | **Not local:** what can never run here? | the "does not cover" list |
   | 9 | **Home:** does the check code change with the product code? | steps beside the code, or in `tools/live-check/`. The tool is one document there either way. |

2. Write the **tool plan**: one page, from [templates/tool-readme.md](templates/tool-readme.md). Show it to the person and **wait for their yes before building**.
3. Build the smallest tool that meets [contract.md](contract.md), for one real change.
4. Run it once. A tool nobody has run is a draft.

## One page per live check

Every run of a live check ends in **one `review.html`** in its run folder, the page the person opens. That holds for a tool, for a one-off script and for a check done by hand. squadrant refuses "finished" with a live check that has none.

1. Get the folder: `squadrant workspace new --kind live-check --project <project> --title "<title>"`.
   That is the folder of the live check: it holds one folder per run (`run-YYYYMMDD-HHMMSS`), and it is the one you report. **A new run never writes over an earlier one**: the card lists them all, newest first. A corrected text in `review.json` and the page made again is the same run; checking again is a new one.
2. Check, and save the pictures in the folder of the run. By hand, make it first: `squadrant live-check run <folder>` prints it. In a script the helper makes it (`run.folder`); let it write the checks: `checks.mjs` beside this file (also at `~/.config/squadrant/plugin/skills/live-check/checks.mjs`; its first lines show how). It records what is behind "Debug details" by itself: console, requests, the server's log lines, the steps, and for a FAIL expected, found, where and the command to repeat it. Do not write such lines by hand.
3. Have `review.json` in the folder of the run. The helper writes it; by hand it looks like this:

   ```json
   {
     "title": "The board opens a card", "build": "abc1234", "card": "t12",
     "result": "8 of 9 hold. The list stays empty after a reload.",
     "setup": "A dev daemon from this branch, headless Chrome at 1440 and 390 px.",
     "checks": [
       { "area": "Board", "title": "A card opens", "status": "pass", "saw": "The drawer shows its text.", "pictures": ["shots/card.png"] },
       { "area": "Board", "title": "The list after a reload", "status": "fail", "saw": "Nothing is listed.", "defects": [1],
         "fail": { "expected": "3 cards", "found": "0 cards", "where": "check.mjs:41", "repeat": "node check.mjs" } },
       { "area": "Board", "title": "Is the empty state clear enough?", "status": "ask", "pictures": ["shots/empty.png"] }
     ],
     "defects": ["The list is empty after a reload"],
     "notCovered": ["Safari"],
     "files": ["server.log"]
   }
   ```

   `title`, `build`, `result` and `checks` are needed. `status`: `pass`, `fail`, `unsure`, `ask` (a question only the person can answer), `fixed`, `deferred`. `kind: "judged"` when a model decided and no fixed rule. `defects` of a check counts from 1; a defect is shown as fixed when a check of it is `fixed` and none of them is anything but `fixed` or `pass`. A text may be `["English", "Vietnamese"]`.
4. `squadrant live-check page <folder>` makes the page of the newest run (or name one run folder), with the pictures and logs inside the file. Every `.md` file of the folder goes in as a log, others when `files` names them; pictures no check names go under "Other pictures". It refuses with a list of what is wrong. Run it again after each change to `review.json`.
5. Report the folder of the live check (`--live-check <folder>`).

A check script that breaks before it writes leaves a run without a result, listed as "no result"; a step that broke counts as `unsure`. Leave such runs where they are.

`result` is for somebody who was not there: what holds, what does not, in two or three plain sentences.

## Use

1. Take the list of checks from the brief. No list: write it first, then run.
2. Run the one command. Read the digest.
3. Send judged checks to the small session.
4. For each FAIL: before calling it a gap, look for a recorded decision about it. Report it either way; give severity in a separate pass.
5. Add what only the session knows with `note` ([metrics.md](metrics.md)).
6. Give the person the run folder: `review.html` to look at, with everything in it.

The session that built the change does not run its check, when another can.

## Improve

After every fifth run, or when a line of `stats` crosses a limit in the tool's README, propose **one** change and count it in `kit_fixes`. Removing a check that never finds anything is a change too; to learn whether a costly part earns its place, run once without it. A pitfall seen twice becomes a helper that fails early.

## Files

| File | Open it when |
|---|---|
| [contract.md](contract.md) | building or changing a tool |
| [metrics.md](metrics.md) | building the numbers, writing `note`, reading `stats` |
| [templates/tool-readme.md](templates/tool-readme.md) | writing the tool plan |
| [checks.mjs](checks.mjs) | writing a check script: import it, it writes `review.json` with the debug lines |
| [templates/review.html](templates/review.html) | building the report step of a tool with takes: copy it, replace the data block (its comment gives the shape). Everything else uses `squadrant live-check page` |
| [CREDITS.md](CREDITS.md) | you want the sources |
