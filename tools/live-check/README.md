# Live check: squadrant

Template version of `review.html`: 3. Tool version: 2.

Built with the `live-check` skill (`plugin/skills/live-check/`). First page covered: the dashboard's Documents tab. A later page adds its own steps file beside its code; the command stays this one.

## Tool plan

| # | Question | Answer |
|---|---|---|
| 1 | Surface | The Documents tab: cards, list and tree; search and filters; the drawer; the sort and add link dialogs; the Settings view with its kind and group dialogs. A check is a thing a person does there and what must be true after. |
| 2 | Layers | One: the web server with the real Documents panel on a made-up workspace. The shell around it, the daemon and the terminal commands are not covered. |
| 3 | Run and isolate | The server runs in the check's own process on a free port, with `HOME`, the workspace and the config inside a new temp folder. Node's permission rules allow writes only there, in the run folder and in this folder. No daemon, no other instance is reused. |
| 4 | Drive | The installed Chrome over its DevTools port (`browser.mjs`). No new dependency. |
| 5 | Observe | Script and console errors, requests that fail or leave the machine, what the catalog and `kinds.yaml` hold after an action, placeholder text, overflow, blank cells. |
| 6 | Reader | A person: `review.html` with pictures at 1440 and 390 px, light and dark. A session reads the digest. |
| 7 | Prototype | A dashboard prototype kept outside this repository, given with `--proto <page.html>`. Pairs are made for cards, list, drawer and sort dialog (taller than a screen at 1440, so the whole side column is in them) and judged by a small separate `claude` session (model haiku) at 1440 light. Without `--proto` they are listed as deferred. |
| 8 | Not local | See "Does not cover". |
| 9 | Home | Steps and the made-up world: `packages/workspace-catalog/live-check/documents.mjs`, beside the page. Runner and report: `tools/live-check/`. |

## Commands

```
pnpm build
node tools/live-check/run.mjs doctor [--setup]
node tools/live-check/run.mjs selftest
node tools/live-check/run.mjs run [--out <run folder>] [--proto <page.html>] [--no-judge] [--pr <n>] [--task <id>]
node tools/live-check/run.mjs run --only <check id> [--plant <fault>]     # printed only, not recorded
node tools/live-check/run.mjs note <field>=<value> --out <run folder>
node tools/live-check/run.mjs stats
```

`CHROME=<path>` picks another browser binary. A take exits 1 on any FAIL, on zero checks, and when the planted fault is not caught. `LIVE_CHECK_TRACE=1` names each check on stderr as it starts, for a run that seems stuck.

## Checks

Ids and what each asserts are in the steps file (`CHECKS`); the general ones are in `run.mjs` (`GENERAL_CHECKS`) and run on every state and picture.

| Ids | Measured or judged | Asserts |
|---|---|---|
| `gen-*` | measured | no errors, no failed or outside request, no placeholder text, no overflow, no blank cell, no badge or chip that wraps or breaks inside a word |
| `list-*`, `view-*` | measured | what is shown equals what the catalog holds |
| `drawer-*`, `sort-*`, `add-*`, `settings-*` | measured | the saved result in the catalog or `kinds.yaml`, not only that something appeared |
| `shape-*`, `web-starting` | measured | features, From, documents inside folders, PR and task, the shown count, the starting page. Expected outcomes come from the document shape design and the page brief, not from the page's code |
| `drop-*` | measured | on disk: the copy is in its place under the right name, the original is unchanged, the same name gives `-2`, Undo removes only that one, a refused file is named, another Origin is refused |
| `safety-*` | measured | a document's script runs nowhere; the server's process cannot write outside its folders |
| `ask-*` | a person | the questions in `ASKS`, shown on the review page with their pictures and marked "FOR YOU" |
| `pair-*` | judged | same parts, layout and style as the prototype |

Every take also plants one fault in the served page (`outside-click`) and expects its step to FAIL.

## Review page

This folder's `review.html` is a copy of the skill's template. The page of a run holds its pictures and its log, so it opens from the planner board and the Documents tab too, and each check carries its console and network lines behind "Debug details" (the server runs in the tool's own process and keeps no log). It uses the "FOR YOU" status (`ask`, with more than one picture) for the questions only a person can answer, and keeps pairs and new features under "Needs your eyes" on a clean take.

## Safety

Starts one web server (in process) and one headless Chrome (own profile in the temp folder), and stops both. Touches no daemon, no real workspace, no real config. The judge is the one thing that runs with the real home folder: a `claude` process allowed only to read, given the pictures of the made-up workspace and the prototype.

## Does not cover

The list the report shows is `NOT_COVERED` in the steps file: real documents, other browsers and touch, opening files in other programs, whether the page is pleasant to use, the shell around the page, and the terminal commands (scan, reconcile, sweep).

## Limits for `stats`

Start the improve step when: a take is over 180 s, a take prints over 1,500 characters, a FAIL turns out to be the check's fault, or a step breaks for a tool reason twice.

## Pitfalls

| Date | Pitfall | Source |
|---|---|---|
| 2026-12-23 | A request the page's security policy blocks is never sent, so only the browser's own log shows it | selftest |
| 2026-12-23 | The first kind group is already open: pressing its arrow closes it | first run |
| 2026-12-23 | A document whose first paragraph starts with `<` gets no preview, so a fixture must not start one with a tag | first run |
| 2026-12-23 | A page left with a live stream open keeps a request "in flight" for ever: forget requests on every navigation | final take |
| 2026-12-23 | Node's `server.close()` can wait for ever on a connection Chrome opened and never used | final take |
| 2026-12-23 | The newest default kinds let nothing be closed and no brief be deleted; the made-up world states its own brief rule | final page |
| 2026-12-23 | A pair of one screen reads a part further down as missing | final take |
| 2026-12-23 | Nothing is on the delete list until a reconcile has run; the made-up world runs one | first run |
| 2026-12-26 | The drawer's resize handle hangs 5 px over its edge on purpose, so the overflow check leaves it out | template 2 take |
