# Design: the `live-check` skill (builds a live-check tool that fits a project)

22 December 2026. Status: final for a first version. Step 1 (the skill, its templates, this document) is built; the first tool built with it is step 2.

## 1. Goal

One skill, `live-check`, that guides an agent to **build** a live-check tool fitted to a project, then to **run** and **improve** it. The skill holds the way of working; it ships no runner and no framework, only the review page and a helper that fills it (section 11). It does not teach how to drive a browser or how to inspect a repo from nothing: it points to what exists for both and adds the review page, the layers and the numbers. Sources are credited in `plugin/skills/live-check/CREDITS.md`.

**30 December 2026 (t100): every live check ends in one `review.html`,** also a one-off script or a check by hand, where before only a built tool wrote one and 44 of 46 run folders had none. Section 11 has what changed.

Every built tool records numbers on each run, so we can tell whether it finds real defects, where it is slow and where it costs tokens.

Not in scope: changing the two existing tools; video; CI; an exploring mode; a crawler.

## 2. What the skill is

- Portable markdown in `plugin/skills/live-check/`: `SKILL.md` (two phases: set up, then use; section 3a), `contract.md` (section 5), `metrics.md` (section 6), `checks.mjs` (section 11), `templates/review.html`, `templates/tool-readme.md`, `CREDITS.md` (the sources borrowed from, with their licences).
- Plain scripts and plain text output, so any agent can follow it.
- Public repo: no company, project or person named beyond the credited sources.

## 3a. Two phases: set up once, then use

Every time the skill is applied to a project it starts with the same question: **is the tool set up here?** The answer comes from a list, not from memory.

| Check | Set up when |
|---|---|
| Tool folder | `<project>/tools/live-check/` exists with its README (the tool plan) and names where the steps live |
| One command | the run command in the README starts, and `doctor` answers with nothing blocking |
| Can fail | `selftest` passes |
| Review page | the tool's copy of `review.html` carries the same template version as the skill's |
| Numbers | `runs.jsonl` can be written |
| Layers | every layer named in the tool plan has its part |

- **All yes:** phase 1 is skipped. The agent goes straight to phase 2.
- **Some no:** phase 1 does only the missing parts (a newer template is copied in; a missing layer is built) and says what it added.
- **Nothing there:** the whole of phase 1: the nine questions, the tool plan shown to the person, then the build (section 4).

**Phase 1, set up** = section 4. **Phase 2, use** = run the check for a change, read the digest, write the report and the numbers; the improve step (section 6) is part of phase 2 and runs after every fifth use or when a limit is crossed.

The check itself is the `doctor` command with `--setup`: one line per row above, so it costs a few lines of text and no judgement.

## 3. Token rule: a process collects, a session only reads the digest

The costly thing is text entering a session, not work done by a process.

