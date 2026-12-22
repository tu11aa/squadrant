---
name: live-check
description: Use when a change has to be checked on the running product (a live check, a smoke test, "does it work in the browser"), when a project has no tool for that yet, or when its live-check tool is slow, costly or misses defects.
---

# Live check: build the tool that fits the project, then use it

A live check runs the changed product and looks at what a person would see. This skill builds a small tool for one project, runs it and improves it. It ships no runner: use what you, the project and your other skills already know about driving it.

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

## Use

1. Take the list of checks from the brief. No list: write it first, then run.
2. Run the one command. Read the digest.
3. Send judged checks to the small session.
4. For each FAIL: before calling it a gap, look for a recorded decision about it. Report it either way; give severity in a separate pass.
5. Add what only the session knows with `note` ([metrics.md](metrics.md)).
6. Give the person the run folder: `review.html` to look at, `log.md` behind it.

The session that built the change does not run its check, when another can.

## Improve

After every fifth run, or when a line of `stats` crosses a limit in the tool's README, propose **one** change and count it in `kit_fixes`. Removing a check that never finds anything is a change too; to learn whether a costly part earns its place, run once without it. A pitfall seen twice becomes a helper that fails early.

## Files

| File | Open it when |
|---|---|
| [contract.md](contract.md) | building or changing a tool |
| [metrics.md](metrics.md) | building the numbers, writing `note`, reading `stats` |
| [templates/tool-readme.md](templates/tool-readme.md) | writing the tool plan |
| [templates/review.html](templates/review.html) | building the report step: copy it, replace the data block (its comment gives the shape) |
| [CREDITS.md](CREDITS.md) | you want the sources |
