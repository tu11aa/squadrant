# Changelog

All notable changes to Squadrant (formerly claude-cockpit) are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.51.0] - 2026-12-31

Patrol now fixes faults and keeps a develop build current, hooks and reviews are much lighter and end by themselves, and heavy commands of all sessions wait for a test slot.

**Upgrade:** run `squadrant update`, then restart the commander, captains, crews and other sessions that are already open. Test slots and the new hooks reach a session when it starts.

**Changed behaviour:**

- **Heavy commands wait.** Tests, builds, type checks and lint of squadrant's Claude sessions share 2 slots on the machine. After 90 seconds of waiting a command stops with exit code 75 without having run. Off: `defaults.heavy.mode: "off"`.
- **The watchdog's alarms are gone** (`CREW STALLED`, `CREW QUIET`, `CREW OVERTIME`, `CREW BLOCKED REMINDER`). Patrol now tells of a crew that hangs, once. With Patrol off nobody does.
- **A review no longer fails a card for minor findings.** After three tries a bug becomes a follow-up card and the work goes on; a blocker stops the card.
- **A live check is finished only with a `review.html`** (`squadrant live-check page <folder>`). A bare log or a folder of pictures is refused.
- **A develop build installed by npm updates itself** after each merge (`squadrant patrol set updates off`). A release never does.

### Added