| Work | Done by | Token cost |
|---|---|---|
| Start the thing under test, drive the page, collect console, network and server logs, take screenshots, run the fixed checks, write the report and the numbers | **a plain process** (the tool's one command). Everything goes to files in the run folder. | none |
| Read the result | the session that asked: FAIL lines (expected, found, where) and one totals line. A file is opened only for a FAIL, and only the part the FAIL line names (`log:120-140`). | small, and counted (`printed_chars`) |
| Judge what a fixed check cannot (does this pair match the prototype, is this screenshot right) | **a separate small session on a cheap model**, given one picture or pair and one question, answering PASS / FAIL / UNSURE with one line. Only when the tool plan lists judged checks. | small, and counted apart (`judge_tokens`) |
| Decide severity, fix, talk to the person | the main session | as today |

So: no session watches logs. A cheap sub-session exists only for judgement, and a tool with no judged checks never starts one.

## 4. Build: how the skill finds out what tool to create

The agent answers from the code and docs, asks the person only what it cannot find, and writes a one-page **tool plan** the person sees before anything is built.

| # | Question | Decides |
|---|---|---|
| 1 | **Surface**: what does a person see and use? | what a check is |
| 2 | **Layers**: which parts can run alone (screens on fixtures, one server, the whole stack)? | how many steps the ladder has: one tool per layer that runs alone and is much cheaper than the next |
| 3 | **Run and isolate**: how does each layer start, what does it need (ports, logins, data), what is shared? | start, cleanup and safety rules; a second instance is refused, never a fallback onto the main one |
| 4 | **Drive**: what is already there? | use what the project has; else a browser CLI; else the browser's DevTools port. No dependency the project does not have. |
| 5 | **Observe**: which logs and outputs show what happened? | what the process collects |
| 6 | **Reader**: who reads the result? | text only, or also the picture page |
| 7 | **Prototype**: is there one to compare with? | whether pairs, and judged checks, are part of the tool |
| 8 | **Not local**: what can never run locally? | the "does not cover" list |
| 9 | **Home**: does the check code change with the product code? | steps beside the code, or in `<project>/tools/live-check/`. The tool is one document there either way. |

Questions 1, 3, 4, 5 are the five repo questions of existing generator skills (credited); 2, 6, 7, 8, 9 are added here.

Then the agent builds the smallest tool that meets the contract, for one real change, and runs it once. A tool nobody has run is a draft.

## 5. The contract every tool meets

1. **Cheapest first.** Each layer says what it does not cover.
2. **A process does the work; the session reads a digest** (section 3). One command. Exit 1 on a FAIL, and when zero checks ran.
3. **A FAIL line can be acted on**: expected, found, where, and the likely fix when the check knows it.
4. **`doctor` before anything starts**: read-only, says what blocks a run.
5. **No clicking where a URL or parameter can set the state.**
6. **General checks before per-screen checks**: page errors, failed requests, requests leaving the machine, placeholder text, overflow of the page and of its cards, blank cells.
7. **Each check is marked measured or judged.** A judged PASS never looks like a measured one.
8. **A step asserts the outcome** (a saved row, a changed count), never only that something is visible.
9. **Checks are proven able to fail**: `selftest` for the general checks; for per-screen steps one planted fault (the change reverted, or the fixture broken) must turn them FAIL.
10. **The checker is not the builder, and does not excuse.** It reports everything; severity is a separate pass. Before raising a gap it looks for a recorded decision on it.
11. **The check list exists before the build**, in the brief, so the builder knows what will be checked.
12. **Stable check ids; one run, one folder** (`squadrant workspace new --kind live-check`, `--meta pr=`); a re-run is a new take; each take starts from clean state and says what it reused.
13. **The report is written by the tool**: `log.md`, and always `review.html`, with its pictures and log inside; before and after on a fixed row; a shot name is never reused. A FAIL keeps a bundle: picture, the log lines, the command to repeat it.
14. **Never harm what is shared.** Record first, stop only what you recorded, restore.
15. **A hard step goes to the person** after two failures for a tool reason.
16. **Pitfalls carry a date and a source**; one seen twice becomes a helper that fails early.
17. **Every take writes its numbers**, and the tool may be fixed at any time with the fix counted.

## 6. Numbers

Each take writes `metrics.json` in the run folder and appends the same line to `<project>/tools/live-check/runs.jsonl`.

| Group | Fields |
|---|---|
| What ran | `run`, `take`, `tool_version`, code sha, `pr`/`task`, start and end |
| Time | seconds per phase (`doctor`, `setup`, `checks`, `report`, `cleanup`); the 3 slowest checks |
| Result | PASS / FAIL / FIXED / DEFERRED / by hand; measured against judged |
| Worth it | `findings_reported`, `defects_confirmed`, `false_fails`, `escaped` (found later by a person), `planted` and `planted_caught` |
| Friction | `tool_failures`, `reruns`, `kit_fixes`, `handed_to_person` |
| Token cost | `printed_chars`, `files_opened_chars`, `shots_taken`, `shots_opened`, `judge_tokens`, `tokens` of the whole task when squadrant can supply it, else `null` |
| Disk | bytes of the run folder |

- The process measures time, counts, printed characters and disk. Four come from the session at the end with `<tool> note`: `shots_opened`, `files_opened_chars`, `false_fails`, `defects_confirmed`.
- `<tool> stats` prints one short table over the last N runs: slowest phase, steps failing most for tool reasons, printed characters per check, confirmed against reported, false-fail rate, and **"no signal"** when N runs passed everything with no confirmed defect and no planted fault caught.
- **Improve**: after every fifth run, or when a line of `stats` crosses a limit in the tool's README, the agent proposes **one** change and logs it as `kit_fix`. A change may remove a check that never found anything; to test whether a costly part earns its place, run once without it.

## 7. The review page (`templates/review.html`)

One self-contained file; the tool replaces only its data block. Shape kept from an earlier hand-made report page: take chips, area and status chips, counts, findings list, image-first cards, before and after on a fixed row, lightbox with arrow keys, language and theme toggles. Added, as in the prototype:

| Part | What it does |
|---|---|
| Verdict line | one coloured line: open FAILs, how many to look at, how many unchanged, how many worse than the last take |
| "Needs your eyes" (default view) | FAIL, UNSURE, FIXED, FOR YOU, new checks, checks that got worse and checks the tool keeps there; unchanged passes hidden behind one button |
| Change badge | NEW, WORSE, BETTER or same, against the previous take |
| Measured / judged | each card says which; a judged check may be UNSURE, meaning the person decides |
| "Proven able to fail" | the check caught a planted fault |
| Variant chips | width and theme per card, each with a status dot |
| FAIL box | expected, found, where, repeat command; one button copies it for the agent |
| **FOR YOU** (template 2) | a check of kind `person`, status `ask`: a question only a person can answer, with more than one picture. A take says which page commit it ran on, and the deferred list and count are that take's |
| Pairs in the lightbox | numbered boxes drawn by the page (can be switched off), "slide over" of built across prototype, the gap list under the picture |
| Marks | OK or Concern per card with a note, progress at the bottom, "Copy my feedback" as plain text |
| Does not cover / handed to you | always visible beside the findings |
| Tool health | folded; time by phase and the numbers of section 6 per take, coloured against the previous take |
| **Debug details** | per card: Console, Network, Server log, Reproduce, with a count each. **Off by default and shown greyed out**; one switch at the top turns them on, for when a bug is being looked into. The lines are in the page, or in files the process wrote beside the report, loaded only when the switch is on, and no session reads them unless a FAIL line points there. |

Not in the first version: video; a real "All takes" merge beyond newest result plus older ones listed.

The first real runs decide what stays.

## 8. First use: the dashboard's Documents page

Expected answers for squadrant (to be confirmed by following the skill, not assumed):

- One layer, one tool: the web server in the check's own process on a free port, a made-up workspace and config in a temp folder; a copied real workspace as an option.
- Drive: the installed Chrome over its DevTools port, as `scripts/dashboard-act-browser-check.mjs` does. No new dependency.
- States by URL where the page allows; 1440 and 760 px, light and dark.
- Judged checks: only the pairs against the Documents prototype.
- Steps live in the repo beside the page; the planner board and the knowledgebase page later add steps, not a new tool.

## 9. Done when

1. `plugin/skills/live-check/` exists with the six files of section 2, the review page template among them with a version stamp; it names no company, project or person beyond `CREDITS.md`.
2. Applied to a project with no tool, the skill runs phase 1; applied again, it reports "set up" from the list of section 3a and goes straight to phase 2; with the template version changed, it replaces only the template. In phase 1 an agent following only the skill produces a tool plan for squadrant answering all nine questions, and the person has seen it.
3. The Documents tool runs with one command as a plain process; the session sees only FAIL lines and a totals line; `doctor` and `selftest` work.
4. One planted fault in the Documents page turns at least one step FAIL.
5. One run folder of kind `live-check` exists with `log.md` and `review.html` written by the tool and `--meta pr=` set; the page has every part of section 7, renders at 1440 and 390 px in light and dark with no script error and no overflow, and Debug details is off and greyed out on open.
6. `metrics.json` and `runs.jsonl` hold every field of section 6; `stats` prints its table.
7. A second take on a changed commit adds a take, keeps the first one's pictures, and `stats` shows two rows.
8. A whole take with no FAIL puts under 1,500 characters into the session (measured by `printed_chars`).
9. The skill was followed once by an agent other than Claude, or the steps it could not follow are listed.
10. `docs/reference.md` describes the skill.

## 10. Choices made while building step 1

| Choice | Why |
|---|---|
| The page's data is one JSON block; the tool escapes every `<` | titles, notes and log lines cannot end the block or add markup |
| Debug lines are inline, or a script file beside the report | a page opened from disk cannot fetch a JSON file |
| The numbers table reads `metrics.json` objects as they are | one set of field names |
| `results` also counts `unsure` | the page has that status |
| Run folder: `squadrant workspace new --kind live-check` when it exists, else `tools/live-check/runs/` | the command is not released yet |
| Debug details is off on every open, not remembered | section 7 asks for off and greyed out on open |

## 11. One page per live check (t100, 30 December 2026)

| Choice | Why |
|---|---|
| `squadrant live-check page <folder>` makes the page from a small `review.json` | the checker writes what it saw, not a page; telling sessions to fill the template had not worked |
| Pictures and logs are inside the file (template 3: `pictures`, `files`, `others`) | the board and the Documents tab show a page in a sandbox without its folder. It costs the size of the pictures once more per run |
| "Finished" is refused without the page, for a card and for a whole goal | nothing else makes sure of it. `noLiveCheck` stays |
| `checks.mjs` records the lines behind Debug details | no run had such lines before: a session does not write them by hand, and should not |
| A broken step is UNSURE, a failed expectation FAIL | the same rule as in a built tool |
| The skill is in the crews' plugin folder | the crews that check a whole goal were told to use it and could not load it |

Not in it: pages for older folders, video, marks that outlast a reload on the board.

## Names

| Name | Meaning |
|---|---|
| tool plan | the one-page answer to the nine build questions, shown before building |
| contract | the seventeen points every built tool meets |
| take | one run of a live check inside a run folder |
| layer | a part of the project that can run alone |
| measured / judged | a check decided by a fixed rule / by a model looking at a picture |
| planted fault | a bug put in on purpose to prove a check can fail |
| digest | the FAIL lines and the totals line, the only text a session reads by default |
| Debug details | the console, network, server log and reproduce lines of a check, off by default on the review page |

---
