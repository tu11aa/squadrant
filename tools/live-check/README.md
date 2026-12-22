# Live check: squadrant

Template version of `review.html`: 1. Tool version: 1.

Built with the `live-check` skill (`plugin/skills/live-check/`). First page covered: the dashboard's Documents tab. A later page adds its own steps file beside its code; the command stays this one.

## Tool plan

| # | Question | Answer |
|---|---|---|
| 1 | Surface | The Documents tab: cards, list and tree; search and filters; the drawer; the sort, new kind and add link dialogs. A check is a thing a person does there and what must be true after. |
| 2 | Layers | One: the web server with the real Documents panel on a made-up workspace. The shell around it, the daemon and the terminal commands are not covered. |
| 3 | Run and isolate | The server runs in the check's own process on a free port, with `HOME`, the workspace and the config inside a new temp folder. Node's permission rules allow writes only there, in the run folder and in this folder. No daemon, no other instance is reused. |
| 4 | Drive | The installed Chrome over its DevTools port (`browser.mjs`). No new dependency. |
| 5 | Observe | Script and console errors, requests that fail or leave the machine, what the catalog and `kinds.yaml` hold after an action, placeholder text, overflow, blank cells. |
| 6 | Reader | A person: `review.html` with pictures at 1440 and 390 px, light and dark. A session reads the digest. |
| 7 | Prototype | A dashboard prototype kept outside this repository, given with `--proto <page.html>`. Pairs are made for cards, list, drawer and sort dialog and judged by a small separate `claude` session (model haiku) at 1440 light. Without `--proto` they are listed as deferred. |
| 8 | Not local | See "Does not cover". |
| 9 | Home | Steps and the made-up world: `packages/workspace-catalog/live-check/documents.mjs`, beside the page. Runner and report: `tools/live-check/`. |

## Commands

```
pnpm build
node tools/live-check/run.mjs doctor [--setup]
node tools/live-check/run.mjs selftest
node tools/live-check/run.mjs run [--out <run folder>] [--proto <page.html>] [--no-judge] [--pr <n>] [--final]
node tools/live-check/run.mjs run --only <check id> [--plant <fault>]     # printed only, not recorded
node tools/live-check/run.mjs note <field>=<value> --out <run folder>
node tools/live-check/run.mjs stats
```

`CHROME=<path>` picks another browser binary. A take exits 1 on any FAIL, on zero checks, and when the planted fault is not caught.

## Checks

Ids and what each asserts are in the steps file (`CHECKS`); the general ones are in `run.mjs` (`GENERAL_CHECKS`) and run on every state and picture.

| Ids | Measured or judged | Asserts |
|---|---|---|
| `gen-*` | measured | no errors, no failed or outside request, no placeholder text, no overflow, no blank cell |
| `list-*`, `view-*` | measured | what is shown equals what the catalog holds |
| `drawer-*`, `sort-*`, `add-*` | measured | the saved result in the catalog or `kinds.yaml`, not only that something appeared |
| `safety-*` | measured | a document's script runs nowhere; the server's process cannot write outside its folders |
| `pair-*` | judged | same parts, layout and style as the prototype |

Every take also plants one fault in the served page (`outside-click`) and expects its step to FAIL.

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
| 2026-12-23 | Nothing is on the delete list until a reconcile has run; the made-up world runs one | first run |