- **Patrol heals:** each fault gets one card and one healer, which finds the cause and fixes it; only a safe fix is merged without you. This needs the squadrant repository as a project with the commander on; elsewhere faults are only listed (#1396).
- **A develop build follows develop**, and a build that crashes is taken back (#1397).
- **Every module reports its failures to Patrol**, and a new silent catch fails the tests (#1395).
- **Test slots:** `squadrant slots`, a box in System > Live, and a priority per project (#1407).
- **One `review.html` for every live check** (#1403).
- **Settings view in the Documents tab** to add, change and remove kinds and groups (#1400).
- **Follow-ups on a goal:** known open bugs show on the goal, and you leave them, move them in or drop them (#1427).

### Changed

- **The review loop ends by itself:** three levels of finding, tries for each finding, at most five reviews, and a compact between rounds (#1415).
- **Light hooks:** every hook runs from one small file, and reading, searching or listing a file starts no squadrant process (#1411, #1412).
- **The card's session is told** when the steps before review are green (#1402).
- Heal and health moved into Patrol; the commands and their output are the same (#1398).

### Fixed

- Patrol lists what is broken or stuck, not a refusal the session solves (#1394).
- Patrol no longer hides or misreports a fault: joined to a backlog card, a healer's card put back, the daily report's "Fix:" line, an outage of `gh`, a second document in a temp folder (#1399, #1419, #1421, #1408, #1417).
- A Codex crew keeps its messages across a daemon restart: a waiting crew gets the next one, the daemon exits on SIGTERM with a crew tab connected, and a line typed before a restart can no longer answer a different question (#1418, #1426, #1428).
- A crew in a folder that is not trusted yet gets its first message again (#1416).
- A crew without a captain is no longer refused at its first done signal (#1410).
- A dev daemon no longer writes into the real captain of a project with the same name (#1409).
- A claude crew no longer reads as working after its turn ended (#1420).
- A failed compact leaves the card once its session works again (#1422).
- Only a crew that is at work holds an update back, not one that waits for review (#1401, #1418).
- `workspace find` finds a file by its title inside a folder that is one document, and such a folder is listed once (#1423, #1425).
- The Documents live check makes a new kind through Settings (#1424).

### Known open bugs

- When Codex's helper process dies under a running daemon, its crews take no input until the daemon restarts.
- A folder of documents moved by hand (`mv`) into the home of a kind loses its files' titles. `workspace move` keeps them.
- `squadrant crew send` to a Codex crew is refused ("no agent input box is visible"). Type in its tab instead.
- A Codex crew's tab under a dev daemon runs the installed `squadrant` and talks to the daemon in use.

## [0.50.0] - 2026-12-29

squadrant now collects its own faults and keeps the daemon running (Patrol), a card shows every ticket on it, and Automatic mode checks more before it moves on.

**Upgrade:** run `squadrant update`. A commander and captains that are already open keep their old instructions until you restart them. Reload an open dashboard tab by hand once; after this it reloads by itself.

**Changed behaviour:**

- **Patrol is now a switch of its own, on by default** (`squadrant patrol off`, or `defaults.patrol: "off"`), and no longer a planner mode. A project on the mode "Patrol" reads as Manual. Automatic needs Patrol on. On macOS it installs a launchd job, `com.squadrant.patrol`, that runs every minute and restarts a silent daemon.
- The daemon now runs at normal CPU priority under launchd.
- An open goal that is already in the run with all cards done gets its live check at the first tick after the update.

### Added

- **Patrol** collects every fault of squadrant once, with its evidence: `squadrant patrol`, the MCP tools `patrol_status` and `patrol_do`, and a Patrol tab in the dashboard. It heals no fault yet (#1383).
- **Cards and tickets:** `squadrant task find` looks for cards and GitHub issues before a card is made, a card shows every ticket on it, and `task merge` makes one card of two (#1374).
- **`squadrant update --develop`** builds and installs the newest develop without a release, and goes back by itself if it fails (#1377).
- **Automatic checks more:** a fresh agent reads a plan before it is accepted, a finished goal gets one live check, and the goal shows whether the work is merged, in a build and running on this machine. Only you mark a goal reached (#1382).
- **Goal codes and a goal drawer** on the Planner tab, with live check reports one click away (#1388).
- **The run report** shows failed steps, send-backs and the cards sessions filed, lists only its own goals and keeps 30 days of runs (#1380, #1387).

### Changed

- **A waiting card follows more work** typed into its session, and a card put back in the backlog closes its session (#1372).
- **A failing step stops at the fourth try** and tells you. A later review reads only what changed, and a large diff is split between agents instead of cut (#1384).
- **The review names its model**, and every try of a step keeps its own log (#1381).
- **An unfinished side session is resumed by itself only once** (#1389).

### Fixed

- A busy machine no longer makes the daemon look down (#1378).
- An open dashboard tab loads the newer build after an update, on every tab (#1370, #1386, #1390, #1391).
- A captain is no longer asked for a report while its crew is called stalled (#1369).

### Known limits

- Patrol's run is a launchd job, so it works on macOS only.
- Typed text moves a waiting card only for Claude sessions; for other agents use "Send back".

## [0.49.0] - 2026-12-27

The planner can now work while you are away. A project has a mode: Manual, Patrol or Automatic. Manual is the default and changes nothing.

**Upgrade:** run `squadrant update`. A commander and captains that are already open keep their old instructions until you restart them.

**To use Automatic:** the project's `done.yaml` needs a review step before review (`squadrant commander add-review --project <project>`), a goal needs a plan in phases, and the goal has to be in the run (`squadrant goal include <id>`). Then `squadrant commander mode automatic --project <project>`. Under Automatic the daemon says "done" for you, so your project's Done steps run without asking you, a merge included if that is what they do.

### Added

- **A mode per project**, set with `squadrant commander mode` or in the Planner tab. In Automatic the daemon starts the cards of the goals you put in the run, one goal after another, accepts plans, tells sessions to take their own recommended option and record it, says done after the review and starts the next phase. A question about something that cannot be undone parks the card, and the run goes on with the next goal. It never drops a card, sends work back or closes a goal (#1363).
- **Goal planning.** The commander has a planning agent propose cards, phases, a "done when" line per card and a safer plan (skill `goal-planning`). Without a go from you within 15 minutes the safer plan runs: one card at a time, and a card the planner was not sure about is built and reviewed but not pushed (#1363).
- **Patrol.** Every 30 minutes hanging work is looked for: squadrant repairs what it can, the commander gets one message about the rest, and in Automatic what still hangs is parked. Also a mode of its own, where every decision stays yours (#1363).
- **A review by a fresh agent.** `squadrant task review` checks the diff against the card and its "done when" line, read-only (#1363).
- **A report per run**: what is done, what was decided for you, what waits and what was not checked, as a file, in the morning message and in the dashboard's Report view (#1363).
- **Settings view** in the Planner tab: mode, run, limits, patrol, and `done.yaml` to read and edit (#1363).
- **Limits for unattended work:** 3 sessions at work at once, a pause when the model API fails, the machine kept awake (macOS, lid open), no new starts under 20 % battery (#1363).

### Known limits

- The commander and its helpers are Claude sessions (#1362). Codex and OpenCode as reviewers were not run live; Gemini cannot review.

## [0.48.0] - 2026-12-26

The dashboard now runs with the daemon, a task gets steps before you review it, a goal can hold a plan in phases, and the Documents tab and workspace catalog got a round of fixes.

**Upgrade:** run `squadrant update`. The daemon restarts and serves the dashboard at http://127.0.0.1:7878. If you start `squadrant dashboard --web` by hand on that port, stop it, or set `defaults.dashboardPort` to another port. `defaults.dashboard: "off"` turns it off.

**To use the new steps:** add a `pre-done:` list to your project's `done.yaml` (the `squadrant:done-workflow` skill writes it). Without one the steps stay as they are; `steps:` still works as the old name of `done:`.

**Workspace kinds:** an existing `kinds.yaml` is never rewritten, so the new `review` kind, the new groups and the new retention reach it only through a workspace tidy. `squadrant workspace status` names what differs.

### Added

- **The daemon serves the web dashboard** on port 7878 (`defaults.dashboard`, `defaults.dashboardPort`). A crashed dashboard is started again; a taken port shows in `squadrant doctor` (#1301, #1351).
- **Three stages for a finished task:** the local gate, your project's steps before review (`pre-done`), then the steps of Done. A failed step goes back to the task's session, with the step, its output and the conflicting files. Conflicts with the base branch are found early, and new worktrees start on the newest base (#1357, #1358).
- **A card can hold a related card, a local file or folder, and a prototype** (#1358).
- **A goal holds a plan in phases.** `squadrant goal order` says which tasks start first, run side by side or wait; `squadrant goal start` starts the next phase (#1342, #1356).
- **Card numbers and a board search** on the Planner tab (#1354).
- **Open in Finder and Delete** in the Documents tab. Delete asks first and then removes the file from disk for good, without the Trash (#1359).
- **A module can declare its own document folder.** The planner's task results and daily logs now show in the Documents tab; a root takes an optional `skip` pattern (#1336, #1349).
- **A plain Claude session inside a project folder** gets the workspace hooks too: the session-start lines and the one question about an unsorted document. `defaults.documentTurnCheck: "off"` turns the question off (#1339, #1346).
- **A notice when `kinds.yaml` is behind the default kinds** (#1340, #1352).
- **A short guide for picking a document kind** in the workspace skill (#1348).

### Changed

- **Retention can have two stages: hide, then delete list.** With the default kinds, `backup` is hidden after 90 days and listed for deletion after 180, and `plan` is hidden 30 days after it is closed or a year after its last change. Nothing is deleted by itself (#1334, #1347).
- **Kinds are grouped by time, and `review` is its own kind.** The captain session registry moved to the state folder (#1338, #1345).

### Fixed

- **A reopened card goes back to the captain or crew that held it,** with its conversation, instead of always getting a new captain (#1355).
- **The Documents tab no longer freezes the dashboard** while it checks the disk (#1337, #1343).
- **Four workspace catalog defects:** a document lost its author when a turn ended on a question, `workspace new` added a date twice, a deleted unsorted file stayed in the inbox, and `supersede` took only ids (#1330, #1344).

## [0.47.0] - 2026-12-25

The planner after its first days of use: "finished" is now checked, "done" can run your project's own steps, and any Claude session can become a captain. Outside the planner, a held message is no longer counted as delivered.

**Upgrade:** run `squadrant update`. squadrant also adds a link at `~/.claude/skills/squadrant` so that every Claude session has the `join` and `take-task` skills; a folder or link there that is not squadrant's is left alone. Restart captains that are already open (close and resume once) so that they get the new plugin module and instructions.

**If a project runs the commander:** a finished report is now refused when `squadrant verify` evidence is missing or red. `verifyGate: off` turns that off.

### Added

- **Finished work is checked.** Before a finished report counts, the daemon wants the work committed on its own branch, `squadrant verify` green for that commit, a live check or a written reason for none, and a passed CI when there is a pull request. A captain's crews need the first two only. Work without commits is not checked (#1321).
- **Done runs your project's steps.** `~/squadrant/planner/<project>/done.yaml` lists commands for the daemon and instructions for the task's session. A failed step goes to "Waiting for you" with "Try again". The `squadrant:done-workflow` skill writes the file; without one, done only marks the task done (#1321).
- **A captain without a task.** `/squadrant:join` turns an ordinary Claude session into one, with its conversation; `squadrant captain open --brief-file <file>` opens one in a new tab. A session that takes a task now moves into the task's worktree (#1317, #1322).
- **A captain is compacted when its plan is accepted**, if its context is at 100k tokens or more, and then goes on with the plan and its handoff (#1320, #1323).
- **Cards show difficulty, pull request or worktree, and ticket.** Sessions put what they create on their card with `squadrant task attach` (#1319).

### Changed

- **A week goal ends on Sunday** (it ended on Friday). Saved deadlines are not rewritten (#1324).

### Fixed

- **A message that Claude Code holds for approval is no longer counted as delivered**, so captains do not silently lose `task.done` and other events. It stays queued, is offered again and raises an alert. A captain moved to the background is followed to its new process. A `ping` or Telegram message that is held is still lost if nobody answers (#1266, #1333).
- **Text typed during a restart in place** no longer ends up in the launch command; it is discarded (#1332).
- **`crew resume` waits for a card that is closing**, so the worktree is not removed from under the resumed crew (#1331).
- **A card started again from the backlog goes on** where it stopped (#1325, #1326).
- **Small planner gaps from the first operator test:** what a captain sends while the daemon is down is kept and applied later, a finished crew can report again, notices and dialog picks reach the right place (#1313, #1314, #1329).

## [0.46.0] - 2026-12-24

A planner. A project can now run a **commander** instead of its single captain: you give it tasks, it starts a captain for each hard one and a crew for each easy one, and every state is on a record the daemon keeps. The dashboard has a **Planner** tab that shows those records as a board with goals. Off by default. PRs #1296, #1299, #1300.

**Upgrade:** run `squadrant update`. The daemon restarts and adds one hook to `~/.claude/settings.json`. Workspaces and tabs get new names (see Changed); a workspace that is open under its old name keeps working. Captains that are already open keep their old instructions until you restart them.

**Try the commander on one project:** finish the open work of its captain or file it as tasks, then `squadrant commander on <project>` and `squadrant captain restart <project>`. `squadrant commander off <project>` goes back; the records stay. Claude only for now.

### Added

- **Commander and task records.** Tell the commander a task: it is saved first, then a captain or a crew starts in its own tab, where you talk to it. Every question, plan, report, answer and "done" is on the task record with its time, also what happens while the daemon is down. `squadrant task status` says what waits for you, `squadrant task --help` lists the rest. Only you accept a plan or call a captain's task done; you can say it in the captain's own tab (#1298, #1299, #1304).
- **Goals** for the day, the week and the month, shared by a project's group. A session is told the goal of its task and the time left. A goal can be carried over with the due dates of its open tasks, let go, marked reached and reopened; reopening a task of a reached goal reopens the goal (#1298, #1307, #1308, #1309, #1310).
- **Planner tab on the dashboard.** One board per project group: Backlog, Planning, In progress, Waiting for you, Done. Answer questions and permission prompts of crews on the card, accept plans, drag cards and goals, undo a drop, and chat with the commander. Everything works without the dashboard too (#1269, #1300, #1303).
- **Sessions of a finished task close by themselves.** A session is only closed when its turn is over, a worktree is removed only when nothing exists only there, and a closed session can be resumed with its conversation. The board asks first; `--keep-sessions` keeps them (#1305).
- **A redone step reruns the later steps.** When a step of a captain's plan is done again, every later phase is done again after it, in order; steps side by side are not (#1304).
- **`/squadrant:take-task`** turns the Claude session you are in into the captain or crew of a task (#1298).

### Changed

- **New names, for every project.** The workspace is `⚓ <project>-workspace` (was `⚓ <project>-captain`) and its first tab is `⚓ <project>:captain` or `⚓ <project>:commander`. An open workspace is renamed in place at the next `squadrant launch` or `captain restart`; the config is not rewritten, and a name you chose stays. After going back to 0.45, rename the workspace and its first tab back, or launch again (#1298).
- **A command that did not work says so.** `crew spawn`, `side spawn` and `dispatch` warn when the first message was not delivered; `crew resume` fails when Claude does not come up; `crew close` and `side close` fail when the tab could not be closed; a queued compact that will never run is reported (#1306, #1311).
- **A tab left behind by Ctrl+C is no open session any more.** Resuming closes the leftover shell and opens the session again (#1306).
- **The Documents drawer can be made wider** by dragging its edge (#1300).
- **Docs: where squadrant keeps its data.** Settings, system state and your documents each have one place, with a table per module (#1295, #1296).

### Fixed

- **A crew reads as working once its permission prompt is answered.** Before, it showed as blocked while the approved command ran, and the next prompt showed the text of the first (#1312).
- **A crew's done, blocked or failed signal is kept while the daemon is down** and applied once when it is back, with its own time (#1312).
- **A `dispatch` with a broken record is refused.** Before, it was stored and could stop the daemon later (#1299).

### Known gaps

Small ones are listed in #1313 and #1314. Not tried live: Telegram messages of the commander, a reboot of the machine, Safari and Firefox.

## [0.45.0] - 2026-12-23

Documents follow the work better. One document can belong to several projects, the turn-end question goes only to the session that made or changed the document, and what you decide in a thread or a side session is saved as a document you can find later. PRs #1291, #1293.

**Upgrade:** run `squadrant update`. The daemon restarts. Captains and side sessions that are already open keep their old instructions until you restart them; the old way of closing a side session still works.

### Added

- **One document for several projects.** A document keeps its one file and its home project, and can also be for others: `squadrant workspace add <path> --also <project|group>`, or the menu on the project badge in the Documents tab, with "All of <group>" and Undo. `find --project` and the page's project filter match both (#1289, #1291).
- **Thread decisions are saved as documents.** Parking a thread with a decision also writes the question, decision, reasons, rejected options and actions to `<project>/artifacts/decisions/`. A later park writes a new file. An open question ("not decided") writes none, and a failed write never stops the park (#1292, #1293).

### Changed

- **A side session's closing report holds the whole result:** what was decided and why, findings, rejected options, links to its documents and issues, open questions and the next step. Before, it was one line. `record-side-handoff.sh` takes the text from stdin with a fifth argument `-`, and never overwrites an earlier report (#1292, #1293).
- **New projects get only `handoffs/` and `artifacts/` in the workspace.** The `inbox/` folder was never used, and side session reports go to `artifacts/reports/` since 0.44.0. Existing folders stay (#1292, #1293).

### Fixed

- **The turn-end document check asks only the session that made or changed the document,** in any project. Before, reading, listing or mentioning a file was enough, so a session could be asked about another project's documents. A document that already has a kind is never asked about when it is only changed (#1290, #1291).

## [0.44.0] - 2026-12-23

A Documents tab for your workspace. `squadrant workspace` catalogues the documents your sessions and crews write, and the web dashboard has a new Home page and a Documents tab where you can find, sort and correct them. This release also stops squadrant from overwriting config files it cannot read. PRs #1215, #1273–#1275, #1278, #1281, #1283–#1285.

**Upgrade:** run `squadrant update`. The daemon restarts and adds three document hooks to `~/.claude/settings.json`; they do nothing until you create a catalog with `squadrant workspace scan` (try `scan --dry-run` first; needs Node 22.13 or newer). Running crews keep their old hook set until they are respawned.

### Added

- **Document catalog (`squadrant workspace`).** One SQLite file and one hand-edited `kinds.yaml` under the workspace root record each document with its kind, project and history. Files stay where they are. Commands: `new`, `add`, `find`, `show`, `supersede`, `move` (with undo), `close`, `snapshot`, `scan`, `reconcile`, `sweep`, `kinds`, `status`, `open`. Links can be catalogued too. Only `sweep --apply` deletes a catalogued file, in a terminal, after a y/N question (#1268, #1274).
- **Documents tab.** Cards, list and tree views, filters, and search that also looks inside folder documents. You can sort documents, edit them in place, add a kind or a link, and drop a file to file it. The page checks the disk on Refresh, and by itself when it is opened and the last check is over 5 minutes old. Nothing in the dashboard deletes (#1270, #1274).
- **Dashboard Home and theme switch.** `squadrant dashboard --web` opens on a Home page (what needs you, priorities, one card per module). The six earlier tabs are under System. Theme: Auto, Light or Dark. Only a loopback Host header is answered (#1270, #1273). Panels can act through `POST /panel/<id>/act`, which accepts only the dashboard's own Origin. There is no token, so other programs on the same machine are not kept out (#1278).
- **Document hooks for Claude sessions.** A written file is recorded, a new session gets the kinds and features, and a turn that leaves a document without a place is held once so the agent can sort it. Off switches: `defaults.documentSuggestions: "off"` and `defaults.documentTurnCheck: "off"`. For other agents, the daemon's daily check finds the files, or they run `workspace add` (#1268, #1274).
- **New skills.** `workspace` and `workspace-tidy` for documents (#1274); `research`, which makes research side sessions check what already exists before they suggest anything (#1281); `live-check`, which guides an agent to build a project's own live-check tool (#1082, #1284).

### Changed

- **`crew spawn --agent gemini` stops with an error,** and so does a routing rule that names gemini. Gemini has no crew launcher; before, the spawn went wrong later (#1275).
- **The old `squadrant workspace` vault subcommands are gone** (`read`, `write`, `list`, `exists`, `mkdir`). The command now works on the document catalog (#1274).
- **Shorter captain handoff after a compact.** The text put back into the session is at most 6,000 characters: the current state, the next steps that fit, and the path of the full file. Settled decisions move to `artifacts/decision-log.md` and parked items to `artifacts/backlog.md` (#1207, #1215).

### Fixed

- **Config files that cannot be read are never overwritten.** A broken `config.json` used to read as "no projects", and the next save wrote that over the file. A broken `~/.claude/settings.json` was replaced by squadrant's hooks only. Both now stay as they are, with a message that names the file. The daemon keeps running on the last good config. Writes go through a temp file and a rename (#1275).
- **Shell code in a task no longer runs.** `$(…)` and backticks in a prompt could be expanded by the shell at launch. Prompts are now single-quoted for all agents (#1275).
- **No duplicate mailbox numbers.** The daemon and CLI commands that write to a captain's mailbox at the same time now share one lock (#1275).
- **Crew events are reported once.** A Claude crew had two hook sets reporting the same events. The global set now owns them, and the crew's own set stays as a fallback. Hook commands also skip the CLI's startup work (#1275).
- **Squadrant starts on Node 18 and 20 again.** Since v0.17.0 every command crashed on a Node without built-in SQLite. Only the document catalog needs it now: `squadrant workspace` and the Documents tab ask for Node 22.13 or newer, and everything else works.
- **A config without a `defaults` section works.** Missing top-level sections use the built-in defaults, in memory only.
- **`retro` and `standup` use your local day.** East of UTC, `retro` never read today's log. `retro` now also reads the "Key Decisions" section (#1282, #1283).

## [0.43.0] - 2026-12-14

Bug sweep. A crew that runs past its time limit is no longer cancelled, stale and repeated crew alerts stop, `crew approve` stops opening duplicate PRs, and MCP tools are scoped to the session's role. PRs #1254–#1261 (via #1262).

**Upgrade:** run `squadrant update`. The daemon restarts. The hook installer tidies duplicate squadrant hook entries in `~/.claude/settings.json` on that boot.

### Changed

- **A live crew past its time limit is no longer cancelled.** A live interactive crew past `defaults.taskTimeoutMs` (8h by default) now sends the captain one CREW OVERTIME per working stretch and keeps running. Headless tasks, and crews whose surface is gone, are still cancelled with CREW TIMEOUT (#1112, #1257).
- **MCP tools follow the session's role.** Captains see the captain tools, crews see only the `crew_signal_*` tools, and thread, side and plain sessions see none (their calls are refused) (#1103, #1067, #1255).
- **A changed question or note pings again.** An explicit `crew signal blocked` with a different question on a crew that is already blocked pushes a new CREW BLOCKED, and a repeated `review` with a changed note pushes a new CREW REVIEW. Auto-detected, permission and re-nudge blocks keep the first question (#1100, #1261).
- **`crew send` tells you what it knows.** It prints `✔ Queued for …` or `✔ Accepted by … receipt not confirmed` instead of always printing `✔ Sent` (#1073, #1261).
- **`doctor` checks claude-mem.** It WARNs when claude-mem is installed but Bun, its database or its worker is broken. `--fix claude-mem` installs Bun with brew (opt-in) (#884, #1260).

### Fixed

- **`crew approve` reuses an open PR.** It pushes unpushed commits to the existing PR, reports a merged PR with nothing new as such, and never opens a duplicate (#748, #1256).
- **No more stale crew alerts.** A CREW BLOCKED REMINDER for a crew that is no longer blocked is dropped, and a reminder is sent once per question even across daemon restarts (#997). Tool markers are cleared when a task ends, and a Monitor marker older than 60 minutes is dropped, so a crew with a long-running Monitor shows idle instead of stalled (#961) (#1257).
- **Duplicate hook entries are collapsed.** The hook installer folds duplicate copies of a squadrant hook command in `~/.claude/settings.json` into one and logs how many it dropped. Handlers that are not squadrant's are untouched (#1141, #1254).
- **`squadrant command` and `dashboard` find the right workspace** from the caller's surface id instead of a stale `CMUX_WORKSPACE_ID` (#1167, #1258).
- **A dispatch cut by a daemon restart reads "status unknown".** A cross-project dispatch whose exit was not seen because of a restart is reported as "❔ status unknown … do NOT re-dispatch", not "failed" (#585, #1259).
- **Delivery gaps closed.** Captain delivery waits during the first captain-channel build at daemon boot and falls back to the pane after a failed attempt. A compact-resume message the captain channel does not take goes to the mailbox. A Telegram inbound delivery that throws goes to the mailbox and the update is acked, so later updates are not blocked. The codex first turn is awaited, and a side or thread first turn that is not delivered prints a warning (#1100, #1261).
- **Temp dirs use `mkdtemp`** (#572, #1255).

## [0.42.0] - 2026-12-10

Squadrant stops typing into Claude sessions. A small module inside each Claude session (part of the squadrant plugin) now runs compact, message delivery and threads from within the session. Typing into the pane stays as the fallback. Threads open as a pane beside the captain's chat instead of a new tab. Epic #1243, PRs #1247–#1250.

**Upgrade:** run `squadrant update`. The daemon restarts. A session that hasn't loaded the module keeps using the typed path; relaunch it to load the module. To turn it off, set `defaults.pluginControl: "off"`.

### Added

- **Claude plugin control.** The daemon serves a private unix socket (`<stateRoot>/plugin-control/control.sock`), and the in-session module long-polls it. A request is typed only when no module has polled within 30 s or none picks it up within 5 s. Once a module picks a request up, it is never typed. `defaults.pluginControl` (`on` | `off`, default `on`, read per request) is the switch (#1244, #1247).
- **Compact through the module.** Crew and captain `/compact` run inside the session, so a long `--keep` is no longer pasted as content and left unsent. `crew compact --cancel` on a compact the module already runs says it is running and cannot be cancelled (#1245, #1248).
- **Messages through the module.** Captain mailbox delivery, `crew send`, a crew's first turn, and side and thread sends go through the module first. A draft or dialog the module reports only defers typing; "empty" never authorises it. The CLI types only when it knows for sure the module did not take the message; a timeout counts as unknown and is never typed. A message the module picked up but could not submit is reported to the captain as `MESSAGE NOT DELIVERED [<label>] — <reason>`, never retyped. Captain compact and restart read idle from the module's session state, not the screen (#1246, #1249).
- **Threads in a pane.** With a Claude captain whose module answers, `squadrant thread open` runs the thread as a fork of the captain's own session in a pane beside the chat. A band under the chat lists open threads, and several threads show as tabs. The thread has full captain power. Its permission asks appear in its own pane with Allow once, Allow for the rest of this thread, Deny, and Deny with a note. A thread-wide grant covers a prefix only for listed read, build and test commands with plain arguments; anything else is the exact command, and the grant is never saved. `/park` (or the Park button, or `squadrant thread park`) delivers one decision exactly once; Hide pane only hides it. Open pane threads re-attach after a captain restart into the same session; a new session marks them lost. Tab threads stay the fallback for other agents, `pluginControl: off`, or a module that doesn't answer (#1196, #1250).

### Fixed

- **Dev captains stay isolated.** `squadrant dev` sessions now carry `SQUADRANT_WORKSPACE_DIR`, so a dev captain no longer writes its session registry into the real workspace (#1250).

## [0.41.1] - 2026-12-07

Lost sessions come back, and squadrant stops moving your focus. Side sessions and crews can be resumed after their tab or the whole workspace is closed, unfinished side sessions reopen on `squadrant launch`, and no squadrant command changes the cmux workspace you are looking at. PRs #1236–#1240.

**Upgrade:** run `squadrant update`. The daemon restarts; captains pick up the updated instructions (`crew resume`) on their next launch. No new hooks.

### Added

- **Side sessions are recorded and can be resumed.** Every side session keeps a record (session id, role, worktree, open/finished). It counts as finished only when it sends its handoff, or on `squadrant side close` / `side done`; a tab or workspace closed by hand leaves it open. New: `squadrant side list <project> --all`, `squadrant side resume <project> <name>`, `squadrant side done <project> <name>`, MCP `side_resume`. `squadrant launch` resumes unfinished side sessions when it recreates the workspace (opt out with `defaults.sideAutoResume: false`) (#1065, #1238).
- **`squadrant crew resume <project> <name> [--message …]`** reopens a closed crew on the same task, session and branch through the normal spawn path, so `crew send`, signals, compact and close work again. A pruned worktree is recreated from its branch. It refuses a live crew, a non-claude crew, a crew without a recorded session, and `maxCrew`. MCP `crew_resume` (#1064, #1239).

### Changed

- **squadrant never changes your cmux focus.** New workspaces open unfocused, the jump back to the calling workspace and `launch`'s "switching to it" are gone, and a captain restart no longer brings its workspace forward. `squadrant diff` and the visible debug tab take focus only with an explicit `--focus` (`--no-focus` is kept as a no-op). `captain restart --focus` is removed (#1240).
- **Compact handles a prompt suggestion like message delivery does.** Crew and captain compact run the backspace liveness probe once the same screen-read draft has stood for 3 polls, so a Claude Code prompt suggestion no longer blocks a compact; a real draft still waits. The "still waiting" line now says whether the draft verdict came from cmux (`draft (native)`) or the screen (`draft (screen)`) (#1237).

### Fixed

- **A relaunched captain resumes its own session.** A claude captain resumed with `claude -c` (newest session in its folder), which could reopen a research side session as the captain. It now resumes its newest recorded session and never a side session's (#867, #1238).
- **Concurrent dev daemons no longer share workspaces.** Each dev root's captain workspace title carries a short hash of the root, so two dev roots with the same project name never drive or close each other's workspace, and `squadrant dev down` closes only its own (#1236).

## [0.41.0] - 2026-12-06

Bug fixes. Messages to captains and crews arrive once and whole, a captain compact no longer hangs, a sleeping or offline machine no longer looks like a broken reactor, and cross-project dispatch actually runs. PRs #1214, #1217, #1219–#1222, #1229–#1233.

**Upgrade:** run `squadrant update`. The daemon restarts and installs one new managed Claude Code hook (`PostToolUseFailure`). No captain relaunch is needed.

### Added

- **Crew compact tells the captain.** When a `squadrant crew compact` finishes, the captain gets `CREW COMPACT DONE`; when no finish signal arrives in time, `CREW COMPACT UNCONFIRMED`; when it is dropped (the crew ended, the operator took over), `CREW COMPACT DROPPED` (#1227, #1231).
- **`delivery.busyCapMs`** sets how long a captain's busy mark lasts without a tool call (default 10 min) (#1218, #1222).

### Changed

- **Cross-project dispatch launches its crew.** `squadrant dispatch <project> "<task>"` (and the MCP `dispatch` tool) now starts the crew in the target project, headless or interactive per `--mode`, like a local dispatch. The target captain gets `CREW STARTED … dispatched by captain:<origin>`, and the origin gets the result when the task settles. Before, the target captain only got a notice that read as if a crew had started, and nothing ran. Interactive dispatch uses the target project's crew routing unless `--provider` is given. Headless crews run in the target's checkout with `claude -p` default permissions; send work that edits code with `--mode interactive` (#1195, #1220).
- **`config set delivery.*` restarts the daemon**, like other keys the daemon reads only at boot. Before, the change silently did nothing until the next restart (#1224, #1229).

### Fixed

- **Captain compact hung on one project.** A queued captain `/compact` could wait 10 minutes and give up with `delivery-in-flight` for the second project in config order: its check always landed inside that project's delivery pass. The compact now keeps its hold and waits (up to 5 s) for the pass to end (#1216, #1217).
- **A restart is never overridden by a compact.** A captain restart requested while a compact was preparing could lose its delivery hold to the compact; the compact now yields (#1225, #1230).
- **No duplicate messages while a captain asks a question.** A message handed to a captain with an open question or permission prompt was offered again every 90 s once the 10-minute busy mark lapsed, so it arrived up to 5 times and was then marked `expired`. An open prompt now counts as busy for as long as it is open, and a later ack corrects an `expired` entry (#1218, #1222).
- **Long messages to an idle crew arrive whole.** The pane fallback of `crew send` folded newlines and Claude Code split the long burst at guessed paste boundaries, sometimes dropping a middle chunk. It is now a bracketed paste with the text unchanged (cmux ≥ 0.65), and a failed task lookup is reported instead of a plain "Sent" (#1124, #1221).
- **`crew answer --text` no longer declines the question.** It pressed Enter on the empty "Type something." row before typing, which Claude Code records as "Declined to answer". The text is now typed first, and every option row is read on newer Claude Code prompts (#1223, #1232).
- **No false `CREW STALLED` after a failed tool call.** A failed tool call fires `PostToolUseFailure`, not `PostToolUse`, so the tool window never closed and the watchdog escalated an idle crew 30 minutes later. squadrant now registers that hook (#1157, #1219).
- **Denied or cancelled tool calls end the turn.** A tool call denied at a permission prompt, by a rule, or cancelled with Esc fires no hook at all. Claude Code's `idle_prompt` notification (about 60 s later) now ends such a turn: it clears the stale tool window and a block raised by a permission prompt. A crew blocked on its own question stays blocked, and `idle_prompt` never moves a task to working (#1226, #1233).
- **Reactor: sleep and offline are not failures.** A poll that spanned a Mac sleep (detected from `kern.waketime`) is discarded and retried; a failure while the network is down (TCP check to api.github.com) backs off quietly. Only an outage over 2 hours gets one "machine offline" line. Real failures (auth, rate limit, missing `gh`) still alert (#1213, #1214).

## [0.40.0] - 2026-12-02

Sessions you can trust. squadrant now reads each session's state from the agent's own report instead of cmux, every captain message carries a delivery receipt, a captain restart relaunches only the captain and leaves crews and side sessions running, and projects can subscribe to other repos' PR events. PRs #1185, #1186, #1188, #1198, #1203, #1204.

**Upgrade:** run `squadrant update`, then relaunch every captain once (`/squadrant:restart`, which is now the quick in-tab restart). The relaunch gives each captain its pane identity (`SQUADRANT_PANE_KEY`); captains you do not relaunch keep working and are found from their Claude session file.

### Added

- **Native session status.** Each session's state (`starting`, `busy`, `idle`, `waiting`, `ended`, `gone`, `unknown`) comes from the agent's own report. For Claude that is `~/.claude/sessions/<pid>.json`, with hooks as fallback, and a pid + process start-time floor, so a dead or reused pid never reads alive. Captains report through their hooks too, and the permission gate reports `waiting`. The cmux hook store is no longer read for liveness. `squadrant status` prints a **Session activity** table (activity, source, age). After a daemon restart everything reads `unknown` until a fresh signal (#1178, #1186).
- **Mailbox delivery receipts.** Every captain message moves through `queued → handed → acked` (forward only; `expired` after 5 unacked handoffs, never over `acked`). The ack comes from the captain's own hook seeing the message header, or from the peer-socket receipt. A handed but unacked message is offered again after 90 s, but not while the captain is mid-turn. Deliveries are fenced by the captain's session id, so messages handed to a session that went away are offered to the new one. Idempotency keys on `runtime send` and `crew signal` (and the MCP tools) make retries safe. Receipts live in a sidecar file; the mailbox log is unchanged (#1177, #1185).
- **Captain-only restart.** `squadrant captain restart` and `/squadrant:restart` now default to a quick restart run by the daemon: delivery is held at once, the captain is stopped when idle (`/exit`, then SIGTERM), and the launch command is typed into the same tab once the old process and its peer socket are gone. Crews, side sessions and other tabs keep running, and messages sent meanwhile arrive once, to the new session. `--fresh` keeps the old whole-workspace relaunch. A failed restart keeps messages held, shows `restart-failed` in `squadrant status` and tells the operator; running it again skips the stop step (#1179, #1203).
- **Reactor subscriptions.** A project can subscribe to other repos' GitHub PR events (`projects/<name>.json → reactor.subscribe.github`). Each repo is polled once per tick into a shared event pool; each project has its own cursor and delivery receipt and catches up after its captain was down. The GitHub source runs out of process over a stdin/stdout JSON protocol, the boundary for user-written sources later. A failing or rate-limited repo is announced once and never blocks the others. v1 reactor state is migrated without a re-baseline. Guide: `docs/guides/reactor-sources.md` (#1171, #1198).

### Changed

- **A crew whose process dies is cancelled.** A crew killed, crashed or `/exit`ed while its tab stays open now ends as `cancelled`, and the captain gets `CREW GONE`. Before, it stayed non-terminal forever (#1186).
- **Compact waits for the agent's own report.** A queued `/compact` waits while the captain reports `busy` or `waiting`, even when the pane looks idle, and is never typed into the shell of a captain that has `ended`. Compact and restart share one idle check and one delivery hold (#1203).
- **Messages during a restart queue.** `squadrant ping` and Telegram messages go to the mailbox while a captain restart is in progress, instead of straight to the old session (#1203).
- **Reactor polls in parallel.** The GitHub reactor polls projects concurrently, and a changed `intervalMs` applies without a daemon restart (#1188).

### Fixed

- **Captains on a non-default socket.** A captain started outside `squadrant launch` (for example a re-attached background session) used to get every message by pane fallback. Delivery now uses the peer socket of the session the daemon tracks for that captain (same session id and process), and never writes to any other socket (#1179, #1203).
- **A child `claude` no longer takes over the captain.** A `claude -p` run from the captain's Bash inherits the captain's environment; its hooks no longer move the delivery generation, the busy mark or acks, or rebind the captain in the session tracker (#1199, #1204).
- **Projects under a symlinked path** (for example `$TMPDIR` on macOS) are found by every hook that resolves the project from the working directory (#1186).
- **Reactor messages survive a daemon restart.** A reactor message still pending across a restart was acked without being delivered; reactor messages are now exempt from the 5-minute stale skip (#1198).
- **No lost message at a compact boundary.** A message handed to the captain right as it compacted is offered again after the compact (#1026, #1185).

## [0.39.0] - 2026-11-27

Verification and awareness. `squadrant verify` gives a local, SHA-keyed green gate that crews must pass before signaling done, captains read the handoff through one reader that says whether it is still fresh, and an opt-in GitHub reactor tells captains when their PRs merge, conflict or get comments. PRs #1156, #1158–#1166, #1170, #1174.

**Upgrade:** run `squadrant update` (installs, restarts the daemon on the new code and lists the captains to relaunch), then relaunch captains to pick up the new templates and startup prompt delivery. Crews pick up the new templates on their next spawn.

### Added

- **`squadrant verify`.** Runs the steps in `.squadrant/verify.json`, writes evidence to `.squadrant/evidence/<HEAD sha>.json` (plus a `.md` summary) and exits non-zero on a failed required step or meta-check: an all-skipped db/integration step, an assertion changed in a high-tier spec without a `test-change:` note, and the touched high-tier invariants are always listed. `squadrant verify install-hook --mode run|check` installs a `pre-push` gate (an existing hook is chained). The evidence directory is ignored through `.git/info/exclude`, so a first run leaves the tree clean (#1136, #1158, #1162).
- **Risk map.** `.squadrant/risk-map.json` assigns globs a tier (`high`/`med`/`low`) with invariants and required steps; `squadrant verify risk [--base] [--repo]` prints the label, files, invariants and required steps as JSON, and evidence records the risk label. A touched high entry's required steps must exist in `verify.json` (#1136, #1160, #1163).
- **Crew signal evidence gate.** `crew signal done|review` (CLI and the `squadrant mcp` tools, so every agent) checks the verify evidence for HEAD: GREEN, RED, STALE or MISSING. Policy `verifyGate: off | warn | refuse` (default `warn`) in `defaults.verifyGate`, overridable per project; repos without `verify.json` are skipped, `blocked`/`failed` are never gated. Crew templates run `squadrant verify` before signaling, and the captain review gate checks evidence SHA = branch head before a merge ask (#1136, #1165).
- **`squadrant handoff read <project> [--keep]`.** One reader for the captain handoff: falls back from the live file to the newest archive and returns a freshness verdict (age, source, and the sessions that ran after the handoff was written and must be read when it is stale). `read-handoff.sh` is now a shim over it (#1155, #1156, #1162).
- **GitHub reactor (opt-in).** With `githubReactor: { "enabled": true }` the daemon polls each project's open PRs by the operator (default every 120 s) and tells the captain once when a PR is merged or closed, gets merge conflicts (only on a known mergeable → conflicting change) or gets new comments or reviews. The first poll is a silent baseline; changes while the daemon or captain was down are reported once on the next poll; at most one undelivered reactor message per project, later changes are folded into the next one. State: `<stateRoot>/github-reactor/<project>.json` (#1170).
- **Human review guide v2** under `plugin/skills/human-review-guide/v2/`: review effort follows the risk tier and shows the verify evidence (#1136, #1164).

### Fixed

- **Idle crews stay idle.** Claude's `idle_prompt` notification (and other notifications that are not a permission or input request) no longer counts as crew activity. It used to flip an idle crew back to `working` a minute after its turn ended, so `crew list` showed it working and a queued `crew compact` timed out after 10 minutes (#1173, #1174).
- **Captain startup prompt is a launch arg.** Claude captains and command sessions get the startup prompt as the first turn of the `claude` launch command instead of having it typed into the pane, so a parallel `launch --all` can no longer leave the prompt stuck in the input box (#1102, #1166).

## [0.38.1] - 2026-11-19

Updating. squadrant can now say how important a release is, and update itself: `squadrant update` installs the new version, restarts the daemon on it and lists the captains to relaunch. PRs #1151, #1152.

**Upgrade:** this one is still manual: `npm i -g squadrant@latest` (or your package manager), then `squadrant heal daemon`, then relaunch captains. From the next release on, run `squadrant update`.

### Added

- **`squadrant update`.** Detects the package manager (npm, pnpm, yarn), installs `squadrant@latest` (or `--to <version>`), checks the installed version, restarts the daemon on the new code (`heal daemon`) and lists the live captains to relaunch with `/squadrant:restart`. Refuses while crews are live (`--force` overrides) and on a dev, linked or git checkout. `--check` reports current, latest, level, reason and minSafe; `--dry-run` prints the commands. Never runs automatically (#1150, #1152).
- **Update importance.** A release may set `squadrantUpdate: { level, reason, minSafe }` in its published `package.json` (how: CONTRIBUTING.md). A normal release keeps the one-line notice; an important release prints a louder line with the reason; an install below `minSafe` is warned on every command and in `squadrant doctor` and `squadrant status`. Every notice now says "run `squadrant update`". The daemon checks too and tells live captains once per important (or below-minSafe) version; a version counts as notified only after a captain received it (#1150, #1152).

### Fixed

- **`squadrant --version` shows the update notice.** It read nothing before exiting; it now prints the cached notice after the version line (#558, #1152).
- **`squadrant config set` keeps text as text.** On env maps (`defaults.roles.<role>.env.*`, `defaults.claudeEnv.*`) and other string fields the value is stored as typed, so `… env.X 0` writes `"0"`. The result is checked with the `config check` rules before writing; an invalid value is refused and the file is left unchanged (#1149, #1151).

## [0.38.0] - 2026-11-19

Captain context. Captains load a short startup skill instead of the whole 43 KB playbook, the playbook is split into a core plus on-demand reference files that survive `/compact`, roles can carry their own environment variables (for example Claude Code code mode for crews only), and a captain can restart itself into a fresh session. PRs #1139, #1140, #1144, #1146.

**Upgrade:** after installing, run `squadrant heal daemon` (installs the new `captain-core` SessionStart hook), then relaunch captains to pick up the new startup skill and templates.

### Added

- **`captain-startup` skill.** Captain startup loads only the 4-step contract (facts, branch-state flags, live crews, handoff once) plus the short `captain-ops` core; the launch prompt and both captain templates point to it. Startup context in an end-to-end check: ~17.9k → ~2.7k tokens added during the startup turn. `handoff facts` and `read-handoff.sh` must run in sequence, never in parallel, so the handoff is printed once (#1142, #1109, #1144).
- **Per-role environment variables.** `defaults.roles.<role>.env` (captain, crew, side, command; threads use the captain's) is passed to that role's agent process at launch, for every agent. `SQUADRANT_*` keys and invalid names are ignored and reported by `squadrant config check`; absent ⇒ the launch line is unchanged. A launch-time variable overrides `~/.claude/settings.json` `env`, so `"captain": { "env": { "CLAUDE_CODE_EXPERIMENTAL_CODE_MODE": "0" } }` keeps Claude Code code mode for crews only (#1143, #1146).
- **`squadrant captain restart <project>` and `/squadrant:restart` (`/squadrant:rs`).** The skill writes the handoff and daily log, then a detached helper waits until the captain is idle, closes its workspace and runs `launch --fresh`; the new session resumes from the handoff. Never run `launch <project> --fresh` from the captain's own pane (#1137, #1139).

### Changed

- **`captain-ops` split into a core and reference files.** `SKILL.md` is now a ~2.7 KB core holding the one trigger table (which reference file to read before each action) and the rules that live only there; `spawning`, `briefs`, `coordination`, `question-triage`, `review-gate`, `status-board`, `shutdown`, `knowledge` and `cross-project` are read on demand. Text projections (AGENTS.md and similar) append the reference files; the opencode skill sync copies them. The stale Task Master section and text that only repeated the captain template were removed; every rule is accounted for in `docs/specs/2026-11-19-captain-ops-split-inventory.md` (#1109, #1144).
- **Captain behavior survives `/compact`.** On SessionStart(source=compact) a captain gets the `captain-ops` core back through its own hook command, `squadrant hooks claude captain-core`, with its own context string so a large handoff cannot cut it off. Both captain templates also tell a compacted captain to reload `captain-ops` if the trigger table is missing (agents without a compact hook rely on this) (#1109, #1144).

### Fixed

- **Crew spawn blocked by the folder-trust dialog.** Claude Code asks to trust each new `--add-dir` folder, which stopped every crew before its first turn. `squadrant crew spawn` now pre-trusts squadrant's state root once in `~/.claude.json` (inherited by every per-task brief folder) (#1138, #1140).

## [0.37.0] - 2026-11-16

Token budget. Large idle crews get compacted while their prompt cache is still warm instead of being reused at full size, a crew compact you asked for either runs or you are told it did not, and the operator's output style reaches every Claude session squadrant launches. PRs #1131, #1132, #1133.

**Upgrade:** after installing, run `squadrant heal daemon`. Relaunch captains and crews to pick up an operator style.

### Added

- **Operator style section.** Profile traits of `kind: style` have their own cap (1,500 chars per audience view) outside the 3,000-char core cap and are no longer injected at SessionStart. At launch they are rendered after the role prompt into `<config dir>/styled-prompts/<role file>`, which is passed through the existing `--append-system-prompt-file`, so the style stacks with any `/output-style`. Claude only for now (codex, opencode and gemini: #1130). With no style traits the launch command is unchanged. `squadrant doctor` has an "Operator Style" section per role and agent; `profile list` shows the style size. squadrant writes no agent instruction or settings file for this (#1129, #1131).
- **Warm-compact nudge.** When a live crew has been idle for 50 minutes (prompt cache TTL assumed 60) at 100k context or more, the captain gets one line per idle period: compact it now with `crew compact --keep …`, or let it go cold. It never compacts. Config: `contextBudget.warmNudge`, `warmNudgeIdleMin`, `warmNudgeCtx`, per-project override like the other budget fields (#1126, #1132).
- **Crew reuse gate.** A `crew send` (CLI and MCP `crew_send`) that would reopen a finished crew at or above `contextBudget.crewGate` (default 250k) is refused until the crew is compacted; `--no-compact` (MCP `no_compact`) sends anyway. Sends to a working crew are never gated (#1126, #1132).

### Changed

- **One context warning per task.** The `crew send` hint from `crewSoft` is shown once per task instead of on every send, and names the compact command (#1126, #1132).
- **Crew compact queue.** A request is acknowledged as soon as the daemon queues it, so MCP `crew_compact` no longer reports "unavailable" for a queued compact. One queued compact per crew: a repeat request joins it and a new `--keep` replaces the old one. A queued compact holds `crew send` only when the crew is idle and the compact is about to run (or once `/compact` is typed); sends to a busy or blocked crew go through and the compact stays queued (#1125, #1133).

### Fixed

- **Silently dropped crew compacts.** A compact that does not run within 10 minutes, or whose `/compact` Enter is not confirmed three times, is dropped with one `CREW COMPACT DROPPED` captain notice instead of only a log line (#1125, #1087, #1133).
- **Context meter after `/compact`.** The meter now reads the compact boundary's post-compact size until the next turn writes usage, so crew and captain meters no longer report the pre-compact size right after a compact (#1132).

## [0.36.1] - 2026-11-11

Hotfix. `squadrant crew spawn` no longer aborts when a target repo's committed lockfile is out of date, and a failed worktree install no longer leaves an orphan worktree and branch behind. PR #1121.

### Fixed

- **Stale lockfile aborted every crew spawn.** When the worktree's frozen install (`pnpm install --frozen-lockfile`, `yarn install --frozen-lockfile`, `npm ci`, `bun install --frozen-lockfile`) fails with an outdated-lockfile error, it is retried once unfrozen, the committed lockfile is restored so the crew cannot commit a regenerated one, and a warning is printed on stderr. Any other install error does not fall back (#1121).
- **Failed install left an orphan worktree and branch.** When the install still fails, the worktree is removed and the just-created `crew/<name>` branch is deleted (kept if it has commits beyond base). The error now carries the package manager's own output instead of a bare `Command failed` (#1121).

## [0.36.0] - 2026-11-10

Quiet nights. A sleeping or offline machine no longer floods captains with alerts, and no longer gets a live crew cancelled: timers count awake time only, a pane-scraped crew error is reported once per error class, and CREW TIMEOUT is no longer silently dropped. The daemon now records machine, network and session status in `status/current.json`. The rules KB gets `sources.yaml` `exclude` globs, and the SessionStart rule block is ordered by measured use instead of by id. PRs #1111, #1113, #1117.

**Upgrade:** after installing, run `squadrant heal daemon`. The new `status` config block is optional (defaults on).

### Added

- **Status file.** The daemon writes `<stateRoot>/status/current.json` (machine `Awake`, network `Reachable`, `squadrant:daemon` health and one `Reachable` condition per live crew session, plus open incidents) and appends open/close records to `status/incidents.jsonl` (rotated at 1 MB, rebuilt from the log if the snapshot is corrupt). It records only; alerts are unchanged. New config block `status.{enabled, tickGapMs, postWakeGraceMs, stableAwakeMs}`; `status.enabled: false` turns the observer and the awake-time clock off (#1112, #1113).
- **`sources.yaml` `exclude`.** A KB source entry takes `exclude: [<glob>, ...]` (same syntax and base as `path`). Glob sources also always skip dotfiles (`.DS_Store`) and font files. Rules already extracted from an excluded file stay active (#1111).
- **`session: false` rule frontmatter** keeps a rule out of the SessionStart block; it still fires on its path/prompt triggers (#1114, #1117).

### Changed

- **SessionStart rule block ordered by use.** Rules are ranked by a smoothed use rate `(cited + 5) / (surfaced + 20)` from `scores.json`, after the project layer; `must-not` before `must` is now only a tie-breaker. A rule with no data sits mid-pack; a missing `scores.json` keeps the old order (#1114, #1117).
- **Sleep-aware timers.** The task-timeout ceiling, stall detection and escalation, CREW QUIET, the blocked re-nudge, the first-turn resend and the takeover nudge count awake time only, and pause for 2 minutes after a wake. A machine suspension is detected from a daemon tick gap confirmed by macOS (`kern.sleeptime`/`kern.waketime`); an unconfirmed gap is logged as an event-loop stall and pauses nothing (#1112, #1113).

### Fixed

- **CREW TIMEOUT was never delivered.** The timeout path notified with the pre-cancel record, so delivery dropped it and a crew could be cancelled with no notice. It now reaches the captain at every tier except `none` (#1112, #1113).
- **Repeated CREW WARN for one outage.** The pane probe deduplicated on the whole pane tail, which always changes (retry countdown, status line), so the same network error re-fired every probe. Claude's own `Retrying …` lines are no longer treated as errors, and a crew gets one warning per error class until it heartbeats again (#1112, #1113).

## [0.35.0] - 2026-11-05

Safe delivery. squadrant never types into a pane whose agent has exited, so message text can no longer run as a shell command. Side sessions and threads get their messages over the Claude peer channel instead of a pasted user turn, and `ping` / `runtime send` queue instead of dropping when the daemon or captain is down. A fresh relaunch no longer races the old captain's socket, and captain startup reads less: `handoff facts` drops a stale handoff copy and most claude-mem text. PRs #1097, #1099, #1105, #1106.

**Upgrade:** after installing, run `squadrant heal daemon`. Side sessions and threads started before this version keep the pane path until they are relaunched (`side spawn`, `thread resume`).

### Changed

- **Side send and thread park over the peer channel.** Claude side sessions and threads launch with a pinned messaging socket, and `side send` (CLI and MCP `side_send`) and the `thread park` request arrive as a `<cross-session-message>`, not a user turn. Sessions without a pinned socket (opencode, codex, older sessions) go through the confirmed-submit pane path; a pinned socket that refuses is an error and never falls back to the pane. The success line names the path (`peer channel, accepted` / `pane, submit confirmed`) (#1096, #1097).
- **`ping` and `runtime send` queue when the target is unreachable.** When the daemon is down or the captain workspace is not running, the message is written to the mailbox and delivered later (`runtime send` prints `Queued`). An unknown project is still an error (#1098, #1099).
- **Handoff writes consolidate.** Every handoff write (rollover and end of day) reads the previous handoff (`handoff.json`, or the newest `handoffs/*.json`), drops verified-done items, merges duplicates, and keeps every open item and decision. `write-handoff.sh` warns on stderr when a `[thread <id>]` decision of the previous handoff is missing from the new one; it still writes (#1106).
- **Smaller `handoff facts`.** The claude-mem section keeps the 5 newest decisions, each capped at 600 characters (was 20, uncapped) (#1106).

### Fixed

- **Message text could run as a shell command (security).** After an agent exited, its tab is a bare shell, and a `crew send` / `side send` / daemon delivery could paste into it, so text such as `$(…)` ran. Every pane write now requires a recognised agent input box; with none, nothing is typed and the sender is told "no agent input box is visible in that pane" (#1098, #1099).
- **`handoff facts` printed a stale handoff.** It ran before `read-handoff.sh` archives `handoff.json`, so an older archive became the checkpoint and was printed in full. The live `handoff.json` now counts, and is not repeated in the output when it wins (#1106).
- **A fresh relaunch could fail to start the captain.** The new captain refused to start while the old one still held its messaging socket, and the startup prompt landed in the shell. The launch now waits for the socket to be released (up to 10s) and fails clearly instead of typing into a shell (#1104, #1105).
- **A refused crew signal could leave its forward marker behind** when the mailbox append failed, so the message was never forwarded (#1099).

## [0.34.0] - 2026-10-29

Knowledge base phase 2, part one, and reliable typing into panes. Every KB write now commits, so a KB repo is no longer left dirty, and one `knowledge stats` covers every KB, domain and the `_user` profile with correct numbers. Daemon-typed text such as `/compact` is now confirmed after submit, a compact returns the crew to idle, and `dev up` live checks work on the first try. PRs #1085, #1086, #1088, #1091, #1092.

**Upgrade:** after installing, run `squadrant heal daemon` (it installs the new `PreCompact` hook). Then run `squadrant knowledge doctor <kb> --fix` in a terminal once per KB: it adds the KB `.gitignore`, stops tracking `index.json` and `verdicts.jsonl` in one commit, and asks y/n before committing item files that changed outside squadrant. After that, the old `<kb>/index.json` can be deleted. Relaunch running captains and crews.

### Added

- **`squadrant knowledge doctor [kb] [--fix]`.** One command checks each KB repo (missing `.gitignore` lines, files tracked but never meant to be committed, uncommitted item files), item validity for every domain, the index cache and audit-log health. `--fix` does the mechanical repairs on its own; item files changed outside a squadrant write are only committed after a y/n on a terminal, never from a crew session (#979, #1085, #1086).
- **Merged knowledge view.** `knowledge list|search|show` read the whole read set (`_user/profile` → group shared → home → `knowledge[]` shared) with an origin label on each item. `--domain` now means the KB domain (`rules|decisions|wiki|profile`) and `--category` the rule category; `--domain <category>` still works for one version with a deprecation line (#979, #1086).

### Changed

- **Every KB write commits.** `knowledge apply`, `review --apply`, escalation resolve, `sources --remove`, `knowledge init` and `reconcile --finish` commit exactly the files they changed, with `Domain:` `Item:` `Level:` `Session:` `Approved-by:` trailers. If the commit fails, the files stay and a warning points at `knowledge doctor --fix`. A `repo:docs` home is written but never committed (#979, #1085).
- **KB layout.** `_proposed/`, `scores.json`, `escalations.json`, `index.json` and `verdicts.jsonl` are git-ignored in every KB. The index is a cache at `~/.cache/squadrant/index/<kb>.json` (`SQUADRANT_INDEX_CACHE_DIR`) and `<kb>/index.json` is no longer written. Verdicts move to `~/.local/state/squadrant/verdicts/YYYY-MM.<machine>.jsonl` (`SQUADRANT_VERDICTS_DIR`); the old `<kb>/verdicts.jsonl` is still read for one version. `SQUADRANT_KB_ROOT` overrides the KB parent dir (#979, #1085, #1086).
- **`knowledge stats` covers everything.** No `--kb` means every configured KB plus `_user`, grouped by KB then domain, with `repo:<project>` and `(no home)` groups; `--domain profile` works. Legacy audit lines are normalized on read (category in `domain`, `level: group`, `kb: ""`), unknown kbs such as test leaks are ignored and counted, and a domain with no events in 30 days raises the dead-domain alarm. New audit events carry the KB domain, the rule category, `shared|project` and the home KB (#979, #1086).
- **Every pane write confirms its submit.** Text the daemon types into a claude or codex pane (compacts, mailbox delivery, ping, runtime send, notifier) now goes through the same paste → settle → Enter → read-back sequence as `crew send`, re-issuing only the Enter if the text is still in the box. A submit that stays unconfirmed is not reported as sent: a compact stays pending and a mailbox entry is not acked. opencode keeps its current path (#1087, #1088).
- **Long launch lines.** A captain, crew or side-session launch line over 700 bytes is written to a 0600 file under `<state>/launch/` and run with a short `eval` that deletes the file as it reads it, so it can no longer be cut by the 1024-byte tty line limit (#1090, #1091).

### Fixed

- **`/compact` stranded in the input box.** A long `crew compact --keep` (or `captain compact`) could land its Enter as a newline, leaving the command unsubmitted until someone pressed Enter (#1087, #1088).
- **A crew stayed `working` after a compact.** A second `crew compact` then waited until its timeout. A new managed `PreCompact` hook marks a typed compact, and the following `SessionStart(compact)` ends the turn; an automatic mid-turn compact still counts as working (#1089, #1092).
- **`dev up` opened the dev captain on the trust dialog.** `dev up` now pre-trusts the dev project (both `/var` and `/private/var` spellings), and `launch` re-checks it for dev-root projects (#1090, #1091).
- **An archived rule could shadow the live rule with the same id** (#1086).
- **Test runs wrote `kb: "t"` events into the real audit log.** Every test now uses a temp audit dir, and a guard fails the run if one writes to the real one (#1086).

## [0.33.0] - 2026-10-27

Honest signals and messages. A crew signal or message that is not applied or delivered now reports failure instead of a success line, and a refused signal's message still reaches the captain. Agent-tool subagents can no longer change their crew's task state, and a crew's review survives a daemon restart. Captains get clearer rules for when to open a discussion thread. PRs #1066, #1070, #1071, #1074, #1076.

**Upgrade:** after installing, run `squadrant heal daemon`. Relaunch running captains and crews to pick up the new templates.

### Changed

- **Signals and messages report failure when nothing happened.** `crew signal done` while the task is in review now errors (CLI exit 1, MCP `isError`) instead of answering `✔ signalled`. A done/failed/review signal that the daemon did not apply errors too. In every refused case (in review, task already terminal, task record missing, state not applied) the crew's message is still forwarded to the captain as `crew <name> → <signal> (not applied: <reason>): <message>`; with the daemon down it is queued in the mailbox. Only an exact repeat of the same signal and message is deduplicated. `crew send` exits 1 (MCP: error) when the message was delivered but the task state could not be updated, and `crew answer` exits 1 when the prompt is still open. `ping` without a receipt says `Queued … not yet delivered`, and `side send` / `thread park` say the text was pasted but not confirmed. Repeat `blocked` signals stay silent by design. Scripts that relied on exit 0 from these commands need a check (#1069, #1071, #1076).
- **Captain thread triggers and triage levels.** Captains offer to move a discussion into a thread after 3+ turns on one topic. Level 1 is now only a permission inside one crew's own task, and level 3 covers direction choices, shared code, another crew or a settled decision. An operator answer typed in the captain pane is forwarded to the crew verbatim (#1016, #1066).

### Fixed

- **An Agent-tool subagent could change its crew's task state.** Subagents inherit the crew's task id and MCP connection, so a helper calling `crew_signal_review` moved the whole crew into review. The `PreToolUse` hook now denies `crew_signal_*` and `squadrant crew signal` calls whose payload carries a subagent `agent_id`. The main session is unaffected (#1068, #1070).
- **A review was lost on daemon restart.** A `task.review` older than 5 minutes was skipped as stale, so the captain never saw it and the crew waited forever. It is now delivered like done/failed/blocked; a review superseded by a later one is still coalesced (#1073, #1074).

## [0.32.0] - 2026-10-26

An MCP control surface and clearer messages between sessions. Crews signal done, blocked, failed or review through `squadrant mcp` tools, and captains get their own role-scoped tools. Every delivered message starts with one `📨` sender header. Claude crews get their first turn as a real user prompt, with the brief stored on the task. Also new: `squadrant crew compact` and a dev daemon for live-testing branch builds. The fixes make daemon restarts rare and attributable, and stop duplicate `/compact`s and misattributed hooks. PRs #1047, #1048, #1049, #1052, #1053, #1054, #1055, #1056, #1057, #1059, #1061.

**Upgrade:** after installing, run `squadrant heal daemon`. For the MCP tools, register the server once at user scope:

```json
{ "mcpServers": { "squadrant": { "type": "stdio", "command": "squadrant", "args": ["mcp"], "alwaysLoad": true } } }
```

The server goes in `~/.claude.json`. Relaunch running captains to pick up the new templates.

### Added

- **`squadrant mcp`**, a stdio MCP server. Crew tools: `crew_signal_done|blocked|failed|review`, which share their logic with `squadrant crew signal`. Claude crews call them as `mcp__squadrant__crew_signal_*` directly; on "No such tool" they run ToolSearch once, then fall back to the CLI. The tools carry `anthropic/alwaysLoad` only inside a crew session (#1048, #1049).
- **Captain MCP tools**, role-scoped. In a captain session (`SQUADRANT_ROLE=captain`) the server also lists crew spawn/send/list/tasks/read/msg/compact/close, thread open/park/resume/list, side spawn/send, ping, dispatch, captain compact, status, rules search and check inbox. Each one calls the same function as its CLI command. Crew sessions see only `crew_signal_*`; other sessions see no captain tools. Approve/merge, `crew answer`, `close --force` and config edits stay CLI-only (#1053).
- **Sender header on every delivered message.** One line, `📨 <sender> → <kind> · taskId: … · seq: …`: the project appears only on cross-project messages, a stale message gets a `· stale:` field, and the agent is recorded in the mailbox log only. Body lines that start with `📨` are quoted as `│ 📨` so a body can't fake a header. Claude receivers also get Claude Code's `<cross-session-message from-name>` envelope, which the TUI shows as `@<name>`. Senders are labelled by role (`crew:<project>/<name>`, `captain:<project>`, `thread:<id>`, `side`, `telegram:@user`, `cli`). Every message path is audited in `docs/specs/2026-10-26-message-paths-audit.md` (#1047, #1049).
- **First turn as a launch-time init prompt (Claude crews and side sessions).** The task is passed as the launch positional, with a pre-generated `--session-id` recorded on the task, so it arrives as a user turn instead of a peer message. A brief of at most 1200 bytes is inlined; a longer brief and every `--task-file` brief arrive as a pointer to the file. Briefs are stored with the task (`<stateRoot>/<project>/<taskId>/brief/brief.md` plus a `task.dispatched` mailbox entry). `crew tasks` shows `brief <seq>`, and `crew msg` prints the brief. `TaskRecord.task` is now a one-line title. `--task-file` is no longer copied into the worktree, so `crew close` is not blocked by a leftover brief (#1055, #1059).
- **`squadrant crew compact <project> <crew> [--keep "<text>"] [--cancel]`.** The daemon types `/compact` into a claude/opencode crew once it is idle, and a `crew send` waits until the compact finishes. It runs only when asked, never on its own; codex crews are refused (#1052, #1056).
- **`squadrant dev up [--from <worktree>]` / `dev down` / `dev env`.** Runs a throwaway dev daemon from a build, outside launchd, with its own config, state, socket and project, so branch builds are live-tested without restarting the production daemon (#1061).
- **Restart attribution.** Every path that restarts, re-registers or kickstarts the daemon first logs the action, the reason, the pid, the command, the role and the install path (#1054).

### Changed

- **Live config reload.** `projects add` and `config set projects.*` reload config over the daemon socket instead of restarting it; telegram, router and timeout changes still restart (#1057).
- **"Daemon restarted" notice** fires only when the version or install path changes, at most once per 5 minutes. It used to fire on every same-version reinstall (#1054).

### Fixed

- **Isolated daemons rewrote the global `~/.claude/settings.json` hooks.** A daemon under a non-default `SQUADRANT_CONFIG` now passes hooks per session and never touches the user's Claude config or launchd. `dev down` also removes the trust entries it created in `~/.claude.json` (#1046, #1061).
- **`/compact` typed twice** by captain and crew compact when the 1s tick overlapped a send (#1054).
- **Crew compact never fired on a named Claude session.** Claude Code draws the session name on the input box's top rule, so the box wasn't found (`no-box`). The same pattern made an open modal on a named session read as not locked (#1056).
- **A captain's tool calls attributed to a crew.** Hooks were matched to tasks by cwd, so a session that `cd`'d into a crew worktree left that crew stuck in `working`. Hooks are now matched by session (#1056).
- **Daemon takeover during `npm i -g`.** While the registered `squadrantd.js` is briefly missing, a captain command waits for it instead of re-registering itself, and a worktree build never takes over the global entry (#1054).
- **Duplicate requests after a dropped connection.** The CLI retries only when it could not connect. When the connection drops after the request was sent, it reports that delivery is uncertain and doesn't re-send. It also no longer re-sends on a busy-daemon timeout (#1054).
- **`squadrant mcp` ran the startup daemon check**, so every session start could restart the daemon on drift (#1053).

## [0.31.1] - 2026-10-22

Fixes for crew replies and rollover found in the first day of 0.31.0. Crew replies are no longer cut or dropped, a rollover compact no longer stalls behind another project's delivery, and the captain continues on its own after the compact. PRs #1031, #1035, #1036, #1037, #1040, #1041.

**Upgrade:** after installing, run `squadrant heal daemon`.

### Added

- **`squadrant crew msg <project> <seq>`** prints the full text of one mailbox entry. Long crew messages reach the captain bounded to 1500 characters with a pointer to this command (#1030).

### Fixed

- **Crew replies and CREW DONE messages cut short.** The mailbox stores the full text; only the copy delivered to the captain is bounded. CREW DONE shows the whole message instead of the first line or 200 characters (#1030).
- **Crew replies dropped after `crew send`.** Every `crew send` to a live crew now marks a reply as expected, so the crew's next turn-end reaches the captain word for word, including after a crew is reopened from done (#1032).
- **`crew send` failing with `EADDRINUSE`** on a stale receipt socket. Each CLI process listens on its own per-pid socket and removes stale ones (#1033).
- **Rollover compact timing out** while another project's delivery was in flight. Delivery is tracked per project, so one busy project no longer blocks another project's compact (#1034).
- **Captain idle after a rollover compact.** Right after the daemon types `/compact`, it queues "Compact finished — continue from the handoff nextSteps." over the peer channel; the captain gets it as a new turn once the compact ends and continues from the handoff (#1038).
- **`squadrant crew signal` printed nothing on success.** It now prints `✔ signalled <state> for <project> (task <id>)` (#1039).

## [0.31.0] - 2026-10-21

Captain context you can keep under control. The captain gets a context meter with rollover suggestions at safe boundaries (never an automatic compact), a one-command rollover, a crew ledger that survives a compact, and discussion threads: a fork of the captain per topic, so long discussions stop filling the captain's context. Crew IDLE/STALLED noise is cut. PRs #1011, #1013, #1019, #1020, #1021, #1022, #1024, #1025.

**Upgrade:** after installing, run `squadrant heal daemon`. Relaunch running captains to pick up the new template (3-level triage of crew questions).

### Added

- **Captain discussion threads** (`squadrant thread open|park|resume|close|list|show`). A thread forks the captain session (`claude --resume <captain> --fork-session`) into a `💬 <project>:<id>` tab for one topic; the fork reuses the captain's prompt cache. When the decision is settled, the thread parks: the captain gets ONE decision message (question, decision, reasons, rejected options, per-crew actions), the handoff gets one line, and the tab closes. Resume within ~1h reuses the same session plus a delta; later it forks fresh with the topic's earlier decisions. Agents without fork get a fresh session seeded from the crew ledger and decision records. Records live at `<stateRoot>/<project>/threads/<id>.json`; `defaults.maxThreads` caps open threads (default 3) (#1016).
- **3-level triage of crew questions** in the captain templates and `captain-ops`: a question local to one crew goes to the operator in that crew's tab; one already answered by a decision, brief or rule is answered by the captain; a new decision or a cross-crew question goes to a thread. Crews list decisions settled directly with the operator as `Decided with operator: …` in their done message (#1016).
- **`/squadrant:rollover`** (alias `/squadrant:roll`, Claude captains): writes the handoff and daily log, then `squadrant captain compact <project>` has the daemon type `/compact` once the captain is idle; after the compact the SessionStart hook hands the handoff back with "continue from nextSteps" (#1010).
- **Context meter and boundary rollover suggestions.** Captain and crew context is measured from the transcript and shown in `crew list` and `handoff facts`. The daemon suggests a rollover only at a boundary (e.g. a crew just finished) once context passes a soft threshold (150k, then every +50k) and warns past a hard one (350k, then every +100k); `crew send` warns when the target crew is heavy. Thresholds in `defaults.contextBudget`. Nothing is ever compacted automatically (#1015).
- **Crew ledger after a compact.** Task records keep `branch`, `prUrl`, `prNumber` and `reviewStage`; after a compact the captain gets a live ledger of its crews (state, issue summary, branch, "done: awaiting captain review") next to the handoff. Delivery is held while `/compact` runs and the mailbox is drained before it is sent (#1015).
- **`squadrant:human-review-guide` skill**: a local guide for the operator's human gate of crew PRs; one PR in chat, several as one local interactive HTML. Never posted anywhere (#1012).

### Changed

- **Less crew noise for the captain** (`captain.notify.crew`, default `alert_only`). The first turn-end after a captain message is delivered word for word as the crew's reply; a turn-end ending in a question becomes BLOCKED; STALLED fires once per episode plus one escalation after 30 min; tier `all` gives a per-crew digest instead of a stream (#1017).

### Fixed

- **Project resolution by path prefix.** A path inside `~/x/app-core` no longer resolves to project `app`; matching is on directory boundaries, longest path wins. This made rollover inject the wrong project's handoff (#1018).
- **Captain context meter showing `unknown`** when the newest captain-sessions record had no transcript; it now picks the newest record whose transcript exists (#1023).

## [0.30.1] - 2026-10-19

Path moves keep their references. `squadrant migrate` now rewrites every file that cites a moved path, and `squadrant doctor` finds the references that point nowhere. This release also has fixes for a captain's first boot, crew skills, KB repo hygiene, and AI attribution trailers. PRs #1000, #1001, #1003, #1005.

**Upgrade:** after installing, run `squadrant heal daemon`. If you moved directories by hand before this release, run `squadrant doctor` to see the references left pointing at the old paths, then `squadrant migrate path <old> <new>` to fix them.

### Added

- **`squadrant migrate path <from> <to> [--dry-run]`** moves a file or directory you made, merging file by file. It never overwrites, removes only the empty directories it leaves behind, and never removes a file. It then rewrites every reference to it. If `<from>` is already gone and `<to>` exists, it only rewrites the references (#998).
- **Reference sweep for every path move** (`migrate path` and `migrate kb`). It covers `~/…`, absolute and `$HOME/…` forms, including `file:` citations, in these places:
  - agent native memory
  - live and checkpoint workspace handoffs (older archived handoffs are only reported)
  - KB repos (`raw/`, `.converted/` and `index.json` are skipped)
  - each project's `AGENTS.md`/`CLAUDE.md`/`GEMINI.md`

  The original of every rewritten file is copied to `~/squadrant/archive/<date>/ref-sweep/` first. Rewrites in KB git repos are committed locally (never pushed). Profile source hashes and `_dropped.yaml` follow the rewrite, so the native-memory bridge doesn't queue spurious update proposals (#998).
- **`squadrant doctor` dangling-reference check.** It is read-only, prints up to 5 entries per place (`-v` lists all), and ignores glob, placeholder and temp paths (#998).
- **Attribution trailer guard.** When `~/.claude/settings.json` disables attribution (`attribution.commit: ""` or `includeCoAuthoredBy: false`), the squadrant `PreToolUse` hook denies `git commit|merge|rebase` and `gh pr create|edit|merge` commands that write an AI `Co-Authored-By:` or `Generated with Claude Code` line. The model used to hand-write these despite the setting. Commands that remove such lines (`sed`/`grep -v` in a rebase) and human co-authors still pass. It applies to captains and crews, and the crew templates carry the same rule for non-Claude crews (#1007).

### Fixed

- **`dispatch` booting a captain that has never run.** `launch` gets the warmup budget instead of a 15s cap, and failures report launch's exit code and stderr instead of "is squadrant installed?" (#999).
- **`claude -c` after a failed first boot.** A Claude captain resumes only when a session transcript exists for its directory; otherwise it starts fresh, so a boot that never started Claude no longer leaves the captain stuck on "No conversation found to continue" (#999).
- **`shutdown`** prints why a workspace couldn't be closed instead of hiding it (#999).
- **Crews can load the skills they are told to use.** `knowledge-review`, `knowledge-extract` and `rules-ops` are in the crew skill set, and a test keeps the list in sync (#1002).
- **KB repo clean after a reconcile.** `knowledge reconcile --finish` commits `REPORT.md`, and `scores.json`/`escalations.json` are ignored (appended to an existing `.gitignore` without touching operator lines) (#1002).

## [0.30.0] - 2026-10-16

The operator profile: a personal `_user` KB holding how you work (preferences and corrections), shown to every session of every agent in every project at session start (KB epic #893, issue #982 slice S1; spec `docs/specs/2026-10-15-user-profile-design.md`, diagram `docs/diagrams/2026-10-15-operator-profile.html`). PR #993.

**Upgrade:** after installing, run `squadrant heal daemon`. On boot the daemon adds the profile `SessionStart` hook to `~/.claude/settings.json` (squadrant-managed entries only) and proposes your existing Claude `user`/`feedback` memories for review. Review them with `squadrant profile review`. codex and gemini need `squadrant rules install-hooks --agent codex|gemini` once.

### Added

- **`_user` KB** at `~/squadrant/kb/_user` (override with `SQUADRANT_USER_KB_DIR` or `knowledgeBases._user.path`), a local git repo created on first use. It may not sit inside a project or another KB, and may not be `$HOME` or under `~/.claude`.
- **`squadrant profile add | review | list | show`.** Traits are preferences or corrections with a one-line summary (≤140 chars) and an audience (`all`, `captain`, `crew`). `add --kind correction --apply` takes effect at once and is listed for confirmation; `review` keeps, drops (with a reason) or edits proposals by id, with no bulk keep. Every write is one git commit of its own paths with trailers. Proposals are never committed. Crews can only propose.
- **Profile at session start for every agent.** A `profile-session-start` hook (Claude/codex/gemini `SessionStart`, opencode's first message) injects the trait summaries: corrections first, capped at 3,000 characters per audience with `+N more`, in every directory including ones outside your projects. Captains also see how many items are pending review. A corrupt trait file is skipped; any error injects nothing (fail-open). Kill switch: `SQUADRANT_PROFILE_INJECT=0`.
- **Native-memory bridge.** At daemon boot and hourly, Claude `user`/`feedback` memories from your registered projects and `$HOME` become profile proposals (grouped by file name; a changed note behind a kept trait becomes an update proposal). Native memory is only read, never written. A dropped note is not proposed again.
- **Crew write guard** covers `<userKb>/` for Claude crews (#556); codex/opencode crews are guarded at the CLI, direct-write guard tracked in #994.

### Changed

- The captain-ops close-out step records operator corrections with `squadrant profile add --kind correction --apply`.
- No squadrant code path writes `~/.claude/CLAUDE.md`, `AGENTS.md` or `GEMINI.md` for the profile.

## [0.29.0] - 2026-10-15

Rule outcome signals for the rules KB (#945 Phase A), and squadrant's files are reorganised by lifecycle (KB epic #893 phase 6, #983): exchange files move to `~/squadrant/workspace/<project>/`, daemon state moves to `~/.local/state/squadrant/`. PRs #985-#988.

**Upgrade:** after installing, run `squadrant heal daemon` (restarts the daemon, which copies the old state once, and moves the daemon log), then `squadrant migrate kb --dry-run` and `squadrant migrate kb`. Nothing is deleted; the old locations are still read for this version.

### Added

- **`squadrant knowledge surfaced --task <id>`** lists the rules delivered to a crew task (surfaced, shown or searched), so the captain can grade them at review. The captain-ops review checklist now has that step (#985).
- **Rule outcomes record who graded them.** `knowledge feedback` takes `--source operator|review|crew|reconcile|judge|check` (default `operator`) and `--task <id>`. Delivery events carry the crew `task` on every agent's path. Reconcile's code-violation flag now logs a `violated` outcome with `source: "reconcile"` (#985).
- **Compliance scoring.** Scores add `evaluated`, `complianceRate` (followed ÷ evaluated, shown from 3 evaluations, as a `Compliance` column next to `Violated` in `REPORT.md`), `codeViolations` and outcome counts per source. Only operator, review, judge and check grades move the rates; crew self-reports are shown but not counted; reconcile violations are reported as `codeViolations`, outside the violation rate (#985).
- **`squadrant migrate kb [--dry-run]`.** Moves handoffs, side handoffs, the captain session registry, reports and daily logs from the Obsidian spokes to `~/squadrant/workspace/<project>/`, archives retired hub files and the already-copied legacy daemon state and log under `~/squadrant/archive/<date>/`, and runs the existing `knowledge migrate` moves. Never deletes, never overwrites, idempotent (#986, #987).

### Changed

- **Per-project exchange lives in `~/squadrant/workspace/<project>/`** (`handoff.json`, `handoffs/`, `side-handoffs/`, `inbox/`, `artifacts/`). The handoff scripts keep their arguments and also accept a project name; the old spoke path is still read for one version. New projects no longer get an Obsidian vault scaffold; the obsidian workspace driver and `spokeVault`/`hubVault` are deprecated. Learnings and wiki stay in the spoke until KB phase 4b (#986).
- **Daemon state lives in `~/.local/state/squadrant/`** (`$SQUADRANT_STATE_DIR`, then `$XDG_STATE_HOME/squadrant`; a non-default `SQUADRANT_CONFIG` keeps its state beside it). The daemon copies the old `~/.config/squadrant/state` once on first boot (no overwrite, marker file, never deletes). The daemon log moves to `~/.local/state/squadrant/logs/squadrantd.log` on the next `squadrant heal daemon`. The socket and lock stay in `~/.config/squadrant` (#987).
- **`squadrant doctor`** warns about an unmigrated spoke/hub, a missing workspace dir, a legacy state dir with data, and a daemon log still at the old path (#986-#988).
- **`squadrant projects add`** rejects project names that would collide with state entries (`audit`, `logs`, `inbox`, `rules-inject`, and names starting with `_` or `.`) (#987).

## [0.28.1] - 2026-10-14

Fixes found while migrating the saitex KB (lifecycle Phase 4). PRs #970-#972.

### Fixed

- **Legacy rule refs are recognised everywhere.** Rules that cite a source in the older migrate-relative form (`kb/extracted/x.md`, `flooros/CLAUDE.md`) now match their `~/...` entry in `sources.yaml` in `knowledge sources --remove`, `review: required` gating, `knowledge apply` (id-match, merge, errata) and `knowledge review` merges and priority. Before, `--remove` matched 0 rules on such a KB. Matching still works after the source files are deleted (#970).
- **Rule anchors ignore gitignored files.** Anchors list files from `git ls-files` (tracked + untracked-not-ignored), so `.venv/` and other ignored paths no longer show up. The repo is scanned once per apply/review pass, and the file cap went from 5000 to 20000 with a warning instead of silent truncation, so large repos are no longer cut off (#971).
- **Tests no longer write to the real knowledge audit log.** A vitest setup file points `SQUADRANT_AUDIT_DIR` at a per-worker temp dir (#972).

## [0.28.0] - 2026-10-13

The rules KB now owns the whole path from raw documents to rules (spec `docs/specs/2026-10-13-kb-raw-lifecycle-design.md`, diagram `docs/diagrams/2026-10-13-kb-raw-lifecycle.html`), and `knowledge stats` can finally tell whether rules are used. PRs #963-#967.

### Added

- **`review: required` on a `sources.yaml` entry.** A new rule extracted from that source goes to `_proposed/` and always escalates to the operator, whatever the reviewer's confidence. A same-meaning candidate still merges into the live rule. Gating is decided by the entry's path pattern, so a renamed or deleted raw file stays gated (#965).
- **`<kb>/errata.yaml`.** Quote-anchored entries for raw passages that are known to be outdated. `knowledge apply` rejects any candidate that overlaps an erratum (`errata:<id>`). Errata whose quote is no longer found are reported as orphaned in the apply output and in `REPORT.md`. `knowledge validate` warns when an active rule is grounded in an erratum passage. Without the file, nothing changes (#966).
- **`knowledge sources <kb> --remove <path> [--dry-run]`.** Removes a source from `sources.yaml` and strips its refs from rules. Rules left with no source become `stale`, and rules with another source stay active. A source-less rule cannot be kept active: the reviewer escalates it, and the operator gets a clear error (#967).
- **Automatic rule citations.** `crew signal done|review` records `item.cited` for rule ids named in the message and in the crew branch's own commits. Crew templates ask crews to end the message with `Rules: <ids>`. This works for every agent (#964).

### Fixed

- **`knowledge stats` measures usage.** `rules search` hits now count as pulls. `cite-scan --git` reads all branches, not just HEAD. Write-only events (for example from an unmerged extraction branch) no longer create item rows (#964).
- **`knowledge apply` and `knowledge review` refuse to run when `sources.yaml` has errors**, so a typo can no longer silently turn off a review gate (#965).

## [0.27.1] - 2026-10-13

Closes #951, #952, #953, #957.

### Fixed

- **`knowledge validate` checks quotes against the converted text** (`.converted/`) using the same matcher as `knowledge apply`. Quotes from PDF, HTML and PPTX sources no longer all fail. A source that hasn't been converted is reported as skipped with an ingest hint (#952).
- **Quote matching ignores inline markdown markup** (`*`, `_`, backticks, `\`), so plain-text quotes ground against HTML-converted sources (#953).
- **KB repos get a default `.gitignore`** (`raw/`, `.converted/`) on `knowledge init` and `knowledge migrate`. An existing `.gitignore` is never touched (#951).
- **Flaky daemon-direct re-entrancy test** now waits on a signal instead of a fixed 10ms sleep (#957).

## [0.27.0] - 2026-10-10

Rules KB Phase 1 (epic #893). PRs #937-#944.

### Added

- **Rules KB at `~/squadrant/kb/<kb>/`** (shared + `projects/<p>/rules`). New `knowledgeBases` / `groups` config; the old `knowledge` key is a deprecated alias. `knowledge migrate` moves existing data and never deletes. `doctor` reports legacy layouts (#936).
- **Audit log** of rule injection, search and show (#935).
- **Ingest and extract with quote verification and anchors** (#897).
- **In-process T0 matcher and rule delivery** (#899): PostToolUse(Read) injection, a 5-rule / ~800-token budget, and `rules match`.
- **Opt-in hooks for codex, gemini and opencode** via `rules install-hooks`, plus an AGENTS.md / GEMINI.md fallback pointer (#900).
- **Reconcile passes, daemon scheduler, reviewer skill and escalations** (#898). Code-vs-doc conflicts are escalated, never auto-superseded.
- **Code-computed scores** and `knowledge feedback|stats|cite-scan`, the `item.cited` event, and audit log compaction (#901).
- **KB architecture spec** (#893).

## [0.26.3] - 2026-10-09

Refs #326. Closes #916, #917, #918.

### Added

- **`RuntimeDriver.inputState` via cmux `surface.input_state`** (#930, closes #916). New optional runtime capability returning `empty` / `draft` / `dialog` / `unknown`, implemented by the cmux driver on cmux >= 0.65. When the state is known, delivery no longer uses the #302 backspace probe: `empty` delivers with no screen parse, `draft` defers, `dialog` defers as a modal. `unknown`, errors, older cmux and opencode keep the previous path. Other runtimes can skip the method.
- **`crew answer` through an optional dialog capability** (#932, closes #918). `RuntimeDriver.findDialog` / `answerDialog`, implemented by cmux over Feed on cmux >= 0.65, answer a claude crew's AskUserQuestion dialog with a structured reply instead of keystrokes. This avoids the cmux 0.65 `send-key` refusal into dialogs (B2). Free-text answers work. Permission and plan-approval prompts, multi-question prompts, other agents, and any miss or `--expect` mismatch stay on the keystroke path.
- **cmux 0.65 adoption research** (#919). `docs/specs/2026-10-08-cmux-0.65-adoption-research.md`.

### Changed

- **Claude crew first turn goes over the peer channel** (#931, closes #917). When claude's `controlChannel` is `on`, the full brief is sent as a peer message once the session registry reports `idle`, instead of the pane paste loop. Spawn to first turn measured 94.7s → 1.6s on the same machine. The brief keeps its line breaks and is not spilled to a file. Failure falls back to the existing pane path, and an accepted-but-unconfirmed send never pastes a duplicate. Other agents are unchanged.
- A pre-existing draft in a pane now defers delivery instead of being pasted over on cmux >= 0.65 (#930). A stuck first-turn draft keeps deferring until cleared.

### Fixed

- **Folder-trust panel during claude spawn** (#931). The panel is detected by its real wording and answered. The cursor starts on "No, exit", so it steps to "Yes" before Enter instead of quitting claude.

## [0.26.2] - 2026-10-08

Refs #899, #893.

### Added

- **Rules KB auto-injection for Claude** (#927). Claude sessions in a project that subscribes to a KB now see its rules with no agent action, through the existing `squadrant hooks claude session-start|prompt-submit` entries (no new hook entries).
  - **SessionStart** injects a labelled `<squadrant-project-rules>` data block with every active `must`/`must-not` rule as one line, capped at 20, then a `+N more: squadrant rules list --brief` line and a pointer to `rules search`/`show` and the rules-ops skill.
  - **UserPromptSubmit** injects up to 3 strongly matching rules from the ranked search: 2+ whole-word query terms with score ≥8, or one term scoring ≥13. A lone curated-keyword hit is not enough. Each rule is shown once per session. Manual `rules search` is unchanged.
  - squadrant's own notices (`⚠️…`, `CREW …`, `🗒 Side handoff`, `[stale …`) and `<cross-session-message>` peer input are skipped. A spilled crew first-turn brief is searched through its task file.
  - `SQUADRANT_RULES_INJECT=0` turns it off. A 1.5s fail-open budget means a throw, timeout or overrun injects nothing and never blocks the session.
  - Codex, gemini and opencode are not covered yet (#900).

## [0.26.1] - 2026-10-08

Refs #893.

### Added

- **`rules-ops` skill** (#921, #924). A portable `plugin/skills/rules-ops/SKILL.md` tells agents when to look up rules and how to use `squadrant rules search|show|list`, including `--project`/`SQUADRANT_CREW_PROJECT`, modality/status/priority, and conflict handling (must-not wins, ask the captain). One line in the crew and captain templates (claude, generic, opencode) and a section in captain-ops point at it.
- **`squadrant rules search` options and `rules list`** (#922). `--limit <n>` (default 5) prints `(+N more; use --limit)` when truncated, search output shows the score, `--brief` prints one line per rule and `--ids-only` prints bare ids. `squadrant rules list [--all] [--brief]` lists every resolved rule for the project. A search with no matches always prints `(no matching rules)`.
- **`squadrant knowledge validate <kb>`** (#923). Exits non-zero on invalid files, duplicate ids, or a `sources[].quote` not found in its source file. Unresolvable source refs are reported as skipped, not failed.
- **Optional `knowledge.<kb>.domains` list** (#923). `validate` warns on rules outside the list; absent means no check.

### Changed

- **`rules search` is now ranked** (#922). Hits in id, keywords and expanded triggers weigh most, then `when` and statement, then the rationale body. A query with 2+ terms requires at least 2 matched terms (or a hit on a curated keyword/expanded trigger), falling back to single-term hits only if nothing passes. Results are sorted by score.

### Fixed

- **`knowledge reindex` names each invalid file and its problems**, and counts print as `65 active (+5 proposed)` (#923).
- **Duplicate-id errors name both files**, which one is used, and the fix (#923). Resolution order is unchanged.
- **The Node SQLite ExperimentalWarning is no longer printed** by the CLI or daemon (#923). Other warnings pass through.

## [0.26.0] - 2026-10-08

### Added

- **Rules knowledge base, slice 1: store, schema, layers, index and a read-only CLI** (#896, #909; epic #893). Each knowledge base lives under `<hubVault>/knowledge/<kb>/`. It holds Markdown rule files with front matter, a `sources.yaml`, and a compiled `index.json` that is written atomically. Projects subscribe to KBs in `ProjectConfig.knowledge`. Layering works like this: the first subscribed KB wins, a project rule replaces a KB rule with the same id, and `rulesDisabled` removes a rule. A missing KB or an unknown disabled id produces a warning, not an error.
  - **`squadrant knowledge init|subscribe|sources|reindex`** sets up a KB, subscribes a project to it, lists its sources and rebuilds its index. The KB name is validated on every subcommand.
  - **`squadrant rules show|search`** shows and searches the rules in effect for a project. They cover active and stale rules by default, and `--all` adds proposed and retired ones. The project comes from `--project`, then `SQUADRANT_CREW_PROJECT`, then the cwd. A malformed rule file is skipped and reported on stderr. When two files share an id, the lexicographically first path wins and the duplicate is reported.
  - **`doctor` has a KB section** that appears only when `config.knowledge` defines at least one KB. A missing markitdown is a WARN, not a FAIL.
  - **Safety:** front matter starting with `---js` or `---javascript` is rejected, so gray-matter's eval engine never runs.
  - **Privacy:** sources are sent to the extraction crew's model. Mark a source `sensitivity: local-only` to keep it on local models only. `knowledge init` prints this notice.
  - New dependencies: `gray-matter` and `js-yaml@^4` in core, and `@types/js-yaml` as a root dev dependency.

### Changed

- **`defaults.captainChannel` now defaults to `"on"` when unset or invalid** (#887, #888). Captain-bound delivery uses the native peer socket by default. Set `"off"` or `"shadow"` explicitly to opt out. Existing captains must be relaunched to get the peer socket.
- **cmux 0.65.0 is now the last-verified cmux version** (#914; compat study #910). `doctor` no longer warns `cmux 0.65.0 > last-verified 0.64.22`. The minimum stays `0.64.0`.

### Fixed

- **`crew close` no longer needs `--force` for the `.claude/settings.local.json` squadrant writes into every claude crew worktree** (#889, #891). That file is ignored by the dirty-worktree guard and deleted before `git worktree remove` only when it is untracked. A tracked or modified copy, or any other uncommitted file, still blocks close.
- **`crew close` / `side close` now actually close the cmux tab** (#895, #904). cmux 0.65 refuses `close-surface` on a surface with a live process. `closePane` now passes `--force`, treats an already-gone surface as success, and no longer swallows other errors. Close prints a `(pane close failed: …)` warning and still cleans up the worktree.
- **An uninstalled agent no longer gets a crew brief typed into a bare shell** (#892, #905).
  - **Routing:** a rule whose agent binary isn't on PATH is skipped and the default agent is used instead, printed like `routed: tier=daily → opencode (not installed) → claude`.
  - **Explicit `--agent`:** an `--agent X` that isn't installed now fails before any worktree, pane or dispatch is created.
  - **Bare shell:** if the pane shows a bare shell prompt instead of the agent, the first turn is not sent, the spawn emits `task.failed`, and it reports failure.
- **A captain whose delivery recovers no longer gets the whole backlog replayed as a flood of stale events** (partial #890, #906). The delivery loop now looks at the pending backlog as a whole.
  - CREW QUIET/IDLE are dropped when a newer event for the same task is queued behind them. An earlier CREW REVIEW is dropped when a later REVIEW or terminal event for that task follows it.
  - Events for a task that has since gone terminal get a `[task now <state>]` tag, and its leftover QUIET/IDLE are dropped.
  - Task events older than an hour get the same `[stale — generated …]` prefix as daemon messages.
  - DELIVERY STUCK / NOT DELIVERABLE self-alerts are no longer delivered, because the loop only reaches one after its blocker has cleared.
  - DONE/FAILED/CANCELLED/BLOCKED are never dropped.
  - The `stale-*` log line now prints once per entry instead of on every retry.
  - Still open: a digest message, head-of-line blocking, and the retry cadence.
- **npm package now ships the `obsidian/` hub/spoke templates** (#873, #907). `init` and `projects add` no longer create empty hub/spoke directories ("Hub template not found") on a global install. A packaging test asserts the template paths are in `npm pack`.
- **`doctor` no longer FAILs on optional dependencies** (#876, #875, #908). The `superpowers`, `claude-mem` and `context7` plugins and the Obsidian app are now WARN, with a note on what each enables, and never block a clean run. "hub reachable" remains the real gate. Install hints are now the exact commands (`/plugin install <name>@claude-plugins-official`; for claude-mem, marketplace add then install). `init` step 3/5 and QUICKSTART mark the plugins optional.
- **cmux 0.65.0 input guards** (compat study #910). cmux 0.65.0 refuses to type into an agent prompt that holds a draft, or into an open dialog, unless `--force` is given. 0.64.x has no such guard and types a `--force` given to `send`/`send-key` as literal text. So the `send`/`send-key` uses of `--force` are gated by a shared `cmuxHasInputGuards()` check (cmux ≥ 0.65.0, read once and cached).
  - **B1 — the captain's draft survives the delivery probe** (#912). The backspace probe's grapheme restore passes `--force` on 0.65.0. Before this, on the pane-fallback path, the draft lost a character on every probe cycle.
  - **B2 — `crew answer` can drive the dialog again** (#913). Its arrow keys, Enter and free-text paste are forced on 0.65.0. Every other send keeps cmux's guard.
  - **B3 — stopping a live workspace closes it** (#911). `stop()` runs `workspace close <ref> --force`. Only "not found" counts as success, and `launch --fresh` warns if the stale workspace fails to close. 0.64.x ignores this flag, so it isn't gated.

### Docs

- **Rules KB design spec, prior-art research and slice-1 plan** (#893, #903).

## [0.25.2] - 2026-10-07

### Fixed

- **The daemon plist no longer pins one shell's fnm dir.** fnm adds a per-shell `~/.local/state/fnm_multishells/<id>/bin` to PATH (and `which node` resolves into it), then deletes it when the shell exits. It's now stripped like the cmux pane shims (#879). Before, every other shell warned that the daemon config was out of date, and the daemon kept a dead PATH entry.

## [0.25.1] - 2026-10-07

Hot patch from a fresh-Mac install (production epic #877): the daemon no longer crash-loops on a macOS watcher error, Claude hooks no longer depend on PATH, and `doctor`/drift noise on a healthy install is gone.

### Fixed

- **squadrantd no longer crash-loops when the macOS FSEvents watcher errors (#871).** A refused `FSEventStreamStart()` reaches the `~/.cmuxterm` watcher as an async `EMFILE` error event. It used to be unhandled, so it killed the daemon in a launchd restart loop. The daemon now logs it, drops the watcher and re-arms it after 5s with a catch-up rescan.
- **Claude hooks use absolute `node` + CLI paths (#872).** Bare `squadrant hooks …` failed with `command not found` on every turn when Claude Code's PATH lacked a version-managed Node's global bin (fnm/nvm). Existing bare-name or stale-path hook entries are repointed on the next daemon start; other hooks are untouched.
- **The daemon plist no longer pins one cmux pane's shim dir (#879).** `~/.cmuxterm/cmux-cli-shims/<pane>` is stripped from the plist PATH, including when `which claude` resolves to it. Before, every command from another pane warned that the daemon config was out of date.
- **A fresh `init` no longer writes the deprecated `defaults.models` (#874),** so a new install no longer opens with a config-drift banner.
- **`doctor`'s `Notifier 'cmux' reachable` checks cmux itself (#878)** via `cmux capabilities`. It used to check whether the one-shot Command workspace was open, so it failed on a healthy cmux.

### Docs

- QUICKSTART troubleshooting entry for the cmux `reachable` check.

## [0.25.0] - 2026-09-29

Opencode crews and captains can now run behind `@squadrant-ai/auto-gate` when the permission gate is on (#828 P6-C phase 2), plus two launch/logging fixes.

### Added

- **Opencode crews/captains route through `@squadrant-ai/auto-gate` when the permission gate is on (#828, P6 part C phase 2).** The wrapped opencode config now asks for `bash`/`edit` so auto-gate decides instead of opencode's static allow list, and a gate-wrapped `approval.requested` is held for a 5s grace window so the gate can answer before a human is pinged. If the wrapped `supervise()` exits early with a non-zero code, launch falls back to a direct opencode launch instead of stranding the crew.

### Fixed

- **Long side-session first turns are spilled to a temp file (#864),** as crew spawns already do, so a long topic no longer strands in the pane paste.
- **Auto-gate watcher/supervise logs no longer garble the opencode permission TUI (#866).** They are written to a log file instead of the pane TTY.

### Changed

- **`@squadrant-ai/auto-gate` bumped to 0.3.2** — the opencode watcher now reconstructs user intent (auto-gate#18), so benign commands are auto-allowed. (0.3.1 was pulled in earlier in this cycle, #828.)

## [0.24.0] - 2026-09-27

A permission-gate CLI/slash-command surface (#854), and the #861 opencode captain stale-`sessionId` bug fixed at its actual root cause — launch's silent poll timeout — after two earlier attempts at the symptom.

### Added

- **`squadrant gate mode`/`gate status` CLI + `/gate` slash command + Telegram writable gate key (#854).** `squadrant gate mode [on|off|auto]` reads or sets `defaults.gate.mode`, printing `old → new`; the key isn't cached by the daemon, so no bounce is needed. `squadrant gate status` reports the effective mode/source, resolved engine, resolved classifier model, and whether that engine's credential resolves (presence only, never the value — `hasAutoGateCredential` now delegates to the `@squadrant-ai/auto-gate` package's own `resolveApiKey`, so squadrant can't disagree with it about the env-var-vs-`~/.auto-gate-key`-file precedence). A portable `/gate` slash command mirrors the effort-dial two-skill pattern, and `defaults.gate.mode` is now a Telegram `/config set` writable key with on/off/auto validation.

### Fixed

- **Opencode captain deliveries no longer misroute to a stale session after a relaunch (#861).** Root cause: `launch.ts`'s fire-and-forget captain-address poll (up to 60s) wrote nothing on a timeout, so a previous launch's `captain.json` (old port, old session id) silently survived a relaunch. `onCreated` now synchronously overwrites `captain.json` with `{agent, port, directory, launchedAt}` and no session id *before* the background poll starts, so a stale session can never outlive its own launch; a timeout now logs instead of staying silent. Two related pairing bugs are fixed alongside it: the delivery-loop heal and `onAlreadyExists` both used to fall back to the old recorded session id whenever a live-server lookup matched by directory cwd alone (leaving `sessionId` undefined) — now the session is always re-resolved via `newestSessionInDirectory` against whatever port is actually live, and a session id is paired with a newly-discovered port only when the port is unchanged from the prior record. The heal also now runs right after every accepted delivery, not just on failure, since a stale-but-live session returns a false-positive "accepted".

### Changed

- **`squadrant init` provider preset C (claude harness + router backend) removed; codex relabelled `d` → `c`.** The operator no longer runs claude through a router, so preset C is retired and codex moves down to keep the catalog contiguous; `--preset d` is kept as a deprecated alias so existing scripts/configs don't hard-fail. `router?`/`gate?` are dropped from `ProviderPresetDefaults` and the now-dead `--router-*` init flags and `resolveRouter()` are removed. Router/gate config and transport themselves are untouched.

## [0.23.0] - 2026-09-24

The permission gate gains an opt-in `auto-gate` engine, plus fixes for routed claude subagent/small-fast model slots, `crew answer` on an opencode permission dialog, and blocked-crew re-notification. Zero behaviour change unless opted in.

### Added

- **Opt-in `@squadrant-ai/auto-gate` engine for the permission gate (#828, P6 part C).** `defaults.gate.engine` now selects who decides a claude `PermissionRequest` when the gate is on: `router` (default — the existing U7 in-repo classifier, byte-for-byte unchanged) or `auto-gate`, which hands the raw hook payload to the standalone `@squadrant-ai/auto-gate` package. Env override `SQUADRANT_GATE_ENGINE` mirrors the other gate resolvers; the auto-gate host now honours the `SQUADRANT_GATE=on` env override router-backed crews already inject, so no `defaults.gate` block is required. `allow`/`deny` print `hookSpecificOutput.decision.behavior`; `ask` prints nothing and emits exactly one `task.blocked`. Out of the box (`defaults.gate` absent) behaviour is unchanged.

### Fixed

- **Claude's subagent + small/fast model slots now stay in sync with the routed model, so they no longer 400 on a custom upstream (#855).** A router upstream (e.g. opencode-go) serves only the routed model, so `CLAUDE_CODE_SUBAGENT_MODEL` / `ANTHROPIC_SMALL_FAST_MODEL` left at an Anthropic alias made every subagent/small request fail with `400 … Model is unavailable`. `buildRouterEnv` now mirrors the resolved model into both slots for a routed spawn, and `installClaudeHooks` reconciles them against `ANTHROPIC_MODEL` in `~/.claude/settings.json` on every boot when the base URL is a custom (non-`api.anthropic.com`) upstream — filling absent keys, aligning bare Claude aliases / `claude-…` ids, and leaving custom ids untouched. `native` spawns stay byte-for-byte unchanged and the `defaults.claudeEnv` non-clobbering precedence is preserved.
- **`crew answer` can now answer an opencode permission prompt (#856).** `runCrewAnswer` → `parseModalOptions` recognised only claude's numbered `❯ N. Label` modal, so an opencode permission dialog — a left-bordered `△ Permission required` panel with a space-separated `Allow once   Allow always   Reject` footer and a `⇆ select  enter confirm` hint bar — parsed as `null` and the command refused with "no interactive option prompt visible", deadlocking any opencode crew (squadrant's default agent) on an `external_directory`/`bash`/`edit` prompt. A new `parseOpencodePermissionOptions` + a `parseModal` wrapper now report the option list *and* the arrow axis per shape; `runCrewAnswer` drives `Left`/`Right` + `Enter` for the opencode bar and keeps claude's `Up`/`Down` path byte-for-byte unchanged. cmux pane reads are plain text, so opencode's background-colour highlight is invisible — its known first-option default is treated as the current selection, with `--expect`/text matching intact.
- **A crew that stays `blocked` now re-notifies instead of going silent (#857).** A *different* question arriving while a task was already `blocked` hit `firePush`'s "same state" guard and was dropped; it now fires a fresh `CREW BLOCKED` (a literally-identical repeat stays suppressed, preserving [#174](https://github.com/tu11aa/squadrant/issues/174)). Separately, the sweep emits exactly one `CREW BLOCKED REMINDER` once a crew has been continuously blocked past a 30-minute threshold (explicitly the same question, not a new one) and then stays quiet for the rest of the episode; a later block re-nudges. Default threshold `DEFAULT_BLOCKED_RENUDGE_MS` (overridable via `DaemonDeps.blockedRenudgeMs`), skipped while the operator holds the crew.
- **Release-CI npm verification is now advisory, no longer fatal.** A registry replication lag past the publish could fail the job and skip the tag/GitHub Release (which stranded the `v0.22.0` release). The verify step now widens its window (18 → 36 attempts) and warns and continues on a timeout rather than exiting non-zero, so the tag and GitHub Release are always created.

### Documentation

- Auto-gate provider-agnostic design, implementation and classifier plans under `docs/specs/`; `defaults.gate.engine` schema, `crew answer` dialog shapes, and blocked re-notification in `docs/reference.md`; a config/override-compatibility note in `CONTRIBUTING.md`.

## [0.22.0] - 2026-09-22

Telegram reliability hardening, plus a live daemon-log tab in the web dashboard and a provider-preset chooser for `squadrant init`. Excludes the in-progress auto-gate work.

### Added

- **Two-stage delivery ACK, typing lifecycle, and an unresponsive-captain watchdog for Telegram (#838, #839, #840).** Stage 1 rides a 👍 `setMessageReaction` on the operator's own inbound message, so both ends of the hop are visible with zero extra messages (best-effort — a client or Bot API that rejects it never blocks delivery). Stage 2 is exactly one `✅ captain received` text once the message is with the captain, gated off for a `held` outcome (the message is behind an open modal; acking it would arm a watchdog for a turn nobody was given). A new `inbound-lifecycle.ts` owns the typing keep-alive (re-issued every 4s, started when stage 2 completes and stopped when the captain replies); pending state persists in `telegram-state.json`, so a daemon restart resumes a live expectation or clears a stranded one instead of leaving a phantom typing. The same keep-alive tick enforces the 15-minute watchdog, warning once per pending delivery from a real pane read.
- **A live daemon-log tab in the web dashboard (#519, #843).** A new Logs tab tails `squadrantd.log` into a scrolling viewport over the dashboard's existing SSE transport (new `GET /logs` route) via a bounded ring tailer (256KB seed, 1000-line ring, no new deps) that tolerates a missing/truncated log and carries partial lines across polls. The panel adds a severity filter, pause/resume, copy, and an autoscroll-preserving viewport; existing tabs are untouched.
- **A provider-preset chooser for `squadrant init` (#826, #827).** A fresh install no longer assumes an Anthropic credential: one interactive provider question (or `--preset <a|b|c|d>`) selects claude/auto, opencode, claude+router+gate, or codex. It probes `claude auth status` and warns rather than silently defaulting to claude when no credential exists, fills only a wholly-absent `roles`/`permissions` block on an existing config (never clobbers router/gate), sets `crewRouting` so tiers do not route back to claude, and prints exactly what will change before writing.

### Fixed

- **The Telegram bridge no longer 409-storms when a stray second `getUpdates` consumer shares the bot token (#830, #831).** A token-hash lockfile gate (atomic `O_EXCL` in `os.tmpdir`, stale-reclaimed via owner-pid liveness / mtime age) is acquired before the poll loop, so a second consumer refuses to poll and logs once instead of fighting for the slot; an `AbortController` threaded through `getUpdates`/`stop()` cancels an in-flight long-poll cleanly, and repeated 409s are terminal (bounded retries, one log).
- **Telegram receipts now reflect the final delivery verdict, not a transient probe (#834, #769, #837).** A claude session already busy before a send reports `queued` (the quiet happy path) instead of `accepted + unconfirmed`; `createIsCaptainAlive` is now tri-state (`alive | dead | unknown`), so a failed/absent probe is no longer evidence of death and the bridge stays quiet for an `unknown` captain; and a pre-fallback `gone` channel outcome is cleared once the mailbox/pane fallback delivers.
- **Telegram media ingress and unbound topics are no longer silent drops (#768, #591, #321, #844).** Inbound photos/documents/voice/stickers with a caption now forward the caption (or a standalone marker naming the unforwarded attachment) as the captain message, with a matching `<attachment> not forwarded` receipt; a message in a topic the bridge cannot resolve to a project now logs the thread id and replies into the topic with the one-line fix instead of vanishing.
- **opencode captain pane delivery is now agent-appropriate instead of deferring forever with `reason=no-box` (#786, #845).** The claude-tuned `parseDraftFromScreen` returned null for opencode's `┃`/`╹▀▀` box, so a new `parseOpencodeDraftFromScreen` gate returns deliverable `""` only when the opencode box is positively confirmed empty and defers on every other state — it never extracts draft text and never runs the backspace probe, so no keystroke is injected into an unconfirmed pane. The claude path stays byte-for-byte unchanged.
- **The stage-2 ACK is no longer gated by the auto-launch ensure (#848, #849).** `handleProjectTopic` awaited `ensureCaptainAlive()` (up to the 120s warmup) before ACKing, so a live captain with a transiently-missed health probe made the operator wait two minutes; the ensure now runs in the background and every receipt is decided by the delivery verdict, with the probe-derived `❌ couldn't reach` / `📨 delivered` receipts removed.
- **The Telegram inbound poll self-heals after a terminal 409 stop (#850, #851).** A restart's predecessor holding the `getUpdates` slot could trip the attempt-count guard within seconds and silently kill inbound for the daemon's life. The guard now yields only when a different live process holds the poll lock and otherwise tolerates a burst, and a terminal stop schedules a self-healing re-attempt with backoff so inbound recovers without operator action.

## [0.21.1] - 2026-09-20

Patch fixes to the opencode-go router backend epic (#772, refs #782).

### Fixed

- **The Tier-2 classifier no longer starves a reasoning model into an empty verdict (#772, #782, #821).** `CLASSIFIER_MAX_TOKENS` was 8 — a reasoning model spent that budget on a thinking block and was cut off at `stop_reason=max_tokens` before emitting the one-word verdict as a text block, so the gate asked on every call. Raised to the live-verified 256; a `max_tokens`/no-text outcome now explicitly asks, and a thinking block is never parsed as a verdict.
- **Router env is carried via per-spawn `--settings` so `defaults.claudeEnv` can no longer shadow the shim (#772, #782, #822).** A settings-file `env` block is applied after process start and overrode the per-spawn process env, so a routed claude crew never reached the shim (`--backend proxy/direct` was silently neutered and the U5 cost footer stayed empty). The router env is now written to a per-spawn `router-settings.json` and passed on the claude command line (`--settings` outranks every file-based source); native spawns stay byte-for-byte unchanged, and a routed spawn with no settings writer fails loud rather than launching against the wrong upstream.
- **Router-backed claude captains are now gate-able, and `launch` honors `roles.captain.backend` plus a `--backend native|direct|proxy` flag (#772, #782, #823).** Captains carry `SQUADRANT_ROLE=captain` and were excluded from `isGateSession`; routed crews and captains now select `permission_mode=default` and inject `SQUADRANT_GATE=on` so the U7 gate owns `PermissionRequest`, and `launch` carries the router env in the same per-spawn settings file. A routed captain launch fails loud when the credentials fetch or settings writer is missing. Native claude is byte-for-byte unchanged, and plain operator sessions remain untouched.
- **The router shim no longer 404s Claude's model probe, so a routed captain stops falling into "issue with the selected model" auto mode (#772, #782, #824).** The shim matched `req.url === "/v1/messages"` exactly, but Claude Code sends `POST /v1/messages?beta=true`, so the real request 404'd; it now matches on the pathname only and serves minimal valid `GET /v1/models` and `POST /v1/messages/count_tokens` responses instead of 404ing. The per-spawn `--settings` env also carries the operator's non-`ANTHROPIC` `claudeEnv` keys (a settings `env` block replaces the user file's wholesale), and a routed launch emits an explicit `--permission-mode default` so `settings.json`'s `permissions.defaultMode=auto` cannot make the gate yield.

## [0.21.0] - 2026-09-20

Completes the **harness/provider decoupling epic (#772)**: the opt-in router backend can now gate permissions and report cost, and is fully documented. The backward-compat guarantee holds throughout — with no `defaults.router` config there is zero behavior change, and every role resolves to `native` unless explicitly opted in.

### Added

- **Permission gate for router backends (U7, #772, #782, #819).** Claude Code's built-in auto-classifier is hardcoded to Claude Sonnet 5 and fails **closed** on a router backend, so `Write`/`Bash` were denied and an unattended crew could not work. Ships a `PermissionRequest`-hook gate (`squadrant gate claude permission-request`) that classifies with the configured router model (no Anthropic credential) and steps aside when a real Claude subscription returns. It is a pure decision engine plus a file-backed decision cache: a Tier-1 static deny-rule pass (~0 ms, no model) and a Tier-2 router classifier on ambiguity that **asks** — never silently denies — when the classifier is unreachable. Input is injection-safe (user intent + bare tool payload only), the shipped `rm` deny rule matches recursive+force in any flag order (`-rf`/`-fr`/`-r -f`/`--recursive --force`), and the installer migrates the legacy `hooks` command out so the gate is the single owner of the event. New `defaults.gate {mode,model,policy,tools,cache,deny}` config with `SQUADRANT_GATE`/`_MODEL`/`_POLICY`/`_TOOLS`/`_CACHE` env overrides; side sessions carry `SQUADRANT_SIDE_SESSION=1` so the gate can identify them.
- **Per-project routed model + cost observability (U5, #772, #777, #818).** Surfaces the model and `usage.cost` captured by the router shim tee: `RouterUsage` gains `model` (read from the request body) and a new in-memory `RouterUsageLedger` accumulates per project grouped by model, exposed via `RouterService.usage(project)`. The daemon adds a read-only `router-usage` socket verb and a per-project `routerUsage` field on the snapshot (the status-board/dashboard data source). `squadrant crew tasks` appends a cost footer with a per-model breakdown (queried only when `defaults.router` is configured), and terminal (`task.done`/`task.failed`) Telegram crew events append a one-line cost summary. Granularity is per project; per-crew attribution requires per-crew tokens and is documented as follow-up.

### Changed

- **Router backend documentation + release verification checklist (U6, #772, #778, #817).** Adds a **Router Backend (Harness/Provider Decoupling)** section to `docs/reference.md`: the full `defaults.router` config block matching the U2 schema and its field table, a step-by-step OpenRouter walkthrough (with CCR/LiteLLM/custom as alternatives), the model-id alias layer including the known models-map gap, the explicit backward-compat guarantee and a migration note (opt-in, nothing to do), and a release verification checklist (native unchanged; routed crew end-to-end per the U1 live acceptance).

## [0.20.3] - 2026-09-19

### Changed

- **`controlChannel` now ships `on` by default for both `claude` and `opencode`, so fresh installs get native agent delivery out of the box instead of pane-scraping (#667).** The resolver fallback is unchanged: an absent or invalid value still resolves to `off`, so a config typo can never silently take the delivery path.

## [0.20.2] - 2026-09-19

### Fixed

- **opencode `crew send` no longer misroutes to the wrong session: session resolution is now scoped to the crew's own directory (realpath-exact) and gated on the crew's `createdAt`, so it can never target a sibling crew's / the captain's session, nor a stale prior-crew session in a reused worktree dir (#787, #789).**

## [0.20.1] - 2026-09-19

### Fixed

- **opencode captains now launch with an auto-approving `OPENCODE_CONFIG`, so they no longer block on tool-approval prompts (#808).**
- **opencode sessions now use a least-privilege `external_directory` allow-list (trusted tmp/AI/config/memory dirs allowed; unknown external paths human-gated) instead of allowing all external paths (#809).**

## [0.20.0] - 2026-09-18

### Added

- **Headline: squadrant roles can now run on opencode — captain, command, crew, side, and exploration (#786, #791, #793).** This cycle makes opencode a first-class role agent end to end. An opencode captain is now delivered to over opencode's **native HTTP control API** (`POST /session/{id}/prompt_async`) instead of pane scraping, launched with a bound `--port` and resumed by explicit `--session <id>` (`-c` is never used), and persisted as a captain-address record at `<stateRoot>/<project>/captain.json`; a captain that cannot be reached produces **one actionable `no-channel` alert within seconds** rather than an unbounded `no-box` deferral (#786). Squadrant's shipped skills are projected verbatim into opencode's global skills dir (`~/.config/opencode/skills/<name>/SKILL.md`), so `skill captain-ops` resolves exactly as it does under claude's `--plugin-dir` — synced on install/update and daemon boot, and foreign-safe via a `.squadrant-managed` marker (#791, #793).
- **`squadrant sessions` + `squadrant whoami` — read-only, daemon-independent agent session introspection (#669, #794).** `whoami` resolves the calling session from positive signals only (role/project env, `CLAUDE_CODE_MESSAGING_SOCKET`, opencode `captain.json`) and prints project/role/agent/session/address; `sessions` lists registered agent sessions with `--agent`/`--project`/`--live-only` filters. Both degrade to a clear `source: "none"` (exit 1) instead of throwing.
- **prompt-master skill suite + load-bearing crew task briefs (#779).** Vendors the `prompt-master` skill and folds it into the captain role templates, with a "load-bearing crew brief" grammar (objective / context / target state / scope / constraints / acceptance criteria) so captains hand crews structured, verifiable first turns.
- **Router backend — the opencode-go transport epic (#772, #773, #774, #775, #776).** An experimental, **opt-in, off-by-default** backend that lets the Claude Code harness route to an Anthropic-Messages upstream (opencode-go) through a daemon-internal loopback shim (`POST /v1/messages`, byte-faithful SSE, `/healthz`, per-project minted bearer auth, usage/cost tee). U1–U4 deliver the transport (#773), the `defaults.router` config schema and per-role/per-rule `backend` selection (#774), driver env-injection plumbing (#775), and native multi-CLI coexistence pins (#776). Every role resolves to `native` unless a `backend` is explicitly set — nothing changes for existing installs unless opted in.

### Changed

- **`defaults.roles.side.thinking` is now honored on side spawn (#770).** Side sessions previously ignored the configured thinking/`--effort` value; the spawn now passes it through.
- **cmux 0.64.22 adoption (#764, #771).** Post-upgrade compatibility updates: verification checklist, `compat-manifest` `lastVerified` bump, and upgrade-gated capability adoption.

### Fixed

- **opencode captain cold start: the startup prompt is now delivered and a stale session is no longer persisted (#789, #790).** Positive readiness (a splash-based classifier) plus launch-bounded session resolution replace the previous always-`loading` read and stale-session write.
- **opencode captain-address record is durable and self-correcting (#797, #802).** A stale port no longer produces a permanent `no-channel`: the record re-resolves a dead port, `--fresh` is honored, and the record is refreshed.
- **Cross-project dispatch gate is channel-aware (#799, #801).** Dispatch no longer reads a stale `stopped` captain row and blocks a healthy captain channel.
- **Crew spawn no longer hangs on an unconfirmed first turn (#798, #800).** The first-turn confirmation await is bounded, so a delivery that never confirms can no longer wedge `crew spawn`.
- **Task store drops non-`TaskRecord` sidecars (#792, #795, #796).** The daemon sweep no longer aborts every tick when a `captain.json` is present in the records dir, and `crew tasks` no longer throws when there are no crews.
- **opencode connection-liveness frames are recognised, and a locked cmux store file is retried (#803, #804, #805).** `server.connected`/`server.heartbeat` frames no longer surface as I5 noise, and the cmux store re-scans a locked file instead of silently skipping an update.

## [0.19.5] - 2026-09-05

### Fixed

- **`claude.ts` emitted `--messaging-socket-path` before `--plugin-dir` on the crew launch command, truncating cmux's stored argv and breaking role classification/restore (#759).** cmux <=0.64.18 truncates `launchCommand.arguments` at `--messaging-socket-path` when storing it in `claude-hook-sessions.json`, so anything appended after it — including `--plugin-dir` — was dropped from the stored command; the flag actually reached the live Claude process fine, but the truncated stored argv is what cmux's role classification/session-restore reads. The flag is now appended at the end of the command, matching the ordering the launch-cmd path (#697) already used.

### Added

- **PermissionRequest registered as a hook source + Notification reclassified by `notification_type` (#760).** `PermissionRequest` fires ~6s before the matching `Notification` and carries `tool_name`/`tool_input` directly — a richer, earlier `task.blocked` source than sniffing `Notification.message`. Added to the managed hook set (#615) and the crew's own per-session hook set, via a new `formatPermissionRequestQuestion` helper that never dumps full `tool_input` (only a short, truncated file-path/command hint). `Notification` is now classified by the structured `notification_type` field (a 14-value enum on current Claude clients) instead of English substring matching; the old substring test is kept only as a fallback for clients that omit the field.
- **Stop hook's `prompt_id` threaded through as the real per-turn `turnId` (#761).** `Stop`/`PermissionRequest`/`Notification` payloads all carry `prompt_id`, a UUID that matches across events of the same turn (verified live, claude 2.1.260). `mapClaudeHookToEvent` now uses it as `turnId` instead of the constant `"hook-stop"`, falling back to the constant when absent (older clients).
- **Stop now vetoes turn-completion on active `background_tasks`/`session_crons` (#762).** These are a structural, agent-reported veto on turn-completion, stronger than the #492 `pendingTool` veto because they also cover Claude's own background tasks and session crons, which `pendingTool` cannot see. When either is non-empty, `Stop` maps to `task.progress` instead of `task.turn.completed`; the existing trailing-question detection still takes priority.
- **New `StopFailure` hook source for API-error turn deaths (#763).** Previously a crew turn that died on an API error (529/overload/etc) was invisible until the watchdog reported a plain stall — the wrong story. `StopFailure` is now registered in the managed hook set (#615) and the crew's own per-session hook set, mapped to a new `ControlEvent` variant `task.turn.failed` carrying the resolved `turnId` and a redacted error string. `task.turn.failed` is deliberately **not** `task.failed` (anti-#2576: no hook may terminalize a task).

Together, #760–#763 add two new entries to the squadrant-owned hook set installed into `~/.claude/settings.json` (`PermissionRequest`, `StopFailure`); `Notification` and `Stop` were already registered, only their in-code classification changed. Both new entries are written on the **next daemon boot** via `installClaudeHooks`, not on `npm install`.

## [0.19.4] - 2026-09-04

### Fixed

- **False "First turn not delivered" warning + duplicate first-turn paste on cold Claude Code boot (#745).** `pollFirstTurnConfirmedAt`'s fixed 100s window was anchored at spawn start, but the hook can only stamp confirmation after the scrape submits — and the scrape itself gets up to ~106s of readiness/submit retries, so the poll could time out ~9s before a delivery that had, in fact, landed. The poll now runs through the scrape's unsettled window plus a 15s post-settle grace (180s absolute cap) and cancels once a verdict is reached. Separately, the "paste never rendered → re-paste once" rule fired on `sawDraft=false` even when a cold-boot paste had already been submitted before the draft was observed, submitting the whole turn twice; the re-paste (and its `confirmedSendToPane` fallback) is now gated on the pane still being frozen at the pre-send image.
- **`heal daemon` false-FAIL on the plist-drift race, and a same-version-bump misclassified as a hijack (#751, #752).** `forceKickstartAndVerify` captured its "before" pid after `reconcilePlistAndService`'s bootout+bootstrap had already started the new instance, so a `kickstart -k` racing that fresh process could never observe a pid change and reported FAILED on an already-healthy daemon; `reregisterDaemon` now snapshots the pid before reconcile runs. Separately, the #670 foreign-install guard compared full paths, so a routine same-manager version bump (e.g. pnpm's `.pnpm/squadrant@0.19.2/` → `.pnpm/squadrant@0.19.3/`) was misread as a hijack and printed the refusal banner on every CLI call; same-manager/different-version is now classified as an upgrade and reconciled with a one-line notice, while a genuine different-manager hijack still refuses. Read-only crew subcommands (`list`/`read`/`tasks`) now skip `ensureDaemon` entirely.
- **Gap-session handoff facts lost everything but the last exchange (#753).** `extractTranscriptTail` kept only the final user/assistant message per gap-session transcript, so an incidental last message (e.g. a daemon notice) could erase all record of what the session actually did. It now walks the full tail and builds a per-transcript digest — ordered user prompts, assistant final text per turn, tool-call counts, files touched, and PR/issue/commit references — capped at ~8KB, oldest entries truncated first.
- **Boot-gap "daemon was down" alert read as a live outage when delivered late (#744).** The alert text carried only a bare minute count, so a copy stuck in an unreachable captain's mailbox for hours read as a current outage once finally delivered. `formatDownAlertText` now bakes the actual outage window (local time + tz offset) into the message, and the delivery loop prefixes a `[stale — generated N ago]` tag when a daemon-sourced message is delivered more than 1h after it was generated.

## [0.19.3] - 2026-09-03

### Fixed

- **Socket directory created world-readable, blocking captain/crew launch on Claude Code ≥2.1.259 (#749).** `ensureSocksDir()` now creates `/tmp/cc-socks` with mode `0700`; Claude Code 2.1.259 refuses to operate against a `755` socket directory.

## [0.19.2] - 2026-08-31

### Added

- **Event architecture Phase 0-1: fact pipeline + opencode cutover (#739, #740, #743).** Introduces `@squadrant/core`'s own event-tracking module — an `AgentFact` vocabulary, per-agent `FactAdapter` seam, a `LifecycleSource` facade wiring adapters to the pipeline, a flight-recorder ring buffer for post-hoc debugging, and a pure fact-to-`ControlEvent` mapping layer with an adapter conformance test suite. Ships invariant checks I1–I3 (depth-based tool-call pairing) and I4–I6 (trust, unknown-rate, and liveness-disagreement). `opencode` is moved onto the fact pipeline via a `FactAdapter` reading SSE frames directly, retiring the old `OpencodeControlSource`; `claude` stays on its existing path (shadow only) per the approved design. A generated `ControlEvent` producer/consumer table plus a `--check` gate now catches producer/consumer drift at build time.

### Fixed

- **False "First turn not delivered" warning + duplicate first-turn re-send (#745).** `crew spawn`'s own screen-scrape confirmation could time out even when the first turn genuinely landed, because the crew's `UserPromptSubmit` hook confirms delivery to the daemon independently of — and can outrace — that scrape. Hook confirmation is now raced against the scrape for the scrape's own full timeout window and treated as **primary**, not a post-failure fallback: a scrape failure alone no longer concludes non-delivery when the hook already confirmed. As defense in depth, `crew send` now refuses to re-send the exact original task text once delivery is confirmed, closing the double-run scenario where following the (previously false) warning's guidance re-ran the task a second time.
- **Heal daemon false-FAIL on the plist-drift race (#741, #742).** `squadrant heal daemon` could report a failed restart even when the daemon had actually come back up cleanly, racing its own plist-drift detection against the just-completed restart. Fixed at the source of the race rather than papering over it with a retry.
- **Opencode fact-pipeline perf regression and event-index cache-miss fallback (#743).** A per-frame performance regression in the new opencode adapter (introduced during Phase 0-1 development) is fixed before shipping; chatty opencode frames are filtered, `resolve()` is TTL-cached, and dead snapshot state is removed. The `eventsTaskIndex` now falls back to a live store lookup on a cache miss instead of losing the event.

### Notes

- Phase 2 (per-crew `FactLog` cleanup, `claude` shadow-mode cutover, lifecycle refinement) is deliberately deferred — not part of this release.
- First opencode crew after upgrade should be watched for event-pipeline health (I5 invariant floods, subagent-orchestrating crews' known ~2 CREW IDLE per task).

## [0.19.1] - 2026-08-28

### Added

- **Per-role thinking level → `--effort`.** Roles could already pin a model (`defaults.roles.<role>.model`); they can now also pin a thinking level via a new `thinking` field, emitted as claude's `--effort <level>` flag (plus `squadrant launch --thinking` / `crew spawn --thinking` CLI overrides). Deliberately distinct from the existing `defaults.effort` tokenomics dial (`squadrant effort`) — same word, different concept, kept apart on purpose. Claude-only; codex/opencode/gemini reject the flag.
- **Crew answer (#592).** `squadrant crew answer <project> <name> <option>` deliberately answers a crew's open `AskUserQuestion`/permission modal — reads the rendered option list, requires an explicit index/text match (never an implicit default), and drives the selection via Down/Up + Enter. `crew reply` now delivers through the same path as `crew send` before transitioning task state, instead of silently dropping the message body on a no-op "success".

### Fixed

- **False CREW STALLED from a stale pendingTool (#542).** Root cause: the daemon's cmux events-bridge had no case for `agent.hook.PostToolUse`, so pendingTool never closed for a crew whose tool call had genuinely finished. The #492 stall veto then vetoed every real turn-completion forever, and the watchdog eventually fired a false CREW STALLED against an idle crew. Fixed at the transition — events-bridge now closes the window on PostToolUse, the state machine recognizes the cmux bridge's own PostToolUse spelling, and the watchdog gained a defense-in-depth check that recovers to `awaiting-input` instead of stalling when idle evidence already exists.
- **Pane-error false terminalization (#704).** The interactive-probe's error detector matched its error vocabulary against any pane line — including content a crew merely displayed or quoted — and unconditionally terminalized the crew. It now skips visibly quoted/prefixed lines (box borders, blockquotes, `cat -n` echoes) and cross-checks the crew's surface-liveness probe before terminalizing; an "alive"/"unknown" verdict downgrades to a new non-terminal `task.warn` ControlEvent, surfaced to the captain pane as "CREW WARN" instead of being silently dropped.
- **Heal daemon restart verification (#729).** `squadrant heal daemon` previously deferred to a cautious plain `kickstart` (no `-k`), a documented no-op on an already-healthy daemon, so a plist-matching heal run could report "restart complete" without touching the running process. It now forces `kickstart -k`, polls the pid until it actually changes, and retries the `kickstart -k` call itself (default 5×300ms) to avoid racing a preceding bootout's still-unloading exit handler.
- **Unclean daemon death detection and delivery jam isolation (#589, #590).** Persists a JSON exit marker on every shutdown path (including crash handlers) plus a running heartbeat marker touched every ~60s; a running marker that survives to the next boot with no exit marker to explain it is now logged and alerted as an UNCLEAN death (SIGKILL/OOM/power-loss), instead of reading identically to a first boot. The delivery loop also wraps each project's per-tick pass in its own try/catch so one project's exception can't starve delivery for every project after it, and backs off exponentially (capped at 60s) once a project crosses its max-defer threshold instead of polling forever.
- **Task records no longer terminalize while the crew surface is alive (#595).** `reapOrphanedCrews`, the wall-clock task-timeout sweep, and `store.put()` could all previously terminalize or silently overwrite a task record without checking the crew's own pane was actually gone. All three are now gated on the surface-liveness probe (alive/unknown fail safe), `awaiting-input` is added to the existing #629 blocked/review ceiling exemption, and `crew send`'s reopen is now reported back to the caller instead of being invisible.
- **Oversized first-turn text corruption (#730).** A multi-KB first-turn paste into a claude crew's pane could look "settled" before fully landing, letting Enter submit a truncated draft. First-turn text above 1200 bytes is now spilled to a temp file with a short "cat it and follow it exactly" pointer instead of being pasted verbatim; the daemon dispatch still receives the full task text.
- **Captain memory write gate (#556).** Crews previously had unrestricted write access to their captain's long-term memory directory, which is loaded into every future session. The existing unmatched PreToolUse hook now denies a matching Write/Edit/MultiEdit/NotebookEdit, or a Bash command whose text references a memory path, when issued inside a crew session — with an exact deny reason logged to stderr. Crews report, captains decide what is durable.
- **Named peer identity for daemon-sent messages (#711).** `squadrantd`'s receipt socket now registers a `~/.claude/sessions/<pid>.json` entry keyed to the socket it bound, so CREW DONE/BLOCKED/IDLE/TAKEOVER messages render as a named peer instead of the anonymous "Another Claude session" framing. Registry `kind` corrected to `"daemon"` (verified against the Claude Code 2.1.241 binary's `interactive|bg|daemon|daemon-worker` allowlist), and stale entries are cleaned up on both pid reuse and process exit.
- **Delivery probe failures no longer read as "no-box" (#713, #714).** A failed cmux `read-screen` invocation was previously conflated with a genuinely unconfirmed input box. It is now classified as a distinct `probe-failed` defer reason with its own DELIVERY STUCK wording, and the delivery loop re-resolves the captain surface once per attempt on a probe-failed defer (no-box/modal/draft never re-resolve, since the surface is known alive).
- **Heal status delivery-queue visibility (#715).** `heal status` now surfaces delivery-queue health via a structural `stuck` boolean on `ComponentHealth`/`HealComponent` (no string parsing) — only a genuinely stuck queue fails heal status; a merely deferring queue is advisory.
- **Liveness-tick captain log spam (#732).** `runLivenessTick` logged a captain's derived state on every ~6s tick regardless of change, burying real events for stopped-but-still-listed projects. It now logs only on an actual state transition (or first observation).

### Changed

- **Docs.** Added the AFK auto-continue safe-option-only clause to captain/crew templates (#616); made the #711 kind-allowlist evidence reproducible in-comment; dropped the stale "unreadable screen" phrasing from the no-box doc (#714); corrected opencode channel state, the captain socket path, and shadow-rollout wording across the agent-control-channel and architecture diagrams (#667).

## [0.19.0] - 2026-08-23

### Added

- **Agent Control Channel & Captain Channel (#667).** Replaces screen-scraped liveness and pane-typing delivery inference with native agent control channels and socket messaging.
  - Implemented the `ControlChannel` port with a five-branch `DeliveryOutcome` (`delivered`, `held`, `denied`, `unreachable`, `accepted`), plus native `LifecycleSource` implementations (`ClaudePeerRegistrySource`, `OpencodeControlSource`).
  - Added rollout configuration flags: `defaults.controlChannel` for crew delivery and `defaults.captainChannel` for captain delivery (`off` / `shadow` / `on`).
  - **Claude Peer Channel (Slice 3):** Routes crew messaging over Claude's native `--messaging-socket-path` with NDJSON framing, T1-confirms-T0 delivery receipts, a background receipt listener for held/denied/delivered observability, and records `accepted-unconfirmed` status.
  - **Captain Channel (Slice 4):** Routes captain-bound delivery through the peer control socket (`captainChannel`), bypassing pane-defer machinery (ghosts, modals, `no-box`). Added Telegram delivery receipts for held and unreachable captain deliveries, and `squadrant ping` now reports honest delivery outcomes.
- **CLI Agent & Model Runtime Overrides (#627).** Added `--agent <name>` and `--model <name>` flags to `squadrant launch <project>` so operators can override configured captain agent and model defaults at runtime.
- **Claude Instruction File Projection Target (#705).** Brought `CLAUDE.md` into the cross-agent projection system (`packages/shared/src/agents/projection.ts`), unifying instruction emission alongside Codex, Gemini, and opencode to eliminate instruction-file drift across formats.
- **Captain Session Self-Description & Identity Wiring (#708, #709).**
  - Passed Claude's `-n, --name` flag during launch and crew spawn so captains (`squadrant-captain-<project>`) and crews (`squadrant-crew-<project>-<name>`) are self-describing in session registries.
  - Resolved captain `sessionId` from launch-time socket paths and wired it into captain-bound messages, restoring pid-reuse protection.
- **Local Dev Daemon Opt-In (#694).** Added the `SQUADRANT_DEV_DAEMON` environment variable allowing developers to run a local daemon from a repo checkout while maintaining strict refusal for linked worktrees.

### Fixed

- **Captain channel init retry loop (#712).** Fixed an issue where transient socket bind errors (`EACCES`) at daemon boot permanently latched the daemon into pane-only fallback mode for its entire lifetime. It now retries initialization with capped exponential backoff, unrefs the timer, and catches retry errors cleanly.
- **Captain socket collisions during batch launches (#706).** Fixed `launch.ts` using an undefined command-level positional argument instead of the target project name, which caused batch (`--all`) and parallel launches to collide on `/tmp/cc-socks/squadrant-captain-undefined.sock`.
- **Receipt listener daemon crash on boot and CLI hang (#695, #696).**
  - Handled UDS error events during listener startup, scoped receipt sockets by PID (`squadrantd-<pid>.sock`), and cleaned up stale socket files before binding to prevent crash-loops.
  - Unref'd the receipt server and cleaned up socket files on exit so short-lived CLI commands (like `squadrant ping`) do not hang.
- **Captain and crew resolution on symlinked paths (#689, #696).** Switched registry lookups from working directory paths (which broke on macOS symlinks like `/tmp` vs `/private/tmp`) to launch-time `messagingSocketPath`, preventing false `gone` or `accepted-unconfirmed` delivery verdicts.
- **Captain re-adoption with truncated cmux argv (#699).** Fall back to reading live arguments from the OS process table (`ps`) when cmux truncates stored argv at `--messaging-socket-path`, and added `squadrant heal captain [project] --all` to reconcile degraded registry entries.
- **Fast-turn confirmation race (#691).** Used `statusUpdatedAt` timestamps to reliably confirm turns on fast-responding agents.
- **Control channel exception safety in crew send (#686).** Guarded control-channel exceptions in `runCrewSend` (both shadow and on modes) to ensure errors log cleanly and fall back safely to pane delivery without breaking the turn loop.
- **Claude captain visibility in liveness registry (#697).** Gated launch `--messaging-socket-path` injection strictly on `captainChannel !== 'off'` and positioned it last in the command arguments to prevent cmux store truncation from breaking role classification.

### Security

- **Refuse silent Anthropic fallback (#627).** When an alternative agent (opencode/codex/gemini) is launched with no explicit model and defaults to an Anthropic model via global configuration, `squadrant launch` now refuses to boot rather than silently falling back to Anthropic.
- **Hardened daemon worktree guard (#682).** Strengthened the daemon's refusal to bind production sockets from inside linked worktrees against caller context bypasses.
- **Daemon socket process isolation (#687).** Derived the daemon socket path from `SQUADRANT_CONFIG`, enabling complete process isolation across test and dev environments.

### Removed

- **Complete removal of GitNexus integration (#703).** Removed all remaining references, skills, and configuration for GitNexus across the codebase, architecture documentation, and agent instruction files following its deprecation.

## [0.18.1] - 2026-08-13

### Security

- **Restricted permissions on configuration files and directories (#668).** Previously, `config.json` (which holds sensitive data like `telegram.botToken`) was world-readable (`0644`). Config files are now tightened to `0600`, the config and project directories to `0700`, and the daemon socket to `0600` after binding. A one-shot migration automatically secures existing paths on update. Additionally, `DEFAULT_CONFIG_PATH` and `CONFIG_DIR` now honor the `SQUADRANT_CONFIG` environment variable.

### Fixed

- **Daemon crash-loop due to duplicate global installs (#670).** Fixed an issue where having Squadrant installed globally multiple times (e.g., via `npm` and `pnpm` simultaneously) hijacked the `launchd` plist and caused a daemon crash-loop. 
  - The update banner now prints the upgrade command for the install's specific package manager.
  - `ensureDaemon` now refuses to seize a plist owned by a different, still-installed Squadrant binary.
  - `squadrant doctor` warns operators of multiple installations.
  - `squadrantd` refuses to bind the production socket from a monorepo or worktree checkout.
- **False 'healthy' status when daemon is offline (#671).** `squadrant heal status` previously reported all components as healthy if the daemon was completely offline, treating an empty component list as vacuously healthy. It now proactively probes daemon liveness via a real socket connection before trusting component data.

## [0.18.0] - 2026-08-07

### Breaking

- **`squadrant crew close` refuses dirty worktrees.** Previously, closing a crew would silently destroy its worktree even if it contained uncommitted files. It now REFUSES to close and requires an explicit `--force` flag. Anyone automating crew close will see a new failure if dirty files exist. (#649)

### Added

- **Operator Takeover Protocol (#649).** When the operator works directly inside a crew's tab, they can now record that fact so the captain knows to keep hands off. The crew keeps running normally; what changes is that the captain will not send to it, close it, or act on its lifecycle signals until handback. 
  - Added CLI commands `squadrant crew takeover` and `squadrant crew handback`.
  - Added in-terminal slash commands `/takeover` and `/handback`.
  - Task records now track `operatorHold` status.
  - Operator-held status surfaces in `list`, `tasks`, and `handoff facts`.
  - The watchdog nudges operators on long-running takeovers.
  - The daemon suppresses captain pushes and refuses `send`/`close` operations on held crews.

### Changed

- **Crew worktrees base on the captain's branch (#661).** Crew worktrees are now based on the captain's currently checked-out branch instead of the GitHub default branch, ensuring they branch off the correct contextual state.

### Fixed

- **Sweep ceiling measures current working stretch (#664).** The sweep ceiling now measures the current working stretch instead of the overall task age. Task records now track the start time of the current stretch on `task.started` and `task.reopened`.

## [0.17.1] - 2026-08-05

### Fixed

- **Read fetchAgeMs post-fetch to resolve false staleness (#654).** 'squadrant handoff facts --fetch' reported fetchAgeMs measured BEFORE the fetch, so a just-fetched repo could still trip the 24h stale warning. Age is now read after the fetch; test pins an exact post-fetch age.
- **Human review gate embedded in templates and made signal-agnostic (#656).** It now covers CREW REVIEW, CREW DONE and CREW IDLE. Previously only REVIEW was gated, so a crew signalling done or going idle could get its work merged without operator sign-off. Contradicting 'merge if appropriate' wording removed.

### Changed

- **Captain startup rules moved to templates (#653).** Captain startup rules (fetch origin, check branchState flags, identify current task, read handoff) moved into templates/captain.claude.md and captain.generic.md. They previously lived only in plugin/skills/captain-ops/SKILL.md, which loads only on voluntary skill invocation and never for non-Claude captains. Dead status.md reference removed.
- **Template and skill audit.** Audit of all 9 templates and 16 skills: replaced 5 hardcoded /Applications/cmux.app cmux invocations with squadrant runtime equivalents, removed dead read-status.sh and two further dead status.md references.

## [0.17.0] - 2026-08-04

### Added

- **`squadrant handoff facts` replaces the old handoff authoring layer, which fabricated state instead of reporting it (#650, #651).** The previous command copied fields straight from in-process state (`currentState = s.completed`), which produced empty `blockedItems` whenever the live picture didn't map cleanly onto that shape, and let a captain misreport "188 commits ahead" sourced from a stale local ref nobody had fetched. The new command makes no synthesis decisions — it gathers facts and groups them by provenance (`liveRepo`, `claudeMem`, `checkpoint`, `gapSessions`) so a reader can see which claims come from the live repo versus a stale archive versus a gap in session history, and judgment about what those facts mean is left to the captain reading them, not baked into the tool. `handoff.json` is now archived on read instead of deleted, so a broken reconstruction can be diagnosed after the fact instead of vanishing with the read. Branch-state verification (`branchState`) adds fetch-gated truth: `upstreamStatus`, `dirtyWorkingTree`, `onUnexpectedBranch`, and `mergedIntoBase` flags, with network access opt-in via `--fetch` rather than silently hitting the remote on every read. Alongside this, the captain session registry (#651) writes one line per session start to `{spokeVault}/captain-sessions.jsonl` from the `SessionStart` hook, so transcript attribution has an authoritative record instead of guessing which transcript file belongs to the current captain by file mtime.
- **`squadrant tokens` — attribute token spend from Claude transcripts (#626).** Streams `~/.claude/projects/<slug>/*.jsonl` line-by-line (never slurps a whole file — transcripts here run up to 5.7MB) to report, per project and in total: captain vs crew, boot prefix vs accumulated conversation (boot = turn-1 total, confirmed via turn-2 `cache_read`), and the four token classes separately (input/output/cache_read/cache_write) — no collapsed total, no baked-in dollar rates. Claude-only today; no speculative multi-reader interface added ahead of a second driver writing an equivalent transcript. A same-day follow-up made the command disclose its rolling ~30-day data window: Claude Code's own transcript retention (`cleanupPeriodDays`, default 30 days) prunes older sessions, so a shrinking file count read like a drop in spend rather than what it actually was — retention. The reader now tracks and prints the actual `[earliest, latest]` timestamp range each session covers, everywhere a count is reported.
- **Persisted work-item primitive — `squadrant work` (#630 step B).** Per-project JSON store under `~/.config/squadrant/work` (atomic write+rename, path-traversal guard, 30-day TTL GC on done/cancelled items, no daemon dependency) with a minimal CLI: `start`/`list`/`done`/`cancel`, `--parent` for hierarchical waves, and `work list --tree`. A same-day follow-up fixed the default view: hiding all terminal (done/cancelled) items orphaned any still-open child of a done parent, rendering it as a parentless root with no sign it belonged to a wave — the exact "wave finished out of order, what's left?" scenario `--parent` exists to surface. The default view now keeps a done/cancelled parent visible (dimmed) whenever any descendant is still open, and `work done <id>` now warns (non-refusing) when it still has open children. Step A of the same effort removed the dead `write-status.sh` instructions and stopped reading `status.md` for task counts — nothing writes that file anymore, so `status`/`standup`/`retro` were silently rendering stale or zero data; they now say plainly they have no task-count data source.

### Fixed

- **A crew's shared production daemon could be bounced by any one of the 26 registered projects' crew processes, exposing every in-flight task across all of them to the restart window (#636).** `ensureDaemon()`'s implicit self-heal ran on every CLI invocation, including crew-spawned ones — which inherit a different PATH/build (worktree-resolved node/pnpm) than the captain, making their plist-drift check unreliable. Fixed in three passes, converging on fail-closed: the daemon's mutating path (plist write, bootout, bootstrap, kickstart) now requires a positively-identified captain invocation (`SQUADRANT_ROLE=captain`, set at exactly one choke point — `launchOneWorkspace`) rather than merely the *absence* of a crew marker, which failed open for codex crews that never receive that marker at all (same failure shape as #499 — marker-absence treated as a positive signal). A small explicit allowlist (`isOperatorInitiatedCommand`, `{launch, init}`) covers the two remaining legitimate self-heal cases the captain-only gate would otherwise miss: a fresh install (before any captain marker exists) and a captain launched before this code shipped, whose already-running process can't retroactively gain the env marker until relaunched. `squadrant heal daemon` is unaffected — it already calls the explicit reconcile path directly, for any role.
- **`gitnexus_impact` was mandated in CLAUDE.md as an absolute pre-edit safety gate despite returning confirmed false negatives — a crew followed the mandate exactly and broke 6 daemon-core files (#642 item 1).** The tool reports 0 callers / LOW risk for symbols that do have real callers. CLAUDE.md's Always Do / Never Do wording is softened so a LOW/0 result now reads as "no information" (cross-check with grep + typecheck) rather than authoritative assurance; HIGH/CRITICAL results are unaffected and remain meaningful. Advisory pending a full replacement decision.
- **Crew boot prefix (61.2k tokens, measured via the new `squadrant tokens`) was heavier than the captain's own boot (54.5k) and paid on every spawn with little amortization (#625).** Crew `CLAUDE.md` templates only ever reference `squadrant:karpathy-principles` — the other 15 squadrant skills (captain-ops, telegram, wiki-ops, etc.) are captain/command-only, but crews were served the full plugin directory's skill listing anyway. A new "subset" plugin-dir mode mirrors `~/.config/squadrant/plugin-crew` as a strict allowlist (currently just `karpathy-principles`) and points the claude driver's `--plugin-dir` at it for role `crew` only; captain, command, and side roles are unaffected. Measured 33,436 → 32,079 first-turn tokens (a 1,357-token cut) in a controlled headless comparison.

## [0.16.6] - 2026-07-29

### Fixed

- **Three lifecycle bookkeeping regressions, root-caused from live production evidence before any fix was written (#594, #629).** (a) #629 — a crew sitting in `review` or `blocked` pending a human decision could be killed by `sweep()`'s wall-clock task-timeout ceiling, which applied to any non-terminal state with no exemption for states that pause on a decision with no natural time bound; live evidence showed a task enter `review` and get cancelled by the ceiling ~9h later, permanently closing the `crew approve` path. Fixed by exempting `isStickyAttention` states (`blocked`/`review`) from the ceiling, reusing the predicate from the #492→#605→#608 family. (b) #594a — a crew awaiting a registered background `Monitor` watch was misclassified idle: calling `Monitor` arms a background watch and returns almost immediately, but the crew's turn then genuinely ends (Stop hook) while the watch is still outstanding, and squadrant read that as "awaiting the captain" when the crew was actually about to self-resume; live evidence showed `CREW IDLE` firing 3× for the same turn in a Stop→auto-resume loop. Fixed with new `pendingMonitor` bookkeeping (armed on `PreToolUse` for `Monitor`, not cleared by its own `PostToolUse`) that vetoes the `turn.completed → awaiting-input` transition, bounded by a new stall budget so a crew that armed `Monitor` once and then went genuinely silent still gets flagged idle eventually. (c) #594b — a `CREW IDLE` push could arrive after `crew close` had already terminalized the task, because the notify decision reads a `TaskRecord` snapshot synchronously while the mailbox write is awaited I/O, leaving a gap a concurrent close could land in; fixed by re-checking the daemon's current record right before writing and dropping a notification the store has since superseded. 11 new tests across state-machine/watchdog/daemon/delivery-loop, all failing before the fix and passing after; full suite (2239 tests) green. Explicitly does not cover #542/#515 — a different root cause (a `PostToolUse` that's dropped entirely, never clearing `pendingTool`), unaffected by this change.
- **`crew approve`'s PR title was the crew's raw task prompt — the captain's instruction, not a change summary (#611).** Now prefers, in order: the branch's last commit subject, then the review note, then the task-prompt first line as a last resort.
- **Defer/stuck delivery logs gave no way to diagnose which project or why, and the stuck alert's wording actively misled when the real blocker was a modal (#617, #484).** Threaded the existing defer classification (modal / no-box / draft, plus a byte-identical-hold "stable" signal) through to both the per-defer log line (project + reason, throttled to onset and every 30th tick) and the stuck-alert text — a modal now gets its own message instead of the generic draft/ghost wording.

### Changed

- **`installClaudeHooks` now unconditionally verifies and repairs the full squadrant hook set on every run (#615),** logging a warning when a hook — most notably the `AskUserQuestion` mapping crew-blocked signalling depends on (#560) — is found missing from an existing `settings.json`. Also adds an opt-in `defaults.claudeEnv` config field that deep-merges into `settings.json`'s `env` block (non-clobbering, a conflicting existing key is logged not overwritten); absent by default, so AFK auto-continue stays off unless a machine opts in explicitly.

## [0.16.5] - 2026-07-23

### Added

- **`squadrant diff` — cmux-native crew code review (#596, #599, #604).** Opens a crew's diff entirely inside cmux, no VSCode. Phase 1 (#596) adds `squadrant diff <project> <crew>` via a new `RuntimeDriver.showDiff()` capability, resolving the crew's worktree/branch through the daemon ledger. Phase A (#599) extends it with `--staged`/`--unstaged`/`--working` to peek at a crew's uncommitted working tree mid-task, not just the branch-vs-base surface. Phase B (#599) adds a non-terminal `review` checkpoint between crew work and PR creation: `crew signal review` fires a "CREW REVIEW" alert (parallel to the existing blocked/done machinery, no new parallel system), `crew send` clears it back to `working` as feedback, and the new `squadrant crew approve <project> <crew>` — only reachable from `review` state — pushes the branch, opens the PR via `gh pr create`, and terminalizes the task. #604 rounds it out with `--pr <N>` (wraps `gh pr diff`), `--base/--head`/`--against` (merge-base diff), and a no-args list-and-pick mode over live crews.
- **`explainer-reel` skill (#598).** Wraps iart-ai's explainer-video-skills with a squadrant dark-neon style pack — design tokens, an SVG component library, and a Playwright→FFmpeg GIF pipeline — plus an interactive "swimlane band" HTML mode for click-through system-flow diagrams.

### Fixed

- **`squadrant diff` failed on every real invocation with "Error: --focus requires a value," hidden entirely by CI.** cmux's `diff` subcommand defines `--focus` as a value flag (`<true|false>`), not the bare toggle `showDiff` pushed — invisible to tests because the args array is asserted against a mocked `execFile`, never handed to real cmux. Fixed to push `--focus true`.
- **`crew approve` was unreachable — the new review gate didn't actually gate.** Two stacked bugs. (a) Crew's own completion-protocol `task.done` unconditionally overrode `review → done`, bypassing the gate because state already read `'done'` by the time `approve` ran (#605): `reduce()` now vetoes any `task.done` while `state === 'review'` unless it carries `source: 'approve'`, the distinct terminal channel only `runCrewApprove` stamps. (b) That guard only covered `task.done` — a crew's normal turn-end (`task.turn.completed`) still fell through to `awaiting-input` and clobbered `review` the same way, since a turn always ends right after `signal review` fires (#608). Factored `isStickyAttention(state)` (`blocked | review`) and applied it at every liveness-absorb guard so the two states move in lock-step; `task.turn.started` is untouched, so the reject/feedback path still resumes `review → working`.
- **Telegram `/launch` silently opened nothing (#586).** The curated command path execs `/launch`'s argv from the daemon, which has no `CMUX_WORKSPACE_ID` and no terminal — without `--headless`, `ensureCmuxReady()` hit the `isInsideCmux()` gate, opened `cmux.app`, and exited before the workspace ever launched. #520 had already fixed this on the boot-if-down path; the curated command path was missed. Audited the rest of `commands.ts` — no other command carries a terminal/cmux gate.

## [0.16.4] - 2026-07-15

### Fixed

- **The captain-delivery probe could inject a real backspace keystroke into a draft the captain was actively typing, and force-deliver a queued message on top of it — this fired 4 times in production and stalled a P1 security task for 27 minutes (#579, #484).** The `maxDefers` backstop escalated to a live backspace-invariance probe purely on *how many times* delivery had deferred, even while the pane's content was still changing every poll — a genuinely typing captain, or a Claude Code suggested-prompt ghost that didn't match the narrow "Press...to..." detection regex (#579), would eventually cross that count and get probed anyway. Probe escalation now requires **content stability** (byte-identical polls) and never fires on defer count alone, so a live, changing draft is never touched. Because deferring forever behind a genuinely stuck delivery was previously silent, a new **"DELIVERY STUCK" alert** now fires once per stall (and re-arms after recovery) through the notifier plugin and Telegram — routed **out-of-band**, not through the same captain mailbox the stall is blocking, so the operator can be reached *while* delivery is still stuck rather than only after it clears.
- **`squadrant status` hid a live captain entirely if the project had no `status.md`, even though `status.md` is documented as optional (#549).** The default table used `status.md` as the source of truth for whether a project's row rendered at all, so a project that had never written one — or had a corrupted one — silently vanished from the table with "no status.md," even while the daemon's liveness registry showed the captain demonstrably alive. Captain liveness is now always rendered from daemon state, with `status.md` only supplying the optional crew/task/progress columns on top of it. A corrupt `status.md` is now shown distinctly ("status.md unreadable", in red) instead of being swallowed and rendered the same as a missing one, and a deliberately-stopped captain now gets its own magenta indicator instead of being lumped in with one that crashed.

## [0.16.3] - 2026-07-12

### Fixed

- **A crew's blocked `AskUserQuestion` prompt could go completely unnoticed — no `CREW BLOCKED` ever fired (#560).** A crew's own per-crew Claude hook set had no `PreToolUse` coverage at all, so opening the question modal emitted nothing to the daemon; detection had accidentally been leaning on an unrelated hook subsystem that didn't reliably cover crews. Crews now get a dedicated `PreToolUse → AskUserQuestion` hook that extracts the real question and options from the tool call and reports it as blocked-on-input, even falling back to a generic message if the tool payload is malformed — so a stalled crew is always surfaced instead of silently waiting forever.
- **`CREW DONE` could be lost because the send and close paths disagreed on which task record was "the" active one, and a signal on an already-finished task reported success while doing nothing (#574, #557).** When a crew had duplicate task records under the same name, sending and closing picked different ones, so the two ends of a crew's lifecycle could silently drift onto different task ids. Task-record selection is now shared logic used everywhere, and `crew signal done|blocked|failed` now fails loudly instead of quietly no-opping when the target task is already in a terminal state.
- **`effort set --project` silently rewrote the global effort dial instead of the named project's override, and captains could be told about an effort change that didn't actually apply to them (#575, #576).** The `--project` flag was accepted but ignored, so a per-project effort request landed globally; notifications were also broadcast as one blanket message, so a project running its own override could be told a value that wasn't actually its effective effort. `effort set --project` now writes a scoped per-project override (and rejects an unknown project name outright instead of writing a stray file), and change notices are computed per recipient so only captains whose effective effort actually changed hear about it.

## [0.16.2] - 2026-07-12

### Fixed

- **The daemon never re-adopted a captain after a cmux restart, and silently killed its live crews (#565).** When cmux crashes and reattaches a session, it degrades the session's `launchCommand` — it comes back as a bare `["claude"]`, stripped of `--append-system-prompt-file`. squadrant classifies a captain *by its launchCommand*, so the record read `role: "unknown"`, was filtered out of the liveness snapshot entirely, and `runLivenessTick` then marked the captain ended purely because it was *absent from the snapshot*. The captain read `stopped` for 8 hours while it was demonstrably alive and working; the orphan-reaper repeatedly cancelled its crews' task records **while those crews were alive and actively committing code**, so `CREW DONE` could never fire and cross-project dispatch never settled. It was not even hand-fixable: purging the liveness registry and patching the correct pid was overwritten on the next daemon boot, because the snapshot still omitted the project. Fixed in two layers: (1) a session's identity (`sessionId`) now outranks a degraded `launchCommand` classification; (2) **`markEnded` now requires positive evidence that the pid is dead** — absence from a snapshot is no longer a death sentence. The second layer is the important one: it blocks the whole class. Absence of evidence is not evidence of absence, and reaping is a *destructive* action that must never be taken on an *inferred* signal.
- **`runtime send` / `crew send` typed a message into the input box, never committed it, and reported success anyway (#566).** Two stacked bugs. (a) `runCrewSend` only wrote a stderr warning when `confirmedSendToPane` reported the paste-settle-Enter loop had exhausted, then returned normally — so the CLI printed `✔ Sent` and exited 0 for a message still sitting unsent in the box. Two live agents ended up blocked on a question that was typed but never submitted, with nothing in the system reporting a problem. (b) A **v0.16 regression**: routing `runtime send` through the mailbox (#529) converted an unconditional direct-to-pane send into one gated by the delivery loop — which is gated on captain liveness. With liveness wrong (#565), every message was silently swallowed. Fixed: `appendCaptainMessage` returns its `seq`, and `waitForCaptainDelivery` confirms the delivery cursor acked it before the CLI reports success; otherwise it throws (non-zero exit, no `✔`). `crew send` now throws on unconfirmed submit. **A send now either lands or fails loudly — there is no third outcome.** The #529 draft-clobber protection is retained: the send is never *pre-gated* on liveness, only its *confirmation* is.
- **Crews running the test suite could starve the machine and take down the cmux control plane (#570).** `package.json`'s `"test"` script was a bare `vitest` — with no `run` subcommand, which in a TTY (exactly what a crew has inside a cmux pane) enters **watch mode**: the process never exits, holds a filesystem watcher on the whole monorepo, and re-runs the entire 2044-test suite on every file change. Several crews, each continuously editing files, therefore each spun an infinite full-suite re-run loop. (This also explains crews appearing to hang: their "run the full suite, then signal done" step could never return.) Fixed to `"vitest run"` (one-shot, always exits); watch mode is now opt-in via `"test:watch"` for humans. Measurement also showed that even *one-shot* concurrent runs saturate the machine (4x peaked at 11.77 load on 12 cores), so `scripts/heavy-lock.mjs` adds a machine-wide mkdir-based semaphore (macOS has no `flock(1)`) bounding concurrent heavy commands via `SQUADRANT_HEAVY_MAX` (default 2). Queued runs **wait** rather than fail — a failing test command would just teach crews to skip testing. A slot held by a dead pid is reclaimed, so a killed crew can never deadlock the repo. The guardrail now lives in code, not in a playbook: the guidance already existed in `captain-ops` and was ignored.

## [0.16.1] - 2026-07-11

### Fixed

- **Crew worktrees silently type-checked and tested against the MAIN checkout instead of their own code (#387):** `git worktree add` never populates `node_modules`, and crew worktrees live nested under `<repoRoot>/.worktrees/`. A worktree with no local `node_modules` does not fail — Node's module resolution silently walks UP past it into the main checkout's `node_modules`. So a crew's `tsc`/`vitest` could resolve workspace packages to the main repo's stale code rather than the crew's own uncommitted changes, and pass. This made crew self-verification unreliable: a TS2339 slipped past every local check and was caught only by CI. `addWorktree()` now installs the worktree's own dependencies immediately on creation, detecting the package manager from the lockfile present (pnpm / yarn / npm / bun), no-opping for non-JS projects, and warning loudly (rather than silently skipping) when a package.json has no lockfile. pnpm was NOT at fault — each worktree correctly carries its own workspace root.
- **N concurrent crews could starve the machine and take down the cmux control plane (#387):** crews run build/test commands at their own discretion, so there is no central point to queue them. The crew's top-level process is now launched under `nice -n 10`, which every child it forks (tsc, vitest workers) inherits — so a burst of concurrent crew builds degrades gracefully instead of starving cmux and the daemon.
- **Spotlight indexing exclusion for crew worktrees is now automatic (#387):** the `.metadata_never_index` marker is written to the worktree root on creation (macOS only, best-effort). Previously this was a manual, uncommitted, single-machine mitigation.

## [0.16.0] - 2026-07-11

### Added

- **Update notifier: warn installed users when a newer squadrant is on npm (#536):** CLI startup checks `registry.npmjs.org` directly (never the `npm view` CDN — see the v0.13.1 silent-publish-failure incident), caching the result for ~24h. Behind → a single actionable stderr line; up-to-date, offline, or timed-out → silent no-op, fired fire-and-forget via `node:https` with the request socket `unref()`'d so it never adds latency or blocks process exit. A failed check backs off for 1h instead of re-hitting the registry on every invocation. Opt-out via `defaults.updateCheck=false` or `NO_UPDATE_NOTIFIER`.
- **`squadrant launch --keep` flag (#534):** mirrors `--fresh` — resumes the latest session even after a day rollover or template-hash change, so a captain session can survive across day/template boundaries instead of being forced fresh. Still starts fresh on a genuine first launch. `--fresh` and `--keep` are mutually exclusive.
- **Daemon boot/exit markers (#535):** the daemon now stamps an explicit boot marker on start and an exit marker on a clean `stop()`, closing an un-awaited-shutdown gap where teardown could be skipped from the log's perspective on restart.

### Fixed

- **`squadrant status` default view showed a live captain as offline (#538):** the default table derived its captain indicator from `status.md`'s `captain_session` frontmatter — a Reactor-engine relic (retired #155) nothing writes anymore — while `--detailed` already read the daemon's `LivenessRegistry` correctly. The default view now shares the same `queryHealth()` call as `--detailed`; an unreachable daemon renders `?` rather than asserting offline (a false "unknown" is safe, a false "offline" is not).
- **Captain `crew send` could silently confirm an open modal's default option, dropping the intended message (#516):** `confirmedSendToPane` had no equivalent to the delivery path's `hasModalOptionList` guard, so a paste+Enter into an open `AskUserQuestion`/permission modal would confirm the modal's highlighted default instead of delivering the message — this produced two wrong commits in production. `crew send` now precheck-fails loudly (throws, no "✔ Sent") instead of silently succeeding, without prematurely clearing a task's `BLOCKED` state ahead of the precheck.
- **Two racing captain records for one project could flip a live captain to `gone` (#527):** when two cmux sessions share a cwd (a live captain plus a stale corpse from session restore), the runtime snapshot returned two records for the same project key and `LivenessRegistry`'s last-write-wins apply could let the dead-pid record win. Records are now grouped and deduplicated per project before applying, preferring the record with a live pid.
- **Daemon-restart and effort broadcasts could clobber an in-progress captain draft (#529):** both broadcasts wrote directly into the captain pane via `CmuxDriver.send`, unconditionally overwriting whatever the user was typing. They now route through the same mailbox (`appendCaptainMessage`) the delivery loop already drain-protects.
- **CLI-originated interrupts (ping, runtime send) bypassed the same draft-clobber protection (#529, #531):** routed through the mailbox; `squadrant runtime send-key` is removed (see Breaking).
- **Crew close/respawn race could leave a zombie task record or fire a false `CREW STALLED` for an already-closed crew (#513).**

### Changed

- **`CREW IDLE` wording softened (#522):** `awaiting-input` is reached only via a genuine turn-boundary event (`task.turn.completed`) — never a watchdog-derived path — so it always means the crew deliberately ended its turn, including a long-lived crew pausing between sequential subtasks. The old "review and reply or close" phrasing read like a possible fault; it now reads "turn ended, awaiting your reply."

### BREAKING

- **Deleted the `squadrant runtime send-key` command.** It had zero callers across all plugins and templates. Deferring an unconditional `Enter` keypress through the mailbox guard changes its semantics entirely (what it submits depends on what draft the user typed while the key was queued). If you need to simulate a raw keypress without draft protection, shell out to the underlying binary directly: `/Applications/cmux.app/Contents/Resources/bin/cmux send-key --workspace "workspace:N" Enter`.

## [0.15.0] - 2026-07-08

### Added

- **Captain liveness redesign — hybrid ground-truth (retires the streak sweep):** captain open/close/crash detection is now driven by a persisted `LivenessRegistry` (`<stateRoot>/liveness.json`, survives daemon restart) reconciled from the cmux session store via a new `DaemonSurfaceDriver.liveness()` seam and arbitrated by a per-tick pid floor. It distinguishes a clean close (`stopped`) from a crash (`gone` — store record lingers with a dead pid) from `alive`, with provenance precedence `runtime ≥ agent > scan`. Replaces the K=3 title-sweep streak model that produced both false-positives and false-negatives and lost all state on daemon restart. Dashboards, the health IPC, and the Telegram boot-if-down probe now read one ground-truth source.
- **Per-project effort override:** `resolveEffort` now honors a per-project `effort` in the project override config; `squadrant effort --project <name>` shows the resolved value. The global dial is unchanged, and a project with no override falls back to it.
- **Web dashboard LIVE "mission control" tab (now the default tab):** a compact one-line-per-project view with a state-count header, attention-first ordering (blocked/errored float up, offline sinks), last-seen-age and task-count columns, a search box, sortable column headers, a status filter, and expandable per-crew detail rows. (Per-crew pid/uptime/agent/model are placeholders pending #524.)
- **Web dashboard: status filter + per-captain badge** on the projects view.
- **opencode init setup guidance + default global config provisioning (#511).**
- **Daemon broadcasts a restart notice to captains on build change (#510).**

### Fixed

- **Captain misclassified as alive when stopped, blocking Telegram auto-launch (#517):** the alive check now reads fresh pid-verified health, so a stopped or crashed captain no longer reads `alive` and correctly triggers boot-if-down.
- **`squadrant launch` boot-if-down was a silent no-op outside cmux (#520):** added an explicit `--headless` launch path.
- **CLI and web dashboards showed non-running captains as `idle`:** a captain with no registry entry (`unknown`) now correctly renders `offline`.
- **A locked or partial cmux store read no longer false-closes captains:** `liveness()` now throws on an unreadable snapshot (leaving the registry intact) instead of returning an empty set that would mark every captain stopped.
- **CREW IDLE flood during long tool-executing turns (#492):** verified fixed (the `pendingTool` veto holds) and closed.

### Changed

- **Retired the title-sweep / K=3 streak captain-liveness model** in favor of the registry + pid floor.

## [0.14.3] - 2026-07-02

### Added

- **`squadrant ping`/`squadrant dispatch` reach any registered project (#506):** cross-project ping (fire-and-forget) and dispatch (tracked task, report-back) are no longer gated on shared group membership — any registered project can reach any other. Group membership now only grants extras: `acceptDelegations` gating and boot-if-down (cross-group dispatch fails fast instead of burning the full warmup timeout on a target that was never going to boot). `squadrant group dispatch` is now a deprecated alias for `squadrant dispatch`.

### Fixed

- **Daemon self-heals undelivered first turns instead of only alerting (#466):** the CREW UNDELIVERED watchdog measured "undelivered" from `lastHeartbeat`, which unrelated heartbeats kept resetting — a dropped first turn could go unrecovered indefinitely while the task still reported `working`. The sweep now measures the undelivered window from `createdAt` (monotonic, immune to heartbeat masking) and auto-resends the first turn once past budget, re-checking TUI readiness and confirmation state to stay idempotent. Scoped to `claude` crews for now.
- **opencode SSE bridge boot-grace raised 30s -> 120s (#504):** the bridge's connection-retry window (30s) was shorter than the first-turn delivery budget (90s) it needs to outlast, so under concurrent crew-spawn load a slow-to-bind opencode server could cause the bridge to give up before delivery even completed — permanently blinding turn-end and permission-gate detection for that crew with only a log line, no captain-visible signal.

## [0.14.2] - 2026-07-02

### Fixed

- **fix(crew): opencode first-turn drop from splash-marker drift (#499):** the hardcoded splash marker `Ask anything…` (U+2026 ellipsis) never matched opencode's real render, `Ask anything...` (ASCII dots), so first-turn delivery confirmation could false-positive with no retry safety net. Fixed with drift-tolerant matching, a `sawSplash` fail-closed latch, and a positive readiness gate.
- **fix(web): idle/never-launched projects health-neutral in the dashboard rollup (#498):** projects registered but idle/never-launched (captain not alive) no longer trip the master annunciator to DEGRADED, and template-hash drift is demoted out of the rollup — only a genuinely alive captain's delivery backlog or real faults read DEGRADED now.

## [0.14.1] - 2026-07-01

### Fixed

- **CREW IDLE no longer floods the captain during long tool-executing crew turns (#492):** `task.turn.completed` is treated as liveness-only while a tool call is still in flight, vetoing spurious awaiting-input flaps from racing lifecycle sources.

## [0.14.0] - 2026-07-01

### Added

- **Dashboard health monitoring (#491, closes #322):** four new health signals surfaced on the web dashboard.
  - **B1** — `CaptainDelivery.stats()` exposes an in-flight defer count and a `stuck` flag once it crosses `maxDefers`; Overview gets a "Delivery defers" trend and each project card rolls up to caution/fault (guarded on `!captainStopped`).
  - **B2** — the CREW UNDELIVERED watchdog condition is promoted to a first-class `ComponentHealth` signal (`detail = "undelivered (<state>)"`) instead of only firing as a notification side-channel; Overview gets a headline banner + count.
  - **B3** — `TelegramBridge.health()` tracks `polling`, `lastSuccessfulPollAt`, and the last poll error, closing the "false green while the poll loop is silently dead" gap; surfaced as a Daemon-tab instrument row.
  - **B4** — `LifecycleSource` gets an optional `health()`, implemented on `CmuxStoreSource`, `NativeHookSource`, and `CodexAppServerSource`, aggregated and rendered as per-source instrument rows on the Daemon tab.

### Fixed

- **`mailboxStats` now includes rotated archives (#322):** `sizeBytes`/`oldestEntryAgeMs` previously only counted the current un-rotated log file.

### Docs

- **README rewritten as a user-journey guide (#489):** split into a top-level narrative (You → Captains → Crews) plus a separate QUICKSTART and reference doc.
- **Architecture diagrams refreshed (#490):** added a self-contained lifecycle+delivery flow diagram and updated the monorepo architecture diagram.

## [0.13.5] - 2026-07-01

### Fixed

- **Daemon no longer auto-answers the captain's modal (#484):** delivery no longer auto-submits into the captain's `AskUserQuestion`/permission modal. A positive `N. Label` option-list detector (`hasModalOptionList`) defers delivery before the ghost/probe branches can mistake a modal's highlighted option for a live draft.

## [0.13.4] - 2026-06-30

### Fixed

- **Crew first-turn no longer dropped on slow boot (#466):** crew first-turn delivery now gates on the Claude pane being CC-initialized (the persistent bottom status block), not just the bare input box which renders during claude-mem cold-init where keystrokes are silently dropped. Readiness budget extended 30s->90s because crews cold-init under load (the captain path boots unloaded). First fix in this class to target delivery readiness rather than post-hoc confirmation.
- **Captain draft no longer clobbered (#258):** delivery defers while the captain's input box has an in-progress draft instead of gluing the crew message onto it and submitting. Grapheme-aware liveness probe (handles drafts ending in a space or emoji), 50ms settle re-read, restores any probed character; inconclusive liveness defers. The maxDefers backstop still guarantees eventual delivery.
- **Ghost/hint no longer blocks delivery (#258 follow-up):** a ghost/history hint in the captain input box (dim suggestion text) no longer causes delivery to defer forever — a backspace no-op (ghost, non-editable) now delivers, while a real draft (backspace consumes a character) still defers. Closes the regression from the initial #258 defer-on-ambiguity.
- **Terminal events survive daemon restart (#474):** CREW DONE/BLOCKED/failed/cancelled events bypass the stale-skip and deliver regardless of age, so a daemon restart >5min after enqueue no longer silently drops them. Added per-decision delivery logging to squadrantd.log.

### Removed

- **Inert null-draft escalation (#477):** removed a no-op code path (probe escalation was ignored by the cmux driver for null-drafts) and corrected its misleading test. No behavior change.

## [0.13.3] - 2026-06-29

### Fixed

- First-turn delivery could still silently drop on a **single** (non-concurrent) spawn of a large
  multi-line `--agent claude` crew — the v0.13.2 fix only covered concurrent-spawn load. Three
  interlocking causes: the `CREW UNDELIVERED` watchdog was unreachable for a crew whose first turn
  never landed (it never leaves the `submitted` state), the boot-readiness gate could latch onto the
  claude-mem startup banner (which has HR lines but no input-box prompt glyph) and paste before the
  real input box rendered, and a screen change during boot could be mistaken for a confirmed submit.
  The watchdog now also covers quiet `submitted` crews, the boot gate requires the actual Claude Code
  input box (`❯` prompt), and a screen-change only counts as delivery when the paste was observed.
  ([#466](https://github.com/tu11aa/squadrant/issues/466))

### Changed

- First-turn delivery confirmation is now **hook-driven** instead of inferred from the terminal
  screen. A `UserPromptSubmit` Claude Code hook (registered per crew) fires when the prompt is
  actually submitted and authoritatively stamps the first-turn-confirmed signal, ending the class of
  bugs where a screen-scrape heuristic mis-read an opaque TUI. The confirmation is stamped once and
  is the **sole** confirmation source for claude crews (the screen-scrape remains only as a fallback
  when the hook cannot be installed). ([#470](https://github.com/tu11aa/squadrant/issues/470),
  [#472](https://github.com/tu11aa/squadrant/issues/472))

## [0.13.2] - 2026-06-29

### Fixed

- First-turn delivery could silently drop under concurrent spawn load: spawning several large
  multi-line `--agent claude` crews at once could leave one sitting at an empty prompt (0% context)
  because the boot-readiness gate latched onto the session-start banner before the input box had
  rendered, so the paste landed in a not-ready box and the retry loop exhausted without confirming
  submission — while `crew spawn` still reported success and the watchdog mislabeled the inert crew
  as "deep thinking". The boot gate now waits for a parseable input box before pasting, first-turn
  delivery reports a delivery status and auto-falls-back to the confirmed send path when the paste
  can't be confirmed, non-delivery surfaces a warning instead of a false success, and the watchdog
  emits a distinct "CREW UNDELIVERED" alert (via a new first-turn-confirmed signal) instead of
  "deep thinking" for a crew that never received its task. ([#466](https://github.com/tu11aa/squadrant/issues/466))
- Daemon task-ledger cruft and ghost lifecycle notifications: terminal task records accumulated
  indefinitely, and an abandoned task whose crew surface was gone could still fire CREW IDLE /
  CREW TIMEOUT notifications, confusingly surfacing mid-session. The daemon now prunes terminal
  records per project on sweep, suppresses lifecycle notifications for interactive tasks whose
  surface is provably gone, and `crew tasks --all-terminal` bulk-purges terminal records.
  ([#457](https://github.com/tu11aa/squadrant/issues/457))
- `crew spawn --task-file` was not readable from an isolated-worktree crew's working directory; the
  file is now copied into the worktree root and the crew is given a short pointer first turn.
  ([#458](https://github.com/tu11aa/squadrant/issues/458))
- The release workflow reported success even when `npm publish` failed (the publish step was
  `continue-on-error`), so a bad token could leave npm a version behind while CI stayed green. The
  publish step now fails the job on error and a verification step confirms the published version is
  live on the registry. ([#463](https://github.com/tu11aa/squadrant/pull/463))

## [0.13.1] - 2026-06-29

### Fixed

- Large first-turn paste-strand: spawning a crew with a large task description could strand the
  crew's first turn unsubmitted — the big payload pushed Claude Code into bracketed-paste mode and
  the submit Enter was swallowed before the paste finished rendering, so the task sat in the input
  box and never started. An un-rendered large paste is no longer treated as submitted; delivery
  settles the paste window first, then sends a separate confirmed Enter. ([#455](https://github.com/tu11aa/squadrant/issues/455))
- Transient API retry mis-classified as CREW FAILED: when a crew's underlying CLI hit a transient
  API error and entered its own retry loop, the pane classifier read the in-flight retry as a fatal
  failure and fired a bogus CREW FAILED signal even though the crew recovered on its own. In-flight
  retries are no longer classified as terminal failure. ([#459](https://github.com/tu11aa/squadrant/issues/459))
- Crew spawn collision on stale branch: if a previous crew left its `crew/<name>` branch behind
  (closed without cleanup), spawning a new crew with the same name hard-failed on the
  branch-already-exists collision. Stale crew branches are now reused or uniquified on spawn instead
  of erroring. ([#460](https://github.com/tu11aa/squadrant/issues/460))

## [0.13.0] - 2026-06-28

### Added

- Native lifecycle ingestion (#333 Phase 1): squadrant now installs and owns its own Claude Code lifecycle hooks via a NativeHookSource (primary), registered namespaced and non-clobbering in `~/.claude/settings.json`, alongside a CodexAppServerSource adapter for the codex app-server and a CmuxStoreSource backup that reads `~/.cmuxterm`. A new internal `squadrant hooks claude <event>` CLI bridges Claude lifecycle events to the daemon. These run additively next to the existing cmux events bridge. ([#333](https://github.com/tu11aa/squadrant/issues/333))
- Interactive no-arg `squad launch`: running `squad launch` with no project opens a multi-select and boots the chosen captains in parallel.

### Fixed

- First-turn drop regression (#333): AskUserQuestion was registered as an invalid top-level Claude hook event, which made Claude Code show a blocking "Settings Warning" modal at session start that swallowed a freshly spawned crew's first turn. It is now registered correctly as a PreToolUse hook with `matcher: "AskUserQuestion"`. ([#333](https://github.com/tu11aa/squadrant/issues/333))
- opencode multi-option picker is now detected as CREW BLOCKED so the captain is prompted to choose, instead of the crew stalling silently while the daemon shows it as working.

## [0.12.1] - 2026-06-26

### Fixed

- Crew first-turn could silently strand unsubmitted: a large first-turn payload pushed Claude Code into bracketed-paste mode, so the submit Enter landed as a literal newline inside the paste instead of submitting — the crew sat at 0% with the task stuck in its input box. First-turn delivery now pastes, waits for the paste window to settle, sends a separate confirmed Enter, and re-issues only Enter (never re-pastes) if still unsubmitted. ([#339], [#447])
- Large follow-up `squadrant crew send` messages could strand the same way (the atomic send path hit the identical paste race). The confirmed-submit sequence is now extracted into a shared helper and applied to the follow-up send path too. ([#448], [#449])

### Changed

- The built-in default crew model is now sonnet (was opus); opus remains opt-in via the extreme routing tier or an explicit `--model opus`. This matches the intended tokenomics, makes fresh installs default to sonnet, and resolves the recurring config-drift advisory on upgrade. ([#446])

## [0.12.0] - 2026-06-26

### Added
- Telegram: the captain now sends a typing indicator when it receives an inbound message, so the phone shows activity while the captain works. ([#431](https://github.com/tu11aa/squadrant/pull/431))

### Fixed
- opencode crew first-turn boot-race: spawning an opencode crew could silently drop the first turn at the splash while the daemon recorded the task as working (false-healthy). Replaced the fixed 2.25s retry window with a time-bounded 15s confirm-on-delivery loop. claude/codex paths unchanged. ([#235](https://github.com/tu11aa/squadrant/issues/235), [#442](https://github.com/tu11aa/squadrant/pull/442))

### Changed
- Internal: completed the thin-wrapper refactor arc ([#367](https://github.com/tu11aa/squadrant/issues/367)) — CLI commands now parse-call-format over orchestration repatriated into @squadrant/core behind a DI seam (group, launch, side, telegram, crew). No user-facing behavior change. ([#432](https://github.com/tu11aa/squadrant/pull/432)–[#439](https://github.com/tu11aa/squadrant/pull/439))
- Internal: repatriated core test suite out of cli (S1, [#427](https://github.com/tu11aa/squadrant/pull/427)); relocated generated codex protocol mirror to packages/agents/vendor/ (S5, [#429](https://github.com/tu11aa/squadrant/pull/429)); disambiguated daemon/delivery twin namings (S4, [#428](https://github.com/tu11aa/squadrant/pull/428), [#441](https://github.com/tu11aa/squadrant/pull/441)).

## [0.11.3] - 2026-06-24

### Added
- Guided onboarding. `squadrant init` is now a re-run-safe, TTY-safe 5-step wizard (hub vault, agent + projection setup, plugin guidance, first-project registration, optional Telegram) that prints the exact next command at each step; non-interactive runs print the checklist and exit without blocking. ([#424](https://github.com/tu11aa/squadrant/pull/424))
- `squadrant doctor` now prints an inline remediation hint under each FAILING check (e.g. missing config → run `squadrant init`; daemon unreachable → run `squadrant heal daemon`; missing plugin → the install command). ([#424](https://github.com/tu11aa/squadrant/pull/424))

### Fixed
- Self-heal stale pre-rebrand `cockpit` references in per-project Claude settings. The claude-cockpit → Squadrant rebrand left `cockpit crew _hook` commands in projects' `.claude/settings` files, firing `cockpit: command not found` on every captain/crew turn-end across 11 projects. `writePerCrewSettingsLocal` now rewrites these on every crew spawn, and `migrate-to-squadrant.sh` step 4.6 now sweeps every registered project, so the error stops and cannot recur. ([#422](https://github.com/tu11aa/squadrant/pull/422))

### Changed
- Bumped the opencode compatibility manifest last-verified to `1.17.9` (lifecycle-verified). ([#424](https://github.com/tu11aa/squadrant/pull/424))
- Documentation de-cockpit: renamed the monorepo architecture diagram to `2026-06-18-squadrant-monorepo-architecture.html` (and the `.vi` version), and fixed stale `cockpit` naming / config paths across `architecture.html`, `CLAUDE.md`, `AGENTS.md`, and several specs/plans. ([#423](https://github.com/tu11aa/squadrant/pull/423), [#425](https://github.com/tu11aa/squadrant/pull/425))

## [0.11.2] - 2026-06-24

### Changed
- Bumped the cmux compatibility manifest last-verified version to `0.64.17`. The `0.64.16`→`0.64.17` release is iOS features + macOS-app-internal Swift/SPM refactors + CI; it changes none of the cmux CLI subcommands or socket contract squadrant depends on, so `doctor` no longer warns when running against `0.64.17`.

## [0.11.1] - 2026-06-24

### Added
- **Channel commands now run in any Telegram project topic ([#419](https://github.com/tu11aa/squadrant/pull/419)).** Slash commands like `/status`, `/crews`, and `/notify` previously only worked in the supergroup's General command channel; they now run from any project topic too, via a shared `runChannelCommand` helper that the General channel and project-topic handlers both delegate to.

## [0.11.0] - 2026-06-23

### Added
- **Tap-first Telegram commands (inline buttons).** `/notify`, `/effort`, and `/crews`/`/launch`/`/mute`/`/unmute` now reply with tappable button panels instead of needing typed arguments — pick from buttons, no syntax to remember. Button taps are gated on your user-id (remoteControl) like commands, applied via the existing state writers / curated command runner, and the panel re-renders to mark the new state. Typed forms (`/notify cap on`, `/crews <project>`, `/effort <mode>`) still work for power users.
- **Guided `/spawn` over Telegram.** `/spawn` now replies with a project picker; tap a project and the bot asks (ForceReply) for the task — your reply spawns the crew. No typed arguments needed. (Completes the tap-first command UX.)

### Fixed
- **An incomplete `/notify` in a Telegram project topic now replies with a tap-first button panel instead of being sent to the captain.** A bare `/notify` (or `/notify@<botname>`, or a dimension with no value like `/notify cap`) previously fell through and was appended as a captain message. It is now recognized as a `/notify` attempt: fail-closed behind remote control, then either applied (when typed in full, e.g. `/notify cap on`) or answered with the notification panel (Captain on/off · crew tier · mute/unmute). Ordinary messages and `/mute`/`/unmute` are unchanged.
- **Telegram commands tapped from the `/` menu in groups now work correctly.** Telegram appends `@<botname>` to menu-tapped commands (e.g. `/status@squadrant_bot`). The three command parsers (`parseCommand`, `parseNotifyPref`, `notifyToggle`) now strip this suffix from the first token before matching, so menu-tapped commands are recognized identically to manually typed bare commands.

### Added
- **`squadrant telegram setup` auto-captures your Telegram user-id.** The running daemon now passively records the sender id from every allowlisted inbound message into `telegram-state.json` (`lastUserId`). On a re-run of `setup` in reuse mode, if the daemon has seen a message from you, setup auto-offers "Enable remote control for your user-id `<id>`?" without requiring `--user-id` or a conflicting `getUpdates` detection poll. Precedence: `--user-id` flag > `getUpdates`-detected (first-run only) > `lastUserId` from state.
- **`squadrant telegram setup` is now re-run-safe.** Re-running setup with an existing supergroup configured skips `getUpdates` entirely — avoids the 60 s timeout caused by the daemon's poll consuming the single-consumer long-poll channel. New `--redetect` flag forces fresh group detection; new `--user-id <id>` flag lets you enable remote control on a re-run without touching `getUpdates`. Allowlist precedence: `--user-id` > detected userId (first-run only) > existing `cfg.users` (preserved).
- **Daemon auto-restarts when you change daemon-cached config.** `squadrant telegram setup`, `squadrant config set <telegram.*|defaults.taskTimeoutMs|defaults.cmuxEventsBridge|projects.*>`, and project registration now restart the daemon so the change takes effect immediately (was: silently stale until a manual `squadrant heal daemon`). Use `--no-restart` to opt out. Interactive crews + tasks + Telegram state recover automatically via the disk store + boot reconcile.
- **Telegram `/command` menu registration.** `squadrant telegram setup` now registers the bot's command menu automatically, and `squadrant telegram register-commands` (re)registers it on demand — so `/status`, `/notify`, `/mute`, etc. appear in Telegram's `/` autocomplete. Setup also reuses an existing bot token on re-run (use `--reset-token` to rotate it), reports existing project topics so you can see what's already linked, and never recreates topics that already exist in state.
- **`squadrant:telegram` skill** documenting setup, remote control, command registration, and notification tuning.
- **Telegram mute confirmations.** Turning a project quieter via `squadrant telegram notify <p> off|cap off|crew <lower>` now posts a one-time confirmation into that project's topic (bypassing the mute), so you can tell on Telegram that it went silent rather than guessing.
- **Per-project layered config.** A new override layer at `~/.config/squadrant/projects/<name>.json` resolves as built-in → global `config.json` → per-project, merged per key (`resolveNotify` / `loadProjectOverride` / `saveProjectOverride` in `@squadrant/shared`). Fully additive: an absent project file behaves exactly as the global defaults — no migration. The resolver is generic; Telegram notification is its first tenant (per-project `effort`/`models` keys are reserved, not yet wired).
- **Telegram notification tiers (per-project).** Outbound lifecycle pushes are filtered by a per-project **crew tier** — `none` ⊂ `done_only` (`task.done`/`task.failed`) ⊂ `alert_only` (+ blocked/approval/input/timeout, the default) ⊂ `all`. New CLI `squadrant telegram notify <project> crew <tier>` / `cap <on|off>` and Telegram `/notify crew <tier>` / `/notify cap <on|off>` (fail-closed behind remote control) write the per-project config file. The live `active` mute axis (`/mute` / `/unmute` / `notify <project> on|off`) is unchanged and stays in `telegram-state.json`; the live value overrides the config-default `active`.
- **Distinct Telegram formatting** for `task.failed` (CREW FAILED + error), `task.approval.requested` (APPROVAL NEEDED + question), `task.input.requested` (INPUT NEEDED + question), and `task.timeout` (CREW TIMEOUT) — previously these fell to the generic line.
- **`cap` gate on `squadrant telegram send`** — with a project's resolved `cap=off`, explicit captain messages are suppressed (not sent), independent of idle-mute.

### Known issues
- A config-write restart can orphan in-flight **headless** crews (interactive crews recover fine) — see [#410](https://github.com/tu11aa/squadrant/issues/410).

### Changed
- **Telegram notifications are now per-project and muted by default.** Lifecycle events (crew done/blocked/idle) are delivered to a project's topic only after you engage that project — by sending any message into its topic, by `/unmute` (Telegram, requires remoteControl), or by `squadrant telegram notify <project> on`. This changes prior behavior where every project pushed all lifecycle events. Mute again with `/mute <project>` or `squadrant telegram notify <project> off`. Command replies and the General command channel are unaffected.

## [0.10.0] - 2026-06-23

The Telegram stability slice — closes two usability gaps so the integration is solid enough to release, both gated behind a fail-closed user-id allowlist + an opt-in master switch. Default behavior is unchanged on upgrade (`remoteControl` defaults to `false`).

### Added

- **Project-topic auto-launch ([#403](https://github.com/tu11aa/squadrant/issues/403)).** When a project-topic message arrives and no captain is alive, the daemon boots one (async `execFile`, bounded warmup poll, per-project debounce) then delivers the message — instead of silently queuing. Acts only with remote control enabled.
- **General command channel ([#402](https://github.com/tu11aa/squadrant/issues/402)).** Slash commands in the supergroup's General topic run a curated registry of squadrant operations from the phone: `/help`, `/status`, `/projects`, `/crews`, `/launch`, `/effort`, `/config get|set`, `/spawn`. Each maps to a validated CLI argv run via async `execFile` (no shell passthrough); unknown/freeform input gets a `/help` hint.
- **User-id allowlist + `remoteControl` opt-in ([#321](https://github.com/tu11aa/squadrant/issues/321)).** `TelegramConfig` gains `users?: number[]` and `remoteControl?: boolean`. Control surfaces act **only** when `remoteControl === true` **and** `message.from.id ∈ users[]` — fail-closed; chat membership alone is never enough.
- **`squadrant config get` / `config set`** — read/write a config value by dotted key. `config set` over Telegram is restricted to a default-deny writable-key allowlist (currently `defaults.effort`); secrets can never be written remotely.
- **`telegram setup` enhancement** — the wizard now captures your Telegram user-id and offers to enable remote control, writing `users` + `remoteControl` idempotently.

### Security

- `/config set` over Telegram rejects `telegram.botToken`, `telegram.users`, `telegram.chats`, and `telegram.supergroupId` (default-deny allowlist). Inbound handlers never let an error escape the poll loop, preserving at-least-once offset semantics.

## [0.9.2] - 2026-06-22

A patch release adding the agent self-reporting feedback loop and fixing a stale version in the feedback command.

### Added

- **Agent self-reporting prompt block** — `AGENTS.md` gains a "Reporting squadrant bugs" section that instructs crew agents to route detected squadrant defects up to the captain, who can then file a GitHub issue. Enables a semi-automatic defect feedback loop without requiring CLI tooling.
- **`CONTRIBUTING.md`** — new root-level contributor guide covering the development setup, the agent self-reporting convention, and how to file issues.

### Fixed

- **`squadrant feedback` now reports the real version.** `packages/cli/src/commands/feedback.ts` was hardcoding `"0.1.0"` as the squadrant version in submitted feedback; it now reads the actual version from the package at runtime.

## [0.9.1] - 2026-06-22

A patch release fixing four issues that surfaced during the v0.9.0 claude-cockpit → squadrant live cutover.

### Fixed

- **Migration build no longer aborts on stale workspace links.** `scripts/migrate-to-squadrant.sh` step 6 now runs `pnpm install` **before** `pnpm build`. After the repo folder is renamed, pnpm's workspace symlinks still point at the old `@cockpit/*` package dirs, so building first failed with hundreds of unresolved-import errors mid-cutover; reinstalling regenerates the `@squadrant/*` links first.
- **Memory remap no longer false-alarms "DATA LOSS".** `scripts/remap-claude-mem.sh` now flags data loss only when the observation count **decreases** (`-lt`), not on any change (`-ne`). A live claude-mem observer can legitimately insert new rows mid-remap (the script never deletes), which previously tripped a spurious `FATAL ... DATA LOSS` and aborted.
- **Captain/crew Stop hooks no longer invoke the removed `cockpit` binary.** `scripts/migrate-to-squadrant.sh` gained a step that rewrites stale `cockpit crew _hook` commands to `squadrant crew _hook` in existing Claude Code settings files (repo-level and global). The hook-generation source already emitted the new command, but settings files written before the rebrand kept failing with `cockpit: command not found` on every Stop/PostToolUse hook.
- **Stray smoke-test file no longer ships in the npm tarball.** Deleted `scripts/notify-relay-placement-smoke.mjs`, which leaked into the v0.9.0 package because `package.json` `files` includes the whole `scripts/` directory.

## [0.9.0] - 2026-06-22

### Changed

- **Rebrand: `claude-cockpit` → Squadrant.** The project grew from a Claude-Code-only tool into a multi-agent orchestration layer (Claude, Codex, opencode, Gemini), so the `claude-` brand was retired. Every brand surface is renamed:
  - npm package `claude-cockpit` → **`squadrant`**; CLI command `cockpit` → **`squadrant`** (+ alias **`squad`**).
  - Internal packages `@cockpit/*` → `@squadrant/*`; daemon bundle `dist/cockpitd.js` → `dist/squadrantd.js`.
  - Runtime config dir `~/.config/cockpit` → `~/.config/squadrant`; launchd label `com.cockpit.daemon` → `com.squadrant.daemon`; hub vault `~/cockpit-hub` → `~/squadrant-hub`; skill namespace `cockpit:*` → `squadrant:*`; crew env vars `COCKPIT_*` → `SQUADRANT_*`.
- A one-time migration script (`scripts/migrate-to-squadrant.sh`, idempotent, with `--dry-run` + automatic backup) performs the live cutover: moves the config dir and hub vault and rewrites `config.json` to the new paths/labels.

## [0.8.2] - 2026-06-21

### Fixed

- `cockpit effort` no longer self-notifies the captain that ran the command — the active-notify loop now skips the project whose path matches the current working directory (realpath-canonical, with a stale-path fallback). (#383)
- **Zombie task resurrection** — the daemon sweep's timeout branch no longer falls through to clobber a terminal (cancelled) task back to `working`; terminal states are now sticky, ending the repeated CREW TIMEOUT + name-collision mis-tag. (#380, #378)

### Added

- Explicit **`stopped` project status** — closing a captain workspace now reaps its orphaned interactive crews exactly once (on a confirmed captain-gone K-streak) and the dashboard renders a calm `stopped` state (magenta/⏻) instead of a red CRITICAL fault. A genuine fault (corrupt store, unexpected surface-gone) still rolls up to `gone`. (#388, #324, #323)
- **Debug-gated send instrumentation** (`COCKPIT_DEBUG_SEND`) — captures a pre/post input-box read-back frame around each captain delivery to catch the intermittent #339 Enter-inserts-newline glitch in the wild. Read-only (never re-sends), strict no-op when the flag is unset. (#386, #339)
- **Global effort dial** (`cockpit effort <max|balance|low>`) — one tokenomics lever the captain honors when spawning crews: `max` biases toward the strongest model, `low` toward cheaper agents/models, `balance` keeps default routing. Captain-discretion, not a mechanical routing rewrite. (#381, #317)

### Changed

- **Control-plane store hygiene** — automatic garbage-collection of stale terminal task records on sweep, a `crewTag` helper to disambiguate crew notifications, and a manual purge command with force override. (#382, #378)

### CI

- **Runtime smoke step** — CI now executes the bundled bins (`node dist/index.js --help`, `crew --help`, `cockpitd --help`) after build, catching NodeNext ESM `.js`-extension crashes that tsc + vitest miss. (#384, #344)

## [0.8.1] - 2026-06-19

A **post-reorg cleanup** patch. The public CLI surface is unchanged.

### Removed

- **notify-relay fully deleted** — daemon-direct cmux delivery is now unconditional (the relay proxy hop is gone). Captain-gone detection moved to projectHealth (stoppedProjects/captainMissingStreak). (#332, #373)

### Added

- **Semantic crew heartbeat** — the watchdog now distinguishes three states instead of one overloaded idle pulse: **CREW IDLE** (real turn-end, Stop hook only), **CREW QUIET** (alive but deep-thinking; stays `working`, no false 'awaiting-input'), and **CREW STALLED** (a tool call in flight past TOOL_STALL_BUDGET_MS=10min — a recoverable 'possibly hung' warn that auto-clears on the tool's PostToolUse). Degrades to QUIET-only for opencode/codex. (#354, #375)

### Changed

- **Thin-wrapper refactor** — `launch.ts` (446→210) and `crew.ts` (804→510) now push orchestration logic into @cockpit/core / @cockpit/agents / @cockpit/workspaces (session-freshness, buildAgentCmd, crew-protocol incl. the #278 completion-protocol with an exact-string snapshot guard, crew-lifecycle reap, cmux-readiness, pane helpers), each unit-testable without spawning processes. (#367, #374, #376)

### Docs

- Refreshed docs/testing/crew-lifecycle-checklist.md for the relay deletion + the new CREW QUIET/STALLED model. (#377)

## [0.8.0] - 2026-06-18

An **architecture release**. Cockpit's flat `src/` is now an internal **six-package workspace monorepo** — `shared · core · agents · workspaces · web · cli` — behind a one-way dependency DAG enforced by TypeScript project references, bundled by tsup into the same single `dist/index.js` (CLI) + `dist/cockpitd.js` (daemon). The public CLI surface is unchanged. This release also lands **daemon-direct cmux delivery** (the notify-relay is off the hot path) and a cluster of daemon/lifecycle bug fixes that surfaced during the cutover.

### Changed

- **Monorepo reorganization (internal, no user-facing change).** The flat `src/` tree and three top-level dirs became six private workspace packages, each with a single responsibility, wired by a `cli` composition root: `@cockpit/shared` (config schema, types, leaf lib), `@cockpit/core` (daemon, state-machine, protocol, and the `AgentDriver`/driver-seam interfaces), `@cockpit/agents` (the AI-driver seam — claude/codex/opencode/gemini), `@cockpit/workspaces` (the environment seam — cmux runtime, obsidian workspace, cmux notifier), `@cockpit/web` (the observability dashboard), and `@cockpit/cli` (commands, bin entry, daemon host). TS project references enforce the one-way DAG (`shared ◄ core ◄ {agents, workspaces, web} ◄ cli`) so `core` can never import a concrete driver or the CLI; adding a new surface or agent is a new folder plus one wiring line. tsup inlines all five library packages into the same two bundled outputs, so the launchd daemon entrypoint and `cockpit` bin are unchanged. (#352, #355, #356, #357, #358, #361, #366, #368)

- **Daemon-direct cmux delivery (`daemonDirectCmux`).** The daemon now delivers crew lifecycle events straight through the cmux runtime/notifier instead of via a separate notify-relay tab, removing a process-lineage wall and a class of relay-tab-death blind spots. (#332, #342, #345, #346, #347, #348, #351)

### Fixed

- **Daemon socket hijack (#360).** `cockpitd` did an unlink-then-bind on the shared socket with no liveness guard, so a second invocation (including a stray CLI) could orphan a live daemon — state reads survived but new connections failed. It now connect-probes any existing socket and **refuses to start if a live daemon answers**, and short-circuits `--help`/`--version` without booting. (#362)

- **Crew-tasks control-plane timeouts = event-loop starvation (#2).** A synchronous `execFileSync` in the cmux driver blocked the daemon's hot path, causing `crew tasks`/`signal`/`spawn` to time out while `status` kept working — and drove constant daemon PID churn. Converted to async `execFile`; the churn is gone. (#365)

- **Config read ENOENT in the bundled CLI (#363).** `package.json` path resolution overshot one directory in the tsup bundle (`cockpit config`/`--version` failed); corrected to resolve relative to the bundled `dist/`. (#365)

- **Codex app-server orphans on daemon stop (#3).** The codex interactive driver now stops its app-server cleanly when the daemon stops, instead of leaving reaped-to-daemon orphans. (#365)

- **Hardcoded crew-worktree base branch (#359).** Crew/side worktrees now derive their base from `git symbolic-ref refs/remotes/origin/HEAD` instead of a hardcoded `develop`, so main-based repos work. (#362)

- **Daemon-direct cutover hardening.** Re-entrancy guard on the delivery+probe loops (#347), three delivery-storm bugs — cursor corrupt-guard, `writeCursor` race, stale-skip (#346) — production construction of `DaemonCmux` when the flag is on (#345), missing ESM `.js` import extensions causing `ERR_MODULE_NOT_FOUND` at runtime (#343), and a `launch` double-run / startup-send confirmation fix under cmux 0.64.16 (#340).

### Added

- **`/where-i-am` (`/wim`) orientation skill.** A quick project-status report for re-orienting at the start of a session. (#364)

### Docs

- Post-reorg documentation refresh: README, `CLAUDE.md`, and `AGENTS.md` now describe the six-package layout; a new current architecture diagram (`docs/diagrams/2026-06-18-cockpit-monorepo-architecture.html`) replaces the pre-reorg overview; and a `docs/README.md` master index was added. Shipped/superseded specs, plans, diagrams, and research were archived (bundled to the hub vault) so the tree carries only active docs — nothing deleted. (#349, #369, #370)

## [0.7.0] - 2026-06-16

A compatibility release aligning cockpit with **cmux 0.64.16**, headlined by a fix for `cockpit launch --fresh` (broken by cmux's new pinned-workspace protection) and the elimination of cmux's deprecation noise. Introduces an **external-tool compatibility manifest** so dependency drift is caught early, plus first steps toward driver-agnostic crew-lifecycle detection via cmux's native event stream.

### Added

- **External-tool compatibility manifest + `doctor` drift check.** New `src/lib/compat-manifest.ts` pins the supported version of every external component cockpit depends on — `cmux` (min 0.64.0, last-verified 0.64.16), `claude` (min 2.1.32), `node` (min 18, last-verified 24.6.0), and presence-checked `codex` 0.139.0 / `gemini` 0.38.2 / `opencode` 1.17.4. `cockpit doctor` now warns (non-blocking) when an installed tool is below its floor or newer than the last-verified version, surfacing a future breaking update early instead of letting it fail silently. (#325)

- **cmux native event stream for crew-idle detection (B1).** The daemon consumes cmux's `agent.hook.Stop` events as an additional crew-idle signal, keeping the screen-scrape as fallback. (#328)

- **Agent-hook working-state to suppress false stalls (B4/A3).** `agent.hook.PreToolUse`/`UserPromptSubmit` derive a "working" state so a crew mid-tool-call is no longer misreported as stalled (the #292 class). Additive and gated; the delicate draft scraper is untouched. (#331)

### Fixed

- **`cockpit launch --fresh` works again on pinned workspaces.** cmux 0.64.16 refuses to close a pinned workspace; the driver's `stop()` now unpins before closing, so `--fresh` replaces the captain workspace instead of leaving a stale duplicate. (#325)

- **cmux deprecation noise eliminated.** Migrated the driver to cmux's canonical noun-verb commands (`workspace list/create/rename/close`) and set `CMUX_QUIET=1` in the cmux subprocess env, removing the per-call "legacy alias" notices. Read commands also lock `--id-format refs` to stay robust against a future default change. (#325, #327)

- **Focus-neutral crew spawn (A1/B3).** cmux's new freeform-canvas layout broke the index-based focus-restore dance; the driver now passes `--focus false` (cmux's new default) and drops the dance entirely, preventing keystroke leakage into a crew's launch line. (#327)

- **`--json` parsing for `workspace list` / `tree`.** Replaces brittle regex parsing of cmux text output with structured JSON. (#327)

- **Relay-health log noise pruned.** The daemon no longer floods `not_found: Workspace not found` every sweep on stale closed-crew refs — stale records are pruned and logged once. (#329)

### Changed

- **Agent Hibernation evaluated, gated off.** cmux's agent-hibernation is global-only and would hibernate the captain/relay, so it ships behind `defaults.cmuxAgentHibernation` (default `false`) with documented rationale rather than enabled. (#329)

### Docs

- cmux 0.62→0.64 compatibility audit, the agent-lifecycle + daemon-architecture research dossier, and a workspace-groups (audit C1) deferral note — backing follow-up issues #326 (compat backlog), #332 (deprecate relay → daemon-direct cmux), #333 (driver-agnostic `LifecycleSource`), and #114 (native codex TUI via hooks). (#327, #330, #334)

## [0.6.2] - 2026-06-16

A patch release bundling the **web observability dashboard** and a **startup-delivery fix** — the work that accumulated on `develop` after 0.6.1, ahead of the cmux-compat changes that land in 0.7.0.

### Added

- **Web observability dashboard.** New `cockpit dashboard --web [--port] [--interval]` serves a zero-dependency localhost HTTP+SSE dashboard. It assembles a degrade-never-blank `FullSnapshot` (Tier 0–4: daemon state, crews, mailbox stats, and external probes for cmux / agent CLIs / vaults / config behind injectable runners) and renders pure HTML/SSE with a severity rollup, a stale banner, and remediation text. Ships a light, WCAG-AA theme with an explanatory title on every widget, tabs, and zero-dep SVG donut/sparkline charts. Read-only beta. Closes #314, #319. (#314, #319)

### Fixed

- **Dashboard snapshot/probe accuracy.** Corrected the hub-spoke vault health check, project-scoped probes, lag reporting, and severity classification; adds a `stale` `ProbeState` for template-drift caution. Data audited 68/68 fields accurate. Closes #320. (#320)

- **Startup prompt delivered exactly once.** The captain launch path now recognizes non-streaming working states (a shell-waiting spinner carries no token down-counter), so a working captain is no longer misread as idle and re-sent the startup prompt — eliminating the 3× duplicate startup runs. (#312, #292 follow-up)

## [0.6.1] - 2026-06-15

A reliability patch addressing relay ghost-materialization, headless launcher I/O pressure, cross-project boot-if-down, and crew spawn focus leakage — plus a build fix and a CI gate.

### Fixed

- **Cross-project boot-if-down now works reliably.** The target captain is brought to operational before warmup is judged; warmup timeout extended from 30 s → 120 s and exposed as `--warmup-timeout` flag. Closes #288. (#291)

- **Headless launcher I/O pressure reduced.** Task-progress writes are coalesced via a 250 ms / 50-chunk debounce with a final flush, stopping O(chunks) file writes. stdout/stderr capture is capped at a 4 MB tail to bound memory. Closes #88. (#293)

- **Relay no longer materializes Claude Code ghost-suggestions into drafts.** A buffer-liveness probe replaces the destructive re-paste mechanism: the probe distinguishes a ghost auto-suggestion from a real draft without clearing the input, so a ghost can never be committed as a crew message. The ~5-min defer stall from the previous heuristic is also eliminated via an early stability-probe path. Closes #294 and #302. (#297, #303)

- **`crew spawn` (tab) no longer steals cmux focus.** Captain focus is restored after the new-pane call, preventing keystroke leakage into the crew launch command. Closes #295. (#299)

- **TypeScript build error in headless-launcher tests fixed.** The `writeResult` mock was typed incorrectly, breaking `npm run build`. Closes #300. (#301)

### Changed

- **`crew spawn` defaults to an isolated git worktree+branch.** Parallel crews no longer collide on a shared working tree; opt out with `--shared` for small single-file tasks. Closes #296. (#298)

- **CI `build-and-test` is a required merge gate on `develop`.** Broken builds and test failures are now caught at PR time rather than after merge.

## [0.6.0] - 2026-06-14

A coordination-layer release headlined by **leveled crew routing** and the **side-sessions framework**, plus two crew-lifecycle reliability fixes — crews now signal `DONE` on their own, and `--worktree` crews are genuinely isolated. Also ships **experimental** cross-project intra-group delegation.

### Added

- **Leveled crew routing.** Captains now pick a crew's agent + model by task tier via a configurable `defaults.crewRouting.rules[]` ruleset (JSON, keyword → tier → `{agent, model}`, first-match-wins by array order). `resolveCrewRoute` is consulted at spawn; an explicit `--agent`/`--model` always overrides. New `cockpit:add-pick-crew-rule` skill edits the ruleset. Default tiers: extreme→claude/opus, hard→claude/sonnet, mobile→codex, daily→opencode. Closes #275. (#276)

- **Side-sessions framework.** New `cockpit side spawn|send|list|close --role research|debug` opens a dedicated fresh-context tab on the **captain model (opus)**, deliberately **off the crew/daemon lifecycle** — no task record, no `CREW IDLE/DONE` noise to the primary captain. `research` discusses ideas and produces artifacts (issue/spec/plan) with no edits; `debug` does systematic-debugging in an isolated scratch worktree (instrument + failing test, never ships) and hands a diagnosis + optional draft patch back. Report-back is offer-and-confirm: a structured handoff via `cockpit runtime send` to the captain pane plus a durable `{spokeVault}/side-handoffs/<topic>.md` record. New `cockpit:side-session` skill. Closes #283. (#284, #285)

- **Cross-project intra-group delegation (experimental).** `cockpit group dispatch <to-project> "<task>"` records a tracked task on a same-group sibling and wakes its captain via the existing mailbox/relay; the dispatcher yields and is notified when the task settles (done/blocked/failed). Validates same-group + `acceptDelegations`, attempts boot-if-down with a bounded warmup poll, and rejects loudly (task not recorded) on warmup failure. **Experimental:** boot-if-down of a *down* sibling does not yet reliably produce an operational target captain (#288) — works best when the target captain is already up. Closes #246. (#274)

- **PR-time CI.** `ci.yml` now runs the build + full test suite on every pull request to `develop` and `main`, closing the gap where broken tests could reach `develop` silently (tests previously ran only on push to `main`). (#273)

### Fixed

- **Crew `DONE` is now signalled reliably and unprompted.** claude and opencode crews used to finish their work, report via text, and end the turn without ever running `cockpit crew signal done` → the watchdog parked the task at `awaiting-input` (`CREW IDLE`), so the captain never saw `CREW DONE`. The first turn sent to claude/opencode crews now carries a concrete **completion-protocol** suffix with `--task-id`/`--project` baked in (codex parity — robust to the keystroke-env race AND to model discretion). captain-ops also gained a **"Handling CREW IDLE"** reconciliation step (classify done-vs-waiting-vs-working on a single spot-check). Closes #278. (#281)

- **`--worktree` crews are now isolated.** A `--worktree` crew used to run git in the captain's MAIN checkout (the pane was created in the captain workspace cwd and the session never `cd`'d into the worktree), dragging the captain's HEAD onto the crew branch. The claude/opencode launch now `cd`s into the spawn cwd first (no-op for non-worktree spawns). Closes #279. (#282)

- **crewRouting config-migration backfill.** Existing `~/.config/cockpit/config.json` files written before routing existed never received `defaults.crewRouting`, so leveled routing was a silent no-op. `loadConfig` now backfills the default ruleset when absent, persists it once, and prints a one-time upgrade notice. Closes #286. (#289)

- **Relay draft-preservation third state.** `parseDraftFromScreen` now defers delivery on an overlay/unknown screen instead of misclassifying it, so a crew reply can't clobber an in-progress captain draft in that state. (#268) (#272)

- **Daemon teardown flake + crew anti-polling guidance.** The daemon test teardown now awaits async server close (eliminates an `ENOTEMPTY` flake, #146); captain-ops gained an anti-polling guard so captains don't spin unbounded `until` loops reading crew screens (#241). (#277)

## [0.5.4] - 2026-06-11

A stability release headlined by the **RAM-flood fix** — orphaned headless `claude -p` sessions no longer accumulate until the machine runs out of memory. Also adds per-spawn `--model` override, captain-draft preservation in the inbox, a captain-managed relay with live `cockpit relay logs`, `PROTOCOL_VERSION` framing, `cockpit heal`, and project-management skills.

### Added

- **`--model <alias>` flag for per-spawn crew model override.** `cockpit crew spawn --model <alias>` overrides `defaults.roles.crew.model` for a single spawn, taking precedence over runtime config — fixing model-drift when the stored config is stale. Closes #250. (#265)

- **`cockpit-register-project` and `cockpit-new-project` skills.** Two agent-usable skills so captains can register an existing repo (resolve path, derive name, pick group, `cockpit projects add`, verify) or stand up a brand-new GitHub repo (`gh repo create` → clone → register) without hand-editing `config.json`. Both document the `--group-role` auto-primary gotcha. Closes #262. (#263)

- **Captain-managed relay supervisor.** The captain now owns its notify-relay as a single `run_in_background` process running an in-process restart loop (3s backoff), replacing the separate `✉ notify-relay` cmux tab spawned by `cockpit launch` that could die unnoticed. Closes #240. (#242)

- **`cockpit relay logs <project> [--follow]`.** On-demand live visibility into the captain-owned relay over a per-project unix socket — no persistent logfile (lines are broadcast to connected readers only and dropped when nobody is watching), and the relay core is untouched (wired via the existing `opts.log` injection point). Closes #244. (#247)

- **Relay logs a `deliver` line on successful delivery.** The relay's happy path now logs each crew signal flowing through, so a healthy relay no longer looks idle in `cockpit relay logs` — previously it only logged on failure. (#244) (#248)

- **Relay-as-cmux-proxy for crew-surface liveness.** Surface-liveness probes now run inside the captain's cmux lineage (where the relay lives) and post results back to the daemon, instead of the launchd daemon calling `cmux` directly — which always returned empty `"gone"` verdicts and ghost-reaped live crews. The pre-result default stays `"unknown"`, which never reaps. (#239 Phase B) (#257)

- **Socket-boundary schema validation.** `daemon.handle()` validates `event.type` against the full `ControlEvent` union before touching state and fast-errors on malformed frames; the event reducer gained an exhaustive `default` so an unknown/future event type can never return `undefined`. Closes #87. (#256)

- **Wire `PROTOCOL_VERSION` and keepalive framing.** `src/control/protocol.ts` now exports `PROTOCOL_VERSION = 1`. The client (`sendRequest`) stamps `_v` on every outgoing request; the server stamps `_v` on every reply. On a version mismatch the client rejects with a clear error (`cockpitd protocol vN, this client expects vM — upgrade cockpitd or this CLI`) instead of silently misparsing. An absent `_v` (pre-v1 daemon) is treated as compatible — no breakage on rolling restart. The bump policy is documented inline: bump for any wire-shape change. `startServer` also emits a `{"type":"_keepalive"}` frame every 10 s on held-open attach connections (crew-attach stream and future subscribe channels), using an injectable clock so tests drive the timer without real delays. `createDecoder` and `decodeFrames` silently discard keepalive frames at the shared decode layer, so no consumer ever sees them. Closes #92 and #94.

- **`cockpit heal <component>` — targeted remediation surface.** Three subcommands close the detect → notify → remediate loop for remote/unattended operation. `heal status [--project P] [--json]` (dry-run: prints unhealthy components and the exact fix command; `--json` is machine-readable for skill/Telegram bridges; exit 0=healthy, 1=error, 2=unhealthy). `heal relay <project>` (re-establishes the notify-relay via the existing `spawnInjector` primitive; idempotent — no-op on alive/stale relay so it never competes with the captain's `#240`-owned supervisor). `heal daemon` (restarts cockpitd via the idempotent launchd kickstart path). `cockpit heal crew <id>` is explicitly deferred (overlaps #100). Closes #234. (#234)

- **Hard crew task-timeout.** The daemon sweep now detects non-terminal tasks that exceed a per-task wall-clock ceiling (default 8h, configurable via `defaults.taskTimeoutMs`). When the ceiling is crossed the daemon fires a detect-only `CREW TIMEOUT` escalation to the captain via the existing mailbox → notify-relay pipe — the same path `CREW STALLED` / `CREW DONE` ride. No state change or kill (detection-first, per #77). Distinct from the heartbeat/stall budget, which only measures heartbeat freshness; a continuously-heartbeating crew stuck on one task for hours is now caught. Closes #225. (#225)

### Fixed

- **RAM-flood root-causes — the freeze that filled swap and forced restarts.** Orphaned `claude -p` headless sessions were accumulating until the machine ran out of memory (seen at 13.5 GB swap on 24 GB, load avg 82). Three root causes fixed: **(#259)** the launchd-throttled (`KeepAlive`+`ThrottleInterval=10`) `cockpitd` crash-loop that re-dispatched headless tasks on every boot — a stray `src/control/cockpitd.js` launch path is guarded, socket-write failures no longer escape as fatals, and an `inFlightHeadlessIds` guard stops `reconcile()` from double-dispatching; **(#260)** the test suite shelling out to the real `claude` CLI when `startCockpitd` ran without a mocked spawn — a `launchHeadless` injection seam isolates tests; **(#261)** headless children orphaning to PPID 1 and surviving daemon death — `activeHeadlessKills` reaps them on `stop()`. Verified end-to-end: a live daemon on the fix ran with a single boot, 0 crash signatures, and 0 leaked sessions. (#264)

- **Captain's in-progress draft is preserved on relay delivery.** Typing in the captain inbox while a crew reply arrived used to concatenate your draft into the delivered message and submit both. The relay now defers delivery while you have a real in-progress draft and delivers only when the input is empty (deliver-when-empty); a configurable walk-away fallback (`relay.maxDeferDeliveries`, default `300` ≈ 5 min at the ~1s poll) force-delivers a long-held draft via best-effort backspace clear-and-restore. `parseDraftFromScreen` is scoped to the live input box so transcript text never triggers a spurious defer or gets re-pasted. (#258 — #266, #267, #269)

- **`cockpit shutdown` now terminalizes crew task records before closing workspaces.** Previously, closing a captain workspace left all its crew task records non-terminal in the daemon store (ghost records). On daemon restart the `#225` timeout sweep fired against every ghost simultaneously, flooding the captain with `CREW TIMEOUT` notifications. `cockpit shutdown [project]` now sends `task.cancelled` (reason: `captain shutdown`) for every non-terminal crew task before closing the workspace — the same terminalization `cockpit crew close` already performed. Daemon errors during terminalization are swallowed so a down daemon never blocks the workspace close. Closes ghost-source root cause of the `#225` timeout flood. (#225)

- **Crew task-timeout now terminalizes the record (persistent dedup, flood-proof across restarts).** The prior `#225` implementation used an in-memory `firedTimeout` Set that reset on daemon restart, re-firing every `CREW TIMEOUT` notification for all still-non-terminal tasks on every restart. The Set is removed; when a task exceeds the wall-clock ceiling the sweep now transitions it to `cancelled` (`lastEvent: "sweep.task-timeout"`) via `store.put` **before** firing the notification. The terminal state is the persistent dedup: `TERMINAL_STATES.has(r.state)` at the top of the sweep loop gates every future pass, including passes from a freshly-restarted daemon instance. The timeout message continues to report the task's **original** state (e.g. `state: awaiting-input`), not `cancelled`. Reverses the detect-only decision from `#77`; detect-only + volatile dedup was the flood bug. (#225)

- **Running captains no longer show 'gone'.** Captain liveness now derives from the relay heartbeat the daemon can see over the socket, instead of a cmux read the launchd daemon is always denied. Relay beating → captain alive; heartbeat gone → captain gone; no relay registered → unknown (no false alarm). (#239 Phase A)

## [0.5.3] - 2026-06-06

A reliability and config-hygiene release. Adds a service-health layer and config-drift detection, and hardens the daemon against false crew-cancellation and hung cmux subprocesses.

### Added

- **Service-health layer.** Relay register / health-check / heal plus component liveness; `cockpit doctor` and `cockpit status --detailed` now surface component health, and the daemon best-effort heals a downed relay while always surfacing it as actionable. (#226, closes #207, #77, #208)
- **Config drift detection.** `config.json` carries a `_cockpitVersion` stamp and is checked against the current default schema after an update. `cockpit config check --fix` applies the safe tier (missing/deprecated keys); the `config-doctor` skill reconciles judgment calls (changed defaults, invalid values). Closes the config.json half of cockpit's auto-update story. (#230)

### Fixed

- **No more false-cancellation of live crews.** `SessionEnd` terminalization is gated behind a surface-liveness probe, so a nested/subprocess `SessionEnd` (GSD, subagents, claude-mem) no longer cancels a live crew. Fixes a regression introduced in 0.5.2. (#229, closes #227)
- **A hung cmux can no longer wedge captain/relay.** cmux subprocess calls now time out (15s) so a hung cmux fails fast instead of wedging the captain or relay. (#228, closes #209)
- **reapCrewChildren works on busy machines.** Raised the `ps auxE` maxBuffer so child-process reaping does not silently fail under load. (#222 — shipped in 0.5.2; its changelog entry was omitted at the time.)

## [0.5.2] - 2026-06-05

A daemon-reliability and crew-safety patch release. The headline fix
terminalizes dead interactive crews so they stop re-emitting false
`CREW STALLED` alerts, plus per-crew worktree isolation and shell-injection-safe
crew dispatch.

### Added

- **Per-crew git worktree isolation.** Crews can now run in their own git
  worktree via `--worktree`, so concurrent crews no longer collide on a shared
  working tree / HEAD. (#216, #218)
- **opencode CP3 permission gate.** Interactive opencode crews can surface
  `permission.asked` to the captain (opt-in), closing the last notify-and-answer
  gap for opencode. (#215)
- **Injection-safe crew dispatch.** `cockpit crew spawn`/`send` accept
  `--task-file` / `--message-file` to pass briefs and messages by file,
  bypassing shell metacharacter substitution and inline-brief truncation.
  (#177, #205)

### Fixed

- **Dead interactive crews are now terminalized.** A three-part fix stops
  orphaned interactive crews (no live pane, no heartbeat) from oscillating
  `working ↔ stalled` and firing false `CREW STALLED` alerts forever:
  `SessionEnd` now terminalizes a claude crew instead of resuming it to
  `working`; `crew close` terminalizes the daemon task even when the pane is
  already gone; and a surface-liveness backstop in the daemon's sweep/reconcile
  reaps crews whose surface is provably gone. Liveness-based, so the 24h
  interactive heartbeat budget (#131/#133) is preserved. (#139, #219)
- **notify-relay no longer silently drops events.** The daemon↔relay formatter
  is unified so the daemon is the single source of truth; `CREW IDLE` and
  `task.approval.requested` events reach the captain instead of being discarded
  on formatter drift. (#210, #214, #217)
- **codex first-turn race.** The initial codex turn is no longer dropped
  ("no thread for task") — first-turn `say()` is gated on the in-flight
  dispatch. (#212, #213)
- **Bounded crew read/tasks output.** `cockpit crew read`/`tasks` output is
  bounded to prevent truncated results and `/compact` churn. (#206)

### Docs

- Corrected the crew-lifecycle checklist methodology (two signal mechanisms,
  CP4 gap #210, 2026-06-03 findings). (#211)

## [0.5.0] - 2026-06-01

This release closes the cross-agent **crew-lifecycle parity** goal: all three
agents (claude, codex, opencode) now have a controlled lifecycle plus
notify-and-answer on questions/permissions, each driven by a *reliable* signal
source rather than screen-scraping.

### Added

- **opencode SSE turn-end bridge.** Interactive opencode crews now launch as
  `opencode --port <N>`; the daemon opens a long-lived subscription to the
  crew's `/event` stream and maps the documented `session.idle` event to a
  turn-end, so it learns a crew is idle without the crew shelling out to
  cockpit. The daemon no longer sits at `working` forever. (#188)
- **codex crew sandbox parity.** Codex crews now run with
  `sandbox: "danger-full-access"`, matching the already-unsandboxed
  claude/opencode crews, so `cockpit crew signal done|blocked|failed` can reach
  the daemon socket. The full codex signal lifecycle (question / done / reopen)
  now works end-to-end. `approvalPolicy` remains an independent axis, so the
  permission gate still fires under `--approval`. (#190)
- **Semi-automatic claude crews.** `acceptEdits` permission mode plus a
  permission allowlist let crews run on cheaper models while still gating risky
  operations. (#178)
- **Event-driven permission detection.** The claude `Notification` hook surfaces
  a real permission prompt as CREW BLOCKED within ~0–3s; the in-cmux notify-relay
  also detects crews parked at a prompt. (#180, #181)
- **Trailing-question detection.** A crew that ends a turn on a question is
  surfaced to the captain as CREW BLOCKED. (#174, #176)
- **Crew lifecycle test checklist.** A reusable 6-checkpoint regression harness
  to run on any crew/daemon/relay/template change.
  (`docs/testing/crew-lifecycle-checklist.md`)

### Fixed

- **codex approval round-trip.** `answer()` maps approve/deny to the codex
  app-server schema (old `approved`/`denied`, v2 `accept`/`decline`), so captain
  approvals are accepted instead of silently rejected.
- **Turn-end no longer clobbers a blocked crew.** `task.turn.completed` from
  `blocked` is now a no-op, so an app-server/SSE trailing turn-end can't drop the
  question a `signal blocked` just raised.
- **Silent mid-turn re-block.** `crew send` to a blocked/awaiting crew re-arms
  the daemon so a subsequent permission prompt re-fires CREW BLOCKED. (#183)
- **`crew close` terminalizes the task** via a silent `cancelled` state, ending
  phantom CREW BLOCKED/IDLE pushes after a captain-initiated close. (#184)
- **Exactly-once first-turn delivery** plus an opencode boot-race readiness
  gate. (#175)

### Changed

- **CREW IDLE notifications reverted.** The idle-ping feature (#182/#185/#185b)
  was removed: it depended on the claude `Stop` hook, which fires unreliably in
  the claude-mem/cmux environment (a probe sat at `working` for 216s+ with the
  hook never firing). Reliable idle/turn-end detection now comes per-agent from
  real protocol events — opencode SSE `session.idle` and codex app-server
  `TurnCompleted` — instead of a flaky hook.

## [0.4.0] - 2026-05-29

### Added

- **Control-plane daemon (cockpitd).** A new background daemon provides an
  AF_UNIX socket server with newline-JSON framing, a task state machine, atomic
  per-task JSON state store, heartbeat watchdog with stall detection and
  automatic recovery, startup crash-reconciliation, and self-healing daemon
  management on every `cockpit` invocation. A launchd plist target is included
  for macOS service integration. (PR #85 and the full control-plane series)
- **Codex interactive crews.** An `AppServerClient` speaking the codex app-server
  v2 protocol (mandatory handshake, thread start/resume/read, id-correlated
  requests, notification fanout), a `CodexInteractiveDriver` owning the
  app-server child process, an approval/gate primitive, a `cockpit crew attach`
  cmux-tab renderer, and `cockpit crew chat --provider codex` / `--approval` /
  `reply --gate` verbs. (#86 interactive slice, #96–#104)
- **Claude interactive crews routed through the daemon.** Claude crew sessions
  now flow through cockpitd rather than bypassing it, unifying the session
  lifecycle under the daemon's state machine. (#108, #64 slice)
- **opencode interactive crews wired through the daemon.** opencode crews gain
  a dedicated crew template, per-crew permission configuration, and
  `autoApprove`/model passthrough, all served through the daemon. (#127, #128,
  #129)
- **Daemon push-notifications to the captain.** Terminal task events are
  delivered to the captain via an in-cmux relay, keeping the captain informed
  without polling. (#109, #110, #111, #112)
- **Mailbox + injector foundational refactor.** A new mailbox abstraction and
  injector layer underpin the daemon's communication channels. (#113, #116)
- **Dashboard status grid now reads live daemon task state.** The dashboard no
  longer depends on `status.md` — it queries the daemon directly for current
  task state. (#154)
- **Self-contained architecture HTML report**, with a Vietnamese translation.
  (#147, #149)
- **Process-cleanup rule** added to crew templates and the `captain-ops` skill
  to ensure child processes are cleaned up on session exit. (#164)
- **Release automation.** A GitHub Actions workflow tags `vX.Y.Z` from
  `package.json`, publishes a GitHub Release with notes from the `CHANGELOG`
  section, and (when an `NPM_TOKEN` secret is set) publishes to npm — on every
  push to `main`. (#170)

### Changed

- **Crew sessions use an identity-first generic template** with a no-nested-subagents
  rule, replacing agent-specific templates. (#105, #106)
- **Source-managed directories self-heal on every cockpit invocation.** Missing
  directories under source control are re-created automatically. (#74)
- **Plugin manifest registers the cockpit skill namespace.** Dead
  `plugin/package.json` removed. (#72, #73)

### Fixed

- **Multi-line crew prompts no longer fragment.** Newlines are collapsed before
  the cmux send, preventing truncated prompts. (#136, #166)
- **First-turn crew dispatch no longer drops on slow CLI boot.** Fixed delays
  have been replaced with pane-readiness polling for reliable first-turn
  delivery. (#165, #167)
- **False `CREW STALLED` alerts eliminated.** The `Stop` map now correctly
  resolves to `awaiting-input`, and the heartbeat refreshes mid-turn via a
  `PostToolUse` hook. (#124, #131, #133)
- **cmux shell-injection closed** in `sendToPane`/`sendToSurface` and the notify
  path. (#119, #122)
- **notify-relay now runs as a hidden background tab** rather than a split pane,
  preventing accidental interference. (#117, #123, #161, #162)
- **Daemon-bounce loop fixed** by separating `PATH` drift detection from
  program-arg changes. (#126)
- **cmux stderr no longer leaks into the captain terminal.** (#121, #125)
- **Fresh-install gaps closed:** cmux binary path resolution cascade (issues #1,
  #144), launchd plist `PATH` baking (issues #5, #143), and a reconciled
  Node >=18 floor across README, `cockpit doctor`, and `package.json` (#142).
- **Cockpit hooks delivered via `.claude/settings.local.json`** instead of
  `--settings`, aligning with Claude Code's recommended hook mechanism. (#134,
  #137)
- **codex `approvalPolicy` defaults to `'never'`** for unattended crews. (#132)
- **`task.reopened` semantic fixed.** Re-tasking a done crew now fires
  `CREW DONE` again as expected. (#148, #150)
- **vitest scoped to `src/**/*.test.ts`** to avoid picking up non-source test
  files. (#157, #158)
- **Captain tab renamed and pinned** so crew reports route to the correct
  surface. (#83, #84)
- **Projection reads the canonical project source** outside the `cwd` sandbox.
  (#63)
- **Control-plane red-team hardening:** path-traversal sanitization, fail-loud
  interactive dispatch, and `PATH` baked into the launchd plist.
- **Captain is notified when a crew goes idle.** An idle interactive crew now
  transitions to `awaiting-input` and fires a single accurate `CREW IDLE` notice
  instead of a misleading `CREW STALLED`; the explicit `signal done` path still
  fires `CREW DONE`. (#172)
- **codex crews can report terminal state.** `cockpit crew signal` accepts
  `--task-id`/`--project` flags, and codex threads receive their concrete task
  id + project via `developerInstructions`, so codex crews can signal
  done/blocked/failed like claude/opencode. (#173)

### Removed

- **Reactor engine.** The always-on GitHub poller / auto-delegation engine has
  been retired — reaction rules (`reactions.json`), the polling and matching
  scripts, the auto-status poller and status classifier, the `reactor` role and
  its skill, and the `cockpit reactor` command are all gone. Event-driven
  auto-delegation is no longer part of cockpit; agents are launched explicitly.
- **Aider runtime driver and support.** The `aider` driver, its tests, and all
  spawn/launch/doctor/template wiring have been removed. Aider was never wired
  into `src/config.ts` and saw no active use; cockpit's supported agents are now
  Claude Code, Codex, Gemini CLI, and opencode. The `--agent aider` option no
  longer exists.

## [0.3.3] - 2026-05-15

### Added

- **opencode CLI agent support.** New driver (`createOpencodeDriver`)
  probes `opencode --version` and declares
  `auto_approve / json_output / streaming / model_routing`
  capabilities. `cockpit crew spawn ... --agent opencode` builds
  `opencode run "<prompt>"` (plus `--format json` and `-m <model>`
  when applicable). The matching projection emitter writes to
  `~/.config/opencode/AGENTS.md` at user scope and `<root>/AGENTS.md`
  at project scope, sharing the same marker-merge flow as codex.
  opencode crews run as interactive sub-sessions like claude crews —
  `cockpit crew send` delivers follow-up turns to the live TUI.
  Print-mode is still used for one-shot roles (reactor, exploration).

## [0.3.2] - 2026-05-06

### Fixed

- **Crew now honors configured model routing.** `cockpit crew spawn` was not
  passing `--model` to the agent CLI, so Claude crews silently fell back to
  the user's global default (typically opus) instead of the configured
  `defaults.roles.crew.model` (sonnet by default). Read the model from
  config and pass it through `buildCommand`. Token spend for crew sessions
  drops accordingly.
- Model passthrough is **agent-aware**: only applied when the spawn agent
  matches the role's configured agent (`defaults.roles.crew.agent`). Cross-
  agent crews (e.g. `--agent codex` while config routes crew to claude) skip
  the model arg, since model names are agent-specific (`sonnet` is a Claude
  alias and would be invalid for codex / aider / gemini).

## [0.3.1] - 2026-05-06

Crew sessions become **interactive sub-sessions** instead of one-shot print
runs — the captain's equivalent of a Claude Agent Team subagent. Each crew is
named, addressable, stays idle between turns, and is driven by new
`cockpit crew send/read/close/list` verbs. Closes #56.

### Added

- **Interactive Claude crews** — `cockpit crew spawn` boots Claude without
  `-p`, then sends the task as the first turn after the CLI is ready. The
  session stays alive between turns waiting for the captain's next message.
- **Named crews** — `--name <n>` (or auto-generated `crew-1`, `crew-2`, …
  picking the next free slot from existing tabs in the captain workspace).
  Tab title becomes `🔧 <project>:<name>` so the surface itself is the
  registry — no state file.
- **`cockpit crew send <project> <name> "<message>"`** — send a follow-up
  turn to an existing crew. Replaces the "spawn a new tab for every turn"
  pattern.
- **`cockpit crew read <project> <name>`** — read the crew's current screen
  from the CLI (no need to flip into the cmux UI).
- **`cockpit crew close <project> <name>`** — shutdown a crew (closes its
  tab).
- **`cockpit crew list <project>`** — list live crews for a project.
- **`SpawnOptions.interactive`** flag — Claude driver omits `-p` when set so
  callers can deliver the prompt over runtime.send.
- **`RuntimeDriver.listSurfaces(workspaceId)`** — enumerate surfaces (tabs /
  panes) inside a workspace with their titles. Cmux driver parses
  `cmux tree --workspace`.

### Changed

- **Captain templates + `captain-ops` SKILL** rewritten — teach the new
  spawn-once / send-follow-ups / close-when-done pattern. Stops the "tons of
  tabs" growth seen pre-0.3.1.
- **README + CLI help** updated with the new verbs.

### Known limitations

- Non-Claude agents (codex / gemini / aider) still launch in print-mode;
  full interactive support per agent is a follow-up.
- Crew tabs do not persist across `cockpit shutdown <project>` — they're
  surfaces inside the captain workspace and die with it. Matches Agent Team
  semantics.

## [0.3.0] - 2026-05-05

The thin-redirect release. Cockpit becomes a thin multi-agent orchestration
layer where the captain is disposable, crew are fresh CLI sessions in split
panes (any agent), Command is on-demand, and an auto-poller derives liveness
from cmux pane content so agents don't have to write status.

Umbrella tracking: #40 (closed). Design spec:
[`docs/specs/2026-05-05-cockpit-thin-redirect-design.md`](docs/specs/2026-05-05-cockpit-thin-redirect-design.md).

### Added

- **Crew spawn via split-pane CLI** — `cockpit crew spawn <project> <task>
  [--direction <d>] [--agent claude|codex|gemini|aider]` opens a fresh agent
  CLI in a split pane next to the captain. Replaces Claude-only `TeamCreate`
  / `Agent` tool. Works for any agent (#41, #46).
- **`RuntimeDriver` pane operations** — `newPane`, `closePane`, `sendToPane`,
  `readPaneScreen` so callers reach panes via the existing abstraction (#41).
- **Auto-status poller** — reactor reaction polls captain panes via
  `cockpit runtime read-screen`, classifies state (idle/busy/blocked/errored/
  offline) from the last ~50 lines, writes `{spokeVault}/status.md` with
  state + timestamp + last-activity excerpt. Pure machine, no agent action
  required (#43, #48).
- **Dashboard** — `cockpit dashboard --pane` opens a refreshing sidebar grid
  in cmux; hub Obsidian Dataview page aggregates all spoke `status.md` files.
  Both consume the same auto-derived data (#44, #49).
- **`cockpit command [--task briefing|learnings-review|wiki-aggregate]`** —
  on-demand one-shot Command session in a split pane, instead of an
  always-on persistent Command workspace (#42, #47).
- **Multi-agent template parity** — `captain.generic.md` /
  `crew.generic.md` projected to `~/.codex/AGENTS.md`, `~/.gemini/GEMINI.md`,
  `.cursor/rules/cockpit.mdc` so non-Claude agents have working captain/crew
  contracts (#45, #50).

### Changed

- **Captain templates and `captain-ops` skill** rewritten — no more
  `TeamCreate` / `Agent` / `SendMessage` references; crew spawning routes
  through `cockpit crew spawn`; mandatory write-status-after-every-event
  rule removed (the auto-poller covers liveness).
- **`captain.claude.md`** — added one-line compact-recovery doc note.
  Verified live: role survives `/compact` via `--append-system-prompt-file`,
  so role-amnesia is not a real problem; only work-context loss remains and
  is covered by handoffs.
- **`launch --all`** — no longer auto-launches a Command session. Bare
  `cockpit launch` no longer defaults to Command. Command is opt-in via the
  new `cockpit command` subcommand.
- **Vault discipline** — handoff / wiki / learnings are now opt-in
  (captain writes when meaningful), not nagged on every event. Vault
  becomes a consumer of auto-derived status, not the primary write target.
- **`scripts/spawn-crew-pane.sh`** is now a thin shim that forwards to
  `cockpit crew spawn` (preserved for backward compat).

### Removed

- "Captain MUST write status after every significant event" rule
- "Daily log" requirement (still possible, just opt-in)
- Auto-launched Command session in `--all` flow
- Claude-only `TeamCreate` / `Agent` tool dependence in captain workflow

## [0.2.0] - 2026-05-05

First tagged release. Establishes cockpit as a multi-agent orchestration layer
(Command → Captain → Crew + Reactor) with a pluggable slot architecture and
GitHub-driven automation.

### Added

#### Multi-agent foundation
- Driver model for multi-agent support — Codex, Cursor, Gemini CLI, and Aider
  alongside Claude Code (#16).
- Multi-agent direction statement and Karpathy coding-discipline skill applied
  across captain/crew/direct edits (#32, #33).
- Projection slot V1 — cross-agent config sync so non-Claude agents see the
  same project context (#31, #36).

#### Plugin slot system (#9)
- Phase 1: Runtime slot — abstracts cmux behind a runtime driver (#20).
- Phase 2: Workspace slot — pluggable workspace provisioning (#26).
- Phase 3: Tracker slot — pluggable status/progress tracking (#28).
- Phase 4: Notifier slot — pluggable notification surfaces (#29).

#### Reactor & automation
- Reaction engine — declarative GitHub event polling with rule-based actions
  in a dedicated workspace (#1).
- CI Feedback Reactor — auto-fix CI failures via crew dispatch (#3).
- `cockpit retro` command — weekly/sprint retrospective summaries from daily
  logs and git history (#6).

#### Commands & workflows
- `cockpit launch` and `cockpit shutdown` — bootstrap and tear down the
  Command/Captain/Crew workspace set in cmux.
- `cockpit standup` — daily standup summary from captain logs.
- `cockpit feedback` — capture user feedback into the project record.
- Daily briefing on new day; captain writes daily logs.
- Project groups — sibling repos share context via claude-mem; primary
  repo auto-detected; `--group-role` enforced.
- Auto-discovery of repos under a parent directory with primary/sibling
  identification.
- Auto-generated unique captain names with collision validation on
  `projects add`.
- Session continuity — resume last session by default; `--fresh` flag
  forces a new session; built on `claude -c`.
- Configurable permission modes for command and captain sessions (#21,
  #22) — defaults to `auto`.
- Workspace icons — command, captain, crew — for cmux visual distinction.

#### Knowledge & integrations
- LLM Wiki knowledge compilation system — Karpathy-inspired ingest/query/log
  scripts per spoke vault (#13).
- GSD integration for crew wave-based execution on multi-step tasks (#14).
- Model routing config — Opus for command/captain/review, Sonnet for
  crew/reactor (#12).
- Task Master integration via session handoff files.
- Docs scaffolding for research, specs, and ADRs.
- Project roadmap covering 13 features across P0–P3.

### Changed

- Cockpit roles default to `auto` permission mode at launch (#21, #22).
- `--append-system-prompt-file` used for roles to preserve project CLAUDE.md;
  templates deployed via `cockpit init`.
- Captain writes status on session start and after every task event.
- Command session restricted to delegation-only tools (Bash/Read/Write); no
  Grep/Glob/Edit on project source.
- Switched from manual `git worktree` to Claude Code's built-in worktrees.

### Fixed

- Command-ops freshness gate — validates captain workspace age before reuse,
  preventing stale-session bugs (#37, #38).
- Exact captain-name matching enforced — never reuse similar workspaces.
- Use absolute cmux path everywhere; auto-launch the cmux app if not running.
- Detect external-terminal launches and bring up the cmux app.
- Use `workspace:N` refs (not names) for `cmux select-workspace`.
- Install CLAUDE.md into workspace cwd; navigate to command on launch.
- Brove project path corrected; warn on `projects add` when no `.git` found.
- Strengthened command CLAUDE.md hard rules against doing work directly.
- Correct plugin keys, captain naming, and status display.

### Documentation

- README with install, commands, and architecture.
- Multi-agent direction spec (`docs/specs/2026-04-24-multi-agent-direction.md`).
- P0 roadmap items marked complete; out-of-repo work moved out.

[0.2.0]: https://github.com/tu11aa/claude-cockpit/releases/tag/v0.2.0

[#339]: https://github.com/tu11aa/squadrant/issues/339
[#446]: https://github.com/tu11aa/squadrant/pull/446
[#447]: https://github.com/tu11aa/squadrant/pull/447
[#448]: https://github.com/tu11aa/squadrant/issues/448
[#449]: https://github.com/tu11aa/squadrant/pull/449
