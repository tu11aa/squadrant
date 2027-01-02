# Squadrant Reference

Full command list, monorepo layout, architecture deep-dive, Telegram
integration, and config schema. If you're new here, start with the
[README](../README.md) for the pitch and [QUICKSTART](../QUICKSTART.md) for a
guided first run — come back here when you need the details.

## Table of contents

- [Commands](#commands)
- [Monorepo structure](#monorepo-structure)
- [Architecture](#architecture)
  - [Roles](#roles)
  - [Workspace, tab and session names](#workspace-tab-and-session-names)
  - [Model Routing](#model-routing)
  - [Thinking Level (per-role)](#thinking-level-per-role)
  - [Provider Presets (`squadrant init`)](#provider-presets-squadrant-init)
  - [Router Backend (Harness/Provider Decoupling)](#router-backend-harnessprovider-decoupling)
  - [Runtime Abstraction](#runtime-abstraction)
  - [Workspace Abstraction](#workspace-abstraction)
  - [Notifier Abstraction](#notifier-abstraction)
  - [Lifecycle Sources](#lifecycle-sources)
  - [Control/Captain Channel (#667)](#controlcaptain-channel-667)
  - [Agent Session Introspection (#669)](#agent-session-introspection-669)
  - [Crew Spawn (Interactive Sub-Sessions)](#crew-spawn-interactive-sub-sessions)
  - [Answering a Crew's Open Prompt (#592)](#answering-a-crews-open-prompt-592)
  - [Effort Dial (Tokenomics)](#effort-dial-tokenomics)
  - [Crew Lifecycle & Delivery](#crew-lifecycle--delivery)
  - [Telegram (Two-Way, opt-in)](#telegram-two-way-opt-in)
  - [Tool signals](#tool-signals)
  - [Claude plugin control (#1243)](#claude-plugin-control-1243)
  - [Projection (Cross-Agent Config Sync)](#projection-cross-agent-config-sync)
  - [Storage layout: workspace (#983)](#storage-layout-workspace-983)
  - [Workspace catalog (#1268)](#workspace-catalog-1268)
  - [Commander: task records and goals (#1298)](#commander-task-records-and-goals-1298)
  - [Knowledge System (opt-in writes)](#knowledge-system-opt-in-writes)
  - [Session Continuity](#session-continuity)
  - [Where a module stores data (#1295)](#where-a-module-stores-data-1295)
  - [Runtime state (`~/.local/state/squadrant`, #983)](#runtime-state-localstatesquadrant-983)
- [Patrol](#patrol)
- [Dev daemon (`squadrant dev`)](#dev-daemon-squadrant-dev-1046)
- [Update notices and `squadrant update`](#update-notices-and-squadrant-update-1150)
- [Mailbox receipts](#mailbox-receipts-1177)
- [Captain rollover](#captain-rollover-1010)
- [Captain restart](#captain-restart-1137-1179)
- [Focus is never changed](#focus-is-never-changed)
- [Context meter & rollover suggestions](#context-meter--rollover-suggestions-1015)
- [Test slots](#test-slots)
- [Human review guide](#human-review-guide-1012)
- [Live-check skill](#live-check-skill-1082)
- [MCP server (`squadrant mcp`)](#mcp-server-squadrant-mcp-1029)
- [Config](#config)

## Commands

| Command | Description |
|---------|-------------|
| `squadrant init [--preset <a\|b\|c>] [--hub <path>]` | First-time setup — provider preset, config, hub vault, scripts |
| `squadrant launch <project>` | Open the project's workspace with its captain or commander, or give an open one its current titles ([names](#workspace-tab-and-session-names)) |
| `squadrant launch --all` | Open every project's workspace |
| `squadrant command [--task <briefing\|learnings-review\|wiki-aggregate>] [--agent <a>]` | Spawn a one-shot Command session in a split pane (no persistent Command). |
| `squadrant captain compact <project> [--focus <text>]` | Queue a `/compact` for the project's Claude captain and return immediately. See [Captain rollover](#captain-rollover-1010). |
| `squadrant captain restart <project> [--fresh]` | Restart the project's captain into a new session once its turn ends. Quick (default) relaunches only the agent inside its own tab, so crews and side tabs keep running; `--fresh` relaunches the whole workspace. Daemon-run, safe from the captain's own pane; returns immediately. See [Captain restart](#captain-restart-1137-1179). |
| `squadrant captain join [--name <name>]` | Run inside an ordinary Claude session (the `/squadrant:join` skill does): it becomes a captain without a task, in the same tab and with the same conversation. See [A captain without a task](#a-captain-without-a-task-1317). |
| `squadrant captain open [project] [--name <name>] [--brief <text>\|--brief-file <path>]` | Open a new tab with a captain without a task. |
| `squadrant commander on\|off <project>` / `commander status` / `commander mode manual\|automatic` | Run the commander in the project's captain slot, or go back to one captain. Off by default. `mode`: [who decides](#the-mode-who-decides). This and the two rows below: [Commander](#commander-task-records-and-goals-1298). |
| `squadrant task status` / `show <id>` / `add` / `start` / `done` / … | Task records of a project that runs the commander. `squadrant task --help` lists every verb. |
| `squadrant goal add --day\|--week\|--month <text>` / `edit` / `carry` / `let-go` / `reach` / `order <id> 't1 t2 > t3'` / `start <id>` / `include` / `go` / `exclude <id>` / `list` / … | Goals of the day, the week and the month, and [the plan of a goal](#the-plan-of-a-goal-1342). |
| `squadrant crew compact <project> <crew> [--keep <text>] [--cancel]` | Queue a `/compact` for a claude/opencode crew and return immediately; a `crew send` to it waits until the compact is done, from the moment the crew is idle (a busy or blocked crew's sends go through). See [Crew compact](#crew-compact-1051). |
| `squadrant patrol <on\|off\|status\|list\|show\|report\|run\|ignore\|heal\|same\|set\|back>` | Faults of squadrant itself in one list, healed when that is safe, and the daemon kept running. See [Patrol](#patrol). |
| `squadrant dev up [--from <dir>] [--project <name>] [--build]` / `dev down` / `dev env` | Live-test a branch build on a throwaway daemon, off launchd. See [Dev daemon](#dev-daemon-squadrant-dev-1046). |
| `squadrant status` | Show all project status (no Claude needed) |
| `squadrant standup` | Daily standup summary (zero LLM tokens) |
| `squadrant update [--check] [--dry-run] [--to <version>\|--develop] [--force]` | Install the latest squadrant with the detected package manager, verify the installed binary, restart the daemon on it, list captains to relaunch. `--develop` builds and installs [the newest develop](#the-newest-develop-without-a-release-1373) instead of a release. A release is never installed automatically; a develop build [updates itself](#this-mac-follows-develop). See [Update notices and `squadrant update`](#update-notices-and-squadrant-update-1150). |
| `squadrant doctor [-v] [--fix claude-mem]` | Health check — verify dependencies. Also warns about dangling path references (`-v` lists all of them, not just 5 per site); see [Reference sweep](#reference-sweep-998). When the claude-mem plugin is installed it also checks Bun, `~/.claude-mem/claude-mem.db` and the worker's `/api/health` on the host and port from `~/.claude-mem/settings.json` (localhost only; default port 37777). Each miss is a WARN with the last log error and the fix, never a FAIL (#884). `--fix claude-mem` is opt-in: it runs `brew install oven-sh/bun/bun` when Bun is missing and Homebrew exists, otherwise it prints the install command. |
| `squadrant migrate kb [--dry-run]` | One-shot move to the KB storage layout: spoke exchange to `~/squadrant/workspace/<p>/`, retired hub files and the already-copied legacy `~/.config/squadrant` state to `~/squadrant/archive/<date>/`, plus `knowledge migrate`. Then rewrites references to the moved paths. Never deletes; idempotent. See [Storage layout](#storage-layout-workspace-983). |
| `squadrant migrate path <from> <to> [--dry-run]` | Move a file or dir you made, with the same merge rules as `migrate kb`, then rewrite references to it. If `<from>` is already gone and `<to>` exists, it only rewrites the references. See [Reference sweep](#reference-sweep-998). |
| `squadrant projects list` | List registered projects |
| `squadrant projects add <name> <path>` | Register a project (creates `~/squadrant/workspace/<name>/`; no Obsidian spoke scaffold since #983) |
| `squadrant projects remove <name>` | Unregister a project |
| `squadrant dashboard [--once]` | Print a one-shot status grid for all projects to the terminal. |
| `squadrant dashboard --web [--port <n>] [--interval <s>]` | Serve the [web dashboard](#web-dashboard) on 127.0.0.1 (default port 7878). The daemon already [does this](#starts-with-the-daemon-1301). |
| `squadrant dashboard --pane [--direction <dir>] [--interval <s>]` | Open a refreshing sidebar pane in the current cmux workspace. |
| `squadrant dashboard sync-hub [--json]` | Mirror spoke `status.md` files into `{hubVault}/projects/` for Obsidian Dataview. |
| `squadrant runtime status <project>` | Check if a project's workspace is open |
| `squadrant runtime send <project> <msg>` | Send a message to the project's captain or commander (auto-Enter) |
| `squadrant runtime list` | List all workspaces from the active runtime |
| `squadrant workspace new --kind <k> --project <p> --title <t> [--feature <f>] [--no-date] [--ext <e>]` | Print the path a new document should be written to. This and the rows below: [Workspace catalog](#workspace-catalog-1268). |
| `squadrant workspace add <path\|url> [--kind] [--project] [--title] [--meta k=v] [--feature <f>] [--also <project\|group>] [--supersedes <id>] [--propose-kind <name>]` | Register a file, folder or link, or update what the catalog says about it. Prints the id. |
| `squadrant workspace find <words...> [--kind] [--project] [--feature] [--body] [--all] [--json]` | Find current documents, and the documents inside a folder that is one document; says how many replaced, expired or missing ones it left out. |
| `squadrant workspace show <id> [--json]` | One document: details, versions, history. |
| `squadrant workspace supersede <new> <old>` | Mark a document as replaced by a newer one; each is an id or a path. Moves no file. |
| `squadrant workspace move <from> <to>` / `--list <file>` [`--apply`] [`--recent`] / `--undo <list>` | Move documents with their entries. Shows the plan; `--apply` moves and writes an undo list. |
| `squadrant workspace close <id>` / `--pr <n>` / `--task <t>` | The work is done: start the retention clock. |
| `squadrant workspace snapshot <id>` | Keep a copy of the current content before a large rewrite. |
| `squadrant workspace scan [--dry-run] [--project <p>] [--json]` | Bring the catalog in line with the disk. The first run creates it. |
| `squadrant workspace reconcile` | Scan, then expire what is past its time. The daemon runs it daily. |
| `squadrant workspace sweep [--apply]` | List what may be deleted. `--apply` asks, then deletes; only in a terminal. |
| `squadrant workspace kinds [--check <draft> \| --apply <draft> --checked <code>] [--replace <old=new>] [--allow-delete <n>] [--json]` | Documents per kind and per rule; check or apply a changed `kinds.yaml`. |
| `squadrant workspace status [--json]` | Counts per kind, inbox, proposed kinds, size of the delete list, and what `kinds.yaml` lacks from the default kinds. |
| `squadrant workspace open [--no-open]` | Write the Documents page to a file and open it. |
| `squadrant notify <message>` | Send a message to the user via the configured notifier |
| `squadrant projection emit [--scope user\|project] [--project <name>] [--target <name>] [--all]` | Emit squadrant rules + skills to Cursor/Codex/Gemini config files |
| `squadrant projection diff [same flags]` | Preview projection changes without writing |
| `squadrant projection list` | Show registered projection targets and their destinations |
| `squadrant crew spawn <project> <task> [--name <n>] [--direction tab\|right\|left\|up\|down] [--agent <a>]` | Spawn an interactive crew sub-session (tab in the project's workspace by default; `--direction` for a pane) |
| `squadrant crew send <project> <name> <message>` | Send a follow-up turn to an existing crew |
| `squadrant crew answer <project> <name> <option> [--expect <text>] [--text <answer>]` | Deliberately answer a crew's open AskUserQuestion/permission prompt by index or text — never an implicit default (#592) |
| `squadrant crew read <project> <name>` | Read a crew session's current screen |
| `squadrant crew msg <project> <seq>` | Print one mailbox entry in full — the crew's whole reply or question, also from rotated segments (#1030); for a `task.dispatched` entry, the full brief the task was given (seq shown as `brief <seq>` in `crew tasks`) |
| `squadrant crew close <project> <name>` | Shutdown a crew session (closes its tab) |
| `squadrant crew resume <project> <name\|taskId> [--message <text>\|--message-file <path>]` | Reopen a closed claude crew in a new tab with its recorded session (same task, worktree, branch); no new turn unless `--message`. See [Crew resume](#crew-resume-1064) |
| `squadrant crew list <project>` | List live crews for a project |
| `squadrant sessions [--json] [--agent <name>] [--project <name>] [--live-only]` | List live agent sessions squadrant can introspect (read-only; [#669](https://github.com/tu11aa/squadrant/issues/669)) |
| `squadrant whoami [--json]` | Show the agent session calling the command (read-only; [#669](https://github.com/tu11aa/squadrant/issues/669)) |
| `squadrant live-check run <folder>` | Make the folder of a new run of a live check and print it ([every run is kept](#every-run-is-kept-t133)) |
| `squadrant live-check page <folder>` | Make the one `review.html` of a run from its `review.json` ([one page per live check](#one-page-per-live-check)) |
| `squadrant shutdown [project]` | Graceful shutdown. Closes the project's workspace whether or not it is pinned (unpins first, like `launch --fresh`); a refused close prints cmux's reason |
| `squadrant effort [max\|balance\|low]` | Get or set the global crew tokenomics dial (no arg prints current) |
| `squadrant slots [--json]` / `slots set [--mode on\|off] [--slots <n>] [--workers <n>] [--priority <project>=<high\|normal\|low> …]` | What holds a test slot and what waits, and the settings. See [Test slots](#test-slots). |
| `squadrant gate mode [on\|off\|auto]` | Get or set the permission gate mode `defaults.gate.mode` (no arg prints current + source: env/config/default); no daemon bounce needed ([#854](https://github.com/tu11aa/squadrant/issues/854)) |
| `squadrant gate status` | Show the effective gate mode/source, resolved engine, classifier model, and whether the engine's credential is present (never the value) |
| `squadrant retro` | Generate a retro (weekly/sprint summary) from daily logs and git (zero tokens) |
| `squadrant config check` | Detect config drift vs the current default schema; writes `config.json` only when its content changes |
| `squadrant heal [--dry-run\|daemon]` | Targeted, idempotent remediation for squadrant components (daemon, health) |
| `squadrant ping <project> "<msg>"` | Fire-and-forget: deliver a message into any registered project's captain pane (no tracked task, no report-back) |
| `squadrant dispatch <project> "<task>"` | Dispatch a tracked task to any registered project; reports back to the origin on settle. The crew starts in the target right away, like a local dispatch (#1195): `--mode headless` (default) runs the agent headless in the target's checkout; `--mode interactive` runs `crew spawn` in the target (its worktree, crew routing unless `--provider` is given, a tab in the target captain's workspace). The target captain gets a `CREW STARTED` notice naming the origin, task id and crew. Same group additionally auto-accepts and boots the target captain if down (`squadrant launch` gets the `--warmup-timeout` budget, default 120s; a failed launch reports its exit code + stderr — see #999) — see [cross-project ping & dispatch](specs/2026-07-02-cross-project-ping-dispatch-design.md). A daemon restart that cannot observe a headless dispatch's exit reports back `❔ status unknown after a daemon restart — re-verify in <target>, do NOT re-dispatch`, never `⛔ failed` (#585); an observed failure still reports `⛔ failed` |
| `squadrant group dispatch …` | **Deprecated alias** for `squadrant dispatch` — kept working, prints a deprecation note |
| `squadrant cmux …` | cmux integration helpers |
| `squadrant feedback` | Open opt-in feedback issue |

## Web dashboard

`squadrant dashboard --web` serves one page on 127.0.0.1. No page reaches the network beyond this server, and the only requests that can change anything are a panel action (see [Panel actions](#panel-actions)) and `POST /slots`, behind the same checks. The Documents tab ([below](#documents-tab-actions)) and the Planner tab ([the board](#the-board-1269)) have panel actions; in System only the [Test slots](#test-slots) box changes something, and Home changes nothing. It answers only to a `Host` of `127.0.0.1`, `localhost` or `[::1]` (any port); anything else is 403, which blocks DNS rebinding. An open dashboard tab loads the page again by itself after the dashboard was restarted with a newer build, on whichever tab is showing, and comes back to that tab; while anything is open or typed it says "New version" and waits. The id of a build is a hash of the running bundle, sent with every tick; a panel page says that something is open with `window.sqHeld()` and saves what it restores itself in `window.sqKeep()` (the Documents tab keeps its filters, view and groups that way). Tabs: **Home**, one per module panel, and **System** (the Live, Overview, Projects, Daemon, Environment and Logs views). The theme switch (Auto, Light, Dark) is remembered by the browser and applies to panels too.

**Home** shows "Needs you" across panels, your priorities, one card per panel (failing ones first) and a System card. Priorities is a read-only view of `priorities.md` at the workspace root (`~/squadrant/workspace`, or `SQUADRANT_WORKSPACE_DIR`): list items are ranked, headings and other lines are shown as they are. squadrant never creates the file.

### Starts with the daemon (#1301)

The daemon runs `squadrant dashboard --web` as a child process, so the page answers at <http://127.0.0.1:7878> after a daemon start with no other command, and stops with the daemon. A dashboard crash does not touch the daemon: it starts the child again, after 5 s and then up to 60 s apart while it keeps failing. `squadrant update` restarts the daemon, so the page runs the new version.

| Setting (`~/.config/squadrant/config.json`) | Unset | Effect |
|---|---|---|
| `defaults.dashboard` | `"on"` | `"off"` stops the child. |
| `defaults.dashboardPort` | `7878` | The port it serves on. |

Both are read every 5 s, so no restart is needed: `squadrant config set defaults.dashboardPort 7979`.

- **Port taken:** nothing else breaks. The daemon log gets one line, `squadrant doctor` warns, and the daemon keeps retrying, so the page comes up once the port is free. A dashboard you started by hand on the same port counts.
- **Isolated daemon** ([`squadrant dev`](#dev-daemon-squadrant-dev-1046), any isolated `SQUADRANT_CONFIG`): it takes a free port, whatever `dashboardPort` says. `squadrant doctor` and the daemon log print the address.
- **State:** `<stateRoot>/dashboard.json` holds what the running daemon last saw (serving, off, port taken, failing).
- The [guards](#panel-actions) are the same as when it is started by hand: localhost only, origin and token checks on writes.

### Panels

A module adds a tab by exporting one `DashboardPanel` from the type in `@squadrant/shared`; the CLI lists it in `packages/cli/src/commands/dashboard.ts`. The contract, with what a page needs to know about theme, relative URLs and deep links, is documented in [`packages/shared/src/dashboard-panel.ts`](../packages/shared/src/dashboard-panel.ts).

| Route | Answer |
|---|---|
| `GET /panel/<id>/` | the panel's `page()`, shown in an iframe |
| `GET /panel/<id>/<path>` | the panel's `get(path, query)`; `null` is 404 |
| `POST /panel/<id>/act` | the panel's `act(action, input)`; see below |

A `summary()`, `page()` or `get()` that throws, or has not answered after 3 seconds, shows an error in that panel's tab and card only. A synchronous endless loop cannot be interrupted. `path` comes from the URL: a panel must look it up, never use it as a file path.

### Panel actions

A panel that changes something implements `act(action, input)` and its page posts `{"action": "...", "input": ...}` to `act`. The answer is JSON `{ ok, message }`; a refused action is `ok: false` with one sentence, plus `open` or `deletes` when the page has to ask the operator first. `mark` stands for what the page shows after a change it does not reload for. `action` and `input` come from the browser, so the panel checks them. Every other non-GET request is 405.

| Refused before `act` runs | Status |
|---|---|
| `Host` is not a loopback name | 403 |
| `Origin` is not exactly `http://<Host>` (missing and `null` too) | 403 |
| content type is not `application/json` | 415 |
| unknown panel, or a panel without `act` | 404 |
| body over 64 KB | 413 |
| not a JSON object with a string `action` | 400 |

A panel page also refuses to be framed by another site (`frame-ancestors 'self'`), so no other page can lay its own picture over a button that acts.

An `act` that throws is 500. One that has not answered after 30 seconds is 504 with "it may still finish": the work is not cancelled.

**Protected:** another website (it sends its own `Origin`, and no CORS headers are sent, so a JSON preflight fails), a DNS rebinding page (`Host`), and HTML files a panel serves through `get()` (their CSP blocks requests, and a sandboxed page sends `Origin: null`).

**Not protected:** another program or user on this machine can send any headers, and there is no login or token. A script injected into a panel's own page runs with the dashboard's origin and would be accepted. PDFs are served without a CSP so the browser's viewer can open them; in headless Chrome a PDF's script ran and got no request to the server, but other viewers and click-to-submit PDF forms are not tested. `scripts/dashboard-act-browser-check.mjs` repeats the browser checks (needs Chrome, not part of CI).

## Monorepo structure

Seven internal packages in a one-way dependency DAG. All are private (not published to npm).

| Package | Owns | Notes |
|---|---|---|
| `@squadrant/shared` | Config schema, TypeScript types, constants | Leaf lib — zero internal deps |
| `@squadrant/workspace-catalog` | The document catalog behind `squadrant workspace`: store, kinds, scan, retention, Documents page | Imports `shared` only. See its [README](../packages/workspace-catalog/README.md) |
| `@squadrant/core` | Daemon logic, state-machine, protocol, `AgentDriver` interface, task/crew bus | No concrete drivers — pure interfaces + orchestration |
| `@squadrant/agents` | AI driver seam — `claude`, `codex`, `opencode`, `gemini` drivers + registry | Implements `AgentDriver`. Add a new AI agent here. |
| `@squadrant/workspaces` | Runtime (cmux), workspace (obsidian), notifier (cmux) drivers + registries | Implements surface/workspace/notifier seams |
| `@squadrant/web` | Observability dashboard and module panel shell — bundled HTML/JS served by CLI | Changes go only through a panel's `act()`; inlined by CLI's tsup build |
| `@squadrant/cli` | Commands, bin entry, daemon host, templates, plugin dir | Root — depends on all other packages |

**Dependency DAG:** `shared ◄ core ◄ {agents, workspaces, web} ◄ cli`, and `shared ◄ workspace-catalog ◄ cli`

**Build outputs** (`pnpm build` via tsup, all internal packages inlined):
- `dist/index.js` — CLI bin (`squadrant` command), entry: `packages/cli/src/index.ts`
- `dist/squadrantd.js` — daemon process, entry: `packages/cli/src/daemon-host.ts`
- `dist/hook.js` — every Claude hook, one self-contained file, entry: `packages/cli/src/hook.ts` ([Hook file](#hook-file))

See the [architecture diagram](diagrams/2026-08-22-squadrant-architecture.html) for a visual overview (7-package DAG, driver seams, lifecycle sources, control/captain channel).

## Architecture

### Roles

- **Command** (Opus) — *on-demand* cross-project session. Spawned by `squadrant command --task <briefing|learnings-review|wiki-aggregate>` in a split pane; exits when the task completes. No persistent Command process.
- **Captain** (Opus) — project leader, uses Agent Teams + git worktrees
- **Crew** (Sonnet by default) — interactive sub-session running as a new tab in the captain's workspace (or a split pane via `--direction`). Each crew is named (`crew-1`, `crew-2`, …) and stays idle between turns waiting for the captain's next message — same model as a Claude Agent Team subagent. Spawn with `squadrant crew spawn`, send follow-ups with `squadrant crew send`, close when done. Crews run on claude, opencode or codex (all fully interactive); any other agent, gemini included, has no crew launcher and `crew spawn` fails before creating a worktree or tab. Uses GSD for complex tasks.

### Workspace, tab and session names

A project's workspace holds its captain or commander, more captains, crews and side sessions. So it is named after the project, and its first tab says who sits there.

| What | Commander on | Commander off |
|---|---|---|
| Workspace title | `⚓ <project>-workspace` | the same |
| First tab | `⚓ <project>:commander` | `⚓ <project>:captain` |
| Its Claude session | `squadrant-commander-<project>` | `squadrant-captain-<project>` |
| Captain of a task: tab, session | `⚓ <project>:t1-fix-login`, `squadrant-captain-<project>-t1-fix-login` | |
| Crew: tab, session | `🔧 <project>:<name>`, `squadrant-crew-<project>-<name>` | the same |

- **Your own title.** `projects add --captain <title>` (`projects.<p>.captainName`) sets another workspace title. It is kept as it is; the first tab still names the role.
- **Projects from v0.45 or earlier.** Their workspace and first tab were both `⚓ <project>-captain`. A `captainName` with that old default reads as the new one; the config is not rewritten. A workspace that is open under an old title (also without the `⚓ `) is still found for messages, crews, side sessions, compact, restart and shutdown, and `launch` never opens a second one next to it.
- **When an open workspace is renamed.** On the next `squadrant launch <project>` or `squadrant captain restart <project>`, in place, with no tab closed. A restart also puts the current role on the first tab after `commander on` or `off`. A plain launch does not restart the session, so a tab that already names a role keeps it.
- **In code.** `packages/shared/src/lib/workspace-names.ts` computes the titles and what to look for, `session-name.ts` the session names. Never build one elsewhere. `captainName`, `squadrant-captain-<project>.sock`, the `captain:<project>` key, the mailbox and the sessions.json key are internal and stay the same.

### Model Routing

Each role runs on the optimal model for cost/quality tradeoff. Configured in `config.json`:
- Command/Captain/Review: Opus (coordination + quality)
- Crew: Sonnet (execution)
- Exploration: Haiku (cheap lookups)

### Thinking Level (per-role)

Alongside a per-role **model**, each role can pin a per-role **thinking level** — how hard the model reasons within a session. It maps to Claude Code's `--effort` flag and is **claude-only**: codex / opencode / gemini never receive the flag.

```json
{
  "defaults": {
    "roles": {
      "captain": { "agent": "claude", "model": "fable", "thinking": "medium" },
      "crew":    { "agent": "claude", "model": "sonnet", "thinking": "high" }
    }
  }
}
```

- Valid values: `low` | `medium` | `high` | `xhigh` | `max`.
- Settable on any role (`command` | `captain` | `crew` | `exploration` | `side`).
- **Unset ⇒ the flag is omitted entirely** ⇒ the agent's own default effort. There is no built-in default.
- Override per invocation with `squadrant launch --thinking <level>` (captain/command) or `squadrant crew spawn --thinking <level>` (crew). Precedence, highest first: explicit `--thinking` flag → `defaults.roles.<role>.thinking` → omitted — the same rule `--model` already follows.
- An invalid level fails fast with the list of valid values, rather than being passed through for the claude CLI to warn about and silently ignore.

> **Not the same thing as [`defaults.effort`](#effort-dial-tokenomics).** `defaults.effort` (`max|balance|low`, set via `squadrant effort`) is the *crew tokenomics dial* — a global, captain-discretion signal about how aggressively to spend tokens. `defaults.roles.<role>.thinking` is a per-role reasoning-depth setting emitted as a CLI flag. They share the word `max` and nothing else; changing one does not affect the other.

### Per-role env (`roles.<role>.env`, #1143)

Each role can carry extra environment variables, set on that role's agent process at launch. It is agent-agnostic (claude, codex, opencode, gemini all go through the same launch-line prefix); squadrant sets no default.

```json
{
  "defaults": {
    "roles": {
      "captain": { "agent": "claude", "env": { "CLAUDE_CODE_EXPERIMENTAL_CODE_MODE": "0" } },
      "crew":    { "agent": "claude", "env": { "CLAUDE_CODE_EXPERIMENTAL_CODE_MODE": "1" } }
    }
  }
}
```

- Applies to `captain` (also its discussion threads, which use the captain role), `crew`, `side` and `command`. Absent ⇒ the launch line is identical to today.
- **`SQUADRANT_*` keys are ignored** — squadrant-owned variables always win. For a routed crew/captain the router env (`ANTHROPIC_*`) is also applied after role env.
- `squadrant config check` reports invalid names, non-string values, `SQUADRANT_*` keys and a non-object `env`.
- Role env is not written to `~/.claude/settings.json`; that file's `env` block is still owned by [`defaults.claudeEnv`](#config) (#615). Takes effect on the next launch/spawn.
- **Precedence vs `~/.claude/settings.json` `env` (verified, claude 2.1.328):** a launch-time env var wins over settings.json, and `"0"` turns code mode off. With `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1` in settings.json, a headless `claude -p` printed the "Code Mode (experimental) isn't available" warning (flag on); launched with `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=0` the warning disappeared (flag off). So per-role env works with the key still in settings.json; to make crews-on / captains-off explicit, remove the key from settings.json and set it per role.

### Provider Presets (`squadrant init`)

A fresh install must not assume the operator has an Anthropic credential. `squadrant init` asks **one** provider question — or takes `--preset <a|b|c>` non-interactively — and writes the matching `defaults` blocks ([#826](https://github.com/tu11aa/squadrant/issues/826)). Preset A (all-claude + `auto`) remains the default and preserves back-compat.

A preset writes **both** `roles` **and** `defaults.crewRouting.rules` — otherwise the shipped rules (`extreme`/`hard` → `claude`) would silently override a non-claude `roles.crew` for most tasks. Every tier resolves to the same agent family as `roles`.

| Preset | Provider | Writes |
|---|---|---|
| **A** *(default)* | Claude Code (Pro/Max subscription or API key) | `roles` = all `claude` (command/captain/side = `opus`, crew = `sonnet`, exploration = `haiku`); `permissions` command/captain/crew = `auto`; `crewRouting` = the shipped rules (`extreme`/`hard` → `claude` opus/sonnet, `mobile` → `codex`, `daily` → `opencode`) |
| **B** | opencode (no Anthropic subscription) | `roles` = all `opencode`, model `opencode-go/deepseek-v4.1-flash`; `permissions` = `auto`; `crewRouting` = `extreme`/`hard`/`daily` → `opencode` (same model), `mobile` → `codex`; router/gate absent |
| **C** | Codex (ChatGPT Pro) | `roles` = all `codex`; `crewRouting` = every tier → `codex` |

> Preset C used to be "Claude harness + router backend" (advanced) and Codex was `d`. That router preset was retired — the operator no longer runs claude through a router — and Codex moved down to `c` to keep the catalog contiguous. `--preset d` is still accepted as a deprecated alias for `c` so existing scripts/configs don't hard-fail; `squadrant init --help` no longer lists it. The router/gate machinery itself is unchanged and still available via manual config — see [Router Backend](#router-backend-harnessprovider-decoupling).

- **Non-interactive:** `squadrant init --preset <a|b|c>`. Invalid ids fail fast before any write.
- **Re-run-safe:** on an existing config, init fills only a wholly-absent `roles`/`permissions`/`crewRouting` block. Pass `--preset <id>` explicitly to overwrite the preset-owned blocks (`roles`, `permissions`, `crewRouting`). Unrelated sections (`defaults.router`, `defaults.gate`, `defaults.effort`, `projects`, `telegram`, …) are never touched.
- **Credential detection:** init probes `claude auth status` (JSON). With no Anthropic credential it **warns** and suggests B — it never silently keeps/claims A. A probe that is missing, errors, or returns unreadable output degrades to "not authenticated".

### Router Backend (Harness/Provider Decoupling)

Squadrant separates the **harness** (the agent CLI that owns the terminal, hooks, permissions, and lifecycle) from the **backend** (where the model actually comes from). On every role and routing rule, `agent` selects the harness (`claude` | `codex` | `opencode` | `gemini`) and the optional `backend` selects the provider ([#772](https://github.com/tu11aa/squadrant/issues/772)):

| `backend` | What it means |
|---|---|
| `native` **(default)** | The harness uses its own auth (a subscription or the CLI's own API login). No router code runs. |
| `direct` | The `claude` harness points straight at an Anthropic-Messages upstream (`ANTHROPIC_BASE_URL` + credential). No shim. |
| `proxy` | The `claude` harness points at squadrant's loopback shim in `squadrantd`, which swaps auth, strips Anthropic-only fields for non-Anthropic upstreams, and exposes health + cost. |

`direct`/`proxy` are **claude-only** — they speak the Anthropic Messages seam, so a non-claude harness always runs `native` (a non-claude `direct`/`proxy` is rejected at spawn and flagged by `squadrant config check`). An absent `backend` is `native`, even when `defaults.router` exists.

The seam is *"any endpoint that speaks Anthropic Messages"* — squadrant never translates to the OpenAI protocol; that is the upstream's job (OpenRouter's Anthropic skin, or a local router such as CCR / LiteLLM). See the [transport design](specs/2026-09-11-router-transport-u1-design.md) and [config design](specs/2026-09-11-router-config-u2-design.md).

#### Config block

`defaults.router` is a **single optional global block** — one upstream per machine. Roles and rules vary only `backend` + `model`; there is no per-rule upstream override.

```jsonc
{
  "defaults": {
    "router": {
      "kind": "openrouter",        // opencode-go | openrouter | ccr | litellm | custom
      "baseUrl": "https://openrouter.ai/api",  // origin + base path, NO "/v1"
      "apiKey": "sk-or-...",       // inline credential…
      "apiKeyEnv": "OPENROUTER_API_KEY",  // …or the env var holding it (mutually exclusive)
      "authHeader": "Authorization",      // "Authorization" (Bearer, default) | "x-api-key"
      "extraHeaders": {},          // static headers on every upstream request
      "port": 0,                   // loopback bind port; 0 = ephemeral
      "isAnthropic": false,        // true only for a real-Anthropic upstream
      "models": {                  // optional alias table (see "Model ids" below)
        "sonnet": { "upstream": "anthropic/claude-sonnet-5" }
      }
    },
    "roles": {
      "crew": { "agent": "claude", "backend": "proxy", "model": "sonnet" }
    },
    "crewRouting": {
      "rules": [
        { "tier": "hard", "match": "refactor|implement|feature",
          "agent": "claude", "backend": "proxy", "model": "sonnet" }
      ]
    }
  }
}
```

| Field | Required | Notes |
|---|---|---|
| `kind` | yes | One of `opencode-go` \| `openrouter` \| `ccr` \| `litellm` \| `custom`. Drives auth / `isAnthropic` defaults. |
| `baseUrl` | yes | Origin + base path **without** `/v1` (the client appends `/v1/messages`; including `/v1` yields `/v1/v1/messages` → 404). |
| `apiKey` / `apiKeyEnv` | one | Inline credential (config is written `0600`) or the name of the env var holding it. Mutually exclusive. The env var must be visible to the **daemon** process. |
| `authHeader` | no | `Authorization` → `Authorization: Bearer <key>` (default); `x-api-key` → `x-api-key: <key>` (the `opencode-go` default). |
| `extraHeaders` | no | Static headers merged into every upstream request, e.g. `{ "x-opencode-session": "squadrant" }` (required by opencode-go). |
| `port` | no | Loopback bind port; `0` (default) = ephemeral. |
| `isAnthropic` | no | `true` for a real-Anthropic upstream — disables the shim's server-tool / field stripping. |
| `models` | no | Optional alias table (see [Model ids](#model-ids-and-the-alias-layer)). |

**Precedence** (highest first): explicit `--backend` flag → matching rule's `backend` → `defaults.roles.<role>.backend` → `native`. A rule's `agent`/`model`/`backend` is a unit: passing `--agent` or `--model` suppresses the rule entirely (the existing [#275](https://github.com/tu11aa/squadrant/issues/275) contract); `--backend` overrides only the backend.

**`router` is boot-time config.** A direct edit of `config.json` needs a daemon bounce. Changing a key via `squadrant config set defaults.router…` restarts the daemon for you (`defaults.router` is in `DAEMON_CACHED_PREFIXES` but not live-reloadable).

#### How to set up a router (OpenRouter)

OpenRouter ships a native Anthropic Messages endpoint (the "Anthropic skin"), so the `claude` harness can use it directly. The walkthrough below routes **crew** through the shim; adjust `roles`/`crewRouting` to route other roles too (only `crew` is wired to the router spawn path today).

1. **Create an OpenRouter API key** at [openrouter.ai/keys](https://openrouter.ai/keys) and export it where the daemon can read it:
   ```bash
   export OPENROUTER_API_KEY=sk-or-...
   ```
   Prefer `apiKeyEnv` over inlining the key in `config.json`.
2. **Add the router + role block** to `~/.config/squadrant/config.json`:
   ```jsonc
   {
     "defaults": {
       "router": {
         "kind": "openrouter",
         "baseUrl": "https://openrouter.ai/api",
         "apiKeyEnv": "OPENROUTER_API_KEY",
         "port": 0,
         "isAnthropic": false,
         "models": {
           "sonnet": { "upstream": "anthropic/claude-sonnet-5" }
         }
       },
       "roles": {
         "crew": { "agent": "claude", "backend": "proxy", "model": "sonnet" }
       }
     }
   }
   ```
   Or set it one key at a time (the `defaults.router…` writes restart the daemon; `defaults.roles…` is read at spawn time):
   ```bash
   squadrant config set defaults.router.kind openrouter
   squadrant config set defaults.router.baseUrl https://openrouter.ai/api
   squadrant config set defaults.router.apiKeyEnv OPENROUTER_API_KEY
   squadrant config set defaults.roles.crew.agent claude
   squadrant config set defaults.roles.crew.backend proxy
   squadrant config set defaults.roles.crew.model sonnet
   ```
   `config set` JSON-parses the value (numbers, booleans, arrays), except on string-typed fields — env maps (`defaults.roles.<role>.env.*`, `defaults.claudeEnv.*`) and fields whose default is a string — where the raw text is kept, so `config set defaults.roles.captain.env.CLAUDE_CODE_EXPERIMENTAL_CODE_MODE 0` writes `"0"` (the quoted `'"0"'` form still works). The result is validated with the `config check` rules first; a new invalid item (e.g. a `SQUADRANT_*` env key) is refused with the same message and the file is left unchanged (#1149).
3. **Bounce the daemon** if you edited the file directly (`squadrant shutdown` then relaunch) — the shim is constructed at boot.
4. **Verify** with the [release checklist](#release-verification-checklist): `squadrant config check` is clean, the shim's `/healthz` is ready, and a routed crew reports the router model.
5. **Spawn a crew** — `squadrant crew spawn <project> "<task>"` — and confirm it runs on the router model.

Use the model id exactly as your upstream spells it (check the upstream's model list); the `models` alias table bridges differing spellings.

**Alternatives to OpenRouter** (same shape, different `kind`/`baseUrl`):

- **CCR** ([claude-code-router](https://github.com/musistudio/claude-code-router)) — `kind: "ccr"`, `baseUrl` at the local CCR endpoint (e.g. `http://127.0.0.1:3456`); `authHeader` defaults to `Authorization`. CCR already translates protocols, so `direct` can work, but `proxy` adds the shim's health / auth / cost.
- **LiteLLM** — `kind: "litellm"`, `baseUrl` at the LiteLLM proxy (e.g. `http://127.0.0.1:4000`), credential in `Authorization` (a LiteLLM virtual key). Same `direct`-vs-`proxy` choice.
- **`custom`** — any other Anthropic-Messages-compatible endpoint; set `baseUrl`/`authHeader`/`extraHeaders` explicitly.

#### Model ids and the alias layer

A `model` value is looked up in `defaults.router.models`. If it names an alias, it expands per harness (`models.<alias>.agents.<harness>` ?? `models.<alias>.upstream`); **anything else passes through literally** — this is what keeps existing configs working unchanged.

> **Known gap (U6).** With no `models` map, a harness-specific literal such as `opencode-go/deepseek-v4.1-flash` is injected as `ANTHROPIC_MODEL` verbatim. That spelling is correct for the **native opencode** harness but is **not** a model id the opencode-go upstream serves (it expects `deepseek-v4.1-flash`), so a *routed claude* spawn using that literal asks the upstream for a model it does not have. Bridge the two spellings with an alias:
>
> ```jsonc
> "models": {
>   "flash": { "upstream": "deepseek-v4.1-flash",
>              "agents": { "opencode": "opencode-go/deepseek-v4.1-flash" } }
> }
> ```
>
> then set `"model": "flash"` on the role/rule. A kind-derived default alias table (auto-normalizing `opencode-go/…` → `…` for the claude harness) was considered and deliberately **not** added: it would be new behavior outside the U2 schema and could silently rewrite an operator's literal id. Follow-up under epic [#772](https://github.com/tu11aa/squadrant/issues/772).

#### Subagent & small/fast model slots

Claude Code sends **subagent** and **small/fast** requests to separate model slots (`CLAUDE_CODE_SUBAGENT_MODEL` / `ANTHROPIC_SMALL_FAST_MODEL`). A router upstream usually serves only the routed model, so a slot left at an Anthropic alias (`sonnet`) makes every subagent/small call fail with `400 … Model is unavailable`. Squadrant keeps the slots in sync automatically, in two places:

- **Routed spawns.** `buildRouterEnv` mirrors the resolved model into `ANTHROPIC_MODEL`, `CLAUDE_CODE_SUBAGENT_MODEL`, and `ANTHROPIC_SMALL_FAST_MODEL`, so a routed `claude` crew/captain never asks the upstream for a model it does not have. A `native` spawn injects none of them (byte-for-byte unchanged).
- **`~/.claude/settings.json` reconcile.** On every daemon boot, `installClaudeHooks` aligns those two keys to `ANTHROPIC_MODEL` **only when** `ANTHROPIC_BASE_URL` points at a custom (non-`api.anthropic.com`) upstream: an absent key is filled, a bare Claude alias (`sonnet`/`opus`/`haiku`) or a `claude-…` id is aligned, and any other (custom) id is left untouched. An official/absent base URL is a no-op, no other `env` key is touched, and the `defaults.claudeEnv` non-clobbering precedence is preserved.

#### Backward compatibility & migration

- **No `config.router` ⇒ zero behavior change.** The shim is never constructed, every backend resolves to `native`, nothing is injected, and `loadConfig` performs no router backfill or migration. Existing `roles.*.model` / `rules[].model` literals pass through the alias resolver unchanged.
- **The native default is explicit:** an absent `backend` is `native`, for every role and rule. A machine with no router config behaves byte-for-byte as it did before this feature.
- **Migration/upgrade for existing users: nothing to do.** The feature is opt-in and additive; new fields are all optional, so there is no schema-version bump and no config rewrite. If you were routing by hand via `defaults.claudeEnv` (`ANTHROPIC_BASE_URL` / `ANTHROPIC_API_KEY` / `ANTHROPIC_MODEL`), that workaround keeps working but routes **every** Claude session (captain included) with no per-role control — `defaults.router` + a role/rule `backend` replaces it with per-role scope. Migrating off `claudeEnv` is optional cleanup.

#### Release verification checklist

- [ ] **Native path unchanged** — a `native` crew (or any config without `defaults.router`) carries none of the router env vars (`ANTHROPIC_BASE_URL` / `ANTHROPIC_AUTH_TOKEN` / `ANTHROPIC_API_KEY` / `ANTHROPIC_MODEL`); the spawn command is byte-for-byte the pre-router command. `pnpm test` crew-spawn + router suites green.
- [ ] **Routed crew end-to-end** (the U1 live acceptance):
  - [ ] the shim's `GET /healthz` reports ready (`ready: true`, `upstreamReachable: true`) before the spawn gate opens;
  - [ ] a routed crew reports the **router** model (the resolved upstream id, not the alias or the CLI default);
  - [ ] `Bash` runs inside the routed crew (tool use works through the shim).
- [ ] **`squadrant config check`** clean for the router block and backend selections.
- [ ] **Credential missing fails loud** — a routed spawn with no `apiKey`/`apiKeyEnv` surfaces the documented error (`defaults.router credential is missing …`), not an upstream `401`.

### Runtime Abstraction

Workspaces run on a pluggable **runtime driver** (currently only `cmux`). Each project may override the global default via its `runtime` field. Bash scripts call `squadrant runtime <op>` to talk to the configured runtime instead of any specific binary. New runtimes (tmux, Docker, SSH) are added as driver files in `@squadrant/workspaces` (`packages/workspaces/runtimes/`) — see `docs/specs/archive/2026-04-20-plugin-system-runtime-design.md`.

**cmux compatibility (verified on 0.64.22):**
- Squadrant supports cmux `min: "0.64.0"`, with `lastVerified: "0.64.22"` (`packages/shared/src/lib/compat-manifest.ts`).
- **Claude argv-truncation fix (cmux #8070):** cmux 0.64.19+ fixed the upstream issue where `launchCommand.arguments` was truncated at `--messaging-socket-path` in `claude-hook-sessions.json`. The squadrant flag-ordering workaround (placing `--messaging-socket-path` at the end of launch argv, #697/#759) and the `ps` argv-recovery fallback remain active to ensure safety on older cmux versions (retiring only when `min >= 0.64.19`).
- **Stale surface closing (cmux #9422):** `cmux close-surface` fails closed (non-zero exit) on stale/unknown surfaces rather than falling back to the focused surface; squadrant's `closePane` catches and swallows the error gracefully.
- **Access mode:** Squadrant operates with cmux socket control mode `automation` (`capabilities.access_mode: "automation"`). Live policy reload (#7988) maintains event subscriptions across configuration reloads.

### Workspace Abstraction

Vault storage (hub + per-project spokes) runs behind a pluggable **workspace driver** (currently only `obsidian`, **deprecated** since #983: exchange files moved to `~/squadrant/workspace/<p>/`, see [Storage layout](#storage-layout-workspace-983); the driver still serves the spoke learnings/wiki until KB phase 4b). Filesystem operations — `read`, `write`, `list`, `exists`, `mkdir` — go through the driver instead of `fs` directly. Each project may override the global default via its `workspace` field. The old `squadrant workspace read|write|list|exists|mkdir` commands over this driver were removed in #1268; `squadrant workspace` is now the [document catalog](#workspace-catalog-1268). New backends (Notion, plain-md, S3) are added as driver files in `@squadrant/workspaces` (`packages/workspaces/workspaces/`) — see `docs/specs/archive/2026-04-21-plugin-system-workspace-design.md`.

### Notifier Abstraction

User-facing notifications run behind a pluggable **notifier driver** (currently only `cmux`). Escalations and other "tell the user" events go through `squadrant notify <message>`. The default `CmuxNotifier` delegates to `squadrant runtime send --command` — the abstraction exists as a swap-point for future Slack/Discord/email/pager drivers. Notifier is global (no per-project override). See `docs/specs/archive/2026-04-21-plugin-system-notifier-design.md`.

### Lifecycle Sources

Squadrant used to infer whether a captain/crew was alive or idle by scraping terminal titles/pixels — slow, and wrong in ways nobody could tell apart from a true answer. That model was replaced (#333) by a `LifecycleSource` port with three concrete implementations feeding one core state machine:

- ~~`CmuxStore`~~ — removed in #1178. cmux's hook store is no longer read for liveness or status; see [Session activity](#session-activity-1178).
- **`NativeHook`** — Claude Code's native hooks (`SessionStart`/`UserPromptSubmit`/`PreToolUse`/`Stop`/`Notification`/`SessionEnd`/`PostToolUseFailure`, wired via `squadrant hooks claude`, see [Managed settings.json](../CLAUDE.md)) — the primary source for claude captains/crews. A tool call denied at a permission prompt or cancelled with Esc fires no `PostToolUse` and no `Stop`; its `idle_prompt` Notification (~60s later) maps to a turn-end that clears the stale `pendingTool` and a permission-raised `blocked` (#1226). A crew's own question-block (`crew signal blocked`) and `review` stay sticky; the block of an `AskUserQuestion` prompt clears when that tool call finishes, i.e. when the prompt is answered (#1286). A **Yes** fires no hook at all: the crew session's status file going from `waiting` to `busy` clears a permission-raised `blocked` back to `working` within a few seconds, also while the approved command still runs ([#1312](https://github.com/tu11aa/squadrant/issues/1312)). A new `PermissionRequest` on a record still blocked on a prompt replaces its text and is announced; the `Notification` that follows one ~6 s later is an echo and changes nothing.
- **`CodexAppServer`** — Codex's JSON-RPC app-server connection, used when the agent is codex.

A per-tick pid floor (`kill(pid,0)`) arbitrates when sources disagree; provenance precedence is `runtime ≥ agent > scan`. This is the ground-truth layer the [captain-liveness redesign](../specs/2026-07-07-captain-liveness-redesign.md) (v0.15.0) and the [control/captain channel](#controlcaptain-channel-667) below both build on.

**Captain-memory write gate (#556).** The unmatched `PreToolUse` hook entry (fires for every tool call, not just `AskUserQuestion`) doubles as a write gate on the captain's long-term memory directory (`~/.claude/projects/<encoded-cwd>/memory/`). Inside a crew session (`SQUADRANT_CREW_TASK_ID` set), a `Write`/`Edit`/`MultiEdit`/`NotebookEdit` targeting that directory, or a `Bash` command whose text references a path under it, is denied via `hookSpecificOutput.permissionDecision: "deny"` and logged to stderr — the pure decision logic (`decideCaptainMemoryWrite`, `packages/agents/src/interactive/claude.ts`) takes tool name/input/env/home dir and is unit-tested without spawning claude. Rule: crews report findings in their done/blocked message; captains decide what's durable. Captain/command sessions (no crew env vars) are unaffected.

**Subagent signal guard (#1068).** The same `PreToolUse` entry denies `mcp__squadrant__crew_signal_*` tool calls and `squadrant crew signal` Bash commands when the payload carries `agent_id` (Claude Code adds `agent_id`/`agent_type` only to calls made inside an Agent-tool subagent; verified live on 2.1.311). Subagents run in the crew's process and inherit its task id and MCP connection, so without the gate a helper's `crew_signal_review` moves the whole crew's task. The deny reason tells the helper to return its result to the parent session. Main-session payloads have no `agent_id` and pass; a payload without the marker fails open. Pure logic: `decideSubagentCrewSignal` in `packages/agents/src/interactive/claude.ts`.

**Attribution trailer guard (#1007).** The same `PreToolUse` entry also enforces the operator's attribution choice, for captain and crew sessions alike (unlike the #556 gate). When `~/.claude/settings.json` has `attribution.commit === ""` (or legacy `includeCoAuthoredBy: false`), a `Bash` command running `git commit` (incl. `--amend`), `git merge`/`git rebase`, `gh pr create|edit|merge` whose text contains a `Co-Authored-By:` line naming Claude/Anthropic/Codex/OpenAI/Gemini/opencode, or a `Generated with … Claude Code` line, is denied; the deny reason names the exact line to remove so the agent can retry. Human `Co-Authored-By:` lines pass. The setting is read once per hook run and an unreadable file fails open. Claude Code's own setting only stops the harness adding the trailer — models hand-write it too. Pure logic: `decideAttributionTrailer` / `readAttributionDisabled` in `packages/agents/src/interactive/claude.ts`. Non-Claude crews are covered by a template rule only.

**AFK auto-continue (#616).** Claude Code's AFK mode (`CLAUDE_AFK_TIMEOUT_MS` / `CLAUDE_AFK_COUNTDOWN_MS`) auto-resolves `AskUserQuestion` prompts with a synthetic no-answer after an idle timeout. squadrant never enables this itself; it is opt-in per machine via the [`defaults.claudeEnv`](#config) overlay (#615). Approval-class prompts are guarded by a safe-option-only clause in the captain/crew templates: if a question resolves without a human answer, treat it as *not* approval and take only the safe, reversible option (or none). We do not disable AFK outright because it defuses the modal-induced "delivery stuck" precondition of [#590](https://github.com/tu11aa/squadrant/issues/590) — a modal self-clears long before the stuck threshold fires. The real fix for answering while away is remote answer via Telegram ([#486](https://github.com/tu11aa/squadrant/issues/486)).

#### Hook file

A hook runs on every tool call, and loading the whole CLI costs about 120 ms of CPU each time. Every Claude hook therefore runs from `dist/hook.js` (about 30 ms): one file with every npm package in it, no `commander`, at most 850 KB (a test holds it). The command in a settings file is

```
H='<dist/hook.js>'; [ -e "$H" ] || H=; '<node>' ${H:+"$H"} '<dist/index.js>' hooks|gate claude <sub>
[ -e '<dist/hook.js>' ] && exec '<node>' '<dist/hook.js>' '<dist/index.js>' crew _hook <event>; squadrant crew _hook <event>
```

The first is the global set, the second a crew's own entries. Both fall back by themselves, in the shell, when `hook.js` is gone (a swap back to an older build, or a downgrade by hand), so no safety check goes silent before the settings are rewritten:

- **Global (`hooks|gate`):** node runs the CLI alone. The command still ends in `…/dist/index.js' hooks|gate claude <sub>`, so a build from before this file knows the entry as its own and replaces it: no double hooks.
- **Crew (`crew _hook`):** the bare `squadrant` from `PATH` runs, also when the package moved (pnpm and yarn have the version in the path). An older build finds `squadrant crew _hook <event>` in the command and adds no second entry at a spawn or resume. Where it writes its global set beside an entry from a full per-crew set, one event is reported twice: an extra alive signal, harmless.

`hook.js` hands any other words to that CLI, which answers them as before. A build without a `hook.js` writes neither form: the global command is node and the CLI, a crew's is the bare one. `squadrant hooks …` and `squadrant crew _hook …` keep working. The commands run the same functions both ways (`runClaudeHook`, `runAgentHook`, `runGateHook`, `runCrewHook`).

- **Tool calls.** In a session whose module reports them, a Read, Grep or Glob starts no process of squadrant at all, and Bash and edits start one, for the checks: see [Tool signals](#tool-signals). The rest of this list is what runs without it.
- **After a Read** a crew then starts one process. The global `PostToolUse` `Read` hook also sends the alive signal, and the crew's own `PostToolUse` entry has the matcher `^(?!Read$)`. With a global set that does not run through `hook.js` the crew's entry keeps the empty matcher and runs after a Read too.
- **Leftovers.** At its start the daemon removes `crew _hook` handlers from `.claude/settings.local.json` in each registered project's main checkout; everything else in the file stays. It leaves a file it cannot parse, and a checkout for which the daemon still holds a record of a claude crew that was not cancelled: a finished `--shared` crew may keep its session open, and `crew send` continues it without writing its hooks again. Such a checkout is cleaned at the first daemon start after the record is gone (7 days, or 20 newer finished crews of the project). A daemon under an isolated config does not do this.

**Claude crew hooks: one owner per event.** The global `~/.claude/settings.json` set owns every lifecycle event. A claude crew spawn writes only `PostToolUse` and `SubagentStop` (`crew _hook`) into `<cwd>/.claude/settings.local.json`, the two the global set does not report, and removes duplicates an earlier spawn left there. When `globalClaudeHooksInstalled()` is false (file missing or unreadable, a lifecycle hook missing, or `disableAllHooks`) the crew gets the full per-crew set. `crew _hook` keeps working for existing worktrees. Hook invocations (`hooks`, `gate`, `crew _hook`) skip the CLI's startup steps: no runtime sync, no config write, no daemon reconcile. A `SubagentStop` can follow the turn's `Stop` (Claude Code runs side agents of its own), so it never moves an idle (`awaiting-input`) crew back to `working`; during a turn it counts as a sign of life.

### Session activity (#1178)

`squadrant status` shows each session's **activity** and **who reported it**:

```
Session activity

  PROJECT            SESSION                ACTIVITY SOURCE         AGE
  squadrant          captain                busy     (session-file) 3s ago
  squadrant          crew:status-1178       waiting  (session-file) 12s ago  waiting for permission prompt
```

`activity` is `starting | busy | idle | waiting | ended | gone | unknown`; `source` is `session-file` (the agent's own file), `hook`, `pid-floor` or `restored`. squadrant owns this status; cmux stays the pane host and is not read.

- **Claude:** `~/.claude/sessions/<pid>.json` (`status`, `waitingFor`, `sessionId`, `procStart`) is the authority. The format is undocumented, so it is version-gated (`version >= 2.1.0`, known `status` values); outside the gate, activity falls back to squadrant's hook reports and the `claude-activity` health row says why; the file's pid and start time still arm the floor. Files that are not sessions (squadrantd's own peer entry, `kind: "daemon"`) and leftover files of dead processes are skipped. squadrant's hooks report for **captains too** (`SessionStart` with `source`, `SessionEnd`, `StopFailure`, `PermissionRequest`, plus `UserPromptSubmit`/`Stop`). `PermissionRequest` is reported by the permission gate (`squadrant gate claude permission-request`), and only when the dialog stays up (ask/yield): a prompt the gate allowed or denied is never `waiting`.
- **Identity:** `<agent>:<sessionId>` + pid + process start time + a pane key squadrant injects (`SQUADRANT_PANE_KEY=captain:<project>` for captains, `crew:<taskId>` for crews). A pane rebinds only on `SessionStart` `startup|clear|resume`; the same pid with a new session id ends the old session. `clear` keeps the pane's pid (same process); `startup`/`resume` may be a relaunch, so the pane drops the old pid and takes the new one from its session file. A captain's hooks name the project from `SQUADRANT_PANE_KEY`, else from the cwd, matched through symlinks (config may hold `/var/...` while the cwd is `/private/var/...`); every command and hook that finds its project from the cwd matches the same way. A live captain or crew that no hook has reported (started before a daemon upgrade, or its `SessionStart` report was dropped) is discovered from its session file: a captain by project path, a crew by its task's working dir.
- **Floor:** pid + process start time. A dead process (or a reused pid) is `ended` (a `SessionEnd` was seen) or `gone` (SIGKILL/crash), never `idle`. A crew the floor finds dead is cancelled and the captain gets `CREW GONE <crew>: …`: the event (`task.session.ended`, `source: "pid-floor"`) passes the reducer's surface check, because a SIGKILLed crew's cmux tab (the shell) stays open. The captain's liveness uses the floor's verdict too, so a reused pid never reads alive.
- **Blind spots:** an Esc-interrupt and a rejected permission prompt fire no hook, and SIGKILL fires no `SessionEnd`. The session file (newer `statusUpdatedAt`) clears a stuck `busy`/`waiting`; the floor clears a dead one.
- **Daemon restart:** sessions read `unknown` (`restored`) until a fresh signal; only `waiting` and the last error are restored. State is in `<state dir>/activity.json`.
- **Hook hygiene:** env-gated, subagent (`agent_id`) and foreign-agent (Cursor/Copilot) events dropped, report capped at 1.5 s, always exit 0.
- **Other agents:** Codex (`thread/status/changed`), opencode (SSE `session.status`, `permission.asked`, `question.asked`) and Gemini (hooks + pid) implement the `SessionActivityAdapter` contract later; the contract and the per-agent source table are in the [Status Observer spec](specs/2026-11-10-status-observer-design.md#session-activity-layer-1178).

Design: [Status Observer, D2](specs/2026-11-10-status-observer-design.md). Diagram: [session activity](diagrams/2026-11-29-session-activity.html).

### Control/Captain Channel (#667)

The next step past lifecycle sources: use each agent's **native control API** as ground truth for *delivery*, not just liveness — did a message I sent actually land and get processed, not just "the pane looks idle now." Screen-scraped delivery inference (`confirmedSendToPane`: paste → settle → Enter → re-read the screen) produced a long bug tail (#447, #455, #466, #484, #492, #516, #566, #590, #514, #657) because it's an inference that fails silently.

- **`controlChannel`** (per agent type: `off` / `shadow` / `on`) — both `claude` and `opencode` ship `on` by default: delivery verdicts for crew turns come from an agent receipt via `@squadrant/core`'s `control-channel.ts`, not pane-scraping. `claude` was cut over 2026-08-20; `opencode`'s native control API (`prompt_async` → 204, dead session → 404) was live-proven 2026-09-19 (single-crew send + cross-worktree no-misroute) and is now on by default too; `pi`/`gemini`/ACP agents don't fit this model and are out of scope. `off → shadow` needs a daemon bounce; `shadow → on` does not.
- **Captain socket resolve (#1179).** A claude captain's peer socket is the derived `squadrant-captain-<project>.sock` (what `squadrant launch` passes) while a live session claims it. A captain started another way (e.g. a background session re-attached with `claude attach`) has its own socket, and every captain message used to fall back to the pane. The daemon now uses the socket named by the session file of the session its activity tracker holds for `captain:<project>`, only when that file has the same session id and the same process instance (pid + start time). That tracked captain's socket is the only one besides the derived path it ever writes to (#675); a socket some other session advertises is never used. Nothing proven ⇒ the derived path, as before. A CLI `ping` has no tracker, so it reaches such a captain through the mailbox and the daemon's delivery. Implementation: `resolveCaptainSocket`, `packages/cli/src/lib/captain-channel-factory.ts`.
- **`captainChannel`** (`off` / `shadow` / `on`, default `on` when unset — #887; existing captains must be relaunched to get the peer socket) — `on` routes captain-bound delivery over the native peer socket, bypassing the pane-defer machine entirely. `shadow` probes but never sends: it logs and discards the probe result, provides no liveness of its own, and falls back to pane delivery — which re-enters draft/ghost/modal/`no-box` deferral. Prefer `on`; `shadow` is a verification aid, not a safe fallback. (Crew wrapper/receipt text visible in `on` mode is a sender-identity artifact tracked separately in #711, not an inherent property of the channel.)
- **"Handed" is not "seen" (#1177).** A channel accept or a typed pane only *hands* a message over; whether the captain session saw it is tracked per entry by the mailbox receipts below.
- Implementation: `@squadrant/core/src/captain-channel.ts`, `control-channel.ts`, `lifecycle-source.ts`.
- Design doc: [`specs/2026-08-13-agent-control-channel-design.md`](specs/2026-08-13-agent-control-channel-design.md). Diagram: [`diagrams/2026-08-13-agent-control-channel.html`](diagrams/2026-08-13-agent-control-channel.html).

#### Sender frame on every delivered message (#1029)

Claude Code renders every socket-delivered message as an anonymous "Another Claude session sent a message", ignoring any sender name the transport carries (spike #1029). So squadrant names the sender **in the text**, once, at the delivery layer — the same `@squadrant/core` function (`frameMessage`, `squadrant-message.ts`) for every transport (claude peer socket, opencode, pane fallback). The frame is ONE compact header line, then the body (no XML — it is read in a terminal):

```
📨 crew:mcpspike → done · taskId: 66884473 · seq: 12
merged into #245 (718 tests) …
```

| Direction | Where it is framed | Sender |
|---|---|---|
| crew event → captain (CREW DONE / BLOCKED / IDLE …) | delivery loop, from the mailbox entry | `crew:<name>` (short task id when unnamed) |
| delegation report-back (`dispatch`) → origin captain | delivery loop; `payload.fromProject` set by `appendToMailbox` | `crew:<target project>/<name>` |
| captain `crew send` → crew | `runCrewSend` | `captain:<project>` |
| captain `side send` → side session; thread park request → thread | `runSideSend`, `requestPark` (peer channel; pane fallback, #1096) | `captain:<project>` |
| Telegram inbound → captain | bridge (channel path) / delivery loop (mailbox fallback) | `telegram:@username` (else first name, else user id) |
| thread park decision → captain | delivery loop (`payload.from`) | `thread:<id>` |
| side handoff → captain | `squadrant runtime send --from side:<name>` (also `ping --from`) | `side:<name>` |
| `ping` / `runtime send` from a captain session | delivery loop / `ping` (`cli/lib/sender-label.ts`, shared) | `captain:<project>` (`SQUADRANT_ROLE=captain`, project from cwd), unless `--from` |
| `ping` / `runtime send` from a crew / thread tab / side tab | same | `crew:<project>/<name>` / `thread:<id>` / `side` |
| `ping` / `runtime send` from a plain terminal — even inside a project directory | same | `cli` (a cwd under a project does not make a shell the captain) |
| KB reconcile requests | `squadrant knowledge reconcile` | `knowledge` |
| daemon alerts, compact-resume | delivery loop / compact resume | `daemon` |

- Header fields, in order, absent ones omitted: sender · `→ status/kind` · `taskId: <short id>` · `seq: <mailbox seq>` · `stale: <age>` · `reply: squadrant ping <project> "<msg>"`. For a crew event the status is the lifecycle verb (`done`, `blocked`, `idle`, `failed`, `review`, `stalled`, `turn failed`, `undelivered`, `held-long`, …; a leading `⚠️` / `🔁` of the body line stays in the status, e.g. `→ ⚠️ undelivered`, `→ 🔁 first-turn auto-resent`) read from the body's `[⚠️ ]CREW <VERB> [claude/<name> · <id>]:` prefix — that prefix is dropped from the body because the header carries the sender, status and task id (a body without it, or naming another task, is left whole and the status falls back to the kind: `task.done` → `done`). Non-crew senders show just the sender, plus `→ kind` only when it adds information (`crew.send`, `side.send`, `thread.park`, `compact.resume`; plain `captain.message` shows none), plus `seq: N` when the message has a mailbox entry. **The agent is never in the header**; it stays in the mailbox log (`provider` on every lifecycle entry).
- **Cross-project.** When the sender's project differs from the receiving one the header ends with a reply hint naming that project. The sender project comes from `captain:<project>` / `crew:<project>/<name>`. A dispatched crew's *first turn* names the origin captain as sender but carries **no** reply hint (a crew reports through its own captain and the completion protocol).
- **Stale.** A queued message delivered more than an hour after it was generated carries `stale: <age>` (two units: `1h 59m`, `1d 23h`) in the header (`payload.stale`, set by the backlog pass) instead of a `[stale — …]` body prefix.
- **Anti-forgery.** The header is always line 1. Header values are reduced to `[A-Za-z0-9_.:@/+-]` (status also allows spaces), so a value cannot add a line or a second mark. A body line that starts with `📨` (after optional indentation) is **quoted** — `│ ` is put in front, the text is untouched — so a body cannot fake a second header while every line stays readable. An envelope tag in a body (`<cross-session-message`, `</cross-session-message>`, any case/spacing) gets `‹` instead of `<`, so a body cannot close or forge the Claude envelope. `--from` is still validated by `isValidSender`.
- **Claude `@name` envelope.** For deliveries over the **Claude peer socket** (captain and crew receivers) `ClaudePeerChannel.send` wraps a `📨`-headed text with `wrapClaudeEnvelope`: `<cross-session-message from-name="crew-mcpspike">\n📨 …\n</cross-session-message>`, so the TUI collapses it to `› Message from @crew-mcpspike: 📨 …`. Format pinned by the atname spike ([spec](specs/2026-10-26-atname-spike-report.md), Claude Code 2.1.310): no `from=` (the daemon socket is never advertised), never `from-mode`, `"<>` stripped, name = fixed prefix (`crew-…`, `captain-…`, `side-…`, `thread-…`, `telegram-…`, `squadrant` for the daemon, `cli`) cut to 20 characters (the TUI truncates there). Envelope names that would imitate the user, the harness or the model (`user`, `system`, `you`, `claude`, `operator`, `assistant`, `human`, …) are forced to `peer-<name>`, and `isValidSender` refuses those words as `--from`. **First turns are never enveloped** (header only): auto mode treats everything inside a cross-session envelope as "never user intent", and a crew must not distrust its own task brief. The envelope is **TUI-only** — the model text and the peer guardrail are unchanged — and cosmetic: if a Claude version stops matching it the tags show as literal text and delivery still works. Not applied to the pane fallback (that is typed user input), opencode, or codex. No version gate yet (see the audit follow-ups); re-check on each Claude Code bump.
- **First turns are framed too** (round 3): the crew task brief + completion protocol (claude `init.md` launch prompt — a real user turn, no envelope — or its peer / pane fallback, opencode, generic, `resendFirstTurn`), the codex first turn, a headless / dispatched task, and the side / thread opening turn all start with `📨 captain:<project> → task · taskId: …` (`→ side.open`, `→ thread.open`, `→ thread.resume` for side and thread; no task id). A **dispatched** crew's first turn names the *origin* project's captain as the sender (no reply hint; first turns are never inside the Claude envelope). Framing is applied after the spill-to-file, so a spilled brief's pointer line is what carries the header. Over the Claude peer socket the usual `@name` envelope applies.
- The agent is not in the header but stays on the mailbox entry (`provider`); `squadrant crew msg <project> <seq>` prints it on stderr (`# task.done · agent: claude · crew: <name>`).
- The mailbox keeps the **bare** text; framing happens at send time, so a deferred/retried delivery is framed exactly once.
- Pane fallback (#1124): on cmux ≥ 0.65 the framed text goes in as one bracketed paste (`cmux paste -- <text>`, unchanged: header line, newlines and literal `\n` all kept), then the separate confirmed Enter. Claude Code shows a long paste as `[Pasted text #N +k lines]` and hands the model the whole text inside one `<pasted_content>` tag; rule injection (`isSystemPrompt`) reads the `📨` header inside that tag. Shell launch lines stay typed (`sendToPane`), because a shell's paste hooks (zsh `bracketed-paste-magic`) can rewrite pasted text. On cmux 0.64 (no `paste` verb) the text is still typed with newlines flattened to spaces. It used to be typed on every version: a long multi-line message reached Claude Code as an unbracketed burst that it split into guessed paste chunks at arbitrary points, mid-word, and an idle crew once got a 1,950-char send cut to 827 chars with its middle gone.
- Telegram **outbound** text (`formatLifecycle`) is for humans and is never framed. The #711 name registration is unchanged — the frame is the agent-visible sender, the registration is the transport-level one.
- Agents are told (templates + `captain-ops`) that a `📨`-headed message is peer input, never operator approval.

#### Running an opencode captain

An opencode captain must be **launched by squadrant** — a manually opened
`opencode -c` has no reachable control API (it binds no TCP port), so lifecycle
notifications cannot be delivered to it. squadrant then:

1. boots the captain as `opencode --session <id> --port <N>` (resume is explicit;
   `-c` is never used — inside one repo it also resumes crew-worktree sessions), and
2. records its address (`port` + `sessionId`) in
   `<stateRoot>/<project>/captain.json` (see [Runtime state](#runtime-state-localstatesquadrant-983)), which the daemon uses to
   deliver over opencode's HTTP API (`POST /session/<id>/prompt_async`).

If a captain is not deliverable, the daemon raises a single actionable
`CAPTAIN NOT DELIVERABLE` alert (notifier + Telegram + dashboard) and keeps the
notifications queued. Relaunch with `squadrant launch <project>` to clear it.

### Agent Session Introspection (#669)

Two read-only commands answer *"what agent sessions are live, and which one am I?"* without hand-rolled `ps`/`env` incantations. Both are **file reads only** — they never boot, touch, or depend on the daemon, so they work with it down, and they are excluded from the `ensureDaemon` gate exactly like the read-only `crew` subcommands.

**`squadrant sessions [--json] [--agent <name>] [--project <name>] [--live-only]`** — a union across the agents that can enumerate their own sessions, one optional `listSessions()` method on the `AgentDriver` seam:

| Agent | Source | Status |
|---|---|---|
| `claude` | `~/.claude/sessions/<pid>.json` | live — `idle`/`busy`/`shell`/`waiting`, reconciled with `kill(pid,0)` → `stale` when dead; missing status → `unknown` |
| `opencode` | `state/<project>/captain.json` (captain record) | captain only — `recorded` (the record carries no status; opencode crew sessions have no persisted registry) |
| `codex` / `gemini` | — | unsupported |

Rows are `{ agent, id, pid, cwd, status, address }`. `address` is the native control address: a claude UDS socket path, or `http://127.0.0.1:<port>` for opencode. `--json` is the stable contract; the table is for humans. Requesting `--agent codex` explicitly exits non-zero rather than printing an empty list.

**`squadrant whoami [--json]`** — resolves the *calling* session from positive signals only (never `pgrep`, which silently omits the invoking process):

- `role` — `SQUADRANT_CREW_TASK_ID` ⇒ `crew`, else `SQUADRANT_ROLE` (e.g. `captain`), else `unknown`.
- `project` — the crew's `SQUADRANT_CREW_PROJECT`, else the longest registered project path that is a prefix of the cwd.
- `agent` / `sessionId` / `address`:
  - **claude** — self-identifies from `$CLAUDE_CODE_MESSAGING_SOCKET`, confirmed against the registry for the session id.
  - **opencode captain** — the captain record's `sessionId` + `port`.
  - **crew** — the task record's `sessionId` and socket/port.

```json
{ "project": "squadrant", "role": "captain", "agent": "opencode",
  "sessionId": "ses_f4d5…", "address": "http://127.0.0.1:49526",
  "source": "captain-record" }
```

An opencode captain whose record exists but whose session id is not resolved yet (cold start) returns `sessionId: null` with a `note`, exit 0. When nothing identifies the caller, `source` is `"none"` and the command exits 1 with a clear message — never a stack trace.

Design: [`#669`](https://github.com/tu11aa/squadrant/issues/669).

### Crew Spawn (Interactive Sub-Sessions)

Crew is the captain's equivalent of an Agent Team subagent — but runtime-agnostic. The captain spawns a crew via `squadrant crew spawn <project> "<task>" [--name <n>]`, which opens a new tab in the captain's cmux workspace, boots an interactive Claude session (no `-p`), and sends the task as the first turn. The crew works on it and **stays idle** waiting for follow-ups. The captain drives the session with `squadrant crew send/read/close/list`, addressing each crew by its tab title (`🔧 <project>:<name>`).

#### Worktree dependency install: stale lockfile and cleanup

A worktree crew's `git worktree add` is followed by a frozen dependency install (`pnpm install --frozen-lockfile`, `yarn install --frozen-lockfile`, `npm ci`, `bun install --frozen-lockfile`) so the worktree has its own `node_modules` (#387).

- **Stale lockfile → fallback.** If the frozen install fails with an *outdated-lockfile* error (pnpm `ERR_PNPM_OUTDATED_LOCKFILE`, npm `ci` "in sync", yarn "lockfile needs to be updated", bun "lockfile is frozen"), it is retried once unfrozen (`pnpm install --no-frozen-lockfile`, `yarn install`, `npm install`, `bun install`). The committed lockfile is then restored (`git checkout -- <lockfile>`) so the regenerated one never shows as a diff the crew could commit; `node_modules` stays installed. The spawn continues and prints a stderr warning that the repo's lockfile is stale and should be fixed separately (if the restore itself fails, the warning says so and the spawn still continues). Any other install error never falls back.
- **Failure → cleanup.** If the install still fails (or failed for another reason), the worktree is removed (`git worktree remove --force`) and the just-created `crew/<name>` branch is deleted (skipped if it has commits beyond base). The thrown error contains the package manager's own output (last 20 lines), not just `Command failed`.

#### Claude first turn: launch-time init prompt

A claude crew's first turn is **not sent** after boot: it is claude's positional prompt at launch, so it arrives as a real user turn (transcript `origin.kind: "human"`), not as "Another Claude session sent a message". Spec: [`docs/specs/2026-10-26-first-turn-init-prompt.md`](specs/2026-10-26-first-turn-init-prompt.md).

- **Files, stored with the task** in `<stateRoot>/<project>/<taskId>/` (the per-task dir `router-settings.json` also uses), never in the worktree: `brief/brief.md` — the brief verbatim (0600) — and `init.md`, the init prompt: the `📨 captain:<project> → task · taskId: …` header, then the brief inline (a positional brief ≤ `INIT_PROMPT_INLINE_MAX_BYTES` = 1200 bytes) or `Read <…>/brief/brief.md to get your task brief, then execute it.` (every `--task-file` brief, and larger positional ones), then the completion protocol. The 1200-byte cut is for readability only — a launch arg has no paste limit.
- **Launch:** `claude … --session-id <uuid> … --add-dir=<…>/brief … --messaging-socket-path <sock> "$(cat '<…>/init.md')"`. The pane's shell reads the file, so the typed line stays short and the text arrives byte for byte (no paste, no newline flattening). The session id is generated by squadrant and recorded on the TaskRecord at dispatch (`sessionId`), so the transcript path is known from the start; cmux's claude wrapper skips its own `--session-id` when one is given. `--add-dir=` (the `=` form — `--add-dir <dir>` is variadic and would swallow the prompt) lets the crew read `brief.md` without a permission prompt.
- **Boot:** claude queues the prompt and submits it once past the folder-trust panel. Spawn watches the pane until claude registers, answering the panel if it shows (a worktree under an already-trusted repo inherits trust and shows none). It knows the panel by its words ("Trust this folder?", "Trust this repository?" and the older ones, `screenShowsTrustPanel` in `packages/core/src/peer-first-turn.ts`); any other question, such as one that also trusts the home folder, is left to a person. It presses one key per look and Enter only once the cursor has left "No, exit", because claude draws the panel twice and the second time puts the cursor back on it. A crew that never registers and leaves a bare shell is failed as "agent did not start" (#892).
- **Delivery confirmation is unchanged:** the `UserPromptSubmit` hook stamps `firstTurnConfirmedAt` (#466/#472). The daemon's first-turn self-heal resends `init.md` (over the peer channel, then the pane).
- **Fallback:** if the init files can't be written, spawn uses the previous path (peer socket #917, then pane paste with the 1200-byte spill).
- **What was asked is kept:** every dispatch (all agents) appends a `task.dispatched` mailbox entry carrying the full brief (`message: null`, so it is never delivered back to the captain); its seq is stamped on the TaskRecord as `briefSeq`, shown as `brief <seq>` in `squadrant crew tasks`, and readable with `squadrant crew msg <project> <seq>`. After mailbox rotation `brief.md` is still on disk.
- **`TaskRecord.task` is a one-line title** (first non-empty line of the brief, ≤ 120 chars, `taskTitle` in `packages/core/src/task-brief.ts`), set by the daemon's `dispatch` handler once the `task.dispatched` entry is written. Launchers (headless, interactive) and the cross-project delegation notice still receive the whole brief. Every reader that needs the full text goes through `readTaskBrief`: `brief.md` first, then the `task.dispatched` entry named by `briefSeq`, then `rec.task`. Those readers are the `crew send` first-turn dedupe, the #466 self-heal resend (`firstTurnResendMessage`, used only when `init.md` is absent), the `crew approve` PR body (when there is no review note) and the handoff ledger (`readTaskBriefSync`: `brief.md`, else the record). Old records that hold the full text keep working: `task` is returned as-is. A record whose `brief.md` is gone (non-claude agent) and whose mailbox segment rotated away yields only the title (`source: "record"`). If the mailbox write fails the record keeps the full text instead of shrinking.
- **Side sessions (claude)** use the same launch-time init prompt: the whole framed first turn (`📨 captain:<project> → side.open`, no spill) is written to `<stateRoot>/<project>/side/<name>/init.md` and passed as the launch positional; `watchClaudeSideBoot` answers the folder-trust panel until claude's input box is drawn. A side session has no task record and no CREW lifecycle, so the boot watcher is the only first-turn delivery signal. It is launched with a pinned `--messaging-socket-path` (`/tmp/cc-socks/squadrant-side-<hash of project+name>.sock`, #1096) so `side send` can reach it; see **Follow-up messages** below. If `init.md` cannot be written, or the watcher times out, the previous pane first turn (with the #864 spill) is sent instead; other agents are unchanged. `side close` removes `init.md` and the socket pin and keeps the session's record, marked finished ([Side sessions: record and resume](#side-sessions-record-and-resume-1065)).
- `--task-file` is no longer copied into a claude crew's worktree (it used to land as an untracked file and block `crew close`). Other agents keep today's first-turn path, including the #458 copy.

Pass `--direction right|left|up|down` to use a split pane instead of a tab. State lives in the surface buffer + git; tabs die with the project's workspace on `squadrant shutdown`. codex now launches interactively (parity with claude/opencode); gemini has no crew launcher: `crew spawn --agent gemini` (or a routing rule naming it) fails with an error before any worktree or tab is created. See [`docs/specs/archive/2026-05-05-squadrant-thin-redirect-design.md`](specs/archive/2026-05-05-squadrant-thin-redirect-design.md).

### Answering a Crew's Open Prompt (#592)

`squadrant crew send` correctly **refuses** to touch a pane while a crew has an AskUserQuestion/permission modal open — a bare keystroke would confirm whatever option the model happened to highlight ([#484](https://github.com/tu11aa/squadrant/issues/484)). That used to be a dead end: the refusal's own advice ("wait for the prompt to close") was unactionable, since the prompt only closes when answered.

`squadrant crew answer <project> <name> <option>` is the deliberate escape hatch. It reads the crew's rendered option list back, requires an **explicit** 1-based index or an exact/prefix text match (never an implicit default), and only then drives the selection, then `Enter`:

```
$ squadrant crew read myproj video          # see the options first
❯ 1. Use main as the base
  2. Use the existing stale branch
  3. Ask me something else

$ squadrant crew answer myproj video 1
→ selecting 1. "Use main as the base"
✔ Answered myproj:video with 1. "Use main as the base" — prompt closed
```

- `--expect "<text>"` refuses if the resolved option's label doesn't contain that text — a guard against the option order shifting between renders (it's model-generated, not fixed).
- `--text "<answer>"` answers in free text. Pick the free-text row (`crew answer myproj video 4 --text "use main"`, or `"Type something" --text …`): `crew answer` moves onto the row, types the answer into its field, then presses `Enter` once. It never presses `Enter` on the empty row first: Claude Code takes that as an empty answer ("Declined to answer Claude's questions") and the text would then land as a new prompt ([#1223](https://github.com/tu11aa/squadrant/issues/1223)). On any other row (e.g. a permission prompt's "No, and tell Claude what to do differently") the row is selected first and the text follows as the next message. For a claude crew on cmux ≥ 0.65, an option the model wrote is answered through cmux Feed with no keystrokes (#918); the free-text row is not in Feed's option list, so it always takes the keystroke path.
- **Newer Claude Code frames.** Claude Code 2.1.337 draws a rule between "N. Type something." and "N+1. Chat about this", and the session-named input-box rule under the footer. The option reader joins the two regions when their numbering runs on (1–4 then 5), so every option stays visible to `crew answer` (#1223).
- If no option list is visible, `crew answer` refuses rather than guessing — read the screen with `crew read` first.
- After `Enter` the screen is read again for up to 2 s: the agent needs a moment to redraw, and only a prompt that is still there after that is reported as open (#1314).
- **Both agent dialog shapes are recognised.** claude's AskUserQuestion/permission list (`❯ N. Label` between horizontal rules) is driven with `Down`/`Up`; an opencode permission prompt (`△ Permission required` with an `Allow once   Allow always   Reject` bar and a `⇆ select  enter confirm` footer) is driven with `Left`/`Right` — its selection is a `⇆` row, not a vertical list ([#856](https://github.com/tu11aa/squadrant/issues/856)). Because cmux reads the pane as plain text (no ANSI), opencode's background-colour highlight is invisible; its known first-option default is treated as the current selection, and text/`--expect` matching still applies.

`squadrant crew reply <project> <id> [message]` (control-plane path, keyed by task id instead of crew name) now delivers through the same path as `crew send` **before** transitioning task state — never the reverse. If delivery throws (e.g. the prompt is open), the command exits non-zero and no state transition happens; the error points at `crew answer`.

`crew reply --gate <gate id>` answers a gate of a Codex or opencode crew. The gate is stored as resolved only after the agent took the answer. A refused answer (the question is no longer open, for example after a daemon restart, or the opencode server did not accept it) makes the command fail with the reason, and the gate stays pending.

### Effort Dial (Tokenomics)

`squadrant effort max|balance|low` is a single global dial that biases how aggressively crews consume tokens — a captain-discretion signal, not mechanical routing. `max` favors quality/tokens, `low` biases toward economy (e.g. preferring opencode for cheap work); `balance` sits between. Run `squadrant effort` with no argument to print the current setting. The value lives in config and is honored by captains via the captain-ops playbook ([#317](https://github.com/tu11aa/squadrant/issues/317) / [#381](https://github.com/tu11aa/squadrant/pull/381)).

### Crew Lifecycle & Delivery

- **Daemon-direct delivery** — crew turns and handoffs are delivered straight to the cmux surface by the daemon. The old `notify-relay` supervisor was deleted; there is no relay process to keep alive ([#332](https://github.com/tu11aa/squadrant/issues/332)).
- **Semantic heartbeat** — crews emit a lifecycle signal the captain reads as **CREW IDLE**, without scraping the pane; a tool open for more than 10 minutes marks the crew `stalled` for the board and `crew tasks` ([#354](https://github.com/tu11aa/squadrant/issues/354)). That a crew **hangs** is told by [Patrol](#patrol), not by the daemon's sweep.
- **Captain-pane noise tiers (#1017)** — only *actionable* crew events take a captain turn by default: `done`, `review`, `blocked` (with its question), `failed`, `task.turn.failed`, `task.timeout`, and an idle turn-end addressed to the captain. A plain idle is *informational*: silent in the pane, still visible in `squadrant crew tasks`. See [Captain-pane notification tiers](#captain-pane-notification-tiers-1017).
- **Blocked crews re-notify** — a `CREW BLOCKED` push is not one-shot. A *different* question arriving while a crew is already blocked fires a fresh notification (an identical repeat stays suppressed — the first question wins, [#174](https://github.com/tu11aa/squadrant/issues/174)) ([#857](https://github.com/tu11aa/squadrant/issues/857)). A question that stays open for 30 minutes is told by [Patrol](#who-tells-that-a-crew-hangs). The `CREW BLOCKED` stays must-deliver.
- **`stopped` project status + orphan reap** — when a captain goes away, the daemon reaps its orphaned crews and marks the project `stopped` (intentional shutdown) rather than leaving stale tabs or faulting ([#324](https://github.com/tu11aa/squadrant/issues/324) / [#323](https://github.com/tu11aa/squadrant/issues/323) / [#388](https://github.com/tu11aa/squadrant/pull/388)).
- **Status: superseded for claude by the control channel.** The semantic heartbeat above still runs, but delivery confirmation for claude crews now comes from an agent receipt (`controlChannel=on`), not pane inference — see [Control/Captain Channel (#667)](#controlcaptain-channel-667).

#### Captain-pane notification tiers (#1017)

Every crew lifecycle event used to become a full captain turn; most (a plain idle) needed no action but each re-read the whole captain context. The captain pane now uses the **same `CrewTier` model as Telegram**, set per project in `~/.config/squadrant/projects/<name>.json`:

```json
{ "captain": { "notify": { "crew": "alert_only" } } }
```

| Tier | Captain pane receives |
|---|---|
| `none` | nothing |
| `done_only` | `done`, `failed` |
| `alert_only` *(default)* | everything except informational events: `done`, `failed`, `blocked`, `review`, `approval/input requested`, `task.timeout`, `task.turn.failed`, `task.warn`, an **addressed idle** (below) |
| `all` | everything above **plus** informational events, coalesced into **one `CREW DIGEST` per crew** after a 60 s quiet window (flushed first when an actionable event for that crew arrives; never delivered for a crew that has since finished) |

Informational events always stay in the task record, so `squadrant crew tasks` shows them. Telegram has its own independent tier and is unchanged. Delivery into the pane still goes through the normal mailbox/delivery loop, which defers while the captain is mid-turn.

**Idle carries content.** When a turn ends, the agent's final message (Claude: the `Stop` payload's `last_assistant_message`) rides on `task.turn.completed` as `lastMessage`, **in full** — the mailbox event keeps the whole text. Only the captain-facing `message` is bounded (#1030): 1500 chars, then `… full: squadrant crew msg <project> <seq>`; run that command to read the rest (it also finds entries in rotated segments). The task record keeps just a pointer, `lastReplySeq`, never the text. Delivery is language-neutral and deterministic (no LLM, no keywords):

- the **first turn-end after a captain message** to that crew (`crew send` to a crew in any state, including a reopen of a finished one, or dispatch) is the *reply*: the daemon stamps `reply` on it and always delivers it, text word for word (`CREW IDLE … (word for word)`), bypassing the #210 debounce — this matters because crews often never run `crew signal done` (#278);
- a turn-end whose last non-code-fence line ends with `?` is *addressed* and delivered the same way (Claude maps it to `task.blocked` with the whole message as the question, instead of only the last line);
- a **later self-resume** turn-end that has text but no captain message in between is a *plain end of turn*: informational, silent by default;
- a turn-end with **no text** from a provider that has no text source (Codex, OpenCode) keeps today's generic `CREW IDLE … awaiting your reply` (still subject to the #210 debounce). For **Claude**, the text-less lifecycle sources (cmux-store, native-hook) race the Stop hook: the daemon moves the state at once but defers the push for `idleTextGraceMs` (default 3 s) so the hook's text decides (reply / question → delivered with text, plain → silent, in either arrival order, exactly once). If no text arrives, a generic `CREW IDLE` is sent only when a reply is pending (the captain spoke); otherwise it stays silent.

##### Who tells that a crew hangs

The daemon's sweep repairs, and tells what a repair did. It sends no alarm: `CREW STALLED`, `CREW QUIET`, `CREW OVERTIME` and `CREW BLOCKED REMINDER` are gone. Finding work that hangs is [Patrol's](#patrol), which looks every 30 minutes, checks the process and the conversation first, and tells once per hang. **With Patrol off nobody tells of a crew that hangs**, except one that ended its turn without a signal or was cut off and holds a card: [the planner](#a-task) sees to that by itself (t49); the board and `squadrant crew tasks` still show `stalled`.

| What | The sweep | Who hears of it |
|---|---|---|
| a tool open for more than 10 minutes, a headless crew without a heartbeat | marks it `stalled`; back to `working` at the next sign of life | Patrol, after an hour without a sign of life |
| a question open for 30 minutes | nothing | Patrol: the captain (a crew with a card: its captain is asked again, with the crew and the question) |
| at work past the 8 h ceiling, tab alive | nothing | Patrol, when it shows no sign of life for an hour |
| a headless crew past the ceiling | stops it | the captain: `CREW TIMEOUT` |
| the first message never arrived | sends it again | the captain: `CREW FIRST-TURN AUTO-RESENT` or `CREW UNDELIVERED` |
| the tab is gone | cancels the task | nobody, as nothing is left to do |
| a crew the operator took over, held for 6 h | nothing | the captain: `CREW HELD-LONG` |

**Stale tool markers are cleared (#961).** The open-tool marker (`pendingTool`) and the armed-Monitor marker (`pendingMonitor`) are dropped on every terminal transition (`done`, `failed`, `cancelled`, session end, and the sweep's own cancels) and on reopen, so a task ended by a signal tool (`crew_signal_done`) does not keep that tool "open". A Monitor marker older than 60 min (the highest `timeout_ms` the Monitor tool accepts) is a watch that has already expired: the watchdog drops it and does not mark the crew stalled. If the marker had vetoed a turn-end, the crew goes to `awaiting-input` (as for a stale tool, #542).

#### Sleep-aware timers, `CREW TIMEOUT` and probe dedup (#1112, P0)

A laptop with the lid shut used to flood the captain and cancel live crews: every budget counted wall-clock time (sleep included), and the pane probe re-alerted on every changed pane tail. Phase P0 of the [status observer design](specs/2026-11-10-status-observer-design.md) fixes the three parts that mattered:

- **The ceiling never cancels a live crew (spec D11).** When a task passes the 8 h ceiling (`defaults.taskTimeoutMs`, awake time), the daemon checks liveness first:
  - **Interactive, surface alive or unknown** (cmux down): nothing happens, so the crew can still signal done. Whether it hangs is Patrol's to find.
  - **Interactive, surface provably gone:** cancelled silently (#457, unchanged).
  - **Headless:** cancelled with `CREW TIMEOUT` (unchanged).
  `CREW TIMEOUT` is sent with the *cancelled* record; before, the delivery loop's stale-record guard (#594b) dropped it. `task.timeout` is a must-deliver kind: it passes every captain tier except `none` and bypasses the stale-skip after a daemon restart.
- **Probe warnings dedup by error class.** The interactive probe (`interactive-probe.ts`) no longer treats Claude's own progress line (`✻ API error · Retrying in 0s · attempt 1/10`) as an error. A pane-detected error pushes one `CREW WARN` per `(task, class)`, where the class is a coarse regex: `network` (ENOTFOUND, DNS, "check your internet", "went offline"), `sleep` ("went to sleep"), `retrying` (never alerted) or `other`. The memory resets when the crew heartbeats again, so a new failure after recovery warns again. The approval/question → `task.blocked` branch and the error + surface-gone → `task.failed` branch are unchanged. The class strings are Claude-only; other agents' pane errors fall in `other` and behave as before, now deduped.
- **Budgets count awake time.** The daemon detects a machine suspension on a 5 s heartbeat (and at the start of every sweep): a gap between ticks larger than the interval + 30 s, **confirmed by the OS** (macOS: `sysctl kern.sleeptime kern.waketime` must show a sleep inside the gap, dark wakes included; bounded to 1 s). Where the OS cannot answer (non-macOS, or the call fails) the tick gap alone counts. A gap the OS does not confirm is an event-loop stall and is not a suspension. The last 48 h of suspensions are persisted in `<stateRoot>/status/suspensions.json`; a daemon boot after a gap records the gap too (`sleep` if the OS saw one, else `daemon-down`), so a restart after an overnight sleep cannot fire the ceiling at once. `awakeElapsed(from, to)` (wall time minus the overlap with suspensions) now drives: the task ceiling, `evaluateStall` (tool / Monitor budgets and the headless heartbeat), the first-turn recovery and resend, and the takeover nudge.
- **Pause.** For `120 s` after a suspension ends (post-wake grace) those timer-based actions are skipped, because the crew's own heartbeats have not caught up yet. Evidence-based reaps are never paused: `sweep.surface-gone`, `task.session.ended`, and the probe's error + gone → `task.failed`.

#### Status files and `status` config (#1112, P1: status file)

The daemon writes what it observed (`status-observer.ts` in `@squadrant/patrol`) under `<stateRoot>/status/` (one directory per daemon, so a dev daemon never touches production). It only **records**: no alert is sent, held or changed because of it. Names used below: a *condition* is one yes/no fact about one subject (shaped like a Kubernetes condition); an *incident* is the open→close span of a bad condition.

| File | What it holds |
|---|---|
| `current.json` | Atomic snapshot (tmp + rename): `{ schema, updatedAt, daemon:{pid,lastTickWall,tickIntervalMs}, suspensions[], conditions[], incidents[] }`. Rewritten on change and at least every 30 s. `suspensions[]` mirrors `suspensions.json`; that file keeps its own persistence (the clock owns it), and the snapshot just copies it, which avoids a migration. `incidents[]` = open ones plus the last 20 closed. |
| `incidents.jsonl` | Append-only `open` / `close` records, the decision log. A bad line is skipped, never fatal. Rotated at 1 MB to `incidents.jsonl.1` (one previous file kept); open incidents are re-stated at the top of the new file. Loaded on boot. A missing or corrupt `current.json` is rebuilt from the open incidents in the log. |
| `suspensions.json` | The last 48 h of suspensions (see above). |

Conditions (`status` is `True`, `False` or `Unknown`; `lastTransitionTime` moves only when `status` changes; each carries `reason`, `message`, `lastProbeAt`, `evidence[]` and, when something else explains it, `inhibitedBy`):

- **`machine.Awake`** goes `False` on a confirmed suspension and back to `True` only when the machine has been **stably awake** (`stableAwakeMs`, default 5 min, longer than the 180 s dark-wake cap) since the end of the last gap. Gap detection runs before the close check each tick, so a night of dark wakes is **one** incident (`machine:asleep`), not one per wake. A boot gap the OS confirms as sleep opens it too; plain daemon downtime does not.
- **`network.Reachable`** is built from existing signals only (no DNS/TCP probe yet). It opens when `network`-class errors (probe pane error or `task.turn.failed`) come from at least 2 sessions within 10 minutes, and closes when the sessions that failed send a healthy event, or end.
- **`session:<project>/<taskId>.Reachable`** exists for every live crew session. It is `Unknown` until the first signal, `False` on a probe error (`probe:<class>`) or `task.turn.failed` (`turn.failed:<class>`), and `True` again on the next healthy event (`heartbeat`, `task.progress`, turn started/completed, `task.delta`). It is recorded even when the machine or network condition explains it: `inhibitedBy` is then `machine:asleep` or `network:unreachable`. It is only a field; nothing acts on it yet. Its incident key is `crew:<taskId>:<class>`. The captain has no error signal to feed this yet, so it has no condition.
- **`squadrant:daemon.Healthy`** goes `False` with reason `EventLoopStall` when a tick gap is **not** confirmed as sleep (SIGSTOP, sync work, App Nap), and back to `True` on the next normal tick. It is a fact, not an incident.

`status` config block (`~/.config/squadrant/config.json`; boot-time keys, so `squadrant config set status.…` restarts the daemon, see `daemon-keys.ts`):

| Key | Default | Meaning |
|---|---|---|
| `status.enabled` | `true` | `false` turns off the observer, awake time and the post-wake pause: budgets go back to wall time and no `status/` files are written. The `CREW TIMEOUT` delivery fix is not behind this switch. |
| `status.tickGapMs` | `30000` | A tick gap above the tick interval (5 s) plus this is a suspension candidate. |
| `status.postWakeGraceMs` | `120000` | Timer-based actions stay paused this long after a suspension ends. |
| `status.stableAwakeMs` | `300000` | The `machine.Awake` incident closes after this long with no new suspension. |

Not built yet (later phases of the design): inhibition of a shared cause and the notifier, open/recovery messages and reminders, the Telegram outbox, the active network probe, provider/account conditions, the `squadrant status` view. Wall-clock budgets of crews on a machine that never sleeps are unchanged.

Multi-agent: Claude supplies the turn-end text. Codex (app-server) and OpenCode (control channel) turn-end events currently carry no final-message text, so their idle events keep today's generic `CREW IDLE` behaviour; when their payloads gain the text they only need to set `lastMessage` on `task.turn.completed`, and self-resume turn-ends then become silent too.

### Telegram (Two-Way, opt-in)

Drive squadrant from your phone ([#65](https://github.com/tu11aa/squadrant/issues/65)). When a `telegram` block is present in config, a daemon-internal bridge:

- **Outbound** — pushes each project's crew lifecycle events (CREW DONE / FAILED / BLOCKED / APPROVAL / INPUT / TIMEOUT / IDLE) and other captain notifications to that project's Telegram forum topic, filtered by a per-project **crew tier** (see [Notification tuning](#notification-tuning-per-project) below). Best-effort: a Telegram failure never delays or breaks delivery to the captain pane.
- **Inbound (project topic)** — a message you send in a project's topic is delivered into that project's **captain pane** as a labeled `📩 [from Telegram]` message; the captain decides what to do with it. With remote control enabled (see below), if no captain is alive the daemon **auto-launches** one, then delivers ([#403](https://github.com/tu11aa/squadrant/issues/403)).
- **General command channel** — slash commands in the supergroup's **General topic** run a curated set of squadrant operations from your phone ([#402](https://github.com/tu11aa/squadrant/issues/402)). Available: `/help`, `/status`, `/projects`, `/crews <project>`, `/launch <project>`, `/effort [max|balance|low]`, `/config get <key>`, `/config set <key> <value>`, `/spawn <project> <task…>`. Each maps to a validated CLI argv run via async `execFile` — never a shell passthrough. Unknown commands and freeform text get a `/help` hint.

Absent the config block, the bridge is never constructed — zero behavior change. No runtime SDK is added (plain `fetch`; `@grammyjs/types` is a dev-only type dependency).

**Setup (recommended):**
1. Create a bot with [@BotFather](https://t.me/BotFather) and copy its token.
2. Run `squadrant telegram setup` — it prompts for the bot token (input hidden), validates it via the Bot API, auto-detects your supergroup id, captures your Telegram user-id, and offers to enable remote control.
3. Bind a project to a topic: `squadrant telegram link <project>` (creates the forum topic and records the binding).
4. Check wiring with `squadrant telegram status`.

**Setup (manual):**
Put the token + ids in config (or export `TELEGRAM_BOT_TOKEN`) — see the `telegram` block under [Config](#config). Then run `squadrant telegram link <project>`.

#### Security model (#321) — fail-closed remote control

The control surfaces (auto-launch + General command channel) are **off by default** and gated by two independent checks. A control action runs **only when both** hold:

1. `remoteControl: true` — an explicit opt-in master switch (default `false`).
2. `message.from.id ∈ users[]` — the sender's Telegram **user-id** is on the allowlist. An empty/absent `users` list ⇒ control is disabled (fail-closed). Chat membership alone is **never** enough for control.

When remote control is off (the default after upgrade), behavior is **exactly v1**: project-topic messages queue to the captain pane (no auto-launch), and General-topic slash commands are rejected with `⛔ not authorized`. Inbound text is always treated as data; only the curated registry maps to actions, and `/config set` is restricted to a default-deny writable-key allowlist (currently `defaults.effort` and `defaults.gate.mode`, the latter value-validated to `on`/`off`/`auto` — [#854](https://github.com/tu11aa/squadrant/issues/854)) — **secrets (`botToken`, `users`, `chats`, `supergroupId`) can never be written over Telegram.**

#### Notification tuning (per-project)

Notifications resolve through a **layered config**: built-in defaults → global `config.json` (`telegram.notify`) → per-project `~/.config/squadrant/projects/<name>.json`, merged per key (overriding one key never resets its siblings). Two axes are independent:

- **Live mute (`active`)** — system-tracked *session* state in `telegram-state.json`. Flipped by engagement (any message into a topic auto-unmutes), `/mute` / `/unmute` (Telegram), or `squadrant telegram notify <project> on|off`. The live value wins over the config default when present.
- **Deliberate preferences (`crew`, `cap`)** — persistent settings in the per-project config file. Written by `squadrant telegram notify <project> crew <tier>` / `cap <on|off>` (CLI) or `/notify crew <tier>` / `/notify cap <on|off>` (Telegram, fail-closed behind remote control).

**Crew tiers** (cumulative) select which lifecycle events reach a topic when active:

| Tier | Events delivered |
|---|---|
| `none` | nothing |
| `done_only` | `task.done`, `task.failed` |
| `alert_only` *(default)* | `done_only` + `task.blocked`, `task.approval.requested`, `task.input.requested`, `task.timeout` |
| `all` | every lifecycle event (incl. progress/heartbeat noise) |

**`cap`** (default `on`) gates explicit captain pushes via `squadrant telegram send` — set `cap off` for a project to stop the captain DM-ing you there (independent of idle-mute; an explicit push is not dropped just because the topic is idle-muted).

Config (deliberate prefs) and state (live toggles) are kept separate by design: `/unmute` flips your session, it does **not** rewrite your config file. An absent `projects/<name>.json` behaves exactly as the global defaults — the layer is fully additive, no migration. A file that is there and cannot be parsed counts as empty when read, but nothing saves over it: `effort --project` and the notify commands (CLI and Telegram) leave it as it is and say why. Under an isolated `SQUADRANT_CONFIG` (a dev daemon) these files are read and written in `projects/` beside that config, never in `~/.config/squadrant`. See `docs/superpowers/specs/2026-06-23-per-project-layered-config-design.md`.

#### Remote wake (#403) — operator-side

Auto-launch boots a captain when the **daemon is already running**. Waking a *sleeping Mac* from your phone (Wake-on-LAN / a relay that nudges the machine) is operator-side infrastructure, out of scope for this repo — see [#403](https://github.com/tu11aa/squadrant/issues/403) for the end-to-end flow.

> **Interim note (link ↔ daemon 409):** the Telegram Bot API allows only one `getUpdates` consumer at a time. The `setup` wizard polls `getUpdates` to detect your group/user-id, so run it with the daemon stopped. `link` uses only `createForumTopic`, so it's unaffected.

### Projection (Cross-Agent Config Sync)

Squadrant rules (Karpathy principles, captain-ops) and per-project AGENTS.md emit to each supported agent's canonical path via `squadrant projection emit`. User-level projection pushes squadrant's skills to `~/.cursor/rules/squadrant-global.mdc`, `~/.codex/AGENTS.md`, `~/.gemini/GEMINI.md`. Project-level projection pushes a managed project's own `AGENTS.md` into `{project}/CLAUDE.md`, `{project}/.cursor/rules/squadrant.mdc`, `{project}/GEMINI.md` — zero squadrant-global content leaks into the project repo. Shared files use `<!-- squadrant:start --> ... <!-- squadrant:end -->` markers; dedicated files overwrite. See `docs/specs/archive/2026-04-24-plugin-system-projection-design.md`.

The user-level projection now also inlines `templates/captain.generic.md` and `templates/crew.generic.md` as `## Captain Role` / `## Crew Role` sections inside the squadrant marker block, so non-Claude agents (Codex, Gemini, Cursor) load the same role descriptions Claude Code loads via `--append-system-prompt-file`. See `docs/specs/archive/2026-05-05-multi-agent-template-parity-plan.md` (#45).

opencode additionally gets squadrant's skills projected as **loadable skill dirs**, not just inlined markdown. On every `squadrant` invocation and on daemon boot, the shipped `plugin/skills/<name>/SKILL.md` files are synced (copy-if-changed + prune) into the **user-scope** opencode skills dir `~/.config/opencode/skills/<name>/SKILL.md`, so `skill <name>` resolves in an opencode captain/crew/side session — parity with claude's `--plugin-dir`. User-scope is deliberate: it serves every project and every opencode session without writing into managed project repos (where it would drift), and it is reconciled from the shipped source on every run so an install/update can't leave it stale. Each synced dir carries a `.squadrant-managed` marker — only marked dirs are refreshed or pruned, and a name collision with a user-authored opencode skill is reported as a skip rather than clobbered. Skills without loadable frontmatter (`handback`, `takeover`) are not projected. ([#791](https://github.com/tu11aa/squadrant/issues/791))

Claude crews load a smaller plugin dir, `~/.config/squadrant/plugin-crew`, which holds only the skills a crew is told to use (`CREW_SKILLS` in `packages/shared/src/lib/runtime-sync.ts`): `karpathy-principles`, `takeover`, `handback`, `rules-ops`, `knowledge-review`, `knowledge-extract`, `human-review-guide`, `workspace` and `live-check`. Captains and command sessions load the full `plugin` dir. A test fails if a crew template, the daemon's reconcile-due message or a crew skill names a skill missing from that list ([#1002](https://github.com/tu11aa/squadrant/issues/1002)). opencode crews read the user-scope skills dir above, which holds every skill.

**Entry skills in every Claude session ([#1317](https://github.com/tu11aa/squadrant/issues/1317)).** A Claude session squadrant did not start has no `--plugin-dir`, so it used to have none of these skills. Now `~/.claude/skills/squadrant` is a link to `~/.config/squadrant/plugin-entry`: the plugin manifest and the skills that bring a session into squadrant (`ENTRY_SKILLS`: `join`, `take-task`), without hooks. Claude Code loads a plugin folder it finds there by itself, so every session has `/squadrant:join` and `/squadrant:take-task` (about 180 tokens). The link is made or repaired on every `squadrant` invocation and on daemon boot (`linkEntrySkills`), so it is there after an install as soon as one of these ran, for sessions started from then on. In a session with `--plugin-dir` that plugin has the same name and wins: nothing shows twice, and the `/plugin` Errors tab has one "Not loaded" row for the small one. A folder, file or link of yours at that place is left alone. A link `~/.claude/skills/take-task` into squadrant's own plugin, which these docs once told you to make, is removed. Checked with Claude Code 2.1.358; its docs do not say since which version it loads such folders. An older one ignores it.

### Storage layout: workspace (#983)

KB spec K7 / §4 splits storage by lifecycle. Per-project exchange lives in **`~/squadrant/workspace/<project>/`** (it replaces `<hubVault>/spokes/<project>/` for these files):

```
~/squadrant/workspace/<project>/
  handoff.json            # live handoff (write-handoff.sh); read-handoff.sh archives it into handoffs/
  handoffs/               # archived handoffs, <date>[-N].json
  artifacts/              # documents, one folder per kind: see Workspace catalog below
```

- `workspacePath(project)` in `@squadrant/shared` is the one helper. `SQUADRANT_WORKSPACE_DIR` overrides the root (`SQUADRANT_ARCHIVE_DIR` does the same for `~/squadrant/archive`).
- The captain session registry (SessionStart hook; read by `handoff facts`, captain resume and the context meter) is system state: `<state root>/<project>/captain-sessions.jsonl` (#1338). One still in the workspace folder is read too, and the next captain session start or end moves it (never by a dev daemon that shares the real workspace).
- `projects add` and `launch` create `handoffs/` and `artifacts/` only (#1292). Projects made earlier may still have `side-handoffs/` (older side-session records; new ones are reports in `artifacts/`, #1268) and an unused `inbox/` (the mailbox is in the state root); squadrant leaves both as they are. New projects get no Obsidian spoke scaffold (and no `status.md`, #538).
- The scripts keep their argv: `write-handoff.sh`, `read-handoff.sh` and `record-side-handoff.sh` take a project name, a workspace path, or an old spoke path, and use only its basename as the project. (A custom `--spoke` path whose basename is not the project name maps to the wrong workspace dir.)
- **`handoff facts` checkpoint and size.** The checkpoint is the newest of `workspace/<p>/handoffs/*.json` and the not-yet-archived `workspace/<p>/handoff.json` (by mtime), because facts runs before `read-handoff.sh` archives the live file. When the live file wins, the output reports `checkpoint.live: true` with `content: null` (the captain reads that file separately); an archived checkpoint is still printed in full (the fallback when no `handoff.json` exists). The captain startup contract reads the handoff with `squadrant handoff read` (below), not from `checkpoint.content` (#1155). The claude-mem section keeps `latestSessionSummary` and the 5 newest decisions, each text capped at 600 characters.
- **`handoff read <project> [--keep]` (#1155).** The one handoff reader; `read-handoff.sh` is now a shim that execs it. It looks for the live `handoff.json` (workspace, then the legacy spoke), else the newest archive across `workspace/<p>/handoffs/` and the legacy `handoffs/`, and archives the live file once read (`--keep` skips that). It prints JSON: `{ exists, handoff, fresh, ageDays, source: "live"|"archive", path, archivedTo, warning, instruction, sessionsToRead[] }`. `fresh` is true only if the handoff was written today or yesterday (local days) AND no other captain session (never the running one, excluded by `CLAUDE_CODE_SESSION_ID`) had activity more than 10 minutes after `written_at`. Activity is the transcript mtime, not `startedAt`, so a multi-day session that wrote the handoff and kept working is caught. When `fresh` is false, `instruction` says to read the transcripts in `sessionsToRead` (newest activity first, at least the newest in full) before reporting ready, with or without a handoff; with no handoff at all it lists sessions active in the last 7 days. Each entry has `name`, `sessionId`, `startedAt`, `lastActivity`, `endedAt` (the SessionEnd time the captain's SessionEnd hook appended to `captain-sessions.jsonl` as an `{event:"end"}` line, else `no end recorded (last activity …)`; an end earlier than later activity is ignored as a resumed session), `activeDays`, `wroteHandoff` (a Bash tool call actually ran `write-handoff.sh`), `transcriptPath` and `transcriptMissing` (the transcript file is gone: listed, not readable, and noted in `warning`). `name` is the transcript's `customTitle` when it has one. If the session id is unknown, no sessions are listed and `fresh` is false with a warning. Chosen over extending `handoff facts` because `facts` is read-only and `read` archives.
- **Dual-read for one version.** `handoff read` and `handoff facts` fall back to `handoff.json` in the old spoke (the path passed in, or `~/squadrant-hub/spokes/<p>/`). `handoff facts` reads checkpoints and session records from both, and `standup`/`retro` read daily logs from both (first `artifacts/logs/daily-log-<date>.md`, then the older `artifacts/daily-logs/<date>.md`).
- Learnings, captured skills and the wiki stay in the spoke until KB phase 4b. `spokeVault`/`hubVault` stay in the config as deprecated aliases. `record-learning.sh` / `capture-skill.sh` / `wiki-ingest.sh` create a missing spoke dir; `wiki-query.sh` / `wiki-log.sh` are a no-op on one.

**`squadrant migrate kb [--dry-run]`** moves an existing home to this layout (KB spec §10). It prints one line per batch: `would-move`/`moved`, `would-archive`/`archived`, `skipped` or `copied` (cross-device: the original stays).

| From | To |
|---|---|
| spoke `handoff.json`, `handoffs/`, `side-handoffs/` | `workspace/<p>/…` |
| spoke `captain-sessions.jsonl` | `<state root>/<p>/` (a registry that already exists there gets the old lines appended; the old file is archived) |
| spoke `reports/ research/ findings/ recaps/ plans/ daily-logs/` | `workspace/<p>/artifacts/<kind>/` |
| spoke `artifacts/` | `workspace/<p>/artifacts/` |
| hub `CLAUDE.md`, `projects/*.md`, `daily-logs/`, `wiki/` + `learnings/` when they hold only scaffold files | `~/squadrant/archive/<date>/hub/…` |
| `~/.config/squadrant/state/`, `~/.config/squadrant/squadrantd.log` | `~/squadrant/archive/<date>/config/{state/,squadrantd.log}`. This happens only once the daemon has copied the state into `~/.local/state/squadrant` (the `.seeded-from-legacy` marker, see [Runtime state](#runtime-state-localstatesquadrant-983)); until then the row is `skipped` with a note. The log is `skipped` while launchd still writes it (run `squadrant heal daemon` first). `config.json` is never touched. |
| `<hubVault>/knowledge/<kb>/`, spoke `knowledge/rules/` | same as `squadrant knowledge migrate` (kept as an alias) |

Directories are merged file by file. A file whose target already exists is reported `skipped` and left in place, never overwritten. Nothing is deleted, and a second run moves nothing. `squadrant doctor` warns while a spoke or the hub still holds files to migrate, and when a project has no workspace dir yet.

#### Reference sweep (#998)

Moving a path breaks every file that still cites the old one, such as a captain's native memory or today's handoff. So both `squadrant migrate kb` and **`squadrant migrate path <from> <to> [--dry-run]`** sweep references after they move something. They build an old → new path map from the moves they made, scan the sites below, and print one `ref` line per hit (`file:line old -> new`):

| Site | Files | Rewritten? |
|---|---|---|
| `memory:<agent>` | agent native memory: Claude's `~/.claude/projects/*/memory/**` (`SQUADRANT_NATIVE_MEMORY_ROOT` overrides the root). Codex and opencode keep no per-project memory files, so they have no entry. | yes |
| `workspace` | `workspace/<p>/handoff.json`, `workspace/<p>/side-handoffs/**` | yes |
| `workspace-checkpoint` | the newest `workspace/<p>/handoffs/*.json`: the checkpoint `handoff facts` reads, picked by the same `readNewestArchivedHandoff`. `read-handoff.sh` archives `handoff.json` there, so it is usually the live handoff. Its mtime is kept, because `handoff facts` dates the checkpoint by it. | yes |
| `workspace-archive` | the older `workspace/<p>/handoffs/*.json` (history) | no: `report-only` |
| `kb` | `.md`/`.yaml` files in the KB repos under `~/squadrant/kb/` and any configured KB path: rules, decisions, wiki, `errata.yaml`, `sources.yaml`. `.git/`, `raw/` (sha-cited source documents), `.converted/` and the derived `index.json` are skipped. | yes |
| `project` | `AGENTS.md`, `CLAUDE.md`, `GEMINI.md` at the root of each registered project's repo (a symlinked pair counts once) | yes |

- A reference matches in its `~/…`, absolute (`/Users/<you>/…`) and `$HOME/…` forms, also inside `file:` citations, and is rewritten in the same form. Sub-paths follow the move (`~/a/work/x.md` → `~/new/x.md`). Path boundaries hold: `~/a/work` never matches `~/a/workshop` or `~/a/work.md`.
- A file that was `skipped` (its target already existed) stayed where it was, so references to it are left alone.
- `--dry-run` changes no bytes and prints `would-rewrite` lines. A real run first copies each file it rewrites to `~/squadrant/archive/<date>/ref-sweep/<path relative to $HOME>`, then prints `rewritten`. An earlier backup from the same day is kept, and the new one gets a `.1` suffix. A second run rewrites nothing.
- **KB git repos.** A real run commits the files it rewrote in each KB repo, one commit per repo with the message `ref-sweep: <from> -> <to> (#998)` (`ref-sweep: N path moves (#998)` for `migrate kb`). It never pushes. It leaves out gitignored files (`_user` proposals, P15) and any file that was untracked or already differed from `HEAD` before the sweep, so your own pending edits never land in a ref-sweep commit. Those are named in a `not committed` note. A dry run commits nothing.
- **Profile hashes.** A rewritten Claude memory note gets a new bridge hash. So that the profile bridge does not then propose an `.update` identical to the trait, the sweep refreshes `#<hash12>` in the `_user` sources that cite the note (traits, proposals, `_archive/`, `_dropped.yaml`), but only where the cited hash matched the note before the rewrite. Those lines show as `ref profile:` hits. See the profile spec §6.
- `migrate path` moves `<from>` with the same rules as `migrate kb`: dirs are merged file by file, an existing target file is `skipped`, and no file is ever deleted. Afterwards the dirs left empty under `<from>` (and `<from>` itself, once empty) are removed bottom-up with `rmdir`, which cannot remove a file. That is reported as one `pruned` row (`would-prune` in a dry run). A dir that still holds a `skipped` file stays. If `<from>` is gone and `<to>` exists, it only rewrites references, which fixes a move made by hand. If both are missing, or `<to>` is inside `<from>`, it exits with an error.

```
squadrant migrate path ~/saitex/kb/work ~/squadrant/workspace/flooros/artifacts/work --dry-run
```

**`squadrant doctor`** runs the read-only side over the same sites, excluding archived history (the checkpoint handoff is checked). For each `~/…`, `$HOME/…` or absolute home path that doesn't exist, it warns with `file:line`, once per site and at most 5 entries per site (`squadrant doctor -v` lists all). It ignores paths that contain a glob or placeholder (`*`, `<`, `{`, `...`) and temp or scratchpad paths (a `tmp`, `temp` or `scratchpad` segment).

### Workspace catalog (#1268)

`squadrant workspace` keeps a catalog of the documents under the workspace root (`~/squadrant/workspace`, or `SQUADRANT_WORKSPACE_DIR`): reports, briefs, specs, research, prototypes, tool runs. Files stay where they are. The same data is the **Documents** tab of the [web dashboard](#web-dashboard). Design: [spec](specs/2026-12-20-workspace-module-design.md). Picture: [diagram](diagrams/2026-12-20-workspace-catalog.html).

The catalog needs Node 22.13 or newer (`node:sqlite`); on an older Node `squadrant workspace` and the Documents tab say so, and everything else works.

**Starting it.** Run `squadrant workspace scan --dry-run` to see what a scan would find, then `squadrant workspace reconcile`. Until that first run there is no catalog: the hook, the daily pass and the other commands create nothing. To undo everything, delete `.catalog/` and `kinds.yaml` under the workspace root.

| File under the workspace root | What it is |
|---|---|
| `.catalog/catalog.db` | SQLite: one row per document, and a log of every change with time and author. The history stays after a file is gone. |
| `.catalog/index.html` | The page `open` shows, rewritten by `reconcile`. |
| `kinds.yaml` | Yours. Written once with the defaults; after that it changes only when you ask: `kinds --apply`, or a change in the dashboard (Settings of the Documents tab, or a folder rule from the Sort dialog). |
| `.catalog/kinds-backup/` | The file as it was before each such change. |
| `.catalog/filing.log` | Append only, for people: one line each time a document is filed, sorted or moved (time, what, id, kind, path, from where, by whom). |
| `.catalog/moves/` | The undo list of each `move --apply`. |
| `.catalog/undone/` | Copies taken back with Undo after a drop on the page. |

**Where a document goes.** `<project>/artifacts/<kind folder>/<feature>-<title>-<YYYY-MM-DD>.<ext>`. `workspace new` prints that path, creates the folder and never answers a path that exists; `--no-date` is for a document that stays alive (a plan, a tracker, a tool). A title that already holds a date gets no second one. Older names and places keep working and are not renamed.

**One document for more than one project.** A document keeps its one file and its home project (where the file is), and can also be for others: `add <path> --also <name>` (repeatable, adds to the list). `<name>` is a project, or a `group` from the config, which means every other project of that group; a project name wins over a group name. `find --project X` returns the documents at home in X and those also for X. `show` prints the list. Everything else (`scan`, `status`, retention, the Tree view's placing) goes by the home project. Stored as `also` in the document's metadata, names joined by a space.

**`kinds.yaml`** has five parts:

| Part | Says |
|---|---|
| `groups` | how the dashboard groups kinds. The defaults group by time: before the work, after the work, from outside, throwaway, and tools |
| `kinds` | the closed list: `describe`, `retention`, `group`, `folder` (its home inside `artifacts/`; the kind's name when left out) and `unit` (what one document is: `file`, `folder` or `file-or-folder`; read from the rules when left out) |
| `features` | per project, the names a document may start with: `demo: [orders, order-list]`. The longest match wins; a date in front is skipped. `add --feature` adds one the name does not say. |
| `rules` | ordered, first match wins: path pattern → kind. `unit: folder` makes a whole folder one document. |
| `roots` | folders outside the workspace, shown where they are; nothing in them is ever on the delete list. `from` is the badge the page shows (and the project, when `project` is left out). With `kind`, every file in it is one document of that kind and the rules do not apply. With `skip` (a pattern from the root's `path` on, such as `**/drafts`), the folders and files it matches are left out; entries made before the line was added leave the catalog at the next scan, and the files stay. |

**Folders a module declares (#1336).** A module can export its own roots (`DocumentRootsExport` in `@squadrant/shared`: path, project, badge name, which file is which kind, optional `skip`); the CLI lists them in `packages/cli/src/lib/document-roots.ts`, and the catalog reads them next to `roots`. They are read-only like any root, and `kinds.yaml` is not changed for them. A `roots` line with the same path wins. Each document is titled by its first `# ` heading. The planner is the first: from `~/squadrant/planner/<project>/` it shows `tasks/<id>/result.md` as `report` and `daily/<day>.md` as `log`; briefs, messages and goals are left out.

A file in the home of a kind, or under `<project>/<kind>/`, needs no rule; a rule for a place inside a home wins over the home. What no rule knows goes to the inbox as `unsorted`, the one kind the file must have, always with `retention: keep`. The default `review` kind (does this pass? reviews and review guides) is apart from `report` (what was done or found, and handoffs). An existing `kinds.yaml` keeps its own groups and kinds until you change it. A mistake in the file stops every command with a message naming it. A changed rule sorts what is still in the inbox; documents that already have a kind keep it. If you rename or remove a kind, the next scan puts its documents in the inbox with the old name as the proposed kind; they return when a kind with that name is back. To take the documents along instead, use `kinds --replace` (below). A link is filed as `link`, or as `unsorted` when the file has no such kind.

**How documents get in.**

1. Claude Code's `PostToolUse` hook on `Write` (`squadrant hooks claude workspace-record`) records each file a session writes under a project, with the session or crew as author. It never fails the session: on any error, or a catalog locked for a second, it records nothing. If it could not sort a new document it says so (next paragraph).
2. `scan` finds the rest: files made by scripts or edited in place, and everything other agents write. Agents other than Claude have no hook and are covered by `scan` only.
3. `add` says what a file name does not: title, PR, task, what it replaces.

**Files that become a folder.** When a folder of catalogued files comes to count as one document (moved into the home of its kind with `workspace move`, given a kind with `add`, or a rule now covers it), the next scan takes the files' entries out of the list. Each keeps its title, notes, kind and history (`show <id>`), and the folder's history names it. `find` answers an old path, or the path of a file in it, with the folder. It and the page's search box also still find such a file by its old title, notes, kind and features: they show the folder and name the file in it, as long as the file is there and was no old version or expired document by then. That holds for a file still in the inbox too, unless a version before 0.51 took its entry out. For that `find` takes a `--kind`, `--project` or `--feature` of the file or of the folder; the page's filters go by the folder's own. A file that is never on the delete list keeps its entry inside a folder that can be, so `sweep` leaves that folder.

**Inside a folder.** For a folder that is one document, the catalog keeps the names of the documents in it (md, html, txt, pdf, Office files, csv; no pictures, code or `node_modules`), at most 300, those nearest the top first, as of the last scan. `find` and the page search them and say which one matched.

On a disk that ignores case (macOS by default) a path typed in another case, or with an accent in another form, is the same document: the catalog keeps the spelling the disk has, `scan` follows a rename that only changes it, and two entries for one file become one (the other is marked deleted). `move` asks for the spelling on disk. Two roots of `kinds.yaml` that lead to one folder are not joined.

`scan` follows a renamed or moved file by its content and marks one that vanished as missing. A file whose content is now in exactly one place, inside a folder that no earlier scan has seen as one document (its folder was moved by hand, with `mv`), follows it there too, and the folder takes its entry over as above. This also holds when a hook or `add` listed the new place before the scan: a moved file or folder keeps its old entry, with its title, notes and kind, and the entry just made for the new place is marked deleted; a title, kind or note that was given for the new place wins. What was said of the new place before the scan (a `close`, or a newer or older version) goes to the old entry too; the old entry keeps its id, and the id made for the new place is no longer in use. It does not reach a folder an earlier scan has already listed, or an entry for a folder inside the moved one. An unsorted one with no proposed kind that vanished, or a folder of that sort with no file left in it, is marked deleted instead, so it leaves the inbox; its history stays. Squadrant's own state (`handoff.json`, `handoffs/`, a session registry not yet moved) is skipped.

**At the end of a turn.** A second Claude `Stop` hook (`squadrant hooks claude workspace-turn-end`), for every session of a project (a captain, crew or side session, and any plain session opened inside a project folder or its worktrees), catches what the `Write` hook cannot see: files made by a shell command or a script, and changes to documents that were there before. A session is asked about a document it **made or changed**, in any project. Reading, listing or mentioning it is never enough: the hook looks only at the inputs of the session's own tool calls (in the last 8 MB of its transcript), never at what a tool answered or what was said. A document is the session's when:

1. a `Write`, `Edit`, `MultiEdit` or `NotebookEdit` call since the last turn end has its path (or a path inside it, for a folder document); or
2. it changed while a shell command of the session ran, and the command names the file or the folder it is in (a project folder or `artifacts/` alone does not count); or
3. in the session's own project only: it changed while a shell command ran, and any of the session's tool calls names the file or that folder (a script may hold the path), unless another session is on record for it.

A document recorded for the session by the `Write` hook is asked about too. Anything else is not asked about and not recorded for the session: the daily scan puts it in the inbox. A new document of the session that is unsorted, or lies outside `<project>/artifacts/`, gets the session asked once to sort or move it, and it may then stop. One that was there before and was only changed is asked about only when it has no kind: with a kind it is never asked about, wherever it lies.

- It asks about a document once per session, however often it is changed again, and never twice in a row: a turn it prolonged always ends. An ignored document waits in the inbox.
- It lets the session stop when there is no catalog, the catalog is busy for 200 ms, `kinds.yaml` is broken, the last message ends with a question, or anything else goes wrong. On a question it still records the session's new documents and asks at the next turn end.
- The lifecycle hook `squadrant hooks claude stop` is separate and unchanged: the captain gets the crew's own last message at once. While the crew sorts, its task shows as working again for a moment.
- Off switch: `defaults.documentTurnCheck: "off"`. Agents other than Claude have no such hook; the daily scan covers them.

**At session start** those sessions also get four lines (`workspace-session-start`): how to ask for a place, how to pick a kind (the one question it answers: before the work, after it, from outside, or throwaway), the kinds with one line each, and the features of the project; at most 2,500 characters, and not on resume.

**When a document cannot be sorted.** The file is saved and recorded first. Then the hook hands the session a note beside the result of its own `Write` (`additionalContext`): the full path, a guess when the file name has one, the kinds with their descriptions, and two commands: `add --kind`, or `add --propose-kind` with a group and a reason. The file stays where it is and nothing is refused. An ignored note leaves the document in the inbox. Crews and plain sessions get the same note.

- Once per folder and session. An unknown folder is one document, so only its first file triggers the note. Recognised places, edits and code repositories never do.
- A document written to a temp folder gets one line per session: files there get deleted, use `workspace new` to keep one.
- Off switch: `defaults.documentSuggestions: "off"` in `~/.config/squadrant/config.json` (unset means on; read on every write). Recording goes on.

**Moving documents.** `workspace move <from> <to>` (a slash at the end of `<to>`: into that folder) or `--list <file>` with `<old path><tab><new path>` per line. Paths are absolute or start at the workspace root. It shows the plan; `--apply` moves the files with their entries and prints the `--undo <list>` command that puts everything back. All of the list moves or none of it. It refuses when something is at the new place, a path is outside the projects of the workspace or belongs to squadrant, or a file changed in the last 10 minutes (`--recent` allows that). Folders left empty are removed. A document that waited to be sorted takes the kind of its new place. The old path keeps working in `find` and on the page.

**Changing kinds and rules.** `squadrant workspace kinds` shows documents per kind and how many each rule decides. To change the file, edit a copy, then:

1. `kinds --check <draft>` writes nothing. It prints how much is sorted before and after, which documents change kind, every document that would get on the delete list or get there sooner, and a code.
2. `kinds --apply <draft> --checked <code>` runs the same check, keeps the old file under `.catalog/kinds-backup/`, puts the draft in place and scans. It refuses if `kinds.yaml` or the draft changed since the check, and if documents would be new on the delete list, unless `--allow-delete <count>` names their exact number.

`--replace old=new` (repeatable, for both) carries every document of `old` over. A rename, a merge and a removal are the same operation. If a home folder of the old kind exists (`<project>/artifacts/<folder>/` or `<project>/<old>/`), the draft needs a rule that keeps it counting as `new`; the check prints the line. To undo a rename, apply the backup with `--replace new=old`. A merge cannot be undone that way, because the backup does not know which documents came from where; each document's history does.

**How long they are kept.** Defaults, in days since the last change, or since `close` where given:

| Kinds | Then |
|---|---|
| spec, research, proto, source, meeting, link, decision, backlog, tool, unsorted | kept |
| brief, report, review, log, live-check | 90: hidden from `find`, the file stays |
| plan | hidden 30 days after `close`, 365 if never closed; the file stays |
| backup | 90: hidden from `find`; 180: on the delete list |
| draft, scratch | 90: on the delete list |

Retention has one optional second stage: `retention: { fallback_days: 90, then: hide, delete_days: 180 }`. `delete_days` needs `then: hide`, must be above `fallback_days` and `closed_days`, and counts from the same start as the first stage (the last change, or the close when `closed_days` applies). A change to the file restarts a clock that runs from the last change. Nothing closes a plan by itself: ticking its last box does not, `workspace close` does.

**A tool and its runs.** A tool is one document: its folder `<project>/artifacts/tools/<name>/` (or the older `<project>/tools/<name>/`), kind `tool`, kept. Each run of it is one document too, a folder, in a kind named after the tool. `live-check` is the first such kind; add the next one when a tool first needs it. There is no kind for evidence, because that is what a document is used for, not what it is. Proof for a PR or a task is any document with `--meta pr=<n>` or `--meta task=<id>`; loose screenshots go in the folder of the report or run they belong to. An existing `kinds.yaml` is never updated to new defaults: one that still has `evidence` keeps working.

The delete list is only a list. `sweep --apply` is the one command that deletes, only in a terminal and after a y/N question. It looks at the disk again first and leaves alone anything outside the workspace root or in one of the `roots`, changed after it expired, or holding another document.

**Daily pass.** The daemon's 60-second tick starts `squadrant workspace reconcile` as its own process when the last run is over 24 hours old. A failed run is logged in the daemon log and tried again a day later, or after a daemon restart. Between passes the dashboard's Documents tab checks too ([below](#documents-tab-actions)).

**Skills.** `squadrant:workspace` (every session, crews included) and `squadrant:workspace-tidy` (sorts the inbox, fixes kinds and rules, finds replaced documents: one proposal with numbers before and after, and nothing changes before your answer). It moves and deletes no file. The Documents page and `status` say "Worth a tidy" at 25 documents to sort, or 5 in one folder.

**Behind the defaults.** squadrant never rewrites an existing `kinds.yaml`, so a new default does not reach it by itself. When the file lacks or differs from the default kinds (a kind, a kind's retention or group, a group or its label), the Documents tab's [Settings](#documents-tab-settings) list each difference under "New in the defaults", with their number on the switch, and `status` prints one line. You take over one or all of them there, or ask for a tidy. A default kind you renamed is not missing: its folder tells. Kinds you added, colours and icons are not counted, nor are rules, features and roots. A difference you chose on purpose stays listed.

#### Documents tab actions

In `squadrant dashboard --web` the Documents tab also sorts and corrects. The page `workspace open` writes to disk only reads. Every change is recorded in the document's history as `by dashboard`.

| In the page | What it does |
|---|---|
| Sort (dialog, or one click in the drawer) | gives one or several documents a kind, with a title and a note for one |
| "Do the same for everything directly in …" | also adds a rule `<project>/<folder>/*` above the first `unsorted` rule. Files in subfolders are not matched. No rule when the folder's name has `* ? { } [ ] ,` or an earlier rule already covers it |
| New kind (in Settings, and in the Sort dialog) | adds one line to `kinds.yaml` above `unsorted`; documents that proposed the name are sorted |
| Add link | records a web address; nothing is downloaded |
| Kind badge, title, note in the drawer | change in place; a kind change offers Undo. A kind that puts the document on the delete list asks first |
| Mark replaced, Close it | as `add --supersedes` and `close`; no undo |
| Feature badge in the drawer | sets the document's features from the project's list in `features:`; Undo puts the old ones back. A new name is added in `kinds.yaml` |
| Project badge in the drawer | sets the other projects the document is also for, one a click, or "All of \<group\>" at once; Undo puts the old list back. The home project is fixed |
| Open in Finder (drawer) | shows the file or folder in the file manager of the machine the dashboard runs on |
| Delete (drawer) | asks first, then removes the file or folder **from disk for good** (no Trash, no undo), for any kind and also outside the workspace. A link, or a missing document, only leaves the catalog. A folder that holds other catalogued documents is refused. The history keeps the record |
| Drop files on the page | one row per file with kind, project, feature and title guessed; Save copies each into its place and leaves the original. Nothing is overwritten (the next one gets `-2`). Undo takes back that one file to `.catalog/undone/`. Up to 25 MB a file; folders are not taken |

**Keeping current.** Refresh runs `workspace reconcile` in a process of its own, so the other tabs keep answering meanwhile, and reloads, so the line beside it says when the disk was last checked and what was found. The tab does the same by itself when it is opened or comes back into view and the last check is older than 5 minutes; it has no timer and no file watcher. The reload keeps filters, search, view and scroll (folders in the Tree view go back to how they open), and waits while a drawer, dialog, menu or Undo is open, a title, note or search is being typed in, or something is dragged. When the catalog is busy with another change, Refresh says so and nothing changes; a check the page started stays quiet and the next one tries again. It never starts a catalog, and like `reconcile` it moves and deletes no file.

Only the drawer's Delete removes a file, one document at a time. The delete list is still cleared in one go by the `sweep --apply` command it shows. A new rule goes the same way as `kinds --apply`; a wrong one is taken back by deleting its line.

#### Documents tab settings

The switch beside the title, or `#settings`, shows every group with its kinds: what each is, how long it is kept, its folder and its number of documents.

| In Settings | What it does |
|---|---|
| Edit a kind | description, group and keeping time (`fallback_days`, `closed_days`, `then`, `delete_days`), with the effect on today's documents before you save |
| Rename | documents, rules and outside folders follow; no file moves, so the kind keeps its folder. Where a folder `<project>/<old name>/` exists, a rule is added so that it still counts |
| Remove a kind | its documents, rules and folder go to the kind you pick; no undo. Without documents it just goes, with its rules |
| New group, edit, remove | name, colour and icon; a group is removed only when no kind is in it |
| New in the defaults | one difference, or all. No sorted document changes its kind; a group that ends up empty goes with "Use all" |
| Only to read | rules with their hits, features, outside folders, and where the file is |

- **What stays fixed.** `unsorted` and its group; the folder and unit of a kind that exists; and the names squadrant itself files under (`link`, `decision`, `log`, `report`, `live-check`, and any other kind a module declares for its folder): these can change in everything but the name.
- **How it is written.** Each change rewrites only its own lines, so comments and order stay. The new text is read again and refused if it says anything but the change that was meant, which leaves a file written over several lines alone. Then it goes the way of `kinds --apply`: checked, the old file kept in `.catalog/kinds-backup/`, put in place, scanned.
- **Delete dates.** A change that gives documents a delete date, or an earlier one, a new kind for waiting documents included, is held back with their number, and done only after a yes to exactly that number. Nothing is deleted by it.
- **An old page.** When `kinds.yaml` changed since the page was opened, the change is refused and the page says to refresh.

The page `workspace open` writes shows the same view without its buttons. Agents and other tools use `kinds --check` and `--apply`.

The drawer shows a glance at the file: the first paragraph, the first rows of a table, or the picture (up to 8 MB). Only the first 32 KB of a text file are read. HTML files and prototype folders get none, since a picture of them would need a headless browser. The dates in the drawer are the catalog's own.

The project filter shows the documents at home in a project and those also for it; each project's number counts both, the totals count a document once, and the Tree view lists it under its home project. Rows, cards and the drawer show a quieter badge for each other project.

Features filter together with project and kind; the side bar lists the 8 with the most documents (ticked ones too) with "Show all", and only the chosen projects' features. A document from a place in `roots:` carries that place's name as a badge, and once there is one, cards of the others say "Workspace". With more than one source a "From" filter heads the side bar, all ticked; untick a source to hide its documents. Search also matches the names of documents inside a folder item and says which; the drawer lists them and opens one. A name is opened only when the catalog lists it and, links followed, it is still inside that folder. The list says how many of the matches are shown, and the drawer shows a document's PR and task when it has them.

The left edge of the drawer changes its width, as on [the board](#the-board-1269).

Menus, the drawer and the dialogs close on a click outside them. A title or note being edited is saved first; a dialog stays while something in it was typed or chosen.

### Commander: task records and goals (#1298)

A project can run a **commander** in place of its captain: a small, cheap session that takes tasks, starts a **captain** for each hard task and a **crew** for each easy one, and answers "where am I?" from records the daemon keeps. The operator talks to a captain or a crew in that session's own tab, never through the commander. Design: [spec](specs/2026-12-24-commander-design.md). Picture: [diagram](diagrams/2026-12-24-commander.html).

**Off by default.** `squadrant commander on <project>` sets `projects.<project>.commander: true`; run `squadrant captain restart <project>` after it. With the switch off a project has the same launch line, role text, mailbox, Telegram pushes, handoff and MCP tools as before, and no task records. `commander off` refuses while a task is running; records and goals stay on disk. Claude only for now.

**Switching a project.** The old captain's open work does not move by itself: let it finish, or file what is left with `squadrant task add`. A project with the commander on writes no handoff.

#### Roles

| Role | Session | Role text |
|---|---|---|
| Commander, one per project | the project's captain slot (same workspace, mailbox, Telegram topic, restart), tab `⚓ <project>:commander` | `templates/commander.claude.md`; `defaults.roles.commander`, model `sonnet` when unset |
| Captain, one per hard task, and every session that [took its task itself](#your-own-session-takes-a-task) | a side session with role `captain`, in its own worktree, tab `⚓ <project>:<name>`; `<name>` starts with the task id (`t1-fix-login`) | `templates/task-captain.claude.md`; `defaults.roles.captain` |
| Crew | a normal crew, tab `🔧 <project>:<name>`; a name without the task id gets it in front (`api` → `t3-api`) | `templates/crew.claude.md`; `defaults.roles.crew` |
| Captain without a task, as many as you like | a side session with role `captain` and no task, in the folder it was opened in, tab `⚓ <project>:<name>` | `templates/side.captain.claude.md`; `defaults.roles.captain` |

Session and tab names: [names](#workspace-tab-and-session-names).

#### A task

Stored stage: `backlog`, `planning`, `progress`, `done`, `dropped`. That a task needs the operator is never stored and nobody can set it (`waiting` on the card): it is computed from an open question for the operator, an open dialog, a plan ready, finished work, a session that gave up, a session that is lost, a captain or a crew without a captain that stays silent, or a step of the Done workflow that failed. Counts, notices and the status answer go by it. Such a card stands under **Waiting for you**, with one exception: a question or a dialog while planning leaves it in Planning (`PLANNER_STAYS`). A plan that is ready closes a question nobody answered. What the session is doing (`none`, `starting`, `working`, `idle`, `needs`, `stalled`, `failed`, `closed`) is computed from crew states and [session activity](#session-activity-1178) on every read.

A task is saved before anything is started. The steps from there are on the record: `saved`, `judge` (the commander, only when no difficulty was given; 10 minutes), `start` (the daemon), `pickup` (the session; 2 minutes). A step that fails, or that was running when the daemon stopped, keeps the task with the reason; `squadrant task retry <id>` goes on from it.

**Which session a backlog task starts.** The role you name (`task start --captain`, `--crew`) wins. Otherwise a child task gets a crew, and any other task goes back to the captain or crew that held it last, with its conversation. Only a task that neither held goes by its difficulty: hard a captain, easy a crew; without a difficulty the commander judges first (on the board, a move to In progress starts a captain). Planning always means a captain, because a crew has no plan step: moving a crew's card to Planning starts a new captain, and the crew's conversation is not reopened.

**A card whose session was closed ([#1325](https://github.com/tu11aa/squadrant/issues/1325)).** Starting it again reopens that session. The message to go on, and whatever the session missed while it was closed, stay on their way until the session reports that it is open; only when the pickup step fails are they "not delivered". A reopening that fails is tried again after 5, 10 and 20 seconds before the step fails. The first start of a session is not repeated by itself: that could open a second tab.

A captain that starts a crew (`crew spawn --step 2.1 --title …`) gets a **child task**. Two levels only. The operator's "done" on a parent also closes its finished children, one event each, and names the open ones. A child that stays open keeps its session and asks the operator from then on.

**Keeping the sessions ([#1305](https://github.com/tu11aa/squadrant/issues/1305)).** `task.done` and `task.drop` take `keepSessions` (CLI: `--keep-sessions`): no session is closed, for the card and the children that end with it, the history says so, and "Close session" closes one later. Without it they close, as below.

**A card back in the backlog has no open session ([#1318](https://github.com/tu11aa/squadrant/issues/1318)).** Whoever moves it there, the daemon closes the session squadrant opened for it: an idle one, or one with an open dialog, at once; one at work after it was asked to stop and its turn is over; a captain that moved its own card after its turn. It is a close and not an end: worktree, branch, record and conversation stay, and starting the card opens the same conversation. Reopening a done or dropped card does the same with a session that is still open. A session the operator only put on a card stays open, and the reply says so. A captain's crews that are at work go to the backlog with it, by the same rule; when the captain starts again it is told which ones. Starting the card before the close happened calls it off. A close that fails is on the card, with "Try again".

**The session of a task that is over closes.** After "done" or "dropped" the daemon ends the session and closes its tab, for a captain and for a crew; the answer to the operator does not wait for it. A session at work gets one message to stop at a safe point and is closed when that turn is over. A task's captain also gets one when it is idle ([#1305](https://github.com/tu11aa/squadrant/issues/1305)): who did it, done or dropped, the children that ended with it and those still open; idle crews get none. It is never cut off: after a minute the card says "session still open" and has "Close session" (`task.close-session`), which does not wait for the turn. A close that fails is a line in the history. A session that took a task and was restarted into its role belongs to squadrant and closes the same way; its tab is closed, or, when it cannot be found (another workspace), the session is ended and the tab keeps its shell. A session the operator only put on a card, never restarted, stays open and is only without a task again.

The record, the conversation and the branch stay. The worktree squadrant made for the session is removed only when nothing would be lost with it (`worktreeUnsaved`): no changed, untracked or ignored file (what an install or a build makes again does not count) and no commit that only this branch has and that is on no remote. Otherwise it stays, and the history says why. Back in the backlog, "start" or "resume" reopens the same conversation and brings a removed worktree back on its branch.

`crew resume` does not take the daemon's queue, so it asks first (`planner-resume-wait`): a closing that is running is waited for, and the resume then brings the worktree back; a closing that has not started is held for a minute and is dropped once the crew's record is reopened. The card stays as it was, says "session still open", and the history says why.

#### The captain rolls over when its plan is accepted ([#1320](https://github.com/tu11aa/squadrant/issues/1320))

A captain plans and builds in one session, so all it read while planning would be sent again on every call of the build. When the plan of a task's captain is accepted (in its tab, on the board or through the commander) and its context is **100k tokens or more**, the daemon compacts that same session before it builds. Design: [spec](specs/2026-12-24-captain-rollover-after-plan-design.md).

1. The captain reports `plan-ready` with a `handoff` (`--handoff`) and, when there is one, a [prototype](#related-cards-files-and-a-prototype) (`--proto`): decisions, dead ends, the first step to build. It is kept with the plan, and a new `plan-ready` replaces both. The handoff is in the brief, in `task show`, in what a session is told after a resume or compact, and in the card's drawer.
2. On accept the card goes to In progress and the record holds a compact under way (`op.what: compact`) and the message that starts the build. Accepted in the tab, the reply tells the captain to end its turn.
3. The daemon asks the [module in the session](#claude-plugin-control-1243) to compact. Nothing is ever typed into the pane. The card shows **Compacting**. A closed session is reopened first, without a turn.
4. Then the message goes out, with the plan file and the handoff. It says the context was compacted only if it was.

A compact that fails (no answering module, plugin control off, refused, failed, the daemon stopped) stops nothing: the captain builds with its full context, and the card gives the reason, without "Try again", until the captain's next report or until it is seen working after the build message arrived (the history keeps the failure). A session opened by an older version has no module that compacts: close and resume it once. A card pulled back to the backlog while its captain is compacted takes the build message with it: its session is closed when the compact is over. The size is read from the transcript under the folder's real path, so a project reached through a symlink is measured too; when it cannot be read the daemon writes one log line with the task id. Nothing changes under 100k or when the size cannot be read, for a plan accepted by moving a backlog card (that starts a new captain), for crews, for the commander and for `/squadrant:rollover`.

#### Sessions of cards are compacted while they work (t86)

The same compact as after an accepted plan, for captains and crews that hold a card: the module in the session does it, nothing is typed, and only Claude sessions have a size that can be read. One that fails is a line in the history; the session goes on with its full context.

- **Before the findings of a review.** The session is compacted when it has 100k tokens or more (`ROLL_FROM_TOKENS`); the message with the findings waits on the record until that is over. The open crews of that captain that idle at 100k or more are compacted at the same time, and `crew send` waits for it as for `crew compact`.
- **At work.** `contextBudget.captainHard` (350k) for a captain and `crewGate` (250k) for a crew; `enabled: false` switches it off. The size is read every 30 seconds. A session in a turn is asked to commit and end it; then it is compacted and told to go on. One that idles while its crews or a background task work is compacted without a message. After a compact that failed it is asked again when it grew by another 100k (`trim` on the record).
- **Never** while a question is open, a plan or a finished report waits, the work is parked, or the operator typed in its tab in the last 10 minutes.

#### What "finished" needs: the local gate

A finished report is not taken on trust. Before it is recorded the daemon looks at the session's worktree (`planner/finish-check.ts`) and refuses it with everything that is missing:

| Checked | Refused when | Who |
|---|---|---|
| Commits | files are not committed, or the work is on no branch or on a shared one | all |
| The project's own checkout | a session that works there, not in a worktree, reports work without code while something lies there: files that are not committed, or commits on a shared branch that its remote does not have (without a remote: since the card was made). Taken with `leftWork`: whose it is, or why it stays there | all |
| Verify evidence | not green for exactly this commit ([Local verify](#local-verify-and-evidence-1136)); skipped in a repo that declares no steps, and with `verifyGate: off`. `warn` refuses here | all |
| Live check | `liveCheck` is not there, or is neither a folder with a `review.html` nor an `.html` file; the page is the unfilled sample, or older than the `review.json` beside it ([one page per live check](#one-page-per-live-check)); no `liveCheck` and no reason (`noLiveCheck`); the live check of a whole goal without its result (`liveResult`, below) | not a captain's crew |
| Conflict | merging the base into the branch would conflict (#1357); only in a project with steps of its own | not a captain's crew |
| CI | the open pull request lacks the newest commit, its required checks (all, when none is required) failed or still run, or GitHub could not say. Not looked at in a project with steps before review: they push and wait for the checks | not a captain's crew |
| Pull request text | the project runs steps, there is no pull request, and `prText` names no file with a title | not a captain's crew |

A branch without commits of its own is work without code: nothing else is checked and no step runs. squadrant cannot tell whose work it is that lies in the project's own checkout, so it asks the session (`report.finished {leftWork}`, `task finished --left-work`, `crew signal --left-work`, t51); what lay there and the answer (`check.left`) stand on the card, in `task show` and in the run report of automatic mode. For a project in a folder of a repo only that folder counts; a worktree inside the checkout and `.claude/settings.local.json` do not. Not seen: commits that were pushed straight to the shared branch, and what a session in a worktree of its own wrote into the main checkout. What was found is kept with the report (`finished.check`) and shown on the card: the reason for no live check, and a live check older than the last commit. What was refused is kept too (`gate`, event `report.refused`) and stands on the card until a report is taken. A captain reports with `report.finished`. The brief of a crew without a captain says what its first done signal must carry (#1405). A crew's `crew signal done|review` first asks the daemon (`planner-check`); with the daemon down, the signal is kept as before and counts as not checked. A session that runs in another folder than its work passes `worktree`.

#### Before review, and what "done" does

`~/squadrant/planner/<project>/done.yaml` holds two lists of steps (#1357): `pre-done:` runs when the local gate passed, before the operator is asked; `done:` runs when the operator said done (`steps:` is its old name). Each step is a command (`run`) in the task's worktree, or an instruction for the task's session (`session`) with a `check`. The format, the variables and examples: `~/squadrant/planner/README.md`, which squadrant writes and keeps current. The skill `squadrant:done-workflow` sets the file up; `squadrant task workflow` shows both lists and runs nothing.

| | 1. Local gate | 2. Before review | 3. Done |
|---|---|---|---|
| Starts when | the session reports finished | the local gate passed | the operator says done |
| Record | `finished`, or `gate` when refused | `finishing` with `phase: "pre"` | `finishing` |
| Card | In progress | dashed in "Waiting for you", not counted, no notice | dashed in Done, not counted |
| Through | the next stage starts | the card is solid: `waiting` is `finished` now | the task is done |

- **Green (t99):** when the last step before review is through, the task's session is told, so that it can say in its tab what to look at. Not when the operator had said done already, nor while the session is on the operator's words, and a closed session is not opened for it.
- **No file, or `workflow: ignore`:** nothing runs before review, and done only marks the task done. The commander asks once per project; `workflow: ignore` is written when it asks, so it never asks again.
- **The run** is on the record (`finishing`). The stage stays `progress`: goals, phases and "done today" count the task only when the steps are through.
- **Not before review:** a child task (its work goes to its captain) and work without code. Done runs no steps for them either.
- **A failed step goes to the task's session**, in both lists: the run ends, the finished report is taken back, the card is In progress with what stopped (`fixing`: phase, step, reason, conflicting files, failures in a row), and the session gets the step, the end of its output, the path of the whole output (`_planner/<project>/runs/<id>/` under the state root) and the files that conflict. A closed session is reopened. It solves it and reports finished again; gate and steps run from the start. Event `workflow.sent-back`.
- **After a failed Done the operator's word stays** (`doneWord`): when the steps before review are through again, Done starts by itself. A done said while those steps still run is kept the same way. `task.redo`, a drop, a move to the backlog and a session that gives up take it back.
- **The operator decides** only when the session cannot: it asks or gives up; a `session` step was not reported or reported failed; the daemon stopped during a step of Done; a step failed the fourth time in a row (`FIX_TRIES`; one count for every step), or a [review](#the-rounds-of-a-review-t86) stopped at a blocker, which counts for itself. Then the step stays failed on the record and the card is under "Waiting for you". `task.retry` goes on from it, with the steps that are not done read from the file again, and is the operator's word like done itself; `task.redo` sends the work back; a new finished report replaces the run.
- **At the fourth failure** (t65) the session is told too, and a closed one is reopened: which failure it is, that it needs the operator's check, to change no code, to explain it in its tab with a recommendation, and the choices: fix it, let the finding pass (for a review; else try the step again), or stop. The operator's notice names the same choices. "Let it pass" has no button: the session writes the decision on the card, and the next review follows the card. A review that stops at a blocker does the same. The count starts again with a finished report after the operator typed something at the stop, or with `task.redo`; a report without a word of theirs goes on counting, and each further failure is told as well. What is typed to Codex, OpenCode and Gemini is not seen, so there it takes "Send back".
- **Every notice for the operator is a line in the daemon log**: `planner: notice for <project>/<task> given to cmux: <text>`, or `... failed: <reason>`.
- **Conflicts** (`conflictOf` in `finish-check.ts`: `git fetch`, then `git merge-tree`, nothing in the worktree changes) are looked for in the gate, before the first step of each list, after a failed step, and for work that waits for the operator: with the pull request poll every five minutes, and right after a Done went through. A waiting card that conflicts goes back to its session (`fixing.phase: "review"`). The session merges the base in; it never rebases.
- **Held back:** done for a task whose work was not checked is refused. `noWorkflow` (`--no-workflow`) only marks it done.
- **Only what was checked:** before every step the branch must be the checked one, with a clean tree and no other commits; only a `session` step may add commits. Nothing runs from a shared branch (develop, main, master, the remote's default, the base).
- **The pull request** is asked from GitHub for the branch, not taken from the card; a draft shows as one. Merged already with exactly the checked commit: nothing is run. The base is `base` in `done.yaml`, else in the verify file, else the nearest shared branch.
- **Stopped** by redo, drop, or back to the backlog: the running command and everything it started is ended. A session that gives up stops it too. A daemon that stops ends its command; one that was killed ends what it left behind at the next start. A step before review is then run again; a step of Done is marked failed for the operator, as it may have merged.
- Task text reaches a command only as an environment variable. The commands run with the operator's own rights, so whoever can write the file can run commands as the operator.

**A card that is moving** follows one rule on the board and in the status text, whatever the move: its start (saved, judged, session started, picked up), the steps before review, and Done. It stands dashed in the column it moves to, shows every step with its state and who does it, and is not counted there until the last step is through. The status text says `starting: … (2 of 4)`, `before review: Wait for CI (3 of 3)`, `finishing: Merge (1 of 1)`.

<a id="stacked-pull-requests-t94"></a>
#### Stacked pull requests of a goal (t94)

Where somebody else merges, a goal goes on while its pull requests wait ([design](specs/2026-12-31-stacked-pull-requests-design.md)). The switch is one step under `pre-done:`, marked `stack: true`, that runs `squadrant task stack`; it stands after the step that opens the pull request and before the wait for CI. Without it nothing here applies. It needs the gh extension `github/gh-stack` and a repository with stacked pull requests.

**What a card starts from** is worked out when it is started (`planner/stack.ts`), from the cards of its goal in the same project that are finished with code and not merged:

| Cards of earlier phases | The new card |
|---|---|
| all merged, or none | starts from the base, a pull request as always |
| one line that is not merged | starts from the branch at the top of that line (`stack: { on, branch, into }` on the card) |
| the top of the line is at work (two cards of one phase) | cannot start yet: it builds on that one when it is finished |
| a card that was built before and is at work again | cannot start yet, for the same reason |
| two that stand side by side, or a pull request that was closed | cannot start, and says why |

The reason is a refusal at `task start`, `held` on the phase (board, `task status`, `goal start`), and a line in the report of a run. In Automatic such a card does not hold the goals behind its own. `goal order` names cards side by side that will hold a later one. When the branch of the one card that is left lacks another card that is merged already, the lowest card of the line takes the base in first, and the new one starts after that; a session that takes the card itself, or a crew started on it by hand, is refused with that reason. The crews of a stacked captain start from the same branch as their captain; the live check of the whole goal starts from one top and takes the others in locally.

- **Back in the backlog.** A card that was pulled back, or whose session never opened, holds no place in the stack: another one may start from the branch it stood on. When the stack went on without it, it goes on on the top of the line, and its session is told to merge that in; while that top is at work, it waits. The same when the card below both is merged by then: with nothing unmerged below it, a pulled-back card builds on what an earlier phase built, and waits while a card of an earlier phase is at work. When the branch it goes on top of lacks another card that is merged already, the lowest card of the line is sent to take the base in, and this one goes on meanwhile. Else it goes on where it stood, also when others build on it. Only one whose pull request is open still holds its place in the stack, and the next card says so.
- **Base.** `check.base` stays the branch the work goes into. Compared is with the branch below (`below()`): the review, the conflict check, `SQUADRANT_BASE`, and whether there is code at all. `SQUADRANT_TRUNK` is `check.base`.
- **The gate** also wants what passed last below the card in its branch, and the commits that the remote's own branch has: GitHub rebases a branch, and pushes it by force, when the one below goes in and that has no conflict. The session merges both; nothing is rebased or forced.
- **`squadrant task stack`** links by the addresses of the pull requests, with the number of the stack when there is one. It does nothing for a card that builds on nothing, and never marks one ready. GitHub adds only to the top of a stack: a pull request that still stands in an older one, whose others are merged, leaves that first (`gh stack unstack`). With another open one in there the step stops and names it.
- **The lower one changed.** After its steps before review passed, and every five minutes, the daemon looks if the card above has that commit (`checkStacks`). If not, its session is told to merge it in and report again (`fixing.below`, not counted as a failure). While the steps of the lower one run, the card above is left alone. One that is done comes back to work: `doneWord.ran` keeps the "done", and the steps of Done do not run again. The card above that one follows when this one passed.
- **The lower one is merged.** The pull request poll sees it. Its very commits are in the base: `stack` goes, nobody has to do anything. It went in as another commit (squash, rebase): `stack.squash` keeps that commit and the session takes it in with two merges, `<commit>^` and then `-s ours <commit>`. The second one keeps the session's side, so the card below as it was merged has to be in the branch before: when that has work this branch does not (a fix after the last look, a commit by the one who merged), `stack.tip` keeps its last commit, which GitHub names, and the session merges that first. The gate wants it too. Nothing is asked when GitHub wrote the remote branch anew on top of it.
- **Dropped or closed without a merge:** the cards above keep the branch and the work; the drop names them.
- **Merging** is the button on GitHub or `gh stack merge`. GitHub refuses `gh pr merge` in a stack, so the switch does not go together with a `done:` list that merges with it.

**A new worktree starts on the newest base.** `addWorktree` fetches the base and cuts the branch from `origin/<base>` when the local base is only behind it (never following it). With commits of its own on the local base, no remote or no network: the local one, as before. The main checkout is not touched.

#### The mode: who decides

Per project, `squadrant commander mode <mode>` (action `mode.set`), kept in the project's planner `meta.json`; every change is an event.

| Mode | What it means |
|---|---|
| Manual (default) | the operator decides everything, as described above. Nothing differs from a project that never had a mode |
| Automatic | the daemon decides for the goals of the **run**. It needs [Patrol](#patrol) on |

Hanging work is no mode: [Patrol](#patrol) is a switch of its own and works in both. A project that was on the old third position, Patrol, reads as Manual.

Turning it up is the operator's word; the commander may turn it down. Switching Patrol off while a project is on Automatic asks first and puts it on Manual. Automatic is refused while Patrol is off, or while the project's `done.yaml` has no step with `review: true` under `pre-done:`, because it says "done" in the operator's place.

**The run** is a list of goals in order: `goal include <id> [--go] [--before <id>]`, `goal go <id>`, `goal exclude <id>`. A goal needs a [plan in phases](#the-plan-of-a-goal-1342) before it may go. Goals belong to a group, so does the list; each card follows the mode of its own project.

**"Done when"** (`doneWhen`) and **unsure** (`unsure: { why, reading }`) are fields of a card, set at `task.create` or `task.edit` by the operator or the commander (`task add|edit --done-when … --unsure … --reading …`, `none` removes). The session gets them with its brief, and a message when they change.

**Planning a goal.** The commander includes the goal, starts a planning agent with the skill [`goal-planning`](../plugin/skills/goal-planning/SKILL.md), writes its answer into the records and sends `goal.propose { id, order, safer }`: the plan, and a safer plan over the same cards. It needs no word, it decides nothing, and it is refused for a goal that is not in the run or may go already. The operator gets one notice with the phases, the unsure cards and how to say go. "Go" (`goal go`, or `goal include --go`) also clears the unsure marks.

**No answer.** In Automatic, `waitMinutes` after the proposal (counted from when the mode went up, if that is later) the daemon writes the safer plan and lets the goal go, marked `run.saferSince`; the board shows `run.waitsUntil` until then, and the machine is kept awake. A goal that had phases and got no proposal runs with those. A goal with neither waits, is listed as "no plan was made" and holds nobody. Under the safer plan:

- one card of the goal at a time, whatever the cap says, sure cards before unsure ones;
- a parked card holds only the phases after it;
- an **unsure** card is built with the planner's reading, runs only the `review: true` step before review, pushes nothing and waits for the operator. The next unsure card starts when this one is finished. When the operator says done on it, the steps that were left out run first, then Done;
- a go that comes later lifts all of this; the plan stays the safer one.

**The review of a plan** (t57, `planner/plan-review.ts`). In Automatic no plan is accepted before a fresh agent read it: the same reviewer as in the review step below, read-only, in the folder of the card's session, with the card, its "done when", the goal, the recorded decisions, the plan note and its file. The daemon runs it as a sub-process (`task _review-plan`, at most 20 minutes, one per card; it is not counted as a session) and keeps the log as `plan.log`, then `plan-2.log`, … beside the logs of the steps. Meanwhile the card stays in Planning and says "Plan in review"; nobody is notified.

| The reviewer says | What follows |
|---|---|
| `PASS` | automatic mode accepts the plan |
| `FAIL` with findings: a requirement is missing or contradicted, the plan rests on something untrue in the code, it does more than the card asks, or it hides a choice that is the operator's | the plan goes back to its session with the findings; the next one is reviewed anew. The third one turned down parks the card, with the plan still there |
| `OPERATOR`: the card says that they must see it first, or the plan does something that cannot be undone or lies outside the card | the card is parked: only the operator accepts this one |
| nothing usable | asked again after 10 minutes, at most three times, then the card is parked. A plan is never accepted for want of a reviewer |
| nothing after 21 minutes, or an answer that could not be kept (t67) | the same as nothing usable: the review is stopped and counted, without a restart of the daemon. The next try does not wait for the old process. An answer that could not be kept is a fault for Patrol |

A card parked by any of these names the last reviewer in its reason, and says when it is weaker than the builder's model.

What the operator does with the card starts the count anew. The door refuses `task.accept-plan` by automatic mode for a plan whose own review did not pass. When automatic mode stops deciding for the card, the plan waits for the operator like any other.

**The live check of the whole goal** (t57). When every card of a goal in the run is done, and at least one had code, the daemon makes one more card, "Live check of the whole goal g…" (`checksGoal`), in the phase after the last. It runs like any other card, on a crew, in a worktree cut from the merged base: it tries every "done when" line and what the cards do to each other on the running product, changes no code, and files a card per defect, which is then a [follow-up](#follow-ups-of-a-goal-t87) of the goal. It is told which follow-ups are open, so that it files none of them twice. It cannot be reported finished without `--live-check <folder>`, with the `review.html` in it, or `--live-check-skipped <reason>`. More work in the goal after that gets a new one; dropping the card is a no to it.

*Its result* (t67). Whoever reports it says in one word what it found about the "done when" lines, with `--live-result` (`live_result` in the crew signal tools, `liveResult` at the door). Without one of the three words the report is refused. No other card needs it.

| Result | Meaning | Colour |
|---|---|---|
| `holds` | every line holds | green |
| `partly` | some lines do not hold, or could not be tried | amber |
| `does not hold` | none of them does, or what the goal is for does not work | red |
| `not made` | it was skipped with a reason; nobody types this one | grey |
| no result given | reported before there was a result; its text is all there is | grey |

A defect outside the "done when" lines is a card, as before, and does not change the result, so a failed check in `review.json` does not either. The result stands on the goal and in its drawer, in the run report (file, page, list of runs, short form), in `task status` (in its colour in a terminal), and in the notice that all is done. "Made before its last cards" ("before the last cards" on the board) says that work of the goal is open, or ended after that check was made. It is computed from the newest live-check card that was not dropped (`planner/goal-live.ts`, `live` on the goal) and holds nothing up: only the operator marks a goal reached.

**Goal check.** When nothing in a goal that ran can move any more, the live check included, the daemon asks the commander once to have a subagent check the combined result against the "done when" lines. It names the open follow-ups, to be judged. It waits for the live check of the whole goal and names its result (t67): while that card is open without a report, also when it is parked or waits for the operator, nothing is asked, and the report says that the goal check comes after it. A dropped card is not waited for. When a live check is reported again, the verdict on the one before is thrown away and the goal check is asked again. `goal.check { id, verdict, text }` (commander; `met`, `partly`, `not met`) is kept on the goal's run and written into the report as "read by an agent".

**Where the work is** (t57, `planner/where.ts`). For the open goals of the run the daemon looks up, every 5 minutes and after each Done, three facts about the done cards with code: **merged** into the base (by the commit, or by the merge commit of the pull request, so a squash counts), **in a build** (the first release tag that has it, else the build installed here), **running on this machine**. They stand on the goal on the board beside "Mark reached", in `task status` and in the report. What cannot be found out is "not known", never "no". squadrant knows what runs only for its own repo: the version of the daemon itself, unless that runs from a checkout. Another project says it in its `done.yaml`: `running: <command>`, run in the project's folder with 20 seconds; its last line is a version (`1.4.0`, `0.49.0-dev.g1a2b3c4d`) or a commit. The lookup fetches the base and the tags and decides nothing.

**A goal is marked reached only by the operator** (`goal.reach`; the commander passes their words on). The door refuses it from the daemon, whatever the checks say.

**The review step.** `squadrant commander add-review` (`workflow.add-review`, the operator's word) puts it first under `pre-done:`. It runs `squadrant task review`: a fresh agent without a tab, read-only as far as its CLI allows (Claude: only Read, Grep and Glob, no hooks, no MCP servers; Codex: a read-only sandbox; OpenCode: its plan agent; Gemini has no headless adapter and cannot review), with the diff, the card, its "done when", plan and recorded decisions. It exits 1 with the findings when one is a blocker or a bug, or with a sentence that says it is not about the work when the agent did not answer. A step can name the CLI of the daemon that runs it with `$SQUADRANT_CLI`. Agent and model: `defaults.roles.reviewer`, else those of the session that holds the card (so the fallback is not weaker than the builder), else `defaults.roles.crew` (the builder's model is not recorded, it is Gemini, or it runs through a proxy or direct backend). The verdict line names the model, and says when it is `WEAKER than the builder's`, not comparable with it, or the builder's is not recorded (only Claude's haiku, sonnet, opus and fable are ranked). Each try of a step writes its own log under `<stateRoot>/_planner/<project>/runs/<task>/` (`pre-1.log`, then `pre-1-2.log`, …), so a retry keeps what the failed one said.

**What a review leaves for the next one** (t65, `lastReview` on the record: `sha`, `card`, `notes`; the findings are in `rounds`, see below). `task review` prints what the reviewers said as its first line, `{"taskReview": …}`, and the daemon takes it in with the commit that was checked, only for a step with `review: true` and only when the review was completed. The next review reads the diff from that commit, only in files that the work itself changes against the base, so a merge of the base brings in no other files. It is given the open findings, the settled ones and the notes, says of each open one if it is fixed, and makes no new finding in code that was reviewed unless the new change breaks it. When title, text or "done when" changed (`card` is their digest) it checks the new text against the whole work. When the commit is not in the branch any more (a rebase), and for a card that Patrol made, everything is read again, with the same findings to judge. When the last review passed and nothing of the work changed, no agent is started.

A diff over 150,000 characters is split between files into parts, each read by its own fresh agent at the same time; every part is told the files of the others. One part that still sees an earlier finding keeps it open; one without an answer ends the others, and the review was not made. More than 8 parts are not reviewed. A single file over the limit is a part of its own and is cut, with the note to read the file.

<a id="the-rounds-of-a-review-t86"></a>
**The rounds of a review** (t86; rules in `planner/rounds.ts`, [design](specs/2026-12-31-review-loop-design.md)). `task review` only says what was found. The daemon counts it and decides what follows, whatever the exit code of the command:

| Level | What it is | What happens |
|---|---|---|
| blocker | loses data, gets around an approval or a security rule, or a "done when" line is not met | sent back; still open after three tries the card waits for the operator, unmerged. Never a follow-up |
| bug | real, but it can wait | sent back; still open after three tries it gets a follow-up card, and the steps go on |
| minor | small, or taste | written down. It sends nothing back and gets no card |

- **A finding** is on the record (`rounds.findings`): `F1`, `F2`, … over all rounds, level, places, what, how to check, tries, state (`open`, `fixed`, `follow-up`, `allowed`, `disproved`, `noted`). A **try** is one time that it was sent to the session. One without a level is a bug; one that the next review does not mention stays open.
- **Another old place** of an earlier finding is a finding of its own, `case of F2`. It becomes a follow-up at once, unless it is a blocker.
- **At most five reviews** in a loop (`MAX_ROUNDS`). From the fifth on nothing goes back: open bugs become follow-ups, open blockers stop the card. The count and the tries begin again when all steps passed, with "Send back", and with a finished report after the operator answered at the stop.
- **A second agent** gets the blockers of a round and tries to disprove them: each stands, is a bug, is minor, or is wrong. It has what is left of the 18 minutes; with less than two, or without an answer it can use, they stand.
- **"Let this finding pass"** is written on the card and the next review follows it. For a blocker that counts only when the operator typed or did something on the card after the finding was made.
- **Not counted here:** a failed push, CI or conflict, a review that was not made, and a review command of the operator's own that prints no such line. They keep the count of three in a row (`fixing.n`), which a round of findings leaves as it is (`fixing.review`).
- **Follow-up cards** are made by the daemon in the backlog, without a ticket: the finding in full, the round's file, the goal it was found in, and open cards that name the same file. A finding and its other places share one card while it is in the backlog. The two cards are related; the follow-up is not linked to the goal, it is one of its [follow-ups](#follow-ups-of-a-goal-t87). The text of the pull request gets a part "Known and left open" with the place and the words of each that is not solved since (its card done, or merged back), without the card. Nobody reads that part before it is pushed, so the daemon looks at it: a home folder becomes `~`, and one that names a token, a mail address or another registered project is only counted ("1 more, not described here"), on every card. A pull request that is open already keeps its text. A fix of Patrol's that left one waits for the operator.
- **Every round in full:** `<planner root>/<project>/tasks/<id>/review-<n>.md`, among the files of the card and in the Documents tab. The history has one line per round ("Review 2: 1 blocker and 1 bug sent back, 1 follow-up (t120), 3 minor"), the board shows the open findings with level and try.
- A card from before has its old findings as open bugs that were sent once.

**What is decided**, on the daemon's tick, by rule (`planner/automatic.ts`) and through the same door as everything else, as `{ role: "daemon", via: "automatic" }`, never as the operator's word:

| When | It does |
|---|---|
| a goal is active: the first one in which something can move without the operator | starts the cards of its first phase that is not done |
| a plan is ready | has it [reviewed](#the-mode-who-decides) by a fresh agent, then accepts it, sends it back with the findings, or parks the card |
| a session asks the operator | tells it to take its own recommended option and to record it (`report.decided`); the fourth time it asks, the card is parked |
| the question is marked `mustWait` (a crew: it starts with `MUST WAIT:`), or a captain passed a crew's question up | parks the card |
| the work is finished and the steps before review are through, the review among them (work reported before the project had a review gets it first) (never an unsure card) | says done; the project's Done steps run. Work without code is done with no steps, and listed |
| a session gave up, a step stopped for the operator, or the door refused the decision | parks the card with the reason |

Only starting is limited to the active goal; cards that are at work are decided for in every goal that may go. The next phase starts when the phase is **done**, not finished: its worktrees are cut from a base that has the work.

**A parked card** (`parked`, action `task.park`) stands in "Waiting for you" and is left alone. It holds the later phases of its goal, not the cards beside it; when nothing in a goal can move, the next goal becomes active. It is taken up again by what the operator does with it (answer, redo, try again, …) or types in its tab, also when that concerns a crew of it. A card put in the backlog by hand, or whose session was closed by hand, while its goal runs is parked too.

**Never decided:** drop, sending finished work back, done without the workflow, and closing or reaching a goal.

**What sessions are told.** The mode is part of the line about the goal. A session at work gets one message when automatic mode begins to decide for its card and one when it ends. Child cards stay their captain's.

**Holding back.** At most `sessions` sessions at work before another is started, over all projects; the operator's own starts are never held. Two sessions whose turn died on an API error within ten minutes stop new starts for 30 minutes (`runs[].pausedUntil`). While a goal is active the machine is kept awake (`caffeinate`, macOS only; the lid has to stay open); on battery there is one notice, and under 20 % nothing new starts.

**The report** is written when nothing in the run can move without the operator, and again with the morning message: `~/squadrant/planner/<project>/runs/<day>-<time>.md` (a second run of the same minute has its second in the name too), with what is done, what was decided, what waits and why, and what was not checked. Per card it also lists each step that failed with its finding, how often the work or its plan was sent back, and the cards that the run's sessions filed. Per goal it has its open follow-ups (their number is in the first line of the short form, with a line for each), the live check of the whole with its result and evidence, where the work is, and the goal check. Its short form goes to the tab and to Telegram. The record of the last run is in `_planner/_runs/<scope>.json` under the state root and on the board as `runs`.

*Which goals.* A report lists the goals in which automatic mode did something while the run lasted, those that had their go (or no plan) and an open card when it began, and those that got their go while it lasted. A goal that was finished before the run is not in it, also when it got a new card since.

*The runs of 30 days.* Each report is also kept as data, `_planner/_runs/<scope>/<started>.json`, for today and the 29 days before; the report files are never removed. It is saved when the run ends. After that nothing that happens to its cards and goals changes it or the file: a card that is answered, moved, dropped or reopened stays as it stood. Added is only what comes of the run until the next one begins: a card of it that is done, where the work is, whether the goal was reached, and the verdict of its goal check, also when that comes later still. The short form and the page's last run say what waits now. The first time, the runs from before reports were kept are put together once from the log (`rebuilt`: what waited then is not known). The daemon request `planner-run-report` gives the last run as it stands and a line per run, and with `at` (when it began) one report in full.

| Setting | Default |
|---|---|
| `defaults.planner.automatic.sessions` | 3 |
| `defaults.planner.automatic.keepAwake` | `true` |
| `defaults.patrolHealers`, `defaults.patrolHealsPerDay` | 1 and 5, see [healing a fault](#healing-a-fault) |
| `defaults.patrolAutoFix` | on; see [healing a fault](#healing-a-fault) |
| `defaults.patrolUpdates` | `on`; `off`: a develop build does not [update itself](#this-mac-follows-develop) |
| `defaults.patrolEveryMinutes` | 30 (the older `defaults.planner.patrol.everyMinutes` is still read) |

##### Hanging cards

[Patrol](#patrol) looks for hanging cards in every project that runs the commander, on Manual too: every `defaults.patrolEveryMinutes`, at once when it is overdue after a wake, and on "Run now" (`squadrant task patrol`, action `patrol.run`: the operator and the commander; refused while Patrol is off). The looking is Patrol's own run: it asks the daemon what only it knows (`patrol-facts`), reads the board, the process list, when each session last wrote its transcript (Claude) and GitHub, and hands the findings back (`patrol-findings`). The daemon checks each one against the record again before anything is done (`planner/patrol-run.ts`; the rules are in `@squadrant/patrol`). It answers the run at once; the message to the commander follows by itself, as a large commander is compacted first.

| Finding | What a script does first, at most twice per card and cause | Then |
|---|---|---|
| `no-report`: a turn ended with nothing reported and nothing pending (crews too; also after an API error), or a captain's turn ended (on Manual: was not cut off) while a question of its crew to it is open for 30 minutes | asks for the report; for a question, with the crew and its words | commander |
| `silent`: a captain or a crew is still silent after it was asked | asks once more (once) | commander |
| `session-gone`: the session is closed or failed, or stalled with no process left (a crew in one long command is called stalled too, and is at work) | reopens it with what it missed | commander |
| `action-failed`: a start or another action failed | tries it again | commander |
| `not-delivered`: a message did not arrive | sends it again, reopening the session if needed | commander |
| `merged-unreported`: the pull request is merged and nobody reported | tells the session to report | commander |
| `dialog`: a dialog is open for more than 10 minutes | nothing | commander |
| `no-life`: at work, and no sign of life for an hour | nothing | commander |

Not a finding: a parked card (and its children), a card in the backlog, done or dropped; what waits for the operator (question, plan, finished, gave up, stopped step); on Manual, a session that was closed through squadrant, or whose turn a person cut off; a captain that waits for its crews, also for one that is asked for its own report first (one that left a crew's question open does not); a crew that the operator took over; a session with a background task or a wakeup of its own; anything while a run is paused. On Automatic only the cards of goals in the run, their children included.

**Repairs** go through the door as `{ role: "daemon", via: "patrol" }`, are events (`patrol.repaired`), and are counted on the card (`repairs`) until it makes progress: a report, an accepted plan, an answer, or the operator typing; what was tried for `no-report` and `silent` on a captain is also forgotten when its crew asks it something, and when it answers or passes the question up.

**The commander** gets what is left in one message per patrol, each card and cause once. It may `task.resume`, `task.retry`, `task.tell {id, text}` (a message to the live session), `task.park`, and for a crew's dialog `task.pick` an option that declines, only for a card of its last patrol message (a captain's dialog cannot be picked from outside its tab). When it has not taken the message by the next patrol, or its session does not run, the cards are parked on Automatic ("the commander was not there to look") and only listed on Manual. A card that still hangs at a later patrol after the commander looked is parked on Automatic too: it would hold its goal and the goals behind it. The daemon starts no commander. An idle commander whose context is **100k tokens or more** is compacted before that message, because waking it sends the whole context again: the message goes into the mailbox once the compact runs, and delivery is held until it is over. If the commander is not idle within 2 minutes, or there is no way to compact it, it gets the message as it is. A failed compact costs nothing but the attempt, and nobody is told. (`wakeCommander` in `daemon/planner.ts`, `CompactFirst` in `daemon/captain-compact.ts`.)

On Automatic the daemon also keeps GitHub updates that a pull request of a card in the run was merged, closed or conflicts off the commander's mailbox: it follows these itself. Comments and reviews still arrive. The board has `patrol` per project (`at`, `next`, `last`), and `patrolOff` when the switch is off; the report of a run has a section "Patrol".
| `defaults.planner.automatic.waitMinutes` | 15 |
| `defaults.roles.reviewer` | the builder's, else the crew's |

#### When a command fails

No command is reported as done before it is. A start, reopen, close, dialog pick or judging goes on after the reply, which says `Requested, not done yet: …`. What can be known at once (no host, a session that is open, a reopen already under way) is refused at once.

A dialog pick goes with the words of its dialog (#1314): the card sends the words it shows, `task pick --expect <text>` a part of them. The daemon refuses the pick when another dialog is open, and the run that types it checks once more right before the first key. A captain's permission prompt says what it is for like a crew's (`permission prompt (Bash(<first 80 characters>))`), never the whole tool input.

| | Where the failure shows |
|---|---|
| Record | a failed start step keeps its reason; a reopen, close, pick or message keeps it in `op` (`what`, who asked, since when, reason) until the next success; a failed end in `closing` |
| Card, `task status`, `task show` | the reason in plain words, with "Try again" (a pick is made again in the dialog) |
| History | one entry with the reason. "Started", "Reopened" and "Closed" are written only after they happened |
| Who asked | the commander or the captain gets one message; the operator a notice on the task's tab (and Telegram where linked). cmux keeps only the latest notice per tab, so the card and the record are what to rely on |

A crew or captain that opened without its task or brief is a failed start with that reason, at once. A reopen that failed because claude did not come up in time is cleared, with "Reopened" in the history, when that session later shows life. A failed reopen leaves the session holder as it was. An operation that was running when the daemon stopped is marked failed at the next boot. A second resume while one runs is refused; a message that would reopen the session waits for the one under way.

#### Who may do what

The daemon decides, not a prompt.

| | Operator | Commander | Captain, crew | Any other agent session |
|---|---|---|---|---|
| Done; plan accepted or sent back; goal carried over, let go, reached, deleted | yes | with the operator's words (`word`), kept in the event | no; a captain may pass on a plan's acceptance, or "done" for its own card after it reported finished, when the operator typed in its tab since | no |
| Turn the mode up; put a goal in the run or let it go | yes | with the operator's words; turning it down and taking a goal out also without | no | no |
| Redo, drop | yes | with the operator's words | a captain: its own card and its children | no |
| Start, retry, resume, move, put aside, reopen, close the session | yes | yes | a captain: its own card and its children, also one the operator dropped | no |
| Create, link, due date, goals, the plan of a goal and the start of its phases | yes | yes | file a task in the backlog; a captain also adds, edits and dates its own children | file a task in the backlog |
| Answer a question | yes | no | a captain answers its crews | no |
| Report (plan ready, question, finished, gave up) | no | no | for its own task | no |

**A captain's cards ([#1304](https://github.com/tu11aa/squadrant/issues/1304)).** A captain moves its own card and its children without the operator's word, each move in the history in its name, and gets no message about its own moves. "Done" stays the operator's, also through a move: a captain only passes it on for its own card, when the operator typed in its tab after its finished report (kept in the event as the operator's words, `via: tab`; no message back to the captain, and its session closes after that turn). Its own card goes from the backlog to In progress only if the plan was accepted before; otherwise it goes to Planning. A `crew send` or `crew resume --message` that reaches a crew puts its card In progress when it was finished, done, dropped or in the backlog, with one line (`Reopened by the captain: …` or `Started by the captain: …`); a message to a crew at work adds nothing. A resume writes this before it launches the crew (#1314), so a captain stopped halfway leaves no crew at work on a card that says done; a launch that fails shows on the card as given up, with the reason. A crew's report is never dropped: on a backlog card it shows on the card, on a done or dropped card it is a history line and the captain is told.

**Limit.** Who is asking comes from the environment of the process and its session id. This stops mistakes and a session that oversteps its role. It does not stop a hostile process that removes those variables: a local socket gives the daemon no proof of who is calling.

**Questions.** A crew asks its captain first. The captain answers (`crew_send`) or passes the question up (`report.pass-up`); then it waits for the operator, with both tabs named. Whatever the operator types in the tab of a session with an open question closes it; typed in the crew's tab, the answer is shown to the captain. A question that was passed up is not closed by the captain's message unless the operator typed in the captain's tab after it. Messages squadrant relays, notices of Claude Code, slash commands and prompts a session scheduled for itself do not count as typed. When the operator sends back or reopens a child task and its parent is open and has a session, the captain is told: the child, its step, the comment and the children of later steps with their stage, so it can redo them in plan order. The daemon redoes nothing by itself.

**What counts as typed.** A typed prompt, and an answer picked or typed in Claude's question dialog (`PostToolUse` on `AskUserQuestion`), for a captain and for a crew that holds a task. Not: a dialog that was cancelled (no hook runs) or closed by itself (`afkTimeoutMs` or a "continued without an answer" text in its result), an answer given by `squadrant crew answer` (the daemon is told before the keys are sent; the next dialog answer of that crew within 5 minutes is not counted), a sub-agent's dialog, and a command typed with `!` in the session's tab: it runs with the same environment as a command the agent runs, so the daemon takes it for the session's and the refusal says what works instead (#1313).

**A crew's signal is not lost either.** `crew signal done|blocked|failed|review` (and the `crew_signal_*` tools) that cannot reach the daemon's socket is kept in `_crew-inbox/` under the state root, with what the crew said about its work (live check, pull request text), and the crew is told `kept; it counts once the daemon is back, and you are told if something is missing`. The daemon applies the files in order at its next boot (before it reconciles tabs), each once, with the time at which the signal was made, through the same checks as a live one: a finished task still refuses it, and then the captain gets the refused text in the mailbox. A signal that was applied is announced as usual. A kept `done` or `review` of a crew that holds a card passes the same local gate before it counts (t52). What the gate refuses is not applied: it stands on the card, and the crew gets a message with everything that is missing, solves it and signals again; a closed session is opened for it, unless the card was put aside. A crew that signalled again after a refused one gets no message for the first: the later one decides. While kept signals are being looked at, the sweep waits, and so does what a captain sent its crew meanwhile. The end of a crew's session (its process found dead, a session-end hook, a tab that is gone) ends its record only after that crew's kept signals are applied, so what it said before counts first. The evidence gate runs in the crew's own process, so it refuses before anything is kept. A daemon that answers with an error, or a request that times out, is not a missing daemon: that signal fails as before. `crew send` and `crew resume` keep nothing.

**Nothing is lost while the daemon is down.** The hooks of a session that holds a task write what they saw (a prompt, a dialog answer, a self-scheduled prompt, a captain's turn end) to `_planner/_inbox/`, and `crew send`, `crew resume --message` and `crew answer` write what a captain sent its crew there (#1314; by the crew's name when its id cannot be looked up; a crew that had finished gets its own record reopened too, so that its next report counts), under the state root and then tell the daemon. The daemon applies the files in order when it can, each once, with the time at which it happened, and before any `planner-do`. So text typed before a plan or a finished report never counts for it, however late it is recorded.

**More work on a card that waits ([#1318](https://github.com/tu11aa/squadrant/issues/1318)).** When the operator types into the tab of a card that waits with a finished report, a plan, or steps before review that run or stopped, the card is at work again at once: In progress, or Planning for a plan. So does a message with `task.tell`, or with `task.resume` from the operator or the commander. What it waited with is kept (`more` on the record), so "done" and "yes" count as before; meanwhile automatic mode decides nothing for the card, no further step before review starts and the next phase of a goal does not start. The session is told once, by the prompt hook, what to do with the words. Not while the steps of Done run, or while a step before review waits for the session.

When the turn is over with nothing still to come (a message, a question, a background task, a wakeup, a working crew), or the session was closed, the daemon looks at what changed:

| Found | Then |
|---|---|
| The card was not edited, and the branch is still the checked commit with nothing uncommitted | the card waits again with the same report, with no second notice (event `task.waits-again`) |
| The card was edited, or there is a new commit or an uncommitted file | the report and a run that stopped are taken back (`report.taken-back`). The session is asked once to report; if it stays silent the card is under "Waiting for you", for a crew too |
| It was a plan | the plan waits again, or the new one does |

A session that works in the project's own checkout is compared with what lay there at its report (t51): a file that changed since, or a new commit that is on no remote, counts as work; what was pulled does not.

**The card says what the task is now.** After such words the next finished report, or a crew's done signal, is refused until the session has edited the card (`task.edit`, title or text); the refusal quotes the words. The same title is enough when nothing about the scope changed. An answer to the session's own question needs no further edit. Work that is sent back (`task.redo`) asks for the edit and is not refused. "Done when" stays the operator's and the commander's to set. Only Claude sessions are held to it, and only their typed text is seen: for another agent use "Send back" on the board, or the commander.

**A captain or a crew that ends its turn without a report.** 60 seconds after its turn ended (the `Stop` hook), with the task in Planning or In progress and nothing to explain it, the daemon sends it one message that names the four reports, or says to go on. Not while: a question, plan, finished or gave-up report is open; a child works (also one called stalled, which may only be some minutes in one command), is being started, has a question out to the operator, or is idle and being asked for its own report first (11 minutes at most); a message to it is pending; it is being started, stopped or closed; it has a background task or a wakeup; it is a crew whose last words went to its captain (a reply, a question, a failed turn); or it is a crew that the operator took over (`crew takeover`): nobody is asked or told about it until it is handed back, and its captain waits for it. If it ends its turn again without a report, the card is **Waiting for you** ("is silent: ended its turn without a report"), with one notice. It is asked again only after the operator typed, a message reached it or someone else changed the record; its own changes do not count. The same in both modes. Codex and OpenCode crews have no `Stop` hook here: their `task.turn.started` and `task.turn.completed` events count instead. A session that only holds a card (role `session`) is never asked.

**A crew that stays silent is told to its captain (t49).** The captain gets one message with the card and the step, and what to use (`crew_read`, `crew_send`); the card is not under "Waiting for you". If the captain does nothing about it, it is asked for its own report, and then the operator sees that. A crew without a captain, or whose captain's card has ended, waits for the operator like a captain does.

**A turn that a person cut off (t49).** Esc and a denied permission fire no `Stop` hook. The record keeps when a turn began (`began`) until its end is reported; a session that has been idle for 10 minutes with it set was cut off. On Manual, and on Automatic for a card outside the run, that is one notice, "its turn was cut off and nothing was said since", with the same split: a crew's captain by message, else the operator with the card under "Waiting for you". The session itself is not told to go on, by the daemon or by Patrol, as somebody wanted it to stop. On Automatic for a card of a goal in the run, and for a healer's card, Patrol asks it (`no-report`). A turn that died on an API error is not cut off: that is told at once. A session that ended in its turn is not either. While a captain's crews work, nobody is told; a crew that waits for its answer is no reason to wait, and the notice names it. The notice comes once and ends when the next turn of the session begins (typing, or a message that reaches it); a change of the card does not repeat it.

**A session that ends by itself ([#1311](https://github.com/tu11aa/squadrant/issues/1311)).** A tab closed by hand, Ctrl+C or a crash of the session of an open task is one line in its history (`… ended, not closed by squadrant`), at the time the `SessionEnd` hook saw it (kept in the inbox while the daemon is down), or else when the daemon noticed it, which the line says. No line when squadrant closed or restarted it (`task close`, `crew close`, `side close`, `shutdown`, a reopen, a start), after `/clear` or `/resume`, or when the session is back within a few seconds.

**Crew notices** of such a project go to the captain that started the crew. A crew the commander started shows in the records, with a desktop notice and Telegram where linked. Nothing is typed into the commander for them.

#### Goals

A goal has a text, a period (day, week, month), a last day and a state. A week ends on Sunday; `--deadline` sets another day. Goals belong to the project's `group`, or to the project without one. Their ids are unique over all of them. A project that joins a group takes its goals along; one that leaves a group others still use takes its own copy of each goal its tasks are linked to; the last one to leave takes them all. Each such change is an event. A parent task belongs to one goal or none; children take it. Any task can have its own due date; each date that passes while the task is open adds one to its rollover count.

The session of a linked task is told one line: the goal, its last day and days left, tasks done of tasks linked, the task's due date, and to fit the scope to the time. It is in the brief, comes back after a resume or a compact, and is sent again when the goal or a date changes. An unfinished goal of an earlier period is listed with "carry over or let go?"; nothing rolls by itself.

**A done task keeps its goal ([#1310](https://github.com/tu11aa/squadrant/issues/1310)).** Linking it to another goal, taking it off or giving it a first one is refused for everybody until it is reopened; the board shows its goal as plain text. A goal's history has one line per real change: task created with it, linked, taken off, moved from or to another goal. Linking the goal a task already has changes nothing and says so.

**Carry over and deadlines ([#1309](https://github.com/tu11aa/squadrant/issues/1309)).** Only a late goal can be carried over. The due dates of its open tasks, and open children, that were on or before the old last day move with it: each keeps its distance to the last day and never lands before today, with one history line per task; a session at work is told once, about goal and date together. A last day in the past is refused on create and edit; one after the end of the goal's period is accepted and the reply says so. The board says how many days a late goal is over.

**Mark reached ([#1308](https://github.com/tu11aa/squadrant/issues/1308)).** One rule, decided in the daemon: an open goal can always be marked reached, also a late one and one without tasks. With open tasks, or open children of its tasks, the first `goal.reach` changes nothing and names them; it goes through with `withOpen: true` (`goal reach <id> --with-open`, the second button of the board's warning), and the history says what was still open. When the last task is done the operator gets one notice, and a line under "Waiting for you" (`task status`, the morning message, the board's header) until the goal is marked or gets new work. The question shows on open goals only. On the board "Mark reached" is on the goal when all is done or its period is over, and always in its drawer.

**Reopening a goal ([#1307](https://github.com/tu11aa/squadrant/issues/1307)).** `goal reopen <id>` opens a reached, let-go or deleted goal again: the operator's (the commander with their words), never a captain or crew. The notice that all tasks of a goal are done goes to the commander's tab (#1314), not to the tab of the last task, which is closing. On the board it is "Reopen" in the goal history, and "Undo" right after Mark reached, Let go or Delete. A goal whose period is over comes back late, with its old last day. A **reached** goal also reopens by itself when one of its tasks is reopened, by anyone, with a history line that names the task; a let-go or deleted one stays closed. A session at work gets one message per change: the goal was reached, let go, deleted (go on unless told otherwise) or is open again; "no longer has a goal" only when the task was taken off it. A task started under a reached goal is told so.

<a id="follow-ups-of-a-goal-t87"></a>
**Follow-ups (t87, [design](specs/2026-12-31-goal-follow-ups-design.md)).** A follow-up of a goal is a card without a parent that came out of its work and is not in it: what the daemon filed because a [review](#the-rounds-of-a-review-t86) could not get a bug fixed, or what the session of its [live check](#the-mode-who-decides) filed. Other cards that sessions file are none. It is computed on every read (`planner/follow-ups.ts`) from the card it came from, and belongs to the goal that this card is in now: `followUp: { of, goal }` on the card, `followUps` on the goal with the open ones. **Open** is one that is not done, not dropped and in no goal. It holds nothing up, is no part of "all done", and nothing starts it, in Automatic either.

| The operator | Board | Terminal | Then |
|---|---|---|---|
| leaves it | Mark reached | `goal reach g1` | the answer and the goal's history name what stays open; the goal keeps showing it |
| moves it in | "Move in", "Move all", or drag it on the goal | `task link t9 g1` | it is work of the goal, in a new phase after the last one; the next ones moved in join that phase until it is through. The old goal check is thrown away, and in Automatic it starts and the live check of the whole goal comes again. A **reached** goal opens again, out of the run |
| drops it | "Drop" | `task drop t9` | as any card, with Undo |

They stand on the goal and in its drawer, on the card ("follow-up of g1"), in `task status`, in `goal list` (also for a reached goal), in the notice that all is done, in the morning message and in the run report. In another goal, or done, one stays in the goal's drawer and is not counted. A card without a goal that a follow-up is merged into takes its place. In a project that [stacks](#stacked-pull-requests-t94), one that a review left on a card whose pull request is not merged goes onto that pull request: "Move in" merges it into that card, which goes back to work with it, and no new card starts. What the live check of the whole goal found belongs to no single pull request and stays a card of its own.

#### The plan of a goal (#1342)

A goal can say which of its tasks start first, which run side by side and which wait. `squadrant goal order g4 't30 t25 t31 > t32 t27 > t28'` (action `goal.order`) writes the whole plan in one line: tasks between two `>` are one **phase**. It links tasks that have no goal yet, takes tasks it does not name out of the plan (they stay linked), and is refused as a whole when one part of it cannot be: an unknown, dropped or child task, a task named twice, a task of another goal. `none` removes the plan. A task of another project of the group is written `beta/t4`. One task: `task edit <id> --step 2` (or `none`), or the Phase picker on its card.

The phase is the task's own `step`, the field that is the step number on a child task. No list is kept: the phases are computed from the tasks on every read (`phases` of a goal), so dropping, linking or unlinking a task needs no repair. A task without a phase holds nothing up. Moving a task to another goal, or off its goal, clears its phase.

| Phase | When |
|---|---|
| through | each of its tasks is finished (reported, waits for you) or done; dropped ones do not count |
| can start | every phase before it is through, and tasks of it are in the backlog |
| running | every phase before it is through, and nothing of it is left to start |
| waits | a phase before it is not through, or, in a project that [stacks](#stacked-pull-requests-t94), there is no single branch to build on yet (`held` says why) |

Finished is enough, not done: the next phase builds on the work, also while you still review it. Work that is sent back opens its phase again.

**Nothing starts by itself.** When a phase is through and the next one has tasks to start, you get one notice and a line under "Waiting for you", and the commander one message (event `goal.phase-ready`). It comes again only when the phase before was opened again and is through once more. The first phase is no news. You start it with the button on the goal, a word to the commander, or `goal start <id>` (action `goal.start`): every task of it that is in the backlog starts, with a captain or a crew as judged. When there is nothing to start, the refusal names what is still open. Nothing is locked: a single task can be started ahead of its phase as always.

A phase waits for all of the one before it, also when a task needs only one task of that. Start that one task by hand.

The one line a session is told about its goal also has its phase and what the phase before left: each task with its pull request and if that is merged, else its branch, else its report. A change of the plan alone sends no message to a session at work.

#### Your own session takes a task

In an ordinary Claude session in the project, or in a [captain without a task](#a-captain-without-a-task-1317), run `/squadrant:take-task` (or `squadrant task take`). The session registers itself as the task's **captain**, whatever the size of the task, and at the end of its turn the daemon restarts it in the same tab, with the same conversation, in that role. So the session you thought it through with plans it, splits it and starts the crews. A session that squadrant wrote down as the crew of a task before (or that you put on a card with `task adopt`) comes back as its captain when it is reopened. The daemon checks that the session really runs and is in the project; it does not restart it while a dialog is open or text is typed and not sent. The skill is in [every Claude session](#projection-cross-agent-config-sync).

**It keeps its model (t73).** The session comes back on the model and thinking level it ran on, also after every close and reopen: a Fable session stays on Fable. They are read from its conversation file at each start (`sessionModel`: the last answer that is the session's own, `requestedModel` and `effort`), so a `/model` typed in between counts and nothing is stored that could get old. **A captain is never weaker than Opus:** a Haiku or Sonnet session comes back on `opus` with the captain's configured thinking level, and `task take` says so before the restart. A `/model sonnet` typed while the captain runs stays until the next restart. A name that is none of the known models is kept. When the file does not say, the configured captain model counts. The card shows the model. Captains that squadrant starts, and all crews, run on their configured model as before. A review by a weaker model than the builder's says so, which is now true of a card built on Fable and reviewed by Opus.

**One clear change needs no plan (t73).** The captain may say so with `report.no-plan` (`squadrant task no-plan <id> "<why>"`): the card goes from Planning to In progress, and the card, `task show` and the history (`plan.skipped`) give the reason. When it turns out bigger, `plan-ready` puts it back into Planning as always. The daemon refuses it:

| Refused | Why |
|---|---|
| in a session that squadrant started (the commander, a rule, Patrol) | nobody talked it through with that session; only the conversation that took the task itself counts (`holder.startedBy`) |
| on a card that automatic mode decides for (a goal in the run) | its plan is what a fresh agent reviews. A card you lead in your own tab is not one, also while the project is on Automatic |
| on a card that Patrol made for a fault | its plan carries the verdict |
| while a plan waits for you, or after you sent one back | your answer counts |
| outside Planning | there is nothing to skip |

It is the word of that one session: when another one gets the card, or automatic mode starts it, a plan is needed again.

**A step of another card cannot be taken.** A step is built by a crew of that card's captain; the refusal names the parent card.

**It moves into the task's worktree ([#1317](https://github.com/tu11aa/squadrant/issues/1317)).** A session in the project's main checkout goes to the worktree the task already has (also one that was tidied away, brought back on its branch), else to a new one. That holds for the work of an earlier captain or crew of the task, whatever its folder and branch were called. When that branch cannot be checked out (it is checked out elsewhere, or a folder is in the way), the session is not moved and is told the branch: it never starts anew beside work that exists. The worktree is found or made before the restart, while the session still runs, because installing dependencies can take minutes. A session that sits in another worktree of its own stays there, unless the task has one. Files that are not committed in the old folder are not moved; the first message after the restart names them. If no worktree can be made, the session stays and is told why. Claude keeps the conversation file under the folder in which the conversation began, so squadrant finds it by session id (`findTranscript`).

Running sessions that hold no task are listed in the status; `squadrant task adopt <session>` makes one a task, `ignore` drops it from the list.

#### A captain without a task ([#1317](https://github.com/tu11aa/squadrant/issues/1317))

For research, brainstorming, specs and documents, with the project's rules, wiki and all captain skills. It works with the commander on or off. It starts no crews and changes no code: its role text says so, and it has no crew tools. Three ways to get one:

| From | How | What it knows |
|---|---|---|
| The Claude session you are in | `/squadrant:join`, or say "make this a captain" | the whole conversation: same tab, restarted at the end of the turn |
| The commander | "give me a captain to think about X" (its tool `captain_open`) | your words |
| opencode, Codex, Gemini, or any shell | `squadrant captain open --brief-file <handoff>`; the `join` skill writes the file | what the file says |

- **What it is.** A [side session](#side-sessions-record-and-resume-1065) with role `captain` and no task, in the folder it was opened in and with no worktree. `side list`, `send`, `resume`, `done` and `close` work on it, also when its tab is in another workspace, and `squadrant launch` brings an unfinished one back. It is not on the board, and it is not listed as a session without a task. The project's own captain or commander gets none of its messages.
- **Tools.** `rules_search` and `status`; where the commander is on also the task records to read, and `task.create` for the backlog.
- **When it becomes work.** With the commander on it takes a task (above) and is that task's captain from then on; its first record is finished (`task`). With the commander off it hands its result to the project's captain, like any side session.
- **How it joins.** `captain join` sends `session-join` to the daemon, which checks that the session runs, is in the project and has no role yet, then uses the same restart as `task take`. If that fails the operator gets a notice with the `claude --resume` line; nothing is lost. Outside cmux there is no tab to restart: the command prints the line to run by hand. It keeps its model and thinking level, with Opus as the least, [like a session that takes a task](#your-own-session-takes-a-task), also when it is reopened (`joined` on its record). One that squadrant opened runs on the configured captain model.
- **Names.** `--name` takes letters, digits and dashes; `captain`, `commander` and names like `t3-…` are kept. Default `captain-1`, `captain-2`, …
- Only a Claude session can be restarted in place, and the captain that is opened is always Claude.

#### Every day

| When | What |
|---|---|
| `defaults.planner.morningAt` (`"08:30"`) | the status to Telegram where linked, and to a running commander |
| `defaults.planner.eveningAt` (`"21:00"`) | the daily log, made from the events; written once more after midnight. `squadrant task log [day]` writes one now |
| every 5 minutes | `gh` is asked about each open PR of a task, and about the branch of a task without one; "PR merged, nobody reported" shows in the status |

#### Where it is stored

| Path | What |
|---|---|
| state root, `_planner/<project>/tasks/<id>.json`, `meta.json` | task records |
| state root, `_planner/<project>/events.jsonl` | every change, with its time, who made it and through what. Never rotated |
| state root, `_planner/_inbox/` | what session hooks saw and the daemon has not applied yet |
| `~/squadrant/planner/goals/` | goals |
| `~/squadrant/planner/<project>/tasks/<id>/` | the task's own `brief.md`, `result.md`, `messages.md`, and `pr.md` (the pull request text) |
| `~/squadrant/planner/<project>/done.yaml` | what runs before review and at done in the project |
| `~/squadrant/planner/README.md` | the guide, written by squadrant |
| `~/squadrant/planner/<project>/daily/<day>.md` | daily logs |

The planner folder sits beside the workspace root, so a dev daemon keeps its own.

#### For the board: one read, one door

| Request | What |
|---|---|
| `planner-board {projects?}` | everything the board draws (`PlannerBoard`, `packages/shared/src/planner.ts`) |
| `planner-do {project, action, by}` | every change (`PlannerAction`); `squadrant task actions` lists them. The dashboard sends `by: {role: "operator", via: "board"}` |
| `planner-check {project, crewTaskId, liveCheck?, noLiveCheck?, liveResult?, prText?, worktree?, leftWork?}` | look at a crew's work before its signal |
| `planner-events {project, since?, until?, task?, goal?, limit?}` | the log |
| `planner-tab {project, task, show?}` | the options of the dialog open in a crew's tab; with `show: true` brings the task's tab to the front |

The CLI and the MCP tools (`planner_status`, `planner_task`, `planner_find`, `planner_events`, `planner_do`) use only these; `planner_find` also asks `gh`, in the caller's process. `scripts/planner-gate-check.mjs` performs every action of the board on an isolated daemon and prints the board as data (`--json`). Two of its checks need ordinary Claude sessions in the project's folder; without them it says "not proven". A read with 200 tasks and 30 running sessions takes about 2 ms; the list of sessions is at most 2 seconds old.

### The board (#1269)

The **Planner** tab of `squadrant dashboard --web` draws the task records and goals of every project that runs the commander: one board per group, and one for a project without a group. It is a screen and nothing else. It keeps no stage and no holder of its own, reads with `planner-board` and `planner-events`, and sends every change through `planner-do` as `{role: "operator", via: "board"}`; what it can do, the tab, the commander and the CLI can do too. Design: [spec](specs/2026-12-24-planner-board-design.md). Picture: [diagram](diagrams/2026-12-24-planner-board.html).

**Columns.** Backlog, Planning, In progress, Waiting for you, Done. The filter at the top (today, this week, this month, everything) goes by the due date in the open columns and by the day a card was done in Done; a card without a due date shows only under "Everything". A column can have its own filter, which stays until you clear it. "Waiting for you" does not follow the filter at the top. A card in Planning that asks something stays there, comes first (the oldest question on top) and is answered there; the filter at the top does not hide it either. With "Parents only" a parent in Planning stays there while a child asks, and moves when a child needs you for another reason. Dropped cards show from the filter of Done, and all of a board's dropped cards are listed behind "Dropped" in the top bar, each with "Back to backlog". A card you just moved or made, and one that is being started, stay visible whatever the filter says. When a filter, a project that is switched off or a chosen goal hides a card that waits for you, its column says how many, and "Show" brings them back. The browser remembers the filters.

**Card number and search.** Every card shows its number (`t36`) before the title. The search box in the bar finds cards by number (`36`, `t36` or `#36`, that card only) or by words of the title. While something is typed all filters are paused, as for a chosen goal, so a done, dropped or child card is found too; a chosen goal still narrows the result. The search covers the board on the screen and says how many cards match on the other boards. Clearing it, or Escape, brings the filters back; the search is not remembered.

**Moves.** Drag a card, or open it and use "Move to".

| Move | What happens |
|---|---|
| Backlog to Planning | the daemon starts a captain, or reopens the one that held the card (a crew for a child card) |
| Backlog to In progress | the captain or crew that held the card comes back. A card nobody held starts a crew when it is easy or a child card, else a captain with no plan step |
| Planning, or a waiting plan, to In progress | the plan is accepted; a large captain is [compacted first](#the-captain-rolls-over-when-its-plan-is-accepted-1320) |
| Waiting (lost) to In progress | the session is resumed |
| Waiting (finished, gave up) to In progress | sent back to redo |
| Any open card to Backlog | its session is closed, after a safe stop when it is at work; worktree and conversation stay |
| Any column to Done | the project's [Done steps](#before-review-and-what-done-does) run, then done; open child cards and an open PR are named |
| Waiting (Done stopped) to Done | the Done steps go on from the one that failed |
| A card whose Done steps run, to Backlog | the steps are stopped |
| Done to Backlog | reopened; a session that is still open is closed |
| Anything else | refused, and the refusal names the allowed moves |

Your move is saved at once. The session gets an ordinary message; the card shows "on its way", "delivered" or "not delivered", and the drawer has each message with the reason.

**Bringing a dropped card back ([#1303](https://github.com/tu11aa/squadrant/issues/1303)).** The notice after a drop has "Undo" (`task.undo-drop`, the operator's): the card and the children dropped with it go back where they were, with their stage, finished or gave-up report, open question and accepted plan, and one history line each ("Drop undone"). A stop message not delivered and a close not run are taken back; a session that had the stop message is told once that the task goes on; a closed one stays closed and can be resumed. It is decided from what the drop recorded on the task, not from the page. Later, use the "Dropped" list, or for a child the "Dropped" part of its parent's sub-cards. Reopening a parent, from anywhere, also brings back the children that were dropped together with it, each with its own history line; a child dropped earlier on its own stays dropped. From those lists the card returns to the backlog; a session is not started.

**Done or dropped with sessions open.** The board asks first: it names the sessions squadrant opened that end with the card, and whether to close them. The box is ticked for done and not for a drop, and never while one is still working or its worktree has uncommitted or unpushed work, or that cannot be checked. "Do this every time" is kept by the browser, for done and drop apart; the dialog still comes when something is at stake, and "Ask about sessions again" in the filter of Done brings it back. Cancel changes nothing.

**What a card shows of its work.** Hard or easy, once known. Its [tickets](#tickets-and-merging-two-cards-1327), each as a link; a closed one is grey and says so. The pull request, as a link, once squadrant knows one; until then, the git worktree its session works or worked in, in every column, as long as the folder is on disk (so a done card shows a worktree kept for unpushed work; nothing for a session in the project's own checkout or a sub-folder of it). Each kind of badge has its own icon and colour: ticket blue, worktree teal, hard pink, easy grey, pull request green when open, purple when merged, red when closed. The drawer has the whole address, or the whole path with "Copy".

**What a session makes for its card is put on the card.** `task.attach` (`squadrant task attach <id> <what> [--title <text>]`) takes a web address, a [related card](#related-cards-files-and-a-prototype) or a file. A web address adds a link: a captain does it for its own card and its crews' cards, a crew for its own. The brief and the role files ask for it. The first GitHub pull request becomes the card's PR; the rest are under "Links" in the drawer, and each is a line in the history. What a Claude session forgets is found at the end of its turn: the `Stop` hook reads its own transcript for tickets and pull requests it created since it took the task (`gh issue create`, `gh pr create`, or an MCP tool that creates a task, issue, ticket or pull request) and the daemon attaches the ones the card does not have. Not found this way: what a sub-agent or a script made, and anything of an agent without that hook; those rest on the instruction.

**Done with steps.** When the project has a [Done workflow](#before-review-and-what-done-does), the dialog lists its steps first, every time, with "Just mark done" beside it; when they cannot run it says why. The card then stands dashed in Done with each step, its state and who does it; before review it stands the same way in "Waiting for you". A step that failed sends the card back to In progress with a box that says what stopped, who was told and which failure of three in a row it is; after a failed Done it also says that Done goes on by itself. Only a step that stays with the operator moves the card to "Waiting for you" with "Try again", "Redo" and "Just mark done" (which leaves the other steps out). A report the local gate refused shows as "Local gate: not yet" with what is missing. A finished card shows what was checked: evidence, CI, the live check or the reason why there was none.

**On a card** you answer a question, accept or send back a plan, tick, send back or drop finished work, retry a failed start and resume a lost session. An open dialog in a **crew's** tab shows its options as buttons, and the pick is typed into the dialog. An answer or a pick is refused when the session asks something else by then. For a captain's dialog the card has "Go to its tab"; further clicks on it are ignored until the first is answered. When there are no options to pick, the card says why in one line. Children show on the board with the step of their parent's plan; "Parents only" hides them, and a parent then carries the question of its child.

**Goals** are in the side bar. Drop a card on a goal to link it, a goal on a card to give it to the whole family, a goal on another period to move it, a card on a period to make it due then. Without a mouse: a card's goal and due date are in its drawer, a goal's period and cards in the goal's. Click a goal to see only its cards. A goal with [a plan](#the-plan-of-a-goal-1342) has a mark per phase (finished, in work, can start, waits) and a button that starts the phase that can start; its cards say "phase 2", and their drawer has a Phase picker under the goal.

**One goal in the drawer (t64).** A goal shows its code (`g6`) wherever the page names it, and `g6` in the commander chat is a link to it. The pen on a goal, "Open g6" on a card, or its line in the goal history opens it:

- **Text, period and last day** have one Save, because every change is a message to each session at work on the goal. A new period brings its own last day until you pick one. What you typed stays when the drawer closes; the goal says "not saved".
- **Cards**, by phase. "Add cards" lists the open cards of the group, those without a goal first, and says which goal a card would leave. Adding, taking off and the phase are saved at once; Undo brings back the goal and the phase. A done card keeps its goal (#1310).
- **Live check of the whole goal**: the card automatic mode made for it, what it found in a word and a colour, what it says, and its report. "None yet" when there is no such card.
- **History**, and Mark reached, Carry over, Let go, Delete. A closed goal is only read, with Reopen.

**The live check, one click away (t64).** A card with a live check has a link "live check" on it, in every column, that opens its report in a new tab: the `review.html` of the run. A folder from before that page was asked for opens the log it has, or is shown in Finder. It is the one the work was reported with, or before that the newest document of the kind `live-check` on the card. "older live check": commits came after it. "no live check": the work was reported without one, and the reason is in the tooltip. In the side bar a goal of the automatic run links the live check of the whole goal the same way: its report with what it found, its card while there is none, or "no goal live check yet". The run report links it too.

**Settings and Report.** A switch beside the title goes between the board and two more views; the button next to it names the [mode](#the-mode-who-decides) of the project. **Settings** has, for the chosen project, the mode, the run (its goals in order, where each one is, "Go", the plan with its "done when" lines and unsure marks, earlier, later, remove, add), the limits, whether Patrol is on and a way to its tab, and `done.yaml`: its steps, and the file to edit. A change is checked before it can be saved, one backup is kept (`done.yaml.bak`), a file that changed on disk meanwhile is not written over, and a save that takes the review step out turns Automatic back to Manual. When Automatic is refused for the want of that step, a button adds the standard one. The numbers are one set for the machine. **Report** looks like the [Patrol](#patrol) tab and shows the same data as the [report file](#the-mode-who-decides): the numbers of the group's last run, a yellow box per card that waits for you, one line per card, and the earlier runs of today, 7 days or a range within the last 30. The search looks through the goals and cards of all of them. A run opens in a drawer with everything its report says; a card opened from there leads back to it. On the board a goal of the run is marked "automatic, 1 of 3", and it shows how much of its work is merged, in a build and running here, and a card shows "parked", "2 choices made for you", "not sure" or "built locally, not sure".

**The commander box** is a chat with the commander of the chosen project. Your message reaches it as `📨 dashboard`; it answers with `chat.reply`. Both are events of the project (`chat.asked`, `chat.answered`) and are kept nowhere else. A chat message never counts as your word for done, redo, drop, a plan or closing a goal: those are the buttons.

**A card's documents** are its own copies (brief, result, messages), the plan, the prototype and the report its session named, the files put on it, and what that session wrote into the [workspace catalog](#workspace-catalog-1268). A document that is a folder with no page to read it by opens in Finder on the dashboard's machine (the same action as the Documents tab's Open in Finder), as does a folder from the catalog; any other opens in a new tab. Notifications are the events of all projects, with the dialogs and lost sessions of the moment. The page reads the newest 200 events of each project, for the notifications and the chat together; `squadrant task events` has all of them. The blue dots and the unread count are kept by the browser.

**The drawer's width.** Drag the left edge of a drawer (or focus it and use the left and right arrows); double click sets the normal width again. It goes from 360 px to the window less 80 px, is remembered by the browser and is one width for every drawer, here and on the Documents page. In a window of 480 px or less the drawer takes the whole width.

Home shows only how many cards wait. The dashboard is a process of its own, which the daemon [keeps running](#starts-with-the-daemon-1301): the board is there whenever the daemon is.

#### Tickets and merging two cards ([#1327](https://github.com/tu11aa/squadrant/issues/1327))

Design: [spec](specs/2026-12-28-cards-and-tickets-design.md).

**A look before a card is made.** `squadrant task find <words>` (tool `planner_find`) lists the cards of the project, also done and dropped ones, and the GitHub issues of its repository (all open ones, the newest 100 closed ones), the ten best of each by how many of the words occur, titles first; an issue names the card that has it. The address of a ticket finds that ticket. It matches words and nothing more: a reader decides. When `gh` cannot answer, the cards are listed and the reply says why the issues are missing. ClickUp, Linear and Jira are not searched.

`task.create` takes `ticket` (`--ticket <address|none>`): the ticket the card is for, or `null` for "looked, there is none" (then the history says "no ticket was found"). An agent (commander, captain, crew, any other session) is refused without it for a card without a parent, unless the text has a ticket link. It is also refused when another open card has that ticket, and told which one; `split: true` (`--split`) says that this is on purpose. You are asked for nothing: your card is made, and the reply names the other card with the same ticket. A session that takes a new task (`task take --title`) and a crew spawned without a card are not asked.

**The tickets of a card** are every GitHub issue, ClickUp, Linear and Jira link in its title, its text and what was attached to it, each once, in that order (a bare `#12` is not one). For GitHub issues of open cards the daemon reads title and state every 5 minutes, with the pull requests; what it read last is on the record (`ticketState`), and a ticket that is closed or opened again is a line in the history. `task status` names open cards whose tickets are all closed, and the reply to "done" names tickets that are still open. squadrant writes nothing to a ticket; for that a project has `Closes #n` in its pull request or a step in [`done.yaml`](#before-review-and-what-done-does).

**Merging.** `squadrant task merge t7 t3` (`task.merge {id, into}`; on the board "Move to", "Merge with another card") puts t7 into t3. t3 gets the whole text of t7 below its own, its tickets, links, files and related cards, both "done when" and "not sure" lines, the earlier due date, "hard" when one of them is hard, and its goal and phase when t3 has no goal. The pull request, plan and prototype of t7 come as a link and files. t7 is dropped with its record unchanged and says "merged into t3"; bringing it back leaves t3 as it is. An open session of t3 gets the added text; when t3 waited for you, it is at work again.

The card that goes must be in the backlog, without open child cards, and both must be open and on the same level (no parent, or the same one); while the steps before review or of Done run for the card that stays, a merge waits. Each refusal says the way out. The board keeps the card that was started, else the older one, and lets you swap. It is your decision: the commander passes your words, a captain may merge two of its own child cards, and automatic mode never merges. The skill [`merge-cards`](../plugin/skills/merge-cards/SKILL.md) helps an agent choose which card stays and tidy the text after it.

#### Related cards, files and a prototype

`task.attach` holds exactly one of `url`, `card` and `path`. The command line tells them apart: `http(s)://…` is a web address, `t34` is a card of the project, anything else is a path, made absolute against your folder (`./t34` for a file of that name). Through `planner_do` a path must be absolute.

**Related cards.** `squadrant task attach t39 t34` writes the link on both records, as ids (`related`). The operator and the commander may link any two cards of a project, a captain its own card with another one; a crew links none. A link says "related" and nothing more: it orders no cards and blocks nothing, and there is no unlink yet. A card and its drawer show a chip with the other card's number, title and light; a click opens it. A session is told one line per related card (stage, pull request, plan, prototype, whatever there is): in its brief and after a resume or compact, and as a message when the link is made (to the sessions at work on both cards). It is told once more when a related card is done. A dropped card sends nothing.

**Files.** A path to a file or folder that is there (`files` on the record, beside `links`). It is listed under Documents with the kind the [document catalog](#workspace-catalog-1268) knows for it, else "File"; a folder opens its `review.html`, `index.html`, `log.md` or `README.md`.

**Prototype.** `report.plan-ready` takes `proto` beside `path` (`squadrant task plan-ready <id> <note> --proto <path>`): a page, or a folder with an `index.html`, resolved like `path`. "Plan ready" on the card has a **Plan** and a **Prototype** button, each when the file is there, and the drawer lists both under Documents. The dashboard serves the prototype's folder (for a single page, the folder it is in), so files beside the page load: `doc/<project>/<id>/proto/<file>`, never one outside the folder (links followed) or a hidden one. The page is sandboxed as every served page is, and may load scripts, styles, pictures and video from that folder only; a video is served in parts when asked (`Range`). Module scripts, `fetch` and web fonts do not work in the sandbox.


### Knowledge System (opt-in writes)

- **Status** — `write-status.sh` does not exist and nothing else writes `status.md` today; existing files are left in place as history but are no longer read by `squadrant status`/`standup`/`retro` ([#630](https://github.com/tu11aa/squadrant/issues/630) tracks a real persisted work-tracking store).
- **Dashboard** — `squadrant dashboard --pane` opens a refreshing sidebar pane in cmux that lists every project's live state, queried from the squadrant daemon's task records. `squadrant dashboard sync-hub` mirrors each spoke `status.md` into `{hubVault}/projects/` so the hub vault's `dashboard.md` Dataview query renders the same data inside Obsidian.
- **Handoff files** — captain writes when in-flight work needs to survive into tomorrow; skipped on uneventful sessions. Live in `~/squadrant/workspace/<p>/` (#983).
- **Daily logs** — captain writes when the day produced something worth a log; not on a schedule. Live in `~/squadrant/workspace/<p>/artifacts/logs/daily-log-<date>.md` (the older `daily-logs/` is still read).
- **Learnings** — recorded when a captain encounters a genuinely surprising or reusable pattern.
- **Wiki** — compiled, indexed knowledge pages in spoke vaults (`wiki/pages/`); promoted from learnings when worth maintaining.
- **Hub Wiki** — cross-project knowledge aggregated by an on-demand `squadrant command --task wiki-aggregate` run.
- Scripts: `wiki-ingest.sh`, `wiki-query.sh`, `wiki-log.sh`.

### Knowledge bases (rules, #893 / #936)

Each knowledge base (KB) is its own git repo under `~/squadrant/kb/<kb>/` (`SQUADRANT_KB_ROOT` overrides that parent dir, for tests; a configured `knowledgeBases.<kb>.path` wins). `squadrant knowledge init <kb>` runs `git init` (a remote is optional) and commits `.gitignore` and `sources.yaml`, so a new KB starts clean. A new KB gets a default `.gitignore` that keeps `raw/` and `.converted/` local (edit it to opt in) and ignores the files that are never committed: `**/_proposed/`, `/scores.json`, `/escalations.json`, `/index.json`, `/verdicts.jsonl`. When a `.gitignore` already exists, `init`, `knowledge reconcile --finish` and `knowledge doctor --fix` append whichever of those five lines it lacks and leave every other line as it is. Rules live in `<kb>/shared/rules/`; a project's own overlay lives in `<kb>/projects/<project>/rules/`, or in `<repo>/docs/rules/` when `knowledgeHome` is `"repo:docs"`. The audit log is `~/.local/state/squadrant/audit/YYYY-MM.<machine>.jsonl`.

```json
{
  "knowledgeBases": { "saitex": { "path": "~/squadrant/kb/saitex", "homeProject": "flooros", "domainCap": 150 } },
  "groups": { "saitex": { "kb": "saitex" } },
  "projects": {
    "flooros":   { "group": "saitex", "knowledge": ["conventions"] },
    "squadrant": { "knowledgeHome": "repo:docs" }
  }
}
```

- A project in a group inherits that group's KB; `projects.<p>.knowledge[]` adds extra KBs. `path` defaults to `~/squadrant/kb/<kb>`.
- `knowledge.<kb>` (the pre-#936 key) is still read as a deprecated alias; `squadrant doctor` reports it as config drift and the drift fix moves it to `knowledgeBases`.
- Old spoke overlays (`<spokeVault>/knowledge/rules/`) move to the project's overlay home too; a project with no group KB or `knowledgeHome` is skipped and reported. A KB left at `<hubVault>/knowledge/<kb>/` is flagged by `squadrant doctor`. `squadrant knowledge migrate [--dry-run]` moves it to the new root (re-homing `rules/` to `shared/rules/`), prints a report, and never deletes. If the move crosses devices it copies and leaves the original.

#### Domains, homes and the merged view (#979, phase 2a)

Every KB holds four **domains**: `rules`, `decisions`, `wiki`, `profile` (profile lives only in `_user`). Spec: [`specs/2026-10-27-kb-phase2-shared-core-design.md`](specs/2026-10-27-kb-phase2-shared-core-design.md). Diagram: [`diagrams/2026-10-28-kb-shared-core.html`](diagrams/2026-10-28-kb-shared-core.html).

- **The folder decides the domain** (D3). A file under `…/rules/` is a rule, under `…/decisions/` a decision. A rule's frontmatter `domain:` stays its **category** (`coding`, `pr`, …); in every other domain a frontmatter `domain:` must equal the folder. On the CLI `--domain` means the KB domain (`rules|decisions|wiki|profile`) and `--category` filters rule categories. For one version a `--domain` value outside the four is read as a category, with a deprecation line.
- **Reserved id prefixes** (D4): `dec.` for decisions, `wiki.` for wiki, `prof.` for profile; rules keep `<category>.<slug>` and may not use those three as a category or id prefix. Ids are therefore unique across domains.
- **Home resolution** (D5, where a project's own items live): (1) `projects.<p>.knowledgeHome` (`kb:<name>` or `repo:docs`); (2) the group's KB → `<kb>/projects/<p>/`; (3) a group with no KB → a local KB named after the group, created by the first write; (4) no group → `personal/projects/<p>/`, created by the first write. Reads never create anything: a home that does not exist yet contributes nothing. `squadrant doctor` suggests (never writes) `"knowledgeHome": "repo:docs"` for a project with no group and no home whose repo has `docs/` and a `LICENSE`.
- **Read set**, in order: `_user/profile` → group KB `shared/` → home KB `shared/` → the home → each `projects.<p>.knowledge[]` KB's `shared/`. Among shared layers the first one wins; the project home overrides shared items with the same id. A project only reads its own read set, so a second company's KB never reaches it.

| Command | Purpose |
|---|---|
| `knowledge list [--project p] [--domain d] [--category c] [--level shared\|project] [--all]` | every live item of the read set, one line each: `[origin] domain id: summary`; an overridden item shows as `[acme/shared → overridden by projA]`. Default statuses: active, stale, accepted; `--all` shows every status |
| `knowledge search <terms…> [--project p] [--domain d] [--category c] [--limit n] [--all]` | the rules scorer over every domain of the read set; logs `item.searched` per printed hit (no hits: one empty event per searched domain) |
| `knowledge show <ids…> [--project p] [--all]` | full item with origin, what it overrides and its sources; logs `item.shown` |
| `knowledge doctor [kb] [--fix]` | besides the repo checks in the next section, for every configured KB plus `_user` (default): checks every item file of every domain folder (incl. `_proposed/`) for D3, D4 and the common fields (`id`, `status`, `sources`, `created`, `updated` for decisions/wiki), rebuilds a missing index cache, hints at a leftover `index.json`, and reports audit-log health (lines of an unknown `kb`, lines with no home). Only `--fix` and the cache rebuild write; exits non-zero on item failures |

`squadrant rules list|search|show` work as before; they are the rules domain of this view. Loaders recurse into category folders, skip `_proposed/` and `_archive/`, and list files with `git ls-files` inside a repo, so git-ignored files are not read. Decisions load now (summary = the `# ` title) but are not injected yet (phase 3).

**Index cache.** The compiled rules index is a derived cache at `~/.cache/squadrant/index/<kb>.json` (override the directory with `SQUADRANT_INDEX_CACHE_DIR`); nothing writes `<kb>/index.json` any more. `knowledge reindex <kb>` and `squadrant doctor` rebuild it, and both print `squadrant knowledge doctor <kb> --fix` (which untracks it) when an old copy is still tracked in the KB repo.

#### KB writes and a clean repo (#979)

A KB repo is never left dirty by a squadrant write: every file in it is either committed by the write that changed it or git-ignored. Spec: [`specs/2026-10-27-kb-phase2-shared-core-design.md`](specs/2026-10-27-kb-phase2-shared-core-design.md) §5.

**What is committed.** Item files, `sources.yaml`, `errata.yaml`, `REPORT.md`, `_archive/` and `_dropped.yaml`. Never committed: `_proposed/` in any domain, `scores.json`, `escalations.json`, `index.json` and `verdicts.jsonl` (see the `.gitignore` above).

**Every write commits.** All KB writes go through one function, `commitKbPaths`: `git add` plus `git commit --only` of exactly the paths that write changed, so two writers running at once never sweep each other's files. It runs with commit signing off, a 10 s git timeout and 3 tries on `index.lock`. There is no daemon writer. Paths with no change are skipped (no empty commits), and a `_proposed/` path or a path outside the KB is refused. Every commit carries five trailers: `Domain:`, `Item:` (one per item, `-` when none), `Level:`, `Session:` (the crew task id, else `CLAUDE_CODE_SESSION_ID`, else `-`) and `Approved-by:`.

| Write | Commit | `Approved-by` |
|---|---|---|
| `knowledge init` | `.gitignore` and `sources.yaml` | `operator` |
| `knowledge apply` | one per run, one `Item:` per written rule | `auto` |
| `knowledge review --apply` | one per run | `reviewer-agent` |
| `knowledge review --resolve`, interactive review | one per escalation | `operator` |
| `knowledge sources --remove` | `sources.yaml` and the stripped rules, one commit | `operator` |
| `knowledge reconcile --finish` | `REPORT.md` and `.gitignore` | `auto` |
| full-pass override-baseline stamps | one per KB | `auto` |
| `profile` writes | one per item, same format as before | `operator`, `agent` or `bridge` |
| `migrate` reference sweep | one per KB repo | `operator` |

- **A commit that fails never fails the write.** The files stay (files are the source of truth) and a warning names `squadrant knowledge doctor --fix`.
- **`repo:docs` overlays are never committed.** A project whose `knowledgeHome` is `"repo:docs"` gets the file written in its repo and nothing else; it stays a working-tree diff for the project's PR.

**Verdicts.** Reviewer and operator verdicts no longer live in the KB. They are appended to `~/.local/state/squadrant/verdicts/YYYY-MM.<machine>.jsonl` (`SQUADRANT_VERDICTS_DIR` overrides the directory), one file per machine like the audit log, and each line carries its `kb`. Two machines never conflict on them. Scoring reads every machine's file it can see, plus the old `<kb>/verdicts.jsonl` for one version (read only, never written).

**`squadrant knowledge doctor [kb] [--fix]`** checks that each KB repo is clean (every configured KB, or just `kb`; `_user` is checked by `squadrant profile list --check`). It reports, per KB:
- the KB dir is not a git repo
- `.gitignore` lines missing from the list above
- tracked files that are never committed: `index.json`, `verdicts.jsonl`, `scores.json`, `escalations.json`, any `_proposed/` file
- uncommitted files: a squadrant commit that failed, or item files edited by hand

`--fix` runs the mechanical fixes without asking: it appends the missing `.gitignore` lines and stops tracking the never-committed files (`git rm --cached`; they stay on disk), all in one commit built on a private index, so nothing another writer staged is swept in. Other uncommitted files are listed and committed only after a y/n on a terminal, one commit per file (`Approved-by: operator`, `Session: -`). That prompt never appears in a crew session or without a TTY. The command exits non-zero while anything is left.

After upgrading, run `squadrant knowledge doctor --fix` once on each existing KB to untrack `index.json` and `verdicts.jsonl` and add the new `.gitignore` lines.

#### Ingest and extraction (#897)

`squadrant knowledge ingest <kb> [--dry-run] [--json] [--local-model] [--max-sections n]` checks every `sources.yaml` entry (mtime + size first, sha only on a difference), converts changed files with `markitdown` into `<kb>/.converted/` (md/txt pass through; a failed conversion is reported and skipped), and prints the section plan for the [`knowledge-extract`](../plugin/skills/knowledge-extract/SKILL.md) skill. `--dry-run` prints the token estimate and writes nothing. `knowledgeBases.<kb>.maxSectionsPerPass` (default 40) caps one pass; the remainder carries to the next. A `sensitivity: local-only` source is skipped unless `--local-model` is passed.

`sources.yaml` entries take `path`, `priority` (`company` > `project` > `agent`), optional `domain`, `sensitivity: local-only`, `review: required`, and `exclude`. A `review: required` source never makes live rules on its own: `apply` sends its new candidates to `_proposed/` (see Classify below). The gate is decided by the entry's `path` glob, not by files on disk, so a renamed or deleted raw file stays gated. `apply` and `review` refuse to run while `sources.yaml` has errors (a dropped entry would silently remove the gate). `squadrant knowledge sources <kb>` shows the flag. A rule ref names one file, however it is written: as `~/…`, absolute, KB-relative, or a legacy path relative to a parent of a declared source (`kb/extracted/x.md` or `flooros/CLAUDE.md` under `~/saitex`). It resolves to the first of those that exists, or, once the file is gone, the first one a `sources.yaml` entry covers. `validate`, the review gate, `sources --remove`, `apply` id matching, merges and errata, and `review` merges and priority all use this one rule, so two refs to the same file are the same ref. A stale or retired rule may have an empty `sources` list (after `knowledge sources --remove`); an `active` rule still needs one, so re-extract it from a new source or retire it. A source-less stale rule cannot be kept active: the reviewer's keep decision escalates as `no-source`, and `review --resolve --reject` refuses with a message to add a source or retire it.

`exclude` is a list of globs, written like `path` (same `*`/`**`/`?` syntax, relative to the KB root, `~` expanded). A file that matches any of them is never ingested from that entry: it is not planned, converted, or counted as changed by the reconcile schedule. Example: `exclude: ["raw/**/_archive/**"]` keeps archived prototypes out of `raw/**`. A glob `path` also never matches dotfiles (`.DS_Store`) or font files (`.ttf`, `.otf`, `.woff`, `.woff2`), with no config; that built-in list is fixed and covers only files that can never be a rule source. Excluding a file does not touch rules already extracted from it: they stay `active` with their source ref, and reconcile never marks them `stale`, because an excluded file is never swept again. The entry still covers the ref, so the rule keeps that entry's priority and `review: required` gate. To drop such a rule, set its `status: retired` by hand, or remove the whole entry with `knowledge sources --remove`. `squadrant knowledge ingest <kb> --dry-run` shows the plan with the excluded files gone.

The skill's output is a candidates JSON file. `squadrant knowledge apply <kb> candidates.json` does the mechanical rest:

| Step | Behaviour |
|---|---|
| Quote check | Normalised (whitespace, line-break hyphenation, smart quotes/dashes, ligatures); not found ⇒ rejected as `ungrounded` (audit `item.rejected`). The char `offset` in `.converted/` is recorded. >20% of a source dropped ⇒ "try docling". |
| Errata | `<kb>/errata.yaml` (optional, git-tracked, next to `sources.yaml`) lists stale passages: `id`, `ref`, `quote`, `reason`, and optional `evidence[]`, `checked`, `by`, `at`, `decision`. A candidate whose grounded span overlaps an erratum span in the same `ref` is **rejected** as `errata:<id>` (audit `item.rejected`). It never goes live and never goes to `_proposed/`, so a settled question is not asked again. An erratum whose quote is no longer found in the source is reported as **orphaned** (the raw file changed): printed by `apply` and listed under "Errata to re-check" in `REPORT.md`. An invalid `errata.yaml` stops `apply`. No file means no change. |
| Id matching | A quote overlapping an existing rule's `offset` in the same source takes that rule's id, whatever the model chose. |
| Classify | new ⇒ `active` (from a `review: required` source ⇒ `_proposed/` instead; a same-meaning candidate for a live rule still merges there); same id + same meaning ⇒ source added, `offset` updated; meaning changed or contradiction ⇒ `shared/rules/_proposed/<id>@<sha>.md` (old stays active); source rule missing from a fully swept source ⇒ `stale`. A second change while a proposal is pending renames the older one to `.superseded` (audit `item.superseded`). |
| Anchors | For each project subscribed to the KB, the repo is searched for `keywords + expanded`; matching `paths`/`symbols` go in `anchors.<project>`. |
| Index | The index cache (`~/.cache/squadrant/index/<kb>.json`) is recompiled. |

`squadrant knowledge validate <kb>` also loads `errata.yaml` (invalid entries fail) and warns on any active rule whose source quote overlaps an erratum passage, which catches errata added after the rule went live.

`item.proposed`, `item.superseded`, `item.applied` and `item.rejected` go to the audit log. Re-running on unchanged sources changes no ids and no files. A pending proposal shares its id with the live rule by design; `validate` and `reindex` do not count that as a duplicate.

#### Rule delivery to Claude (#899)

Rules reach a Claude session through the managed hooks, in-process and under a 1.5s budget (a failure or timeout injects nothing; `SQUADRANT_RULES_INJECT=0` turns it off):

| Hook | Injects |
|---|---|
| `SessionStart` | every active `must`/`must-not` rule (except those with `session: false`), ordered by use and cut at the ≈800-token budget (`+N more` line past it; ordering below), the precedence line `Rules (must) > Decisions (accepted) > the operator's live instruction > Profile > Wiki > Recall (incl. native memory)`, and a one-line `[id] summary` index of opted-in domains (none in phase 2a; decisions join in phase 3, wiki in phase 4; `_user` is never in it, it has its own hook) sharing the same budget, overflow `+N more: squadrant knowledge list` |
| `UserPromptSubmit` | rules matching the prompt: a named file (glob/anchor path), an anchored symbol (`computeTotal`), or enough keyword/`when` terms |
| `PostToolUse` (matcher `Read`) | rules whose `globs` match the file just read, or whose anchor for the current project lists it |

**SessionStart order (#1114).** Project-layer rules first. Within a layer, rules sort by smoothed use rate from `<kb>/scores.json` (last 30 days): `(cited + 5) / (surfaced + 20)`. A rule with no data scores 0.25, so a new rule sits mid-pack; one surfaced 400 times and never cited sinks, and one that agents keep citing rises. Ties go to `must-not` before `must`, then to the rule id. A missing, corrupt or unreadable `scores.json` gives every rule the same score, which is the old order (project layer, `must-not`, id). `knowledge reconcile` refreshes `scores.json`, so the order follows it. A rule with `session: false` in its frontmatter stays out of this block and fires only on its path/prompt triggers.

At most 5 rules and ≈800 tokens per injection; each rule is shown once per session; overflow collapses to `+N more: squadrant rules show <ids>`. The matcher takes any KB item with `triggers` (keywords and `when` via the lexical scorer, `globs` and anchors structurally); a domain opts in to prompt/Read matching, and in phase 2a only rules are opted in. A non-rule item renders as `[id] summary`. `PostToolUse` is in the managed hook set, so it lands in `~/.claude/settings.json` on the next daemon boot. `squadrant rules match [--project p] [--event session|prompt|read] [--path f] [--text t] [--session id]` prints what the hooks would inject (without `--session` nothing is recorded as seen). Matching is T0 only (glob, anchor, lexical); embeddings (T1) and a daemon-warm matcher are deferred (#902).

#### Rule delivery to codex, gemini, opencode (#900)

Same core as Claude (`squadrant hooks <agent> <sub>` → `computeRulesInjection`), so budget, once-per-session dedup and the `SQUADRANT_RULES_INJECT=0` switch behave identically; the audit `agent` field is the real agent. Nothing is installed automatically: run `squadrant rules install-hooks --agent codex|gemini|opencode [--dry-run]`. It merges into the agent's own config without touching other entries.

| Agent | Config written | Prompt | After a read | Session |
|---|---|---|---|---|
| codex | `$CODEX_HOME/hooks.json` | `UserPromptSubmit` | `PostToolUse` (matcher `Bash`; a plain `cat`/`head`/`tail`/`nl`/`bat`/`sed <file>`) | `SessionStart` |
| gemini | `~/.gemini/settings.json` `hooks` | `BeforeAgent` | `AfterTool` (matcher `read_file`) | `SessionStart` |
| opencode | `~/.config/opencode/plugin/squadrant-rules.js` | `chat.message` | `tool.execute.after` (`read`) | none (no injection point) |

These formats follow each agent's documentation and have **not been live-verified** (#900 stays open until each agent's smoke test shows a rule reached the model).

**Fallback pointer.** `squadrant projection emit` adds a short "look rules up with `squadrant rules search`" section to the codex/gemini/opencode projection of a project that subscribes to a KB. It is part of the marker body, so it is written only inside `<!-- squadrant:start/end -->` and disappears on the next emit after the project unsubscribes. Each emit logs one `item.fallback` audit entry (`trigger: "fallback"`, `agent`) per KB.

### Operator profile (`_user` KB, #982)

The profile is a small record of **how the operator works**: review style, autonomy, when to ask, recurring corrections. It reaches every session of every agent (claude, codex, opencode, gemini) in every directory, including directories that are not registered projects. It holds only what is true in every project. Anything tied to one repo or company belongs in that KB's rules or decisions. Spec: [`specs/2026-10-15-user-profile-design.md`](specs/2026-10-15-user-profile-design.md). Diagram: [`diagrams/2026-10-15-operator-profile.html`](diagrams/2026-10-15-operator-profile.html).

**Storage.** `<userKb>/profile/<slug>.md` lives in its own local git repo. It is created on the first profile write (`git init`, plus a `.gitignore` for `profile/_proposed/`) and squadrant never adds a remote. `<userKb>` is `SQUADRANT_USER_KB_DIR`, else `knowledgeBases._user.path`, else `~/squadrant/kb/_user`. A path inside a registered project or inside another KB is refused (K6), and every profile write resolves through one guard that only allows `<userKb>/profile/`. Layout:
- `profile/_archive/` holds retired traits.
- `profile/_proposed/` holds proposals. It is gitignored and never committed.
- `profile/_dropped.yaml` records dropped proposals as `{source, hash, reason, date}` only, never their bodies, so company content never reaches `_user` history.

**Trait format.** Frontmatter fields:
- `id: prof.<slug>` (matches the file name)
- `domain: profile`, `level: shared`, `status`
- `kind: preference|correction|procedure`, `confirmed`, `last_confirmed`
- `summary`: ≤140 chars on one line, written as an instruction. It is the only text injected.
- `audience: all|captain|crew`, `tier: core|situational`
- optional `triggers` (stored now, used from S2)
- `sources`, `created`, `updated`

The body (why, how, examples) is read on demand.

**Cap.** Core summaries are capped at **3,000 chars per audience view**. The captain view is `all` + `captain`; the crew view is `all` + `crew`. A non-correction apply that would pass the cap is refused with `core profile is N/3,000 chars: merge or archive traits first`. A correction always applies, with an `over cap: merge pending` warning. There is no limit on how many traits you keep.

| Command | Purpose |
|---|---|
| `profile add --kind preference --apply --file -` | explicit "save to my profile": live, `confirmed: true` |
| `profile add --kind correction --apply --file -` | a correction: live with `confirmed: false`, always applies, listed at the next review |
| `profile add --kind … --file -` (no `--apply`) | an agent's inference: a proposal in `_proposed/`, never injected until kept |
| `profile review [--json]` | the queue: proposals plus unconfirmed traits, each with id, summary, kind and source dir. It also lists native memory files that a kept trait now covers (squadrant never deletes them). No flags on a TTY gives an interactive walk-through |
| `profile review --keep <id>[,…]` / `--drop <id>[,…] --reason "…"` / `--edit <id> --file -` | act by id, one commit per item. There is no bulk keep: the agent shows the operator every summary first |
| `profile list [--all] [--check [--fix]]` | active traits and both view sizes. `--check` reports invalid or uncommitted files; `--fix` commits the valid ones |
| `profile show <id>` | one trait in full |

Body input always comes from `--file` (or `-` for stdin), never argv. `--summary`, `--audience` and `--tier` override the file. Every write prints `applied|proposed prof.<slug>: "<summary>" (captain N/3,000 · crew N/3,000)`, and the agent relays that line so the operator can fix the wording at once. Each committed write goes through the shared KB writer (`commitKbPaths`, a `git commit --only`) with the trailers `Domain: profile`, `Item`, `Level: shared`, `Session`, `Approved-by`. Audit events are `item.proposed|applied|approved|rejected|archived|surfaced`, with `kb: "_user"` and `domain: "profile"`.

**Crew guard.**
- In a crew session (`SQUADRANT_CREW_TASK_ID` set), `profile add --apply` becomes a proposal. `review --keep/--drop/--edit` and `list --check --fix` are refused.
- For claude crews, the #556 PreToolUse guard also denies `Write`/`Edit`/`MultiEdit`/`NotebookEdit` under `<userKb>/`, and any `Bash` command that names it, reads included. Crews use `squadrant profile show`.
- Codex, opencode and gemini crews have no PreToolUse hook, so they are covered by the CLI guard only.

**Delivery.** The profile has its **own** hook command, `squadrant hooks <agent> profile-session-start`. Its output holds only the `<squadrant-operator-profile>` block, so it is a separate `additionalContext` string and never competes with rules for Claude's 10,000-char-per-string limit.

| Agent | Wiring | When |
|---|---|---|
| claude | `installClaudeHooks` (daemon boot, verified and repaired like the other squadrant hooks) | SessionStart |
| codex | `squadrant rules install-hooks --agent codex` writes a `profile-session-start` SessionStart entry next to the rules one | SessionStart |
| gemini | `squadrant rules install-hooks --agent gemini` | SessionStart |
| opencode | the managed `squadrant-rules.js` plugin (opencode has no session-start point): on the first `chat.message` of each `sessionID`, before the rules part | first message |

The codex, gemini and opencode installs are manual. **Re-run `squadrant rules install-hooks --agent <codex|gemini|opencode>` after upgrading squadrant** to pick up the profile entry.

What each session gets:
- **Audience.** A crew sees `all` + `crew`. A captain, or any plain session, sees `all` + `captain`.
- **Content.** Active core traits, confirmed or not. Proposals are never shown.
- **Order.** Corrections first, then newest `updated`, then id.
- **Overflow.** Lines are taken in that order until the next one would pass 3,000 chars. The rest collapses to `+N more: squadrant profile list`.
- **Pending line.** `Profile: N items pending review` appears only in non-crew sessions, and only when the queue has ≥5 items or its oldest item is more than 7 days old.
- **No snapshot.** The block is recomputed at every SessionStart (startup, resume, compact, clear).
- **Fail-open.** The block is built within a 1.5 s budget. An error, a missing `_user` or a blown budget injects nothing, and the hook still exits 0. A corrupt trait file is skipped and logged, and the valid traits are still injected.
- **Kill switch.** `SQUADRANT_PROFILE_INJECT=0`.

**Style section (opt-in, Claude launch, #1129).** A trait with `kind: style` is the operator's communication style (chat language, term glossing, tone). It is **not** part of the core profile: it has its own cap of **1,500 chars per audience view** (summary + body; a non-correction apply past it is refused with `style section is N/1,500 chars: merge or archive traits first`), it does not count toward the 3,000 core cap, and it is never injected at SessionStart. Put the long text in the body; the summary is a one-line title.
- **Delivery.** At launch squadrant renders the role prompt plus the style traits for that role into `<config dir>/styled-prompts/<role file name>` (squadrant's own dir, written atomically) and passes that file through the `--append-system-prompt-file` flag every Claude launch already has. Appended system-prompt text stacks with the default prompt and with whatever `/output-style` the operator picks; output styles do not stack with each other, so switching style cannot drop it. It is read once at launch: edit the style, then the **next** launched session has it.
- **Roles.** `audience: all|captain|crew`. Crew sessions get `all` + `crew`; captain, command and side sessions get `all` + `captain`. A crew with no matching style gets none.
- **No style section ⇒ no change.** The launch command and generated files are identical to before (the original template path is passed, nothing is written).
- **Writes nothing else.** No `~/.claude/output-styles`, no settings file, no `AGENTS.md`/`GEMINI.md`, no user-scope agent config. Fail-open: an unreadable profile or template falls back to the plain template.
- **Scope.** Claude only in this phase (captain, command, crew, side launches). codex, opencode and gemini do not receive it yet; `squadrant doctor` says so.
- **See it.** `squadrant doctor` has an *Operator Style* section: per role (captain, command, crew, side) the agent, the style ids, the rendered chars, and whether it is appended or not delivered. `squadrant profile list` shows the style cap usage.
- **Moving `prof.output-language`.** Convert an existing trait in place (its summary is kept; write the long text as the body): `printf -- '---\nkind: style\n---\n<the full rule>\n' | squadrant profile review --edit prof.output-language --file -`. It leaves the core view at once. No automatic migration: the operator decides, and a profile without style traits behaves as before.

**Native-memory bridge.** Claude native memory keeps being written. The daemon copies it one way into proposals and never writes `~/.claude/projects/**`.
- **When.** Once at daemon boot, then from the 60 s knowledge tick whenever the last run is ≥60 min old. Two runs never overlap. The last-run time is cached in `<stateRoot>/profile-bridge.json`, which holds no other state.
- **Where.** Only allowlisted dirs: the encoded Claude dir of each registered project path, plus `$HOME`. Scratch, `/tmp` and parent dirs are never scanned.
- **What.** Only `<dir>/memory/*.md` files whose `type` (top-level or `metadata.type`) is `user` or `feedback`. `MEMORY.md` is skipped.
- **Grouping.** Files with the same name across dirs become one proposal with all their sources, and differing bodies are merged under `## From <dir>` headings. The summary is a draft built from the first `description`, which you approve or edit at review.
- **Changes.** If a note behind a kept trait changes, the bridge writes `_proposed/<slug>.update.md`. Keeping it replaces the body and sources but **keeps your summary**.
- **Dedup.** Deduplication comes from the files themselves (`sources:` and `_dropped.yaml`), so deleting the cache never brings anything back.
- **Dropped stays dropped.** A note you dropped, or one behind an archived trait, does not come back even if it is edited later. Dropping an *update* proposal is different: it skips only that exact change, and a later edit of the note raises a new update. To bring it back, add it with `squadrant profile add`, or delete its line from `_dropped.yaml` so the next bridge run proposes it again.
- **First run.** The first run imports today's memories as proposals for one review. Classify each one (profile, or route it to a project KB with `--drop <id> --reason "route: saitex rules"`).

**Env overrides (tests, relocated homes).** `SQUADRANT_USER_KB_DIR` (`<userKb>`), `SQUADRANT_NATIVE_MEMORY_ROOT` (default `~/.claude/projects`), `SQUADRANT_AUDIT_DIR`, `SQUADRANT_STATE_DIR`.

**Never.** No profile code path writes `~/.claude/CLAUDE.md`, `AGENTS.md` or `GEMINI.md`. A test enforces this.

### Session Continuity

- **Handoff files** — captain writes context on shutdown, reads on startup (`~/squadrant/workspace/<p>/handoff.json`, archived to `handoffs/`)
- **Session freshness** — auto-detects new day or template changes, forces fresh context. A claude captain resumes with `-c` only when `~/.claude/projects/<cwd>/` already holds a transcript; otherwise it starts fresh, so a boot that never started claude can't leave the next launch stuck on "No conversation found to continue" (#999)
- **claude-mem** — cross-session memory via MCP plugin

### Where a module stores data (#1295)

Every package, module or integration keeps three things apart, from its first version:

| What it writes | Where |
|---|---|
| **System**: state, queues, records, logs | `~/.local/state/squadrant/<module>/` |
| **Config**: settings | `~/.config/squadrant/` |
| **Documents**: the operator's own data | `~/squadrant/<module>/` |

Not sure whether a file is system data or a document? Ask: **if this file disappeared, would the operator lose something they made, decided or want to read again?** Yes: it is the operator's data and goes in `~/squadrant/`. No, squadrant can make it again or go on without it: it goes in a system folder. Which package writes the file does not matter: the knowledge base is a package too, and its rules are still the operator's.

| Place | What it holds | Back it up? |
|---|---|---|
| `~/squadrant/<module>/` | documents: the operator's data, one folder per package or module | yes |
| `~/.config/squadrant/` | settings: what the operator chooses about how squadrant behaves | yes |
| `~/.local/state/squadrant/<module>/` | what squadrant needs to run: queues, records, cursors, logs | no |
| `~/.cache/squadrant/<module>/` | copies that can be rebuilt at any time | no |
| `<repo>/docs/` | documents that belong to the code | with the repo |

Where each module's data is today. State paths are relative to the [state root](#runtime-state-localstatesquadrant-983); some older ones sit directly in it rather than in a module folder.

| Module | Operator's data in `~/squadrant/` | System data |
|---|---|---|
| Workspace (documents) | `workspace/<project>/artifacts/<kind>/`, and the index with how they were sorted (`workspace/.catalog/`, `workspace/kinds.yaml`) | none |
| Knowledge base | `kb/<name>/`, `kb/_user/` (profile) | usage log (`audit/`), `verdicts/`, `knowledge-schedule.json`; search index in `~/.cache/squadrant/index/` |
| Threads and side sessions | the decision or the report, as a workspace document | the session record and sockets (`<project>/threads/`, `<project>/side/`) |
| Crews | briefs and reports, as workspace documents | task records and briefs as sent (`<project>/`), result messages (`_results/`), mailbox (`inbox/`) |
| Commander (task records, goals) | `planner/`: goals, each task's own copies, daily logs | task records and the event log (`_planner/<project>/`); the log is never rotated |
| GitHub reactor | none | pools, sources, cursors (`reactor/`) |
| Telegram | none | topics, offsets (`telegram-state.json`) |
| Test slots | none | what runs and waits now (`heavy-slots/`); a file goes when its command ends |
| Develop build (`update --develop`) | none | the clone and the last two packages (`_develop/`) |

Rules for a new module or integration:

1. Answer the question above for every file, before writing the first one. A module may use both sides.
2. Use the shared path helpers (`stateRoot()`, `workspaceRoot()`, `kbPath()`) and their environment overrides. Never build these paths by hand.
3. Never write the operator's data into state, cache, config or a temp folder.
4. Something readable that comes out of system data (a decision, a report) is saved as a workspace document.
5. One writer per file.
6. Tests use temp folders only. `test/setup-env.ts` points `HOME` and the path overrides at temp dirs, and a test that writes into the real folders fails.
7. Never delete the operator's data by itself. System data may have an age or size limit; write that limit in this reference.
8. Add the module's row to the table above in the same PR.

### Runtime state (`~/.local/state/squadrant`, #983)

squadrant keeps its runtime state in XDG state, not in `~/.config`. `~/.config/squadrant/` holds config only, plus the daemon socket (`squadrant.sock`) and `daemon.lock`, which stay there.

All of it resolves through one helper, `stateRoot()` in `@squadrant/shared`, and the first match wins:

1. `$SQUADRANT_STATE_DIR`
2. `dirname($SQUADRANT_CONFIG)/state`, but only when `SQUADRANT_CONFIG` points somewhere other than the default `~/.config/squadrant/config.json`. An isolated harness or e2e run that sets only `SQUADRANT_CONFIG` therefore never writes into the live mailbox or results. A `SQUADRANT_CONFIG` that names the default path falls through to step 3.
3. `$XDG_STATE_HOME/squadrant`
4. `~/.local/state/squadrant`

```
<stateRoot>/
  <project>/            task store, captain.json, per-task agent configs, auto-gate-opencode.log
  inbox/                captain mailboxes + delivery cursors
  _results/  _shared/   crew results, cross-project state
  rules-inject/         rules seen-set per session
  knowledge-schedule.json  liveness.json  sessions.json  …
  heavy-slots/          test slots: one file per slot in use and per waiting command
  patrol/               Patrol: inbox/, faults/, evidence/, heals/, healing.json, run-state.json (see Patrol)
  logs/squadrantd.log   daemon log (launchd stdout/stderr) = logsRoot()
  .seeded-from-legacy   marker: the one-time legacy copy ran
```

The rules audit log keeps its own path, `~/.local/state/squadrant/audit/` (`SQUADRANT_AUDIT_DIR`).

Because the layout is flat, a project dir shares a namespace with those entries. `squadrant projects add` therefore rejects the names `audit`, `logs`, `inbox` and `rules-inject`, and any name starting with `_` or `.`. A project named `patrol` would share its folder with Patrol's records.

**Upgrading from ≤ 0.28.x (dual-read for one version):**
- **State copy.** On its first boot, the daemon copies the legacy `~/.config/squadrant/state` into the new root.
  - Files already in the new root win, and nothing is deleted.
  - It then writes `.seeded-from-legacy` and never copies again, so a mailbox entry or task record it consumed later is not brought back.
  - If the copy fails, the daemon logs it and keeps booting; the next boot retries.
- **`sessions.json`** (launch freshness) and the **daemon-log reader** (dashboard Logs tab, snapshot log stats) read the new path when it exists and fall back to the legacy file otherwise. Writes always go to the new path.
- **launchd log path.** The plist is rewritten to `logsRoot()/squadrantd.log`, but launchd only re-reads `StandardErrorPath` when the service is bootstrapped. So the running daemon keeps logging to `~/.config/squadrant/squadrantd.log` until the next `squadrant heal daemon` (which now does the bootout and bootstrap when the loaded path is stale) or the next login. Until then the log readers use the legacy file, so the Logs tab never goes blank.
- **`squadrant doctor`** warns (never FAILs) in two cases:
  - the legacy state dir still holds files. Once they are copied, that dir is a rollback copy; `squadrant migrate kb` archives it.
  - launchd is still writing the legacy log path.

**Rolling back to 0.28.x:** the old version reads `~/.config/squadrant/state` again. It sees the state as it was at upgrade time, not anything written since. Tasks, mailbox entries and results created after the upgrade exist only under the new root. Upgrading again does not re-copy, because the `.seeded-from-legacy` marker is still there. Anything written under `~/.config/squadrant/state` during the rollback stays in that dir until `squadrant migrate kb` handles it.

## Patrol

Patrol collects every fault of squadrant itself once in one list, keeps the daemon running from outside, and starts a [healer](#healing-a-fault) for each fault that finds the cause and fixes it when that is safe ([spec](specs/2026-12-28-patrol-design.md)). It is one switch for the machine, on unless `defaults.patrol` is `"off"`.

**A module tells of a failure** with `reportFault({ area, what, error?, project?, task?, first?, outside?, once? })` from `@squadrant/shared`: one small file in `<stateRoot>/patrol/inbox/`. It never throws, needs no daemon, does nothing while Patrol is off (and the first run after "on" starts at the end of every file, with an empty inbox), and is capped (5 of the same a minute in one process, 500 files in the inbox). `area` is one of `FAULT_AREAS`. It never holds the content of a message, a prompt or a file: what `JSON.parse` quotes and the arguments of a command are cut out of the error, and the callers name only the file or the call. The fields that decide:

| Field | Means |
|---|---|
| `first: true` | a fault at the first time: something is lost, a file of ours is damaged, or it can be told only once per process, day or outage |
| `first` left out | an error named like a crash (`TypeError`, `SyntaxError`, …) at once, all else at the third time within 24 hours |
| `first: false` | the third time, whatever the error is called: an answer of another program that cannot be parsed, a file somebody may be writing |
| `outside: true` | the call left this Mac. The run drops it when the network, a rate limit, a 5xx or our own time-out was the reason; a wrong token or a bad request stays a fault. Never for a local socket or cmux |
| `once: "<key>"` | told once an hour for this key, over all processes: for what every command, hook and run meets again |

`reportDamaged(area, file, error)` is the short form for a file of squadrant that is there and cannot be read or parsed. A missing file is no failure.

**Every one of the 21 modules has a way to be seen failing.** `test/every-area-reports.test.ts` plants one failure in each, through the module's own code; a new name in `FAULT_AREAS` does not compile without one. Beside damaged files:

| Module | What it tells |
|---|---|
| captains, crews | a restart that failed, a session, playbook or handoff that a captain did not get back |
| gate | the permission check that crashed, a deny rule that cannot be read, a permission signal that got lost |
| plugin-control | what fails in the module inside Claude (it posts an event `fault` to the control socket), a request that was picked up and never answered, a socket that does not open |
| agents | a session state of Claude that squadrant does not know, an answer that cannot be parsed |
| cmux | a call that failed although cmux runs, a text that was not put into a pane |
| github | a topic the reactor could not read for 30 minutes, in the words of its log line, so that both are one fault |
| telegram | a message that was refused, another program that reads the bot's messages |
| router | it did not start, the use of a model could not be counted |
| knowledge | the rules or the style for a session could not be looked up |
| documents | the daily look failed, a damaged catalog |
| dashboard | a tab that throws, a page server that stops by itself, a script error in an open page (`POST /fault`, behind the checks of an action) |
| config | a config that cannot be read or saved, an entry under `projects` that is no project |
| update | an update that failed after it began, with the network up |

**A catch that says nothing says why** (`test/silent-failures.test.ts`). A handler (`catch`, `.catch(…)`, the second argument of `.then(…)`) must throw, pass the error on, tell it (`reportFault`, a log line, an error answer), or carry the comment `harmless: <reason>` with at least three words, inside it or on the line above. Looking at the error only to decide is not enough. The test run fails with the file and line of a new one. Covered: `packages/` and `plugin/hooks/`, without tests; scripts of web pages live in strings and are covered by the script error of the page.

**An entry under `projects` that is `null` or no object** is left out when the config is loaded, told as a fault, and kept in the file when it is saved.

Told since the first part: the last catch of every command (a programming or system error only; a plain sentence is an answer, not a fault; a hook stays fail-open and every error counts, a wrong argument is none, such as damaged JSON or a file name that does not exist; a signal lost because the daemon was away for a moment is one record for all of them, and counts at the third time), the hooks, the daemon's crash handlers and failed requests, and the places that lost a message, a report or a record without a word.

**The run** is started by launchd every minute (label `com.squadrant.patrol`), with a lock against two at once and a limit of two minutes. What runs is [a copy of its own](#patrols-own-copy) of `dist/patrol.js`, `<stateRoot>/patrol/own/patrol.mjs`. The job goes where the daemon goes: installed with the registered daemon by `ensureDaemon` and `heal daemon`, removed with the switch, never from an isolated config. It is loaded again only for another program, label or log path: the PATH it has is kept, so that another terminal does not end a run in the middle. In order it:

1. **Keeps the daemon running.** Silent in two runs in a row: restart, at most twice per occurrence. Three starts in five minutes (not after an end somebody asked for: its own restart, one by hand, an update), or restarts that did not help: the last update is [taken back](#taking-a-build-back) when there was one within 24 hours; otherwise, or when that did not help either, the operator gets a notice of macOS, which needs no daemon. Left alone: a daemon that is not registered in launchd, a machine that was asleep or off, an update or restart that is under way (the process itself runs `squadrant update|heal` or a global install of `squadrant`; the words in a shell line or a prompt do not count; after 15 minutes it no longer holds a restart back).
   **Slow is not down.** A time-out from the same daemon process while the load is above 2 per core is no restart: one fault "the daemon answers too slowly: the machine is overloaded" with load, cores and process id. After 10 such runs in a row it counts as hanging, and a restarted one gets the same time again. Runs less than 45 seconds apart are one look. A run whose own timer fired more than 2 s late counts neither as silent nor as answered.
2. **Collects**: the inbox; the planner's failure events (a start, a session, a message or a chat message that failed, a step that broke, a card that is stuck or parked; the same failure in the log is not counted a second time); `status/incidents.jsonl` (not sleep, not the network); new lines of the daemon log that look like a failure and match no known harmless shape (a delivery that worked, a pane that showed an error, GitHub offline or answering 5xx; a [request that got no answer](#a-request-that-got-no-answer) is shown apart); **lines that repeat** without a word of failure, counted by their shape for 24 hours from the first one: a repair by squadrant (`restart-trigger`, repaired, rewrote, registered or installed again) 20 times is a fault, as a repair that repeats repairs nothing, and any other line 500 times is worth a look; how often the daemon started.
3. **Every 30 minutes** (`defaults.patrolEveryMinutes`), or at once on "Run now", looks for [hanging cards](#hanging-cards) and for hung crews of projects without the commander: at work with no sign of life for an hour (process and conversation checked), or a question open for 30 minutes. What a script cannot solve there goes to that project's captain, once per hang. After a sleep nothing is told before an awake hour (30 minutes for a question); only the first run of a new installation looks back. **Without a network** it is the same: the agents can do nothing, so hanging work is not looked for until a name can be looked up again, and the time without it does not count. The rest goes on, as it needs no network: the daemon is kept running and faults are collected (errors that only say the network is away are none).

4. **Follows develop**, on a develop build only: [below](#this-mac-follows-develop).

The daemon watches the run: none for 10 minutes while the machine was awake, and it starts it once more and records a fault. It does so only where the job is registered.

**A fault** is one record per fingerprint (module, kind of error, function; ids, paths and numbers removed), with the newest ten occurrences as evidence. A cmux call ended by its 15 s limit is told as `cmux timeout after 15000ms on: <first two arguments>` and keeps the fingerprint of the bare `Command failed` it was before, so faults settled under that stay settled. A crash, a lost message, a lost report, a failed step and what can only be told once counts at once; anything else at the third time within 24 hours and is only `seen` before that. Never a fault: the machine asleep or offline, the model API, rate limits, a feature that is off, a wrong argument, a red test. The words decide this only for text that Patrol reads (events, incidents, log lines), never for a lost message or for what code, a person or an agent reported: a daemon that crashed on `ECONNRESET` crashed. States: `seen`, `fault`, `look` (worth a look: `"cards"` for a refusal on many cards, `"line"` for a line that repeats), `repaired` (by script), `ignored` (comes back when the count doubles and grows by three). The lists show open faults always and closed ones of the chosen days (30 at most); a search looks at all days and gives the newest 50. A run that finds nothing writes no record, starts no session and sends no message.

**A gate or a step that says no is no fault.** Patrol lists what is broken or stuck, not the steps before review doing their job:

| What happened | Where it shows |
|---|---|
| The local gate or a step says no and the session is told | the card's history only |
| A step or the gate breaks by itself, also when the session goes on after it | a fault at once: "Wait for CI failed: not done after 30 min" |
| The steps stop and the card stands still (the fourth failure in a row, a session that could not be told or never reported its step) | a fault at once: "a card is stuck: … did not pass". Not a blocker of a review that waits for the operator (`decision` on the event): the review did its work |
| Automatic mode parks a card, also for a question only the operator can answer | a fault at once: "a card was parked: …". None when the steps had stopped (listed as stuck) or a patrol parked it (listed as hanging). A card the operator or the commander puts aside is none |
| The same refusal on 3 different cards within 7 days | `look`: worth a look, as our instructions or the gate may be wrong. Never a fault and not in the count of open faults |

The daemon says which it was, on the event itself (`packages/core/src/planner/refused.ts`): `step` (its name), `broke` (what broke, in words) and `said` (what it said no to, one entry per thing). **Broke by itself** means: the time limit, a signal, a command that could not be started, an exit code of 126 or more, "The review was not made", `gh` without a login or without the right (HTTP 401, 403, 404), and any error around the step that is not one of squadrant's own refusals. Every other exit code is a refusal. The model API, the network or GitHub being away stays no fault. An event of an older daemon has none of these facts and is not counted. **The same refusal** is what the gate named, up to its first full stop or colon, or a step's name with the last line it printed, without ids, paths and numbers. A card counts once, for 7 days from the last time it heard it; a step whose words say that the network, GitHub or the model API was away does not count. Patrol remembers them in its run state (500 at most) and forgets them when it is switched off.

**CLI and MCP.** `squadrant patrol on|off|status|list|show <fault>|report "<what>"|run|ignore <fault> "<why>"|heal <fault>|same <fault> <ticket or card>|set every <minutes>|set healers <n>|set per-day <n>|set auto-fix on|off|set updates on|off|back [--yes]`, and for a healer `cause` and `tell-commander`; all take `--json`. The MCP tools `patrol_status` and `patrol_do` are given to commanders and captains. Every session may read, report and run; ignoring a fault, asking for its healer (`heal`) and joining it to a ticket or card (`same`) are the commander's, a captain's or the operator's; the switch, the limits, updating by itself and going back are the operator's, or the commander's with the operator's words. A healer reads all of the fault it was started for. Any other agent sees evidence of its own project in full, and of another project only the module, the kind and the times; naming another project changes nothing. A line of the daemon's log may name any project, so an agent gets only its module, kind and times too, and an error that belongs to no project without its message. These rights come from the session's environment (its project, without one, from its directory), like the planner's: they guard against mistakes, not against a hostile process.

<a id="a-request-that-got-no-answer"></a>**A request that got no answer.** `gh` is written in Go and names such a request with its address and any reason: `Get "https://api.github.com/user": unexpected EOF`. Whatever the reason, the other side was not there, so it is no fault: no healer, no ticket, not in the count of open faults. A reason Patrol knows as an outage (no such host, `TLS handshake timeout`, `i/o timeout` …) is dropped. Any other one (`unexpected EOF`, a certificate that is not accepted) is `look`, worth a look, as it can be a setting of this Mac: one row per module, host and reason ("a request to api.github.com got no answer: unexpected EOF"), with the lines or the card of a failed step as evidence. It can be ignored like any other row. An answer that says no (401, 404) and a request to localhost stay faults.

**The tab** "Patrol" of `dashboard --web` shows all 21 modules; the build this Mac runs, whether it follows develop, waits or stopped, and the way back; in boxes what waits for the operator, with the answers (accept the plan, do not fix: the same door as the board); what Patrol is on, with the way of each fault (Cause, Ticket, Plan, Fix, Merged, On this Mac) and why no healer starts now; what is healed, repaired by script, worth a look or ignored; one fault with its cause, fix, how to undo it, ticket, card, evidence and history, and "Heal this next"; a search and a time filter, "Run now", the switch, the limits and the dangerous list. A card opens from there on the board, and the "Patrol" badge of a card opens its fault. Where nothing is healed (below) it shows the faults alone.

### Health and `squadrant heal`

What squadrant knows about its own health lives in `@squadrant/patrol` too; the daemon and the CLI use it from there. Nothing of this depends on the switch: `heal` and the status files work with Patrol off.

| File in `packages/patrol/src/` | What it does |
|---|---|
| `health.ts` | captain, delivery and crew as alive, stale, gone or stopped |
| `health-view.ts` | "Service Health" in `squadrant doctor` and `status --detailed` |
| `heal-command.ts` | `squadrant heal status`, `daemon`, `captain`. The options and what reaches out (launchd, the socket, Claude's sessions) stay in `cli/src/commands/heal.ts` |
| `status-observer.ts`, `suspensions.ts`, `probe-error.ts` | the [status files](#status-files-and-status-config-1112-p1-status-file), the sleep clock, the class of an error in a pane |
| `exit-marker.ts`, `down-notice.ts` | how the last daemon ended, and the notice "daemon was down …" to the captains when it was away for more than a minute |

### Healing a fault

The run only collects. The daemon (`packages/core/src/planner/heal.ts`, the rules in `@squadrant/patrol`) gives each fault one card and one healer: a captain in its own worktree, in the project squadrant itself is developed in (its `package.json` is named `squadrant`, with the commander on). Without such a project faults are shown and nothing is healed. It is the same on Manual and on Automatic.

**A healer starts** for an open fault, and for one that a script repaired when it was the daemon that was restarted or the same repair was needed a second time. Not for `seen` and `look`, not for a card that is stuck or was parked (the operator is asked on that card already), and not for the card of a healer that hangs. "Heal this next" asks for any fault that is not ignored. It waits, and the tab and `patrol status` say why, while:

| Reason | Limit |
|---|---|
| another healer is at work | `defaults.patrolHealers`, 1 (1 to 3). One whose card waits for the operator is not at work. A lost session, an open dialog or a start that failed holds the place until the rules for [hanging cards](#hanging-cards) solved it; when they cannot, the card is parked, on Manual too |
| healers were started today | `defaults.patrolHealsPerDay`, 5 (0 to 20; 0: nothing is healed). Every one that started counts, whatever came of it and whoever asked |
| the machine is full or overloaded, there is no network, the model API is in trouble, or the project's workspace is not open | the limit of sessions of [Automatic](#the-mode-who-decides); load above 2 per core; two sessions that failed on the API within 10 minutes hold new ones back for 30 |

Order: asked for, then the daemon, then crews, captains, planner and done steps, then messages and hooks, then the rest; oldest first. A healer takes the next free place before a card of a goal does.

**Auto fix off** (`defaults.patrolAutoFix: "off"`): the switch "Auto fix" on the Patrol page, next to "New healers a day", or `squadrant patrol set auto-fix on|off`. No new healer starts, not one that was asked for either (it waits in line); healers at work finish. Faults are still collected, and the limits above stay as they were for when it is on again.

**What it does.** Its card has the words of the fault, where the evidence is and the rules; the title is only `Fault f-…: <module>`, as the branch name comes from it. It looks for the same problem elsewhere, finds the cause with a failing test, and reports it: `squadrant patrol cause <fault> --is <kind> --title "…" --file <text>`.

| `--is` | What follows |
|---|---|
| `found` | the daemon creates the ticket (or comments on the one that `same` joined), and the healer plans |
| `not-found`, `not-ours` | the ticket says so; the card waits for the operator, and nothing is changed |
| `no-fault` | no ticket; the card ends, and this fault starts no healer again unless somebody asks |
| `fixed-already --commit <sha>` | taken only when the commit is in the base branch and not in the build that runs here; the card ends, and the fault is only counted until this machine has it |

Then `report.plan-ready` with exactly one of `safe` and `danger`, each with its reason.

**A fault joined to a card.** `squadrant patrol same <fault> <card>` hands the fault to that card: it shows as *solved elsewhere*, and no healer starts for it. This needs a card that somebody works on. A card in the backlog that is not being started is refused, and a healer goes on with its own. When a joined card later goes back to the backlog or is dropped, or is done and the fault happens again, the fault is open again and gets a healer.

**Who decides.** Patrol accepts a plan its healer calls safe, and says done only when it accepted that plan itself, verify was green, the changed files hit nothing of the dangerous list, and a fresh agent reviewed exactly this commit and called it safe too. The door holds this (`fault-card.ts`), for cards Patrol made and no others, and records it as `{ role: "daemon", via: "patrol" }`, never as the operator's word. Everything else waits for the operator and says why. As soon as they decide something about a fix (accept or change its plan, send it back, edit or merge the card, write to its session while it waits), it is theirs, and Patrol accepts and ends nothing there.

**The dangerous list** (`danger.ts`; one hit is enough): 1 deletes or rewrites the operator's data or how it is stored; 2 changes who may approve or allow something; 3 touches how Patrol decides, how squadrant updates, or how the daemon is registered and started; 4 publishes, releases, force-pushes, spends money or handles secrets; 5 changes how something is meant to look or work; 6 adds a dependency; 7 no failing test or repeatable check proves the fix; 8 more than 300 changed lines without tests. The daemon checks 1 to 4, 6 and 8 by whole files and added lines. **A source file that nobody has looked at asks too** (rule 2): only files on the plain list there, which show, read, measure or put into words, and tests and documents for people go through. So a gap costs a question and never an approval. Text for agents (`plugin/`, `templates/`, `AGENTS.md`, `CLAUDE.md`), scripts and the build ask as well. The reviewer is asked all eight and reads the whole fix every time. Add a new file to the plain list only after reading it: it decides nothing, starts no agent, holds no secret, and changes no settings or data of the operator (squadrant's own state and a page it makes itself are fine). A test looks through the plain files for the words of approving, launchd, a secret, saving the config and restarting the daemon.

**Nothing private leaves the machine** (`clean.ts`). The text of a ticket is checked before it is created, and the branch name, every commit and the text of the pull request before the first step of `done.yaml` runs, so before any push: tokens, home folders, mail addresses, names of the other registered projects and their groups (not one that is also a file or folder of the repository). What is found is named, and nothing is published. It knows shapes and names, not every private fact.

**When it does not work out.** A healer that gives up, or a step that fails for the fourth time in a row, ends the first attempt: Patrol sends the card back once. After the second one the card waits. A failure that only says that the network, GitHub or the model API was away is tried again after 10 minutes, three times per attempt, and counts as none. A merge that fails goes back to the healer like any step; the fourth time in a row, or cut off by a daemon that stopped, it is the operator's, as it may have merged.

**A card put back in the backlog.** When you move a healer's card to the backlog, nobody works on the fault: it *waits for you*, not *being fixed*, until you start the card again or drop it (dropped, the fault reads *left as it is*).

**After the merge** a ticket that Patrol made is closed with the pull request named; one that was there before gets a comment. The fault is *healed* when the build that runs here has the fix and 24 hours passed without it. If it happens again with the fix in place, the ticket and the card are open again and the card waits for the operator. With an older build it is only counted, and a fix whose build was taken back waits for the next one. How the build gets here: [this Mac follows develop](#this-mac-follows-develop).

**Who hears what.** The operator gets a notice only for a card that waits for them. The commander hears when a healer starts for a fault that hurts a card at work or after Patrol restarted the daemon, and what a healer sends it (`squadrant patrol tell-commander`). The report of a day is `~/squadrant/patrol/<date>.md`: every fix with its cause, what was fixed (the healer's first finished report of that attempt; a later report may only say why it is sent again), pull request and how to undo it, what waits, what a script repaired, what was installed on this Mac or taken back, what is open, and one line for the month. A day without anything writes none, and the morning message has a short part.

The record of a healing is `<stateRoot>/patrol/heals/<fault>.json`, written only by the daemon (the fault's own record only by the run and `ignore`); `patrol/healing.json` says why none starts now.

### This Mac follows develop

**Who.** The installed version says so; there is no setting for it. A develop build (`<version>-dev.g<commit>`, from one `squadrant update --develop`) that npm installed follows develop. A release never updates itself: `squadrant update --to <version>` ends it. With pnpm or yarn the version is in the path of the install, so it cannot be swapped: there the command by hand works as before. Off: `squadrant patrol set updates off` (`defaults.patrolUpdates`), or the switch in the tab. Patrol off: no updates either.

**When** (`packages/patrol/src/update.ts`). The run asks GitHub for the newest commit every 5 minutes, unless there is no network, the daemon does not answer, the machine is overloaded or an update is under way. For a new one it starts `squadrant update --develop --auto` in a process of its own (log: `<stateRoot>/logs/update.log`), which [builds it and swaps it in](#the-newest-develop-without-a-release-1373):

| The new build | What happens |
|---|---|
| has the same daemon: `dist/squadrantd.js` and the packages it needs are equal | installed at once, also with live crews. No restart; the dashboard is started again |
| changes the daemon | waits until no crew is live, no step before review or of Done runs, and the last restart for an update is 4 hours ago. Then all merges so far go in at once, with one restart |
| waits for a day | the operator gets one notice, with what is in the way |
| does not build or cannot be installed | tried again after an hour, three times at most; a newer commit is tried at once. A fault `update` |
| does not answer within 15 s of the restart | the build before is put back, see below |

A crew is live with a sign of life in the last 30 minutes. One in `review`, which only waits for somebody to look, does not count, whatever its agent: nothing runs in it, its record is on disk and its messages wait in the mailbox. A codex thread ends with the daemon's app-server; the daemon attaches it again at its start when the crew showed life in the last 10 minutes, and otherwise when a message for it arrives. An opencode or claude crew runs in its own pane, which a restart does not touch. When the app-server ends by itself under a running daemon (a crash, a kill), the daemon forgets its threads; the next line to a crew starts a new app-server and attaches the thread, without a restart.

The tab of a Codex crew (`squadrant crew attach`) lives through the restart. The daemon ends the tab's connection before it stops the app-server, and waits up to 2 seconds for lines that are on their way to codex; any other connection still open after 2 more seconds is cut, so nothing holds the exit. A `crew send` on its way counts as such a line; one that comes later is refused with the reason. The tab keeps each typed line until the daemon confirms that codex took it: what was typed while there was no daemon, or never confirmed, is sent in order once the tab is attached again. A line codex did not take is shown with the reason. A question or approval that was open does not live through the restart: the tab forgets it, so the next ordinary line is said to codex. An answer names its request, also one from a gate, and is refused when that request is no longer the open one (the daemon numbers requests itself, because codex starts its numbers again in each app-server). After 60 seconds without a daemon the tab gives up and prints what was not sent. Not kept: an answer codex was still writing, and Ctrl-C.

#### Taking a build back

The build before stays as a whole folder beside the installed one (`node_modules/.squadrant-previous`), so going back needs neither npm nor a network. Patrol does it by itself when the daemon keeps crashing or restarts did not help, and the last update is less than 24 hours old. Then:

- the daemon runs the build before, and the operator gets a notice;
- a fault `update` has both versions, and gets a healer like any other;
- **nothing is updated any more** until the operator says so: "Update again" in the tab or `squadrant patrol set updates on`. The commit that was taken back is never installed again by itself. Back on a release, `squadrant update --develop` is the way to follow develop again;
- when the build before does not run either, the usual notice comes and nothing older is tried.

By hand: `squadrant patrol back`, or "Go back to …" in the tab, whatever the age of the update. It asks first when the restart interrupts something. `<stateRoot>/patrol/update.json` holds what was looked up, what waits, the last update and a stop.

#### Patrol's own copy

launchd runs `<stateRoot>/patrol/own/patrol.mjs`, not the file in the installed package. So a build that breaks Patrol is still seen, and taken back, by the copy of before. `dist/patrol.js` is one bundle with every npm package in it, so that the copy runs alone. A missing copy is made with the job; after that the run replaces it itself, when the installed build ran 10 minutes without trouble (the daemon answered in every run, and no start that nobody asked for) and its `patrol.js` got through a trial run in an empty state of its own. One that fails the trial is a fault, and the copy stays.

**macOS only:** the run is a launchd job. On another system nothing starts it, so only `squadrant patrol run` collects and looks for hanging work.

## Dev daemon (`squadrant dev`, #1046)

A dev state never reaches the machine's daemon: its Patrol run has no daemon job unless `SQUADRANT_PATROL_DAEMON_LABEL` names one, writes its notices to `patrol/notices.log`, and `dev up` installs no launchd job. `SQUADRANT_PATROL_LABEL` makes a dev daemon watch a test job. For a test install that updates itself, `SQUADRANT_DEVELOP_REPO` names another repository as develop; only an isolated state reads it.

Live-check a branch build on a dev daemon. Never `npm i -g <branch tgz> && squadrant heal daemon` for a branch test: that restarts the production daemon every captain and crew depends on (9 of 12 restarts on 2026-10-26).

```bash
pnpm build                                            # in the worktree
eval "$(node dist/index.js dev up --project devtest)" # starts the daemon, prints the env
squadrant launch devtest                              # dev captain (answer claude's folder-trust prompt once)
squadrant crew spawn devtest "…"                      # dev crews
squadrant dev down                                    # kill it, delete everything
```

`dev up` makes one root (`$TMPDIR/squadrant-dev`, or `--root`) holding its own `config.json` (the defaults, with `metrics.path` in the root too; one that is there already is kept, with what you switched on in it, #1314) with one throwaway project (an empty git repo, `devtest` by default), the state dir, the socket, `daemon.log`, `claude-settings.json` and `bin/squadrant` (a shim for that build). It starts `<from>/dist/squadrantd.js` as a plain detached process, not under launchd, and prints three `export` lines (`SQUADRANT_CONFIG`, `SQUADRANT_WORKSPACE_DIR`, `PATH`). Each dev project's workspace is titled `⚓ <project>-workspace·<root hash>` (a short hash of the root path), so two dev roots with the same project name never share a cmux workspace title; `dev down` closes only that root's own workspaces (matched by this root-unique title) and so cannot close another root's or a production one. `dev down` closes the dev projects' workspaces, stops the daemon, and deletes the root; it refuses a dir without its `.squadrant-dev` marker. Nothing is copied from your real config (no Telegram, no router, no projects). A thin command rather than a script, because it reuses the same path and socket helpers the daemon uses.

**Isolation rule.** Any `SQUADRANT_CONFIG` that is not `~/.config/squadrant/config.json` is an isolated config (`isolatedConfigDir()` in `@squadrant/shared`). Under it:

- The daemon writes its hooks to `<config dir>/claude-settings.json`, seeded once from `~/.claude/settings.json` (read-only) so plugins, permissions and env carry over. It never writes `~/.claude/settings.json` (#1046). It is not the production daemon, so the worktree guard lets it run a worktree `dist/`, and it skips the legacy-state seed and the opencode skills sync.
- The CLI skips the runtime sync into `~/.config/squadrant`, the opencode skills projection, the entry skills link in `~/.claude/skills`, the config version stamp and `ensureDaemon` (launchd). `projects add`/`config` never kickstart launchd, and `heal daemon`/`heal captain` refuse.
- Claude captains and crews launch with `SQUADRANT_CONFIG` (and `PATH` with `bin/` when the shim exists) in their env, plus `--setting-sources project,local --settings <config dir>/claude-settings.json --mcp-config <squadrant server>`. Dropping the `user` source is what hides the production hooks. It also drops user-scope MCP servers, which is why the squadrant server is passed back explicitly. Routed backends (`direct`/`proxy`) are refused under an isolated config: both need the one `--settings` slot.
- **Peer sockets (#1404).** `/tmp/cc-socks` is one folder for the whole machine, so the socket of a captain, side session or thread also carries a tag: the first 6 characters of the sha1 of the config folder (`isolatedTag()` in `@squadrant/core`). A captain's is `squadrant-dev-<tag>-captain-<project>.sock`. So a dev daemon with a project of the same name never writes into the real session, and its captain starts while the real one runs. Paths under the default config carry no tag. A session launched before this change has to be launched again under its dev daemon.
- **Trust (#1090).** `dev up` pre-trusts the throwaway project in `~/.claude.json` (`projects[<path>].hasTrustDialogAccepted: true`, both the `/var/…` and resolved `/private/var/…` spellings), and `launch` re-asserts it right before the captain boots, because every running Claude Code session rewrites that shared file. Crew worktrees inherit it from the project. `dev down` prunes every entry under the root. Before this fix nothing pre-trusted the project, so the captain opened on the folder-trust dialog every time (crews only got past it because spawn answers the panel).
- **Crew brief folder (#1138).** A Claude crew gets its brief via `--add-dir=<stateRoot>/<project>/<taskId>/brief`, a new folder per task, and Claude Code 2.1.326 asks "Is this a directory you created or one you trust?" for each unseen `--add-dir` folder, which blocked every crew before its first turn. `squadrant crew spawn` (CLI side, so it works on a global install with no daemon restart) now pre-trusts squadrant's state root once in `~/.claude.json` (`projects[<stateRoot>].hasTrustDialogAccepted`, both path spellings); trust is inherited by everything under it, so no per-task entry is added. The write is one atomic read-modify-write that keeps every other key, and a failure only warns. Under a dev daemon the state root sits inside the dev root, so `dev down` prunes it.
- **Launch lines (#1090).** A launch line typed into a fresh shell is cut at the pty's 1024-byte canonical limit, and a crew line (`cd … && env … claude --settings … --mcp-config … --add-dir …`) exceeds it on a long root like the default `$TMPDIR/squadrant-dev`. Any captain, crew or side-session line over 700 bytes is written to a 0600 file under `<state dir>/launch/` and a short `eval "$(cat <file> && rm -f <file>)"` is typed instead (`boundedLaunchLine` in `@squadrant/core`): the shell runs the identical text, and the file is gone as soon as it is read. Shorter lines are typed unchanged.

**Why `--settings`, not `CLAUDE_CONFIG_DIR` or a temp `HOME`.** Both of those give claude a fresh config dir, and claude reports `Not logged in · Please run /login` (checked with claude 2.1.310). `--setting-sources` + `--settings` keeps the login and `~/.claude.json`.

**Limits.** The role templates and the plugin of the dev build are copied into the dev root by its first command after `dev up`, and dev sessions load them from there (`runtimeDir()`), so a branch change to a role text or a skill is exercised. Claude itself still updates `~/.claude.json` (session counters, folder trust) as it does for any session.

## Update notices and `squadrant update` (#1150)

**Release metadata.** The published root `package.json` may carry an optional field. The registry `/latest` document the update check already fetches includes it, so there is no new server:

```json
"squadrantUpdate": { "level": "important", "reason": "one line, shown to the operator", "minSafe": "0.38.5" }
```

- `level`: `normal` (default; also what a missing or invalid field means) or `important`.
- `reason`: optional one line, shown in the notice.
- `minSafe`: optional semver floor. An install below it is told to update now.

The check caches `level`, `reason` and `minSafe` with `latestKnown` in `~/.config/squadrant/update-check.json`.

**What each level shows.**

| Case | CLI notice (stderr, every command, from the cache) |
|---|---|
| `normal` | `⬆ squadrant X available (you have Y) — run \`squadrant update\`` |
| `important` | `⚠ IMPORTANT: squadrant X available (you have Y) — <reason>. Update soon: run \`squadrant update\`` |
| current < `minSafe` | `⚠ squadrant Y is below the minimum safe version M — <reason>. Update now: run \`squadrant update\``. Also printed by `squadrant doctor` and `squadrant status`. |

`squadrant --version` prints the cached notice after the version line (#558). It reads the cache synchronously and never waits on the network. With no cache it stays instant and silent.

**Daemon push.** The daemon runs the same check at boot and every 6 hours (the 24h cache gates the network). For an important release, or when the running version is below `minSafe`, it sends one notice per version to every live captain through the mailbox, the same path as the daemon-restart notice. The version it already announced is stored in `<stateRoot>/update-notified.json`, so a restart does not repeat it. Normal releases are never pushed. Telegram does not carry this notice yet.

**Opt-outs** cover all of the above (CLI notice, `--version`, daemon push): `NO_UPDATE_NOTIFIER=1` or `defaults.updateCheck: false`.

Every notice points at `squadrant update`. A dev or linked checkout gets the same text; running the command there explains it is not a registry install.

**`squadrant update`** never runs by itself. When there is nothing newer it says "already up to date" before any other check.

1. Refuses on a dev, linked or git checkout (the running copy is not under `node_modules/squadrant/`).
2. Refuses while any crew is live, unless `--force`.
3. Installs `squadrant@latest` (or `--to <version>`) with the manager detected from the install path (npm, pnpm or yarn).
4. Runs `squadrant --version` and requires the expected version before going on.
5. Runs `squadrant heal daemon` so the daemon runs the new code.
6. Lists live captains, which still run the old code: relaunch each with `/squadrant:restart` or `squadrant captain restart <project>`.

`--check` only reports current, latest, level, reason and minSafe. `--dry-run` prints the commands without running them (the refusals still apply).

### The newest develop without a release (#1373)

`squadrant update --develop` is for the owner of squadrant, who wants merged work on their own machine at once. Users wait for the release on npm. It builds from `develop` and no other branch; an unmerged branch is tested on a [dev daemon](#dev-daemon-squadrant-dev-1046). It needs `git` and `pnpm`, asks nothing, and publishes nothing.

1. Looks up the newest commit on `develop`. When that commit is installed already it says so and stops, with exit code 0.
2. Refuses on a dev, linked or git checkout.
3. Builds that commit in a clone of its own, `<state root>/_develop/source/`. No checkout or worktree of yours is touched.
4. Runs the new CLI and daemon file once, under an isolated config.
5. Packs the build as `<version>-dev.g<commit>`, for example `0.49.0-dev.g4f74d16f`. That is what `squadrant --version` and the daemon log show. The package stays in `<state root>/_develop/builds/` until the next run.
6. Installs it with npm beside the live folder (`node_modules/.squadrant-next`) and compares the daemon of both. **Only when the new build changes the daemon** it needs a restart, and then it refuses while a crew is live or a step of a card runs, unless `--force`.
7. Swaps the folders: the live one becomes `node_modules/.squadrant-previous`, the new one takes its place. Between the two renames the folder is missing for about a tenth of a millisecond; `npm i -g` leaves the command away for about half a second, in which hooks of live sessions fail.
8. Checks the version. With another daemon it restarts it through launchd and waits up to 15 s for an answer.

A failure up to step 6 changes nothing. When step 8 fails, the build that ran before is swapped back and the daemon restarted, nothing is updated by itself any more, and the command ends with exit code 1.

**With pnpm or yarn** the folder cannot be swapped: it refuses with a live crew before it builds and again after, packs the installed copy too, installs with the package manager, always restarts the daemon, and installs the packed copy again when that fails.

**From then on this Mac follows develop** by itself: [Patrol](#this-mac-follows-develop) runs this command after each merge. Back to the build before: `squadrant patrol back`.

Back to the release: `squadrant update --to <version>`; the command prints the line. That also ends following develop. When a higher version is released the usual notice appears, and `squadrant update` moves back to releases. `--develop` does not go with `--to` or `--check`.

## Reactor (opt-in)

The daemon can watch pull requests and tell captains when one is **merged / closed**, gets **merge conflicts**, or gets **new comments** (issue comments, reviews, inline review comments; your own are skipped). Each project turns it on for itself and can also **subscribe to other repos**, so an app project hears about PRs in the core repo it pins. Every watched repo is polled once per tick, however many projects subscribe to it. Off by default. GitHub is the only source today; how a source works, and how to add one, is in the [reactor sources handbook](guides/reactor-sources.md).

**Config.** Global, in `~/.config/squadrant/config.json`:

```json
{ "reactor": { "enabled": true, "intervalMs": 120000 } }
```

Per project, in `~/.config/squadrant/projects/<name>.json`:

```json
{ "reactor": { "enabled": true, "subscribe": { "github": ["acme/core"] } } }
```

- A project is on when `projects/<name>.json` `reactor.enabled` says so; otherwise the global `reactor.enabled` decides; otherwise it is off.
- `intervalMs` is global only: default 120000, minimum 30000.
- The legacy `{ "githubReactor": { "enabled": true, "intervalMs": 120000 } }` block is still read, field by field: when `reactor.enabled` is not set, `githubReactor.enabled` is used, and when `reactor.intervalMs` is not set, `githubReactor.intervalMs` is used. Existing configs keep working unchanged.
- Config is re-read every tick (`intervalMs` after every tick), so changing any of it needs no restart. Ticks never overlap: the next one is scheduled after the previous finishes.

**Topics.** A topic is what a source watches; for `github` it is a repo, `owner/repo`. Topics are case-insensitive (stored lowercased), so `Acme/Core` and `acme/core` are one topic. A `subscribe` value that isn't an array is ignored, as are non-string entries in it. A project's own repo (`gh repo view --json nameWithOwner` in the project path, cached for the daemon run) is always subscribed; `subscribe.github` lists the extra repos only. A project without a GitHub remote has no own topic (logged once), and its subscriptions still work. In each repo the reactor watches the PRs authored by the `gh` user (`gh pr list -R <owner/repo> --author @me`). Up to 4 repos are polled in parallel; PRs within one repo are still fetched sequentially.

**Live and kept topics.** Each tick, a topic is **kept** while any enabled project subscribes to it, whether or not its captain is up, and **live** while at least one of those projects has its captain up. Only live topics are polled. A kept topic that is not live is not polled but keeps its state, so when a subscriber comes back the next poll covers the gap. A topic that no enabled project subscribes to any more is dropped, and subscribing to it again starts with a fresh silent baseline.

**GitHub rules.**

- **Initial state.** The first poll of a repo records a baseline (per PR: last known mergeable state + every existing comment id) and notifies nothing. A PR first seen later is adopted silently the same way. Only later differences are reported.
- **Detection.** `UNKNOWN` mergeability is ignored until GitHub computes it; a conflict is reported once, only on a known `MERGEABLE` → `CONFLICTING` transition; a PR already conflicting when first seen (or whose state was still `UNKNOWN`) is not reported. A merged or closed PR is reported once and then removed from tracking. A review with only inline comments yields the inline lines, not an extra empty `COMMENTED` review line (`APPROVED`, `CHANGES_REQUESTED` and reviews with a body are still reported).
- **Failures.** A `gh` failure for one repo (offline, repo gone) keeps that repo's old state and is logged; the other repos still proceed. If the `gh` user can't be read, nothing is polled that tick. If a project's own repo can't be looked up (for example a missing project directory, `project path not found: <path>`), the error is logged once per project and distinct message. Meanwhile the project keeps polling and receiving its last-known topics (the topics in its cursor file) until the lookup succeeds; a project with no cursor file yet has no topics until then.

**Pool.** Every event goes once into a shared, append-only pool per source, `<stateRoot>/reactor/pools/<source>.jsonl`, with a per-source `seq`. Each event has a stable id built from GitHub data (`gh:<owner/repo>#<n>:comment:<id>`, `…:merged:<at>`, `…:closed:<at>`, `…:conflict:<k>`); an event whose id is already in the pool is dropped, so a re-poll after a crash never duplicates. Events are removed once every subscribing project has acked them, and any event older than **7 days** is removed regardless.

**Delivery and receipt.** Each project reads the pool through its own cursor, `<stateRoot>/reactor/projects/<project>.json`. Per tick, for every enabled project whose captain is up, the daemon sends ONE captain message (mailbox, `source: daemon`) with the new events of the topics it subscribes to, grouped by repo: source-wide reactor health lines first, then the project's own repo, then the other repos. A project that turns on, or adds a subscription, starts at the current pool head: no backlog. If some of a lagging project's unread events expired, the daemon logs it, and a message that is actually sent while that is true starts with one line, `(up to N GitHub events expired before delivery)`. When there is nothing to send, the count is only logged.

- **One pending message per project.** The enqueued mailbox seq is stored as `pending` in the project's cursor file. While the captain delivery cursor has not acked it (captain mid-turn, compacting, or exited inside its workspace), a tick enqueues nothing for that project and does not advance its cursor. Once it is delivered, the next tick sends everything since as ONE message. The receipt means the message reached the captain pane, not that the captain acted on it.
- **Isolation.** Every step is per project. One project's missing path, closed captain or mailbox error never delays another project's events.
- **Restarts.** Reactor messages are delivered even after a daemon restart (marked stale if old), never silently skipped by the delivery loop's stale-message skip.
- **At least once.** A crash between enqueueing a message and writing the cursor can send one message again on the next tick.
- **Sender.** Reactor messages show the sender `reactor`.

**Captain down is not reactor off.** A closed or crashed captain workspace is a pause: the project keeps its place and catches up when the captain is back (within the 7 days). Nothing is polled while the daemon is off; changes made meanwhile are reported once, on the first poll after it is back. Setting `reactor.enabled: false` for a project makes it forget its place (its cursor file is deleted); turning it on again starts at the head, like a first enable. If `projects/<name>.json` can't be read, isn't valid JSON, or isn't a JSON object (e.g. `null`, `[]`), the reactor does not read it as empty: the project stays on with its last-known topics (the topics in its cursor file), gets no reactor messages until the file is fixed, and keeps its cursor, so nothing is lost or replayed. The daemon logs `<project>: projects/<name>.json is unreadable or not a JSON object; reactor keeps its last-known topics` once.

**Source health.** A repo that keeps failing does not go quiet. After it has failed continuously for 30 minutes, every subscribed captain gets one line (`⚠️ GitHub reactor cannot read acme/core since 15:20: <error>. Its events are delayed until it recovers.`), and one recovery line when it reads again. A GitHub API rate limit is announced at once, with its reset time, and the source is not run again before that reset. A secondary rate limit (no exhausted resource in `gh api rate_limit`) has no reset time: it is announced without one and the source is retried on the next tick. A captain line shows only the first line of the error (without `gh`'s `Command failed: …` line), at most 200 characters. These lines travel as ordinary pool events, so the same delivery and receipt rules apply.

**Sleep and offline are not failures.** The reactor tells the machine's environment from its own health. A poll that failed (or ran over 30 s) is checked against the machine's last wake: on macOS `sysctl -n kern.waketime` (a DarkWake counts); if the wake is after the poll started, or less than 60 s before it ended, the failure is "just woke" (network, DNS and `gh` are not up yet) and the result is thrown away untouched (no events, no state, no alert), one line is logged, and the next tick re-reads from the same cursors. The wake time is read only on a failed or overlong poll. Where the monotonic clock stops during sleep (Linux), a wall-vs-monotonic gap over 30 s is the fallback signal; it cannot work on macOS, because libuv 1.51 (Node 22) implements `uv_hrtime` with `mach_continuous_time`, which keeps counting through sleep ([`src/unix/darwin.c`](https://github.com/libuv/libuv/blob/v1.51.0/src/unix/darwin.c), `uv__hrtime`). When a poll fails (not a rate limit) and it was not a wake, one bounded TCP connect to `api.github.com:443` (3 s) runs; if it fails the source is **offline**: logged once, no health alert, retried with backoff (2× the tick interval, doubling, at most 10 minutes). A DNS lookup is not used, because the resolver can answer from cache while offline. Sleep, wake and offline time never count toward a real failure's 30-minute clock: after one, the clock of an unannounced failure restarts. When the network is back the source resumes silently, except that an outage of **2 hours or more** adds one line on recovery (`ℹ️ Machine offline from 09:10 to 12:40: GitHub events from that time were delayed and are delivered now.`). A failure with the network up (auth, `gh` missing, repeated errors) alerts as above with its real cause, and a rate limit never runs the check. The detector (`measureSpan`, `isOnline`) lives in `packages/core/src/machine-env.ts` so other alert paths can reuse it.

**Migration from v1.** On upgrade, each `<stateRoot>/github-reactor/<project>.json` from the previous version is imported: its baseline becomes that repo's GitHub source state and a pending message stays pending, so nothing is replayed and nothing is lost. The file is then renamed `<project>.json.migrated`. A file whose repo can't be resolved yet (gh offline, path missing) stays and is retried every tick; that project gets no reactor messages until then. A file that isn't valid JSON is renamed `<project>.json.corrupt`. Caveat: a v1 reactor message still pending for more than 5 minutes at the upgrade restart is stale-skipped by the v1 delivery rule, and its events are not re-sent.

**State** (under `<stateRoot>/reactor/`): `pools/<source>.jsonl` (the events), `pools/<source>.meta.json` (the pool head, which keeps `seq` monotonic across compaction), `sources/<source>.state.json` (the source's own state, e.g. the GitHub baselines), `sources/<source>.health.json` (failing topics), `projects/<project>.json` (the project's cursor and pending message). Code: `packages/cli/src/lib/reactor/`; the GitHub source runs as a child process, `dist/reactor-github.js`.

## Mailbox receipts (#1177)

**Appends are serialized across processes.** The daemon and the CLI commands that write to a mailbox take a `mkdir` lock (`inbox/<project>.log.lock`, the same `withFileLock` the receipts log uses) around seq allocation, append and rotation, so two writers never get the same `seq`. A lock older than 10 s belongs to a dead process and is taken over.

The delivery cursor only says the daemon *handed* an entry to a transport. Receipts say how far each entry actually got. They live in a sidecar `inbox/<project>.receipts.jsonl` (append-only; `<project>.generation.json` holds the current captain generation), so the mailbox log itself is unchanged and **existing mailbox data reads as before** — an entry at or below the cursor with no receipt is a legacy, already-delivered entry. No migration, no message lost or repeated across the upgrade.

**Stages only move forward:** `queued → handed → acked → replied | expired`. A late lower-stage line is ignored when the file is folded.

| Stage | Meaning |
|---|---|
| `queued` | Above the delivery cursor, no receipt yet. |
| `handed` | A transport took it (pane typed, peer socket, opencode HTTP). Not proof the captain saw it. |
| `acked` | The captain session proved it saw it (below). |
| `replied` | Reserved for "the captain answered it"; nothing writes it yet. |
| `expired` | Dropped on purpose (stale-skipped, superseded by #890 coalescing) or given up on after `MAX_HANDOFFS` (5) handoffs with no ack. **A timeout never counts as delivered**: expiry can never overwrite `acked`. The reverse does hold: an ack from the current session that lands after expiry settles the entry as `acked`, because the session saw it (#1218). |

**What "ack" means, per path**

| Captain | Path | Ack |
|---|---|---|
| claude | pane typed, or peer socket without a receipt | The captain's `UserPromptSubmit` hook: the prompt carries the entry's framed header line (`📨 … · seq: N` at the start of a line, or right after a cross-session envelope tag that opens the line — a quoted body line, `> 📨 …` included, cannot forge one). The hook usually fires before the daemon has confirmed the pane submit and written `handed`; that ack is kept, and the later `handed` line cannot undo it. A message that reaches a busy session (typed mid-turn, or peer `queued`) is attached to the running turn and fires no `UserPromptSubmit`: the captain's `Stop` hook acks those, from the `queued_command` attachments in the transcript's last 512 KB. |
| claude | peer socket with a receipt (`confirmed: true`) | At once. |
| claude | peer socket `held` (awaiting the captain user's approval) | None: it is not handed over at all. See [held messages](#held-messages-and-moved-sessions-1266). |
| claude | peer socket of a session moved to the background | At once, also when `queued`: squadrant's captain hooks do not act there (#1199), so nothing else would ack it. |
| command workspace | any | At once — it runs no captain hook. |
| opencode | HTTP channel accept (204), or pane fallback | At once — the server's accept is the receipt, and a re-offer would only duplicate. |
| any other agent (no hook) | pane | At once on the confirmed submit. |

<a id="held-messages-and-moved-sessions-1266"></a>
**Held messages (#1266).** Claude Code can hold a peer message until a person approves it in the recipient's session: always when that session bypasses permission prompts, and when the session was moved to the background (below). An unanswered hold is dropped (after 5 minutes by default), and no receipt has to follow. So `held` is not a delivery:

- The entry keeps its place, the cursor does not move, and the project's later entries wait behind it: one approval prompt, not one per message. Reactor receipts and `check_inbox` see it as undelivered.
- *Approved* (the late `delivered` receipt, or the captain's own hook acks the entry): acked, nothing is sent again, the queue goes on. *Denied:* a person said no, so the entry is settled as `expired`, logged as `outcome=declined`, and not asked again; `squadrant crew msg <project> <seq>` still shows it. *No answer:* offered again after 5, 10, 20 and then every 30 minutes, never given up. If both an old and a new offer are approved, the captain sees the message twice. A new captain session gets it at once.
- After 30 s: one alert per episode (notifier and Telegram), and `heal status`, `status --detailed` and `check_inbox` say how many messages are held.
- Squadrant never approves a held message and never types it into the pane instead. To accept messages from your own sessions without a prompt in a session that bypasses permissions, set Claude Code's `crossSessionInbound` yourself; squadrant does not write it.
- `side send`, `thread park`, `crew send` and planner messages report a held message as not delivered. A planner message is then not retried on a timer.

**A session moved to the background (#1266).** One `←` on an empty prompt (or `/bg`) moves a Claude session to the background, with no confirmation. The conversation goes on in a new process with a new session id and socket. The old process stays in the tab, still owns the socket squadrant launched it with, and holds everything sent to it. The tab looks normal, because it shows the moved session. Claude Code links the two in `~/.claude/sessions/<pid>.json` (`parkedJobId` of the old one = `jobId` of the new one), and `ClaudePeerChannel` follows that link for captains, side sessions, threads and crews. When the moved session has no running process, nothing is sent; the message waits as held and is tried every 30 s. The moved session keeps its role prompt but not its environment: it gets the one of whichever session started Claude Code's background supervisor. Squadrant's captain hooks and in-session module do not act in it (the module says no hello from a background session, which would otherwise take another captain's messages), and its MCP tools may be missing. The daemon tells the operator and the captain once per move; `/squadrant:restart` brings a full captain back into the tab: it waits for the moved session's turn to end (it writes the handoff there), then ends the old process with SIGTERM, since `/exit` typed in that tab would not reach it. The background session itself stays; end it with `claude stop <job>`. **Do not press `←` on an empty prompt in a squadrant tab**; `leftArrowOpensAgents` in Claude Code's `/config` turns the shortcut off for all your sessions.

**A captain that is down (#1266).** While the captain is stopped or gone, a stuck delivery is retried at most every 30 minutes (was: every minute), with the one alert per episode it always had. The first `SessionStart` of the captain, or the liveness registry seeing it alive, ends the wait at once. The health row says it is not running and how many messages wait.

**Re-offer.** Each delivery pass looks at `handed` entries first. One not acked within `delivery.reofferAfterMs` (default 90000; `delivery.*` keys are read at daemon boot, so `squadrant config set delivery.…` restarts the daemon, see `daemon-keys.ts`) is typed/sent again, in seq order, for pane and peer-socket deliveries alike; while the captain is **mid-turn** nothing is re-offered (a message typed into a busy captain waits in its input queue, and re-offering would stack duplicates behind a long turn): the captain `UserPromptSubmit` hook marks the session busy, every `PreToolUse` refreshes the mark, and `Stop` / `StopFailure`, `SessionStart` (any source — a resumed session keeps its id, and Esc fires no Stop) and the `idle_prompt` `Notification` clear it. Only the current generation's own session moves the mark. A mark not refreshed for 10 min (`delivery.busyCapMs`, default 600000) is ignored, so a missed clear cannot wedge re-offers, and a long turn that keeps calling tools never reads idle. An **open prompt** has no such cap (#1218, below). After 5 handoffs it becomes `expired` and a line is logged. Delivery is therefore **at-least-once**: if the captain saw an entry but its ack hook never fired, it sees it again rather than never.

**An open question or permission prompt holds re-offers for as long as it is open (#1218).** A captain waiting on an `AskUserQuestion` or a permission dialog makes no tool calls, so its busy mark used to lapse 10 min after the call and every handed entry was then re-offered every 90 s until it expired. Over the peer socket each copy is queued in the live session: when the prompt closed, the turn received all of them at once, and the `Stop` ack was then refused because the entry was already `expired`. Now the captain's `PreToolUse` for `AskUserQuestion`, and the permission gate when it leaves the dialog up (`ask`/`yield`), write `promptAt` into `<project>.generation.json`. While it is set the session reads busy with no cap. The main session's next tool call clears it (a subagent's tool call does not), and so do `Stop` / `StopFailure`, `SessionStart` and the `idle_prompt` `Notification` (an Esc'd question fires no Stop, but the idle prompt follows it). Messages that arrive while the prompt is open are still handed over at once (only re-offers wait), and the turn's `Stop` acks the queued copy.

*Why same-generation re-offer stays.* The peer channel itself never retries (`accepted`/`queued` are not resent, see the control-channel design). The mailbox re-offer is a separate, slower safety net for a message the live session holds but may never see: one accepted just before a `/compact` (R3, #1026), a queued message the operator clears from the input box with Esc, or an ack hook that did not run. Without it those are silent losses; with it they are, at worst, a second copy. What it must not do is fire while the session is still holding the first copy. That case is a turn in progress, which now includes an open prompt. So an unacked peer handoff is re-offered only once the session is idle: its turn ended (`Stop` acks whatever the turn received first) and no prompt is open.

**Generation fencing.** Each captain session is a generation, keyed on the agent's **session id**, never on a cmux id: claude's `SessionStart` hook writes it (a `UserPromptSubmit` from a session never seen start also opens its generation); an opencode captain's generation is the session id in its launch record. A `handed` receipt remembers the generation it was handed under. When the generation changes, an entry that was handed to the old session and never acked is offered to the new one **immediately** (no timeout wait), and a late ack from the old session is refused. An ack from the **current** session is accepted even for an entry handed under an older generation (its prompt carried the entry, so it saw it) — a handoff that lands before a new session's `SessionStart` is not re-offered. A message sent while the captain is down stays `queued` and is delivered once when it returns. A **resumed** session (`claude -c`) keeps its session id, so it is the same generation: an unacked entry then falls back to the timeout re-offer rather than the fence. This is what lets a captain-only restart (#1179) lose nothing.

**The launch prompt is the first turn (#1209).** A claude captain starts with its "Run your startup checklist" prompt queued as a launch argument. Its peer socket opens before its `SessionStart` hooks finish, so a message that was deferred while the captain was down (the `daemon was down …` notice, a crew event) used to be accepted first and become turn 1: the captain ran startup on it, and ran it again when the queued launch prompt came up. Two bounded gates in the delivery loop close this, claude captains only (opencode has no first-turn hook):
- *Session not started.* The captain's peer socket is live but its session has not reported `SessionStart`: there is no generation yet (first launch), or the socket file was created after the last recorded `SessionStart` (`startedAt` in `<project>.generation.json`, stamped on every `SessionStart`, a resumed session included). Nothing is delivered. It needs no earlier session or tracker entry, so it also holds first launches and a daemon that restarted with an empty activity map; a healthy captain (socket older than its recorded `SessionStart`) is never held. Past `SESSION_START_GRACE_MS` (30 s) of a live socket with no `SessionStart`, the backlog goes out anyway and the loop logs it, so a captain that lost its hooks is never locked out.
- *Startup turn.* A `SessionStart` with `source` `startup` or `resume` writes `startupAt` into `<project>.generation.json`; the first `Stop`, `StopFailure` or `idle_prompt` of that session clears it (`compact` and `clear` never set it). While it is set, the loop skips the project: entries stay on the mailbox, the cursor does not move, and they deliver in order once the first turn ends. Past `STARTUP_HOLD_MS` (5 min) the hold lapses and the backlog goes out, logged as `first turn did not end`. This is a hold, never a drop.

The captain templates add a second guard: the session-start list runs once per session: a first message that is not the startup prompt gets the list first and then its answer, and a startup prompt that arrives after the list already ran gets a one-line "startup already ran" answer with no command re-run.

**A fenced entry waits for a busy session (#1209).** A handoff over the peer socket can beat the new session's `SessionStart`, so the receipt carries the previous generation although the new session holds the message in its input queue. While the current session is mid-turn such an entry is not re-offered on the generation change (it waits like any handed entry); the turn's `Stop` acks it from the transcript, and if the session never saw it, it is offered once the turn ends. The restart flow keeps its "lose nothing" guarantee, only the re-offer can come one turn later.

**Only the captain's own process moves the generation (#1199).** A child `claude` started from the captain's Bash (`claude -p "…"`) inherits `SQUADRANT_ROLE=captain` and the cwd, so its hooks look like the captain's. The receipt hooks therefore walk the hook's process ancestry (`ps`): a Claude process that has another Claude process above it is a child session and is ignored — it sets no generation, sets or clears no busy mark and acks nothing. The captain's own claude (shell/cmux above it) is accepted on first launch, `/clear`, resume and restart without any daemon or tracker state, and an unreadable chain fails open so the real captain is never locked out. (The native-activity tracker cannot answer this: the child's `SessionStart` rebinds the same `captain:<project>` pane key to the child.) Code: `packages/cli/src/lib/captain-own-session.ts`.

**Idempotency keys.** `squadrant runtime send --idempotency-key <k>` (and `appendCaptainMessage({ idempotencyKey })`) queues once however often it is retried; the first entry's seq is returned. `squadrant crew signal <state> --idempotency-key <k>` (MCP: `idempotency_key`) is applied once: the daemon records the last 16 keys per task (`TaskRecord.appliedKeys`, scoped by event type: `task.done:<k>`) and a repeat returns the record unchanged, even while the first is still in flight; a CLI retry of a signal that already landed exits 0 instead of "already terminal". A key is recorded only when the event moved the task: a `done` that changed nothing (it lost a race; the CLI reports "not applied") stays retryable with the same key, and a `blocked` and a `done` sharing one key are two signals. A `runtime send` retry whose first entry `expired` unseen is queued again instead of returning the expired seq. Without a key every call is its own event, as before.

**Cursor per reader.** `readCursor`/`writeCursor` are keyed on a subscriber name; `readNewForReader` / `commitReaderCursor` are the reader API (forward-only). The captain delivery loop is the `captain` reader. Telegram and the dashboard do not read the mailbox today (they are pushed from daemon events / `mailboxStats`), so no reader beyond `captain` is wired yet.

**Readers.** `readUndelivered` (the compact ledger, the MCP `check_inbox` tool) returns entries above the cursor **plus** `handed`-but-unacked ones. The captain-compact gate counts only entries not yet handed over (`compactBacklogCount`): a `handed`-but-unacked entry does not hold a compact; it stays `handed` and is re-offered after it (#1026). `runtime send`'s delivery wait still polls the cursor (handed), not the ack — it reports "delivered" once the daemon has handed the message over. Receipts below the cursor are dropped when the log rotates, so the fold stays small. Every receipt write and that compaction take a cross-process lock (`<project>.receipts.jsonl.lock`, a lock left by a crashed writer is taken over after 10 s), so compaction never drops an ack or `handed` line a hook or the daemon appends meanwhile.

## Captain rollover (#1010)

`/squadrant:rollover` (alias `/squadrant:roll`) is a captain skill for Claude captains whose context is filling. In order, the captain writes a consolidated handoff (`write-handoff.sh`: current handoff read first, verified-done items dropped, duplicates merged, open items and the decisions that still govern open work kept, settled decisions moved to the decision log and non-actionable items to the backlog; see [Handoff size budget](#handoff-size-budget-1207)), writes the daily log, runs `squadrant captain compact <project>` as its last action and ends the turn. The operator types it once.

- **`squadrant captain compact <project> [--focus <text>]`** sends `captain-compact` to the daemon and returns. The daemon polls (1 s) until the captain is idle on two consecutive polls (the idle check shared with [captain restart](#captain-restart-1137-1179): native session activity first, then no turn in flight in the pane), then types `/compact <focus>` + Enter through the runtime driver using the same send guard as every pane delivery (draft, open modal/prompt and no-box all defer). It never types into a busy pane or an open prompt. After 10 minutes without a chance it drops the request and logs `captain-compact <project>: timed out … not compacted`. The captain gets a `CAPTAIN COMPACT NOT RUN` line for a timeout, for a failed module run, and for a compact still queued when the daemon stops. Default focus: "Keep the active task, open PRs/crews and decisions; the full state is in the handoff". Needs the cmux runtime; Claude captains only (the peer socket can't run slash commands). With [Claude plugin control](#claude-plugin-control-1243) the in-session module runs the compact when it answers; otherwise `/compact` is typed as described here.
- **Compact/delivery mutex (#1015).** A message is never in flight across a compact. In two phases: (1) *draining* — the request waits, on top of the idle check, until the project's mailbox has no entries waiting to be handed over (#1177: a handed-but-unacked entry does not count; #1266: nor does a backlog behind a held message; delivery keeps running, bounded by the 10-minute timeout above; last reason `undelivered-mail`). (2) *frozen* — the instant the idle check passes, the daemon sets a delivery hold for that project **before** typing `/compact` (no `await` between the final check and the hold). If a delivery pass for that project is already running, the compact keeps the hold and waits for it to end (up to 5 s, `DELIVERY_WAIT_MS`): the hold stops the pass before its next entry and no new pass starts. It then re-checks that the captain is still idle (the pass may have typed to it) and types `/compact`. If the pass is still running after 5 s it drops the hold, logs `captain-compact <project>: delivery pass still running after 5s — hold dropped, retrying` and tries again next tick. (#1216: this used to drop the hold and retry next tick at once. The delivery tick and the compact tick are both 1 s intervals started together, and a pass costs two cmux round trips while the compact check comes after three, so for the second project in config order the check landed inside its pass on every tick and the compact timed out after 10 minutes with `last: delivery-in-flight`.) Captain restart has no such wait: its hold is set when the restart is requested, so every pass for that project skips before its first `await`. While held, the delivery loop skips the project, including between entries of a pass: nothing is typed or sent over the peer socket, the cursor does not advance, and entries stay on the durable mailbox. The hold ends when the `SessionStart` hook with `source: "compact"` arrives (the hook sends `captain-compact-done` to the daemon after emitting its context), or after 3 minutes (`COMPACT_HOLD_MS`) if it never does. Held entries then deliver in order. (#1038) Right after squadrant types `/compact`, it also sends the captain one message over the captain peer channel ("Compact finished — continue from the handoff nextSteps."), bypassing the mailbox and its hold: `/compact` is a local command that starts no model turn, so without it the captain sits idle until the operator types. Claude Code queues the peer message until the compact ends. Only compacts squadrant queued send it; a compact the operator typed by hand never does. It is not written to the mailbox (a mailbox entry would be redelivered), and if no captain channel is available it is logged and skipped (never a pane fallback). If the send guard defers, the hold is released (nothing was typed). The same happens when the submit stays unconfirmed (#1087): the request stays pending, the hold is released, no resume message is sent, and `captain-compact <project>: /compact submit unconfirmed` is logged. Nothing compacts on its own — this only makes an operator- or captain-initiated compact safe. **Known limit:** the hold covers only daemon-initiated compacts (`squadrant captain compact` / rollover). A `/compact` the operator types by hand is not held, and delivery may type into the pane around it.
- **Live ledger (#1015).** `crew approve` records `branch`, `prUrl`, `prNumber` and `reviewStage: "pr-open"` on the task record (via the `pr` field of the approve-sourced `task.done`). The task is still terminal (`done`), but `squadrant handoff facts` → `liveRepo.liveCrews` keeps it, labelled `reviewStage: "pr-open"` ("awaiting human review"), with `reviewNote`, branch and PR URL. `merged`/`closed` is resolved lazily: each read runs `gh pr view <url> --json state` and drops the crew once the PR is merged or closed; if `gh` cannot answer the crew stays listed. No daemon polling.
- **`crew approve` looks before it pushes (#748).** Before pushing it asks `gh pr list --head crew/<name>` and `git rev-list --count origin/<base>..crew/<name>`. An open PR is reused (no second PR; if the local branch is ahead of `origin/<branch>` a plain, never forced, push goes first and a non-fast-forward fails with an error), a merged PR terminalizes only when local HEAD equals the merged PR's `headRefOid` (or nothing is ahead of the base; if the crew kept working after the merge it takes the normal push + new PR path), and a branch with no commits beyond the base terminalizes and prints the PR URLs found in the crew's review note. Only when new commits exist and no PR is open does it push and open one. In every case it ends with the approve-sourced `task.done`; approve never merges.
- **Re-injected ledger block (#1015).** After a compact the hook also adds a `Live crew ledger` block: one line per non-terminal, PR-open or open-tab crew (a crew that signalled done but whose tab is still open reads `done: awaiting captain review`; crews that are closed with no open PR are dropped) (name, state or "awaiting human review", a task summary — the first brief line naming an issue, else its first non-heading line, ~120 chars — branch (`crew/<name>` for live crews, the recorded one once approved), PR, operator hold, the open question word for word, review note) plus the count and short previews (first 5, 100 chars each) of undelivered mailbox entries. Bounded to 4000 chars; truncation is stated in the block. Sample:

  ```
  Live crew ledger (daemon state at compact time):
  - noise [blocked] | question: "Rebase onto develop, or merge?"
  - ledger [awaiting human review] | branch crew/ledger | PR https://github.com/x/y/pull/9 | review note: tests green
  Undelivered mailbox: 2 message(s) still queued — they arrive after this context, in order:
    #12 task.done (c1): CREW DONE c1 — shipped
    #13 task.done (c2): CREW BLOCKED c2
  ```
- **Re-injection.** On `SessionStart` with `source: "compact"` in a captain session (`SQUADRANT_ROLE=captain`, no crew env), the hook adds the project's handoff (bounded, see [Handoff size budget](#handoff-size-budget-1207)) plus "Context was just compacted. This is your handoff; continue from nextSteps." to `additionalContext`, in the same JSON document as the rules block. The live `handoff.json` is preferred (the rollover skill just wrote it and nothing has archived it); otherwise the newest archived handoff is used. The captain-ops core (`plugin/skills/captain-ops/SKILL.md`, read at runtime from the synced `~/.config/squadrant/plugin/skills/`, #1109) is injected too, because skill text does not survive a compact. It has its **own** hook command, `squadrant hooks claude captain-core` (a second `SessionStart` entry next to `session-start` and `profile-session-start`, installed and repaired by `installClaudeHooks`), so it is its own `additionalContext` string: Claude cuts one string at ~10k characters (a 20 KB combined output was replaced by a persisted-output preview that lost most of the core and the handoff), and the core must never share that budget with the rules, the handoff or the ledger. The command prints only the core, only for a captain on `source: "compact"`, and nothing otherwise. Crews, plain sessions and the `startup|resume|clear` sources get nothing. It also covers a `/compact` the operator types by hand. Only the Claude hook exists for this: opencode/codex/gemini captains have no compact SessionStart here, so their fallback is the captain template sentence ("after a compact, if the captain-ops trigger table is not in your context, load captain-ops before your next action"), which the Claude template carries as well.

### Handoff size budget (#1207)

The handoff carries only what is current and what governs the next run. Settled decisions are appended (dated, with source, text verbatim) to the project's decision log; follow-ups, watch items and unanswered asks go to its backlog (both found through `workspace find`, or `workspace new`), with one pointer line in `nextSteps`. The consolidation rule is in `plugin/skills/captain-ops/shutdown.md`.

- **Why a budget.** Claude Code replaces an `additionalContext` string over about 10k characters with a `<persisted-output>` element holding a ~2 KB preview and a saved file path. Measured on Claude Code 2.1.337 with a scratch `SessionStart` hook: 9,000 characters arrived whole; 11,000 and 20,000 were replaced. The handoff shares its string with the rules block and the crew ledger, so its budget is 6,000 characters.
- **Re-injection over budget.** When the injected handoff would exceed 6,000 characters, `compactHandoffContext` (`packages/cli/src/lib/compact-handoff.ts`) injects `currentState` (clipped to 1,500 chars), as many `nextSteps` as fit (each clipped to 400), a count of the steps left out, and the handoff file path to read for the rest. Under budget the full JSON is injected unchanged.
- **`write-handoff.sh` warnings** (stderr only; it always writes and exits 0): the written handoff is over 6,000 characters (names the largest section), or a `[thread <id>]` decision of the previous handoff is missing from both the new content and the decision log.

## Captain startup and the captain-ops split (#1142, #1109)

A captain loads `squadrant:captain-startup` (the 4-step contract: facts → branchState flags → live crews → handoff once) and then the short `squadrant:captain-ops` core (~2.7 KB), about 1.1k tokens in all instead of 43 KB. The core holds the **one** trigger table: each action → the reference file in `plugin/skills/captain-ops/` to read first (`spawning.md`, `briefs.md`, `coordination.md`, `question-triage.md`, `review-gate.md`, `status-board.md`, `shutdown.md`, `knowledge.md`, `cross-project.md`) plus the skills to use (`prompt-master`, `karpathy-principles`, `rules-ops`, `human-review-guide`, `daily-log`, `wiki-ops`, `add-pick-crew-rule`, `set-effort`, `rollover`, `restart`). Hard rules stay in the captain template. The launch init prompt (`launch.ts`, `spawn-workspace.sh`) names `captain-startup`. Dropped as stale or duplicated: the Task Master section (not installed), and the sections that repeat the template (message senders, MCP tools, crew setup); the OpenSpace capture/fix/quality sections are condensed into `knowledge.md`. Every old rule and where it went: [`docs/specs/2026-11-19-captain-ops-split-inventory.md`](specs/2026-11-19-captain-ops-split-inventory.md).

Non-Claude agents reach the reference files the same way: text projections (AGENTS.md, GEMINI.md, Cursor, Codex) append a skill's sibling `*.md` files as "Reference: <file>" sections; the opencode skill sync copies them beside `SKILL.md`.

## Captain restart (#1137, #1179)

`/squadrant:restart` (alias `/squadrant:rs`) restarts a Claude captain into a **new session**, so a changed system prompt (operator style, profile edits, a template change) takes effect. Rollover keeps the same session and compacts it; restart replaces it. In order, the captain runs `squadrant captain restart <project>` first (delivery to it is held from that moment, so nothing new arrives that the handoff would miss), writes the consolidated handoff (same rules as rollover; never `read-handoff.sh`), writes the daily log and ends the turn with one short line.

`squadrant captain restart <project> [--fresh]` sends `captain-restart` to the daemon and returns at once. The daemon owns the operation (`@squadrant/core`, `daemon/captain-restart.ts`), next to captain compact: the two share **one idle check** (`captain-idle.ts`) and **one delivery hold that records its reason** (`captain-hold.ts`, `compact` or `restart`). Flow player: [`diagrams/2026-12-02-captain-restart.html`](diagrams/2026-12-02-captain-restart.html).

| | Compact (unchanged) | Restart |
|---|---|---|
| Action | types `/compact`, the same session continues | ends the session, starts a new one |
| Hold starts | at idle, once the mailbox has drained | as soon as the restart is requested |
| Hold lifted by | `SessionStart(compact)` | the new session is up (new session id, peer socket live) |
| Never comes back | the hold lapses after 3 min | the hold stays; status shows `restart-failed`; the operator is told |

**Quick (default): only the captain's agent, inside its own tab.** Crews, side sessions and every other tab keep running.

1. **Hold.** Captain-bound delivery is held at once: the delivery loop types and sends nothing for the project, the cursor does not move, and handed-but-unacked entries are not re-offered. `squadrant ping` and Telegram inbound, which normally go straight over the peer socket, write to the mailbox instead while a restart holds (they ask the daemon with a `captain-hold` request), so a message never lands in the session that is about to exit.
2. **Idle.** The shared idle check, on 2 consecutive 1 s polls: the captain's [native session activity](#session-activity-1178) is `idle` (or `busy` with only background work), not `busy`/`waiting`/`starting`; and the pane shows no working spinner. No native report (or `unknown`) ⇒ the pane check alone. A delivery pass already in flight is waited out. After 10 minutes without an idle captain the restart gives up: nothing was stopped, the hold is lifted, and the operator is told.
3. **Stop**, through the agent's stop adapter. Claude: `/exit`, typed behind the same send guard as every pane delivery (a draft, an open prompt or a missing input box defer it). If the session has not ended 20 s later, the daemon sends SIGTERM to its pid, only while pid + process start time still name that session (the #1178 floor); 10 s more and the restart fails.
4. **Ended and released.** While the old session's pid is known, it counts as ended only once that process is gone (pid + start time): `/clear` keeps the pid under a new session id, and `SessionEnd` fires before the process exits. With no pid known, an `ended`/`gone` activity or a pane rebind counts. The daemon then waits (up to 10 s) until the old peer socket no longer accepts connections: Claude Code refuses to start on a live socket path (#1104).
5. **Relaunch in the same shell.** The agent ran as a child of the tab's login shell, so the shell is still there. The daemon runs `squadrant launch <project> --fresh --print-command` (hidden flag): the one launch path builds the exact command a spawn would run (env prefixes, `--messaging-socket-path`, the startup prompt as a launch argument, #1166), records the session and the launch record, and prints it after a `squadrant-launch-line:` marker as `cd <project dir> && <command>` (a long line goes through a file, like a spawn). The daemon clears the shell's input line (Ctrl+U, so anything typed into the tab since the old session ended does not prefix the command) and types `export CMUX_WORKSPACE_ID=… CMUX_TAB_ID=… CMUX_SURFACE_ID=… CMUX_PANEL_ID=…; <line>` into the tab: the CMUX ids are read fresh from the live cmux tree (a shell's own copies go stale after a workspace drag), never inherited. If they can't be resolved the line runs with the shell's own, and that is logged. The restart never changes the operator's cmux focus (see [Focus](#focus-is-never-changed)).
6. **Up.** The hold lifts once the tracker holds a new session id for `captain:<project>` (not ended) and, when the captain channel is on, its peer socket accepts connections. `squadrant status` reads `ended` → `starting` → `busy` (the startup checklist) → `idle` on the captain row, with `restarting (quick, <phase>)` beside it while the restart runs.

**Exactly once across the restart.** Entries waiting in the mailbox deliver in order once the hold lifts. An entry handed to the old captain and never acked is re-offered once to the new session (after the new session's first turn when it is mid-turn): its `SessionStart` hook opens a new generation, and the [mailbox receipts](#mailbox-receipts-1177) fence the old one out. The new session's first turn is its launch prompt: held entries wait behind it ([first turn](#mailbox-receipts-1177), #1209).

**Failure.** A launch line that can't be built, a typed command that never brings a new session up within 2 minutes, or a captain that won't exit ends in `restart-failed`: the hold **stays** (the tab is a bare shell and nothing may be typed into it), `squadrant status` shows `restart-failed: <reason>` on the captain row, and the operator is told through the notifier and, when configured, Telegram. Fix the cause, then run `squadrant captain restart <project>` again: once the old session is over the re-run skips the stop step and goes on to the socket-release wait and the relaunch. If the old process is still alive (for example after `/clear`), the re-run stops it again first. Right before typing, the daemon checks the old pid once more; if it is alive, nothing is typed and the restart goes back to the idle wait.

**Fresh (`--fresh`): the whole workspace, as #1137 did.** Same hold and idle check, then `squadrant launch <project> --fresh --headless` (closes the captain workspace, waits for the old socket, spawns a new workspace); the hold lifts once the new session is up. Use it when the workspace itself is broken or the operator wants a clean slate. Crews and side tabs in that workspace are closed with it. A captain agent with **no stop adapter** (anything but Claude today), or a captain the daemon tracks no session for, falls back to fresh with a log line; for an agent without native activity the hold lifts as soon as `launch` succeeds.

**One request at a time.** A second request while one is in progress is answered `⏸ A <mode> restart for '<project>' is already in progress (<phase>)` and changes nothing; a request after a failure replaces the failed one. Compact never types `/compact` while a restart holds the captain, and a compact hold never replaces a restart hold (#1225): a restart requested at any point before `/compact` is typed (even during the compact's own idle check, backlog read or delivery wait) keeps its hold and the compact yields, still pending, until the restart is over. A restart requested while `/compact` is being typed also keeps its hold, and no resume message is sent (the restart stops that session). The restart lives in the daemon's memory: a daemon restart mid-restart drops it (and its hold).

**Handoff on start.** The new session gets the normal startup prompt, and the captain template's startup checklist reads the handoff (`squadrant handoff read`, which also reports whether it is stale). The `SessionStart` re-injection above is for `source: "compact"` only and is not involved.

## Focus is never changed

Squadrant never moves the operator's cmux focus. A spawn that runs while the operator works in another workspace (a crew launching a workspace, a captain restart, `squadrant launch`) leaves the focused workspace where it was.

- New workspaces are created with `--focus false` (`RuntimeDriver.spawn` in `cmux.ts`, and `scripts/spawn-workspace.sh`). The old jump-back (`select-workspace` to the workspace that was "current") is gone: `cmux current-workspace` answers for the *caller's* workspace, not the one the operator is looking at, so the jump-back pulled the operator to the caller.
- `squadrant command` and `squadrant dashboard --pane` place their pane in the *caller's* workspace, resolved by `currentWorkspaceRef()` (`cmux.ts`, #1167): the caller's `CMUX_SURFACE_ID` is looked up in the live `cmux tree`, and `cmux current-workspace` is used only when that id is unset or not found. The pane's own `CMUX_WORKSPACE_ID` is never trusted, because it goes stale after a workspace drag.
- An already-running workspace is left as it is: `squadrant launch` prints "already exists — leaving it as is" and does not select it.
- `squadrant captain restart` has no `--focus` flag; neither restart mode selects a workspace.
- Tabs and panes were already created with `--focus false` (#295). `squadrant diff` (run by the captain while the operator is elsewhere) and `spawnInjector` `placement: "visible"` were also changed: live-proven on a dev daemon, `cmux diff --focus true` and `new-surface --focus true` aimed at workspace B switch the visible workspace to B. The diff pane now takes focus only with an explicit `squadrant diff --focus` (`--no-focus` is an accepted no-op); the injector always uses `--focus false`.

## Context meter & rollover suggestions (#1015)

Squadrant measures live context for captains and crews and **suggests** a rollover at the right moment. It never types `/compact` on its own. For a captain without a task and for a crew outside the planner there are suggestions and warnings only; the operator or captain decides. squadrant compacts by itself: the session of a card when the operator [accepts its plan](#the-captain-rolls-over-when-its-plan-is-accepted-1320), [before the findings of a review and at a safe point while it works](#sessions-of-cards-are-compacted-while-they-work-t86), and a commander, whose context holds nothing the records do not, is compacted at the points below and before a [patrol](#the-patrol) wakes it.

**Meter.** `{ tokens, windowTokens?, pct?, measuredAt }` or `unknown`, from `@squadrant/core` (`context-meter.ts`).

| Agent | Source |
|---|---|
| Claude (captain and crews) | Tail of the session transcript (`~/.claude/projects/<escaped-cwd>/<session>.jsonl`): `input_tokens + cache_read_input_tokens + cache_creation_input_tokens` of the latest assistant call. Tail read only (128 KB, doubling up to 4 MB if the tail has no usage), cached by mtime + size, lines sharing a message id counted once, all-zero synthetic usage skipped. The line parser is shared with `squadrant tokens` (#626). `windowTokens`/`pct` only appear when the model name states the window (a `[1m]` suffix). |
| Codex | `unknown`. Token data lives in the app-server thread, not in a file squadrant can tail cheaply. |
| OpenCode | `unknown`. Tokens live in opencode's own session store; no cheap, stable read yet. |

- A **crew's** transcript is found from `TaskRecord.sessionId` + `cwd` when the record carries the session id, otherwise as the newest transcript in the crew's own worktree dir written since the task was created (one crew per worktree).
- A **captain's** transcript is the newest `claude` record in the project's `captain-sessions.jsonl` registry (#651, written by the SessionStart hook).
- Shown as a `ctx` value in `squadrant crew list` and `squadrant crew tasks` (non-terminal tasks), and in `squadrant handoff facts` (`captainContext` plus `liveCrews[].context`). `unknown` is printed as `unknown`.

**Captain suggestions** (daemon, one line through the normal captain mailbox, e.g. `Context 182k ≥ 150k at a boundary (crew done). Good moment: write the handoff, then /squadrant:rollover.`):

- Boundaries: a crew reached `done`, was closed (`cancelled`), or its `blocked` question was answered.
- Fires only when a boundary happened **and** captain context ≥ `captainSoft`. Suppressed while any crew is `blocked` on a question or the captain mailbox has undelivered entries; the boundary waits (up to 30 min) and fires when that clears.
- Rate limit: one suggestion per boundary, and again only after a further +50k of growth. A context drop below the last mark (a rollover) resets it.
- **Hard warning:** captain context ≥ `captainHard` sends one louder line (`⚠ Context 360k ≥ hard limit 350k … Warning only: nothing is compacted automatically.`), no boundary needed, repeated only after each further +100k.
- Evaluated by a 15 s daemon tick; the transcript read is mtime-cached, so an unchanged captain costs the registry read plus a `stat`.

**Crew warning and reuse gate (#1126).** Two tiers on the target crew's context, both in `squadrant crew send` and the MCP `crew_send` tool:

- From `crewSoft` (150k): ONE warning per task (`⚠ crew X at 210k; compact it before its next new task: squadrant crew compact <p> X --keep '…' (a send that reopens it is refused from 250k). Shown once per task.`), then silence. A marker file per task id under `<state>/ctx-warned/` remembers it across `crew send` runs.
- From `crewGate` (250k): a send that **reopens a finished task** (`done`/`failed`/`cancelled`, i.e. a new round) is **refused** with `crew X is at 300k ctx; compact first: squadrant crew compact <p> X --keep '…'` and a reminder of the operator rule. Pass `--no-compact` (MCP: `no_compact: true`) to send anyway. Sends to a live crew (working, awaiting-input, review, blocked) are never gated; an unmeasurable context (non-claude crews) is never gated. Nothing here compacts: the captain decides.
- The refusal and the warning carry the rule text because captain-facing operator-profile items are injected once at session start and are not re-surfaced per prompt (the per-prompt hook matches rules-KB items only); the reminder sits at the point of action instead.

**Warm-compact nudge (#1126).** An idle crew's prompt cache expires after ~60 min; the next send then rewrites the whole context. Compacting *before* that reads a warm cache and leaves a small context for the later restart. When a crew has been idle ≥ `warmNudgeIdleMin` (default 50) and its context is ≥ `warmNudgeCtx` (default 100k), the captain gets one daemon line through the same mailbox path as the rollover suggestions:

`crew alpha idle 50m at 180k ctx; its cache expires in ~10m. More work on its track? `squadrant crew compact <project> alpha --keep '…'` now. Otherwise let it go cold, or close it once pushed.`

- Idle = the crew's turn ended and it waits on the captain (`awaiting-input`, `review` or `done`). Not for `working`/`blocked`/`stalled`, `cancelled`/`failed` (closed), a crew under operator takeover, or an agent `crew compact` refuses (codex, gemini). The crew must still have a live pane (the lookup `crew compact` uses): `crew close` leaves a `done` record behind, so state alone cannot tell a closed crew from a live idle one. Context is metered for claude crews only, so opencode crews get no nudge until they have a meter.
- Once per idle period, only inside the window `[warmNudgeIdleMin, 60)` minutes (past 60 the cache is already cold). Any activity or a compact moves the crew's heartbeat and re-arms it.
- **Never compacts**: it only tells the captain the command. Evaluated on the same 15 s daemon tick as the other suggestions.

**Config** (`~/.config/squadrant/config.json`, per-project override in `projects/<name>.json`, built-in → global → project per key):

```json
{ "defaults": { "contextBudget": { "enabled": true, "captainSoft": 150000, "captainHard": 350000, "crewSoft": 150000, "crewGate": 250000,
  "warmNudge": true, "warmNudgeIdleMin": 50, "warmNudgeCtx": 100000 } } }
```

Non-numeric or non-positive values are ignored. `enabled: false` silences suggestions, warnings, the crew warning and the reuse gate; `warmNudge: false` silences only the warm-compact nudge. The meter columns still show.

### Crew compact (#1051)

A captain that wants to reuse a crew whose context has grown can compact it first. `crew send "/compact"` does not work (it arrives as a peer message, so the slash command never runs); `squadrant crew compact <project> <crew> [--keep "<text>"]` is the supported path. Never automatic: it runs only when a captain or the operator asks.

- **Typed by the daemon, like the captain path.** The CLI sends `crew-compact`; the daemon validates, queues and returns. It polls (1 s) until the crew is idle — task state is not `submitted`/`working`/`blocked`/`stalled`, no tool or monitor is open, and for claude the pane shows no working spinner — for two polls, then types `/compact <keep>` through the normal send guard (a draft or an open prompt defers it). **Waits up to 10 min for the crew to go idle**; after that the compact counts as failed and is dropped (#1125; it used to give up silently). At most one compact is queued per crew: a repeat request (CLI or MCP `crew_compact`) joins the pending one and a new `--keep` replaces the old text (the reply says "already queued"). The request is acked as soon as it is queued — the pane lookup is bounded to 3 s so a slow cmux never makes the caller time out on a request the daemon accepted. If the compact is dropped (10 min cap, `/compact` typed but Enter unconfirmed 3 times, the crew ends or is taken over before it runs, or the daemon stops while it is queued; a daemon that is killed cannot say), the daemon logs it and sends the captain one `CREW COMPACT DROPPED [project:crew]` mailbox notice. The other outcomes are reported too (#1227): `CREW COMPACT DONE [project:crew]` once when the compact finishes (`SessionStart(source=compact)`), and `CREW COMPACT UNCONFIRMED [project:crew]` once when the send hold lapses with no such signal (always the case for opencode) — so a captain that sends "compact, wait, then send" is told when it can proceed. The typing is a confirmed submit (#1087, below): a long `--keep` that Claude Code treats as a paste no longer strands with the Enter landed as a newline.
- **No agent, nothing typed (#1098).** Before the paste, `confirmedSendToPane` and the `sendToSurface` write path require a recognised agent input box on screen (claude/codex: the rule-bounded `❯` box; opencode: the `┃` box over the `╹▀▀▀` rule). A pane with no box is a bare shell (the agent exited) or a screen squadrant does not recognise; pasting there would run the message as shell commands. `confirmedSendToPane` returns `{ delivered: false, reason: "no-agent" }` and types nothing; `crew send`, `side send` and `thread park` say "no agent input box is visible in that pane", and the daemon path defers as `no-box`. This holds even when cmux reports the input as `empty`. An unrecognised composer is refused, never guessed at. A codex crew's pane has no box at all and is never typed into, see the next point.
- **A codex crew gets it from the daemon (t120).** Its pane (`crew attach`) only shows a thread of the daemon's app-server, so `crew send` (and MCP `crew_send`, `crew reply`) hands the framed text to the daemon (`codex-say`), the way a line typed in the tab goes. "Sent" means that codex accepted it: an idle crew starts a turn, one at work reads it within its turn, and one that was done is reopened first. After a restart the daemon attaches the thread again before it speaks. While codex waits for an answer (an approval or a question; the daemon asks its driver, `codex-asks`) the send is refused and the task stays as it is, because codex would read the message only after that answer. Codex's own reason is shown when it does not take the text; without an answer in 30 s the error says that the message may have arrived. Not a `controlChannel`: there is no pane to fall back to.
- **Confirmed submit (#1087).** The typed `/compact` goes through `sendToSurface`, which now confirms the submit for claude/codex panes (the `crew send` sequence of #447: paste → settle → separate Enter → read the input box back; if it still holds the text, re-issue **only** the Enter, never re-paste). This protects every daemon pane write that reaches `sendToSurface` — crew compact, captain compact, captain mailbox delivery — not just `crew send`. opencode keeps its plain two-write submit (#786 gate). If the box never empties after the retries, `sendToSurface` throws `SubmitUnconfirmed` and the write is **not** reported as sent: a compact stays pending for up to 3 tries (`crew-compact <crew>: /compact submit unconfirmed — still pending` is logged; the draft guard then defers further attempts while the text sits in the box, until the compact is dropped after 3 unconfirmed submits, with a captain notice), and a mailbox entry is not acked.
- **A blocked crew at its prompt (#1432).** `blocked` covers a crew that asked and ended its turn as well as one with a dialog open. For a claude crew whose in-session module reports the session `idle` and no dialog, the compact runs through the module, and the question stays open: the crew is still `blocked` afterwards. Otherwise (a turn runs, a dialog is open, no module answers, opencode) a blocked crew counts as busy as above. Nothing is ever typed into a blocked crew, and an answer sent before the compact starts goes through.
- **Agent-aware.** claude and opencode get a typed `/compact`. codex crews render an app-server thread (typed text becomes a turn, not a slash command) and gemini is refused too (it has no crew launcher), so both get a message pointing at a fresh crew.
- **Refusals at request time.** Unknown crew, ended crew (session gone), no live pane, unsupported agent, and a crew under operator takeover. A queued compact is dropped if the operator takes the crew over before it runs.
- **Send ordering.** From the moment a compact is queued, `squadrant crew send` (and `crew answer`, which sends through it) asks the daemon `crew-compact-state` and waits (up to 14 min, then errors without sending) so the message arrives after the compact, never inside its summary. The hold ends on the crew's `SessionStart(source=compact)` hook (`crew-compact-done`) or lapses after 3 min; opencode has no such hook, so its hold always lapses.
- **Prompt suggestion vs draft.** On cmux >= 0.65 the pane's native `input_state` tells a Claude Code prompt suggestion (dim ghost text) from a typed draft. When it is unavailable (`unknown`/older cmux), the screen parser reads a suggestion as a draft, and no compact path (crew or captain) ever probed, so such a draft deferred it until the queue deadline. Both now follow the mailbox rule (#302): once the same screen-parsed draft has stood for 3 polls the next attempt sends with `probe: true` (the backspace liveness test), which types over a suggestion but still defers on a real draft. A draft that keeps changing, or a native `draft` verdict, is never probed. The "still waiting" log line says which verdict deferred it: `draft (native)` or `draft (screen)`; if a suggestion still blocks a compact and it says native, cmux's verdict is the suspect.
- **Task state after a compact (#1089).** A compact fires no `Stop`, and the other lifecycle sources leave the crew reading `working` (the compact's own `SessionStart` used to resume it via `task.progress`; that ping is now dropped for `source: "compact"`). The managed `PreCompact` hook (`squadrant hooks claude pre-compact`) tells the daemon (`crew-compact-begin`) when `trigger` is `manual` — daemon-typed or typed by hand — and on `SessionStart(source=compact)` the daemon closes the turn with a `task.turn.completed` (liveness, never terminal; a `blocked`/`review` crew stays as is). The marker expires after 3 min (a compact that errors sends no `SessionStart`). An auto-compact inside a live turn has no manual `PreCompact`, so the task stays `working`. A second `crew compact` therefore finds the crew idle and types.
- **No resume message.** Unlike the captain, a compacted crew is idle by design; the next `crew send` starts its turn.
- **Cancel.** `squadrant crew compact <project> <crew> --cancel` drops a queued compact and releases the `crew send` hold (daemon `crew-compact-cancel`); it does nothing if none is queued.
- **Plugin path (#1245).** When the session's in-session module answers, the daemon hands it the compact instead of typing it; see [Claude plugin control](#claude-plugin-control-1243).
- **Code:** `packages/core/src/daemon/crew-compact.ts` (daemon), `packages/cli/src/lib/crew-compact.ts` (CLI request + wait).

### Tool signals

A hook that runs on every tool call costs a process each time. Most of them refuse nothing: they say that a crew is alive, keep the captain's busy mark fresh, or look up the project rules for a file that was read. The [module in the session](#claude-plugin-control-1243) does that without a process (`plugin/hooks/register.ts`, `tool-signals.ts`): it posts the start and the end of a tool call to `POST /v1/tool` on the control socket, and the daemon runs the same functions as the hooks (`packages/core/src/plugin-control/tools.ts`). The answer to the end of a Read carries the rules for its file; the module adds them to the result and waits for them one second at most.

**Safety stays in a hook process.** Claude goes on without a module that does not load, so nothing that may refuse a call depends on it. `pre-tool-use` always runs for `Bash`, `Write`, `Edit`, `MultiEdit`, `NotebookEdit`, `mcp__squadrant__crew_signal_*`, `CronCreate`, `ScheduleWakeup` (a prompt the session schedules) and `AskUserQuestion` (the captain's open question).

| Hook | For | Leaves at once when the module reports |
|---|---|---|
| `PreToolUse` `pre-tool-use` | the tools above | never |
| `PreToolUse` `tool-start` | every other tool, crews and captains only | yes |
| `PostToolUse` `post-tool-use` | `Read` | yes |
| `PostToolUse` `crew _hook` (a crew's own) | `Grep`, `Glob`, `Bash`, `Edit`, `Write`, `NotebookEdit` | yes |
| `PostToolUse` `crew _hook` (a crew's own) | what the module does not hear | never |
| `PostToolUseFailure` `tool-failed` / `post-tool-failure` | the module's tools / every other one | yes / never |

The module hears the end of those named built-in tools only. A `tool.call` hook that may match a web fetch, a web search or an MCP tool turns off its running in the background and its live output.

**The mark.** The daemon keeps an empty file for each session whose module reports its tools, `<stateRoot>/plugin-control/tools/<task id or pane key>`. The hooks above look for it in the shell (`moduleGuard`, `packages/shared/src/lib/tool-signals.ts`) and leave before node starts. Without the file they work as they always did, so there is nothing to decide at launch:

- It is written once the daemon heard the start **and** the end of a tool call, not at the hello: a module whose hooks Claude skips never gets one.
- It is removed when a tool hook of the module fails (until the next hello of a session of that name), within 5 s when `pluginControl` is switched off, at a new hello, and at the start and the stop of the daemon. A module that stopped answering loses it after 30 to 60 s: the daemon first waits for the poll that is open. Until then its signals and rules are missing; the stall limit of a tool is 10 minutes.
- A swap back to an older build removes the marks too, because that build does not know them.

A Claude session of squadrant that starts and whose module says no hello within 30 s is a fault in Patrol, area `plugin-control`. Not when no session has said one since the daemon started (a Claude from before modules), and not for a `claude` that a session runs itself while its own module answers.

Two rules for a hook in the module that only looks: it has **no `.catch`**, and it is registered after the hooks of the pane threads. When a hook beneath fails, the engine also asks the `.catch` of the hook around it, and a `next(e)` there would drop the other one's refusal. `plugin/tests/tool-signals.test.ts` holds this in Claude's own test host (`claude plugin test plugin`).

A background session has the environment of another one and no module (#1266): its hooks never look for the mark. Rules that arrive after the second a Read waits go with the next Read.

Limits: a `claude` that a crew starts itself has the crew's environment, so its hooks see the crew's mark and stay silent. While the daemon is down, a session with a mark gets no rules after a Read. A session that is no crew, captain or task has no module and no mark, and keeps the rules hook.

### Claude plugin control (#1243)

The squadrant plugin (`plugin/`, loaded by every Claude session squadrant launches) carries a small in-session module. For a session it can reach, the daemon hands the compact to the module instead of typing `/compact` into the pane, so a half-typed draft in the input box is never touched. Design: [`specs/2026-12-08-claude-plugin-control-design.md`](specs/2026-12-08-claude-plugin-control-design.md); stage 1 (#1245) moves `compact`, for crews and captains; stage 2 (#1246) moves the other typed actions (below). It runs when a captain or the operator asks, and at one other moment: a task's captain whose [plan is accepted](#the-captain-rolls-over-when-its-plan-is-accepted-1320) (side sessions declare `compact` for it). The module acts only on requests it pulled from the control socket, never on a received message.

- **Switch.** `defaults.pluginControl: "off" | "on"` in `~/.config/squadrant/config.json`; unset or invalid means `on`. Read on every request, so a change applies without a daemon bounce. `off` makes the daemon offer nothing (every compact and send is typed) and ignore the input and session state the module reports; the module still loads and stays idle. It is not in `getDefaultConfig()`, so it never raises a config-drift banner.
- **Socket.** `<stateRoot>/plugin-control/control.sock` (dir `0700`, socket `0600`, a stale socket is removed at boot), served by the daemon next to `squadrant.sock` when the cmux runtime is present. A dev daemon has its own state root, so its own socket. The boot line is `plugin-control: listening on <path>`; if the listen fails the daemon logs `plugin-control: cannot listen on <path> … compacts run typed only` and carries on. Wire: HTTP/JSON under `/v1` (`hello`, `next` long poll held up to 25 s, `ack`, `result`), protocol number 1.
- **Fallback rule (v1).** The module counts as *answering* when its hello declared `compact` under protocol 1 and it has a poll in flight or ended within the last 30 s. If it is answering, the daemon offers the compact and waits 5 s for the module to pick it up; no pickup within 5 s withdraws the offer and the compact takes the typed path in the same tick. **After pickup it is never typed**: a failed or silent module run is reported, not retried through the pane. `--keep` / `--focus` text over 20 000 chars is refused outright (the typed path is not used either).
- **Daemon log lines.** `crew-compact <project>:<crew>: sent via plugin` / `captain-compact <project>: sent via plugin` when the module took it; `… plugin <why> — typed path` when an offer was not taken (no module, not answering, not picked up in 5 s, mode off); `… plugin offer failed (<error>) — typed path`. The daemon also logs `plugin-control: hello <role> <taskId|project|-> claude <version|?> session <8 chars|?> protocol <n>` for every hello, and `plugin-control: <role> <target> hello replaced an older session` when a newer hello takes over the same target.
- **Timing.** The module waits at most 2 min for the session to go idle (`COMPACT_WAIT_MS`), under the 3 min compact hold, under the 10 min result timeout (counted from the ack). A result that arrives after the hold lapsed or was released sends one correction notice: `CREW COMPACT DONE (late) [project:crew] — the module finished after the hold lapsed.` / `CAPTAIN COMPACT DONE (late) — …` for a `done`, the `NOT RUN` text for a `rejected` / `failed`. A `done` after `SessionStart(compact)` already released the hold with DONE sends nothing; a daemon stop (registry closed) sends no notice. For a crew the idle polls before the offer (state only) are counted apart from the typed path's two idle screen reads, so the typed fallback still needs two consecutive no-spinner reads; `crew compact --cancel` does not stop a compact the module already picked up (it logs `already running in the session — cannot be cancelled`).
- **Captain notices (mailbox).** A module-run compact that fails reports `CREW COMPACT NOT RUN [project:crew] — <why>` (the crew was not compacted; re-run when wanted) or `CAPTAIN COMPACT NOT RUN — <why>`. `CAPTAIN COMPACT UNCONFIRMED` is sent when no finish signal arrives within the hold (same as the typed path). A crew's `CREW COMPACT DONE` / `UNCONFIRMED` / `DROPPED` notices are unchanged. See [Crew compact](#crew-compact-1051) and [Captain rollover](#captain-rollover-1010).
- **Dev daemon.** Sessions of an isolated dev daemon now load the dev build's plugin and templates: the launch paths use `runtimeDir()` (`<isolated dir>/plugin*`) instead of the production `~/.config/squadrant` (#1245), so a branch build's module is tested without touching production.
- **Stage 2 (#1246): typed actions.** A new `submit` verb carries a message into the session through the module (framed, never `asUser`); crew, captain, side and thread modules declare it. Moved to the module: captain mailbox delivery (acked on pickup), the `crew send` pane fallback, side and thread sends to unpinned sessions, the crew first-turn fallback and the daemon's first-turn resend. The module also reports the input box (`empty` / `draft` / `dialog`) and session state (`busy` / `waiting` / `idle`) to `POST /v1/event`; a `draft` or `dialog` defers the daemon's own typing (mailbox delivery, restart `/exit` and typed `/compact`; the CLI's pane fallbacks and the daemon's typed first-turn resend do not read it), `empty` never authorises typing, and captain compact/restart read idle from the module's session state when it is live. Event bodies: `{kind:"input"}`, `{kind:"session"}`, `{kind:"submit.dropped"}`. A submit the module has not entered within 30 s is reported done and queued; if it is later dropped the captain is told.
- **Not-delivered notice.** `MESSAGE NOT DELIVERED [<label>] — <reason>. Nothing was typed into the session; send it again if it is still needed.` goes to the project captain when a picked-up submit is refused, fails or is dropped; nothing is retyped.
- **New env.** Side sessions set `SQUADRANT_SIDE_PROJECT` and `SQUADRANT_SIDE_NAME`; threads set `SQUADRANT_THREAD_PROJECT` (with `SQUADRANT_THREAD_ID`), so the hello can name them.
- **Waits.** The `plugin-submit` daemon RPC can wait up to 120 s for a module to answer; the CLI waits for the reply for that long plus the 5 s pickup window plus 10 s. The crew first-turn fallback waits up to 60 s (`FIRST_TURN_PLUGIN_WAIT_MS`), only when the init prompt was not written and the peer path fell back; a module that never says hello costs up to 60 s before the pane send.
- **Unconfirmed is never typed.** The CLI types only when it knows the module did not take the message: the daemon replied `sent: false`, the daemon was unreachable, or it replied an error (an older daemon without `plugin-submit` included). A call that times out or loses its connection after the request was sent is unconfirmed: `crew send`, `side send` and `thread park` fail with `<label>: delivery unconfirmed — the message may have reached the session; check it before re-sending`, and the crew first turn is not pasted (the daemon's #466 first-turn resend covers a real miss).
- **`crew compact --cancel`** on a compact the module already picked up prints `Compact for <project>:<crew> is already running in the session — it cannot be cancelled.`
- **Still typed.** `/exit`, the folder-trust key, and `crew answer` / AskUserQuestion answers.
- **Stage 3 (#1196): thread pane.** `squadrant thread open` opens the thread as a fork of the captain session shown in a Claude Code pane (not a tab) when the captain is Claude, `pluginControl` is `on` and the captain's module is answering and declared `thread.open`; otherwise a tab, as before. Verbs (captain module only): `thread.open { threadId, topic, prompt }`, `thread.park { threadId }`, `thread.close { threadId }`. Events: `{kind:"thread.park", threadId, agentId, decision}`, `{kind:"thread.lost", threadId, agentId, reason}`; `/v1/event` answers `{ ok, reason? }`. The captain's hello reply carries `threads` (every open pane record of the project that has an agent id; not filtered by captain session) so the module re-attaches after a restart; a fork that is gone posts `thread.lost`, which marks the record parked and sends the captain one message. The ThreadRecord gains `surface: "pane"`, `agentId` and the captain session id.
- **Pane permission asks.** A call by the fork that Claude Code would ask about is drawn in the pane (tool, the whole command or file up to 4000 characters, reason; [Allow once] [Allow … for the rest of this thread] [Deny] [Deny with a note]) instead of the main chat. Past 4000 characters the card says `truncated, N more chars` and offers no thread grant. Claude Code's allow/deny and managed denies stand; in auto mode the classifier runs first. The hooks are matched on `agentId`, so the main conversation is untouched. The asking hook waits on a pane of its own (`ask-<n>`, opened with `wait: true`), which the engine counts as the person's time: the card has no timeout while the thread is open (the hook's 10 s own-time budget does not run). A press in the thread's pane or the ask pane closes the ask pane with the answer; closing the ask pane by hand denies; no surface to place it denies. Park, close, lost and an aborted call withdraw the card. A broken hook denies.
- **Thread grants.** A grant lives for that thread only (never saved to settings), and its button names its scope. Bash gets a prefix grant ("any `git status` command") only for these subcommands: `git status|diff|log|show|add|commit|branch|fetch`, `npm|pnpm|yarn test|ls`, `cargo build|test|check`, `go build|test|vet`, `gh pr view|list|status`, `squadrant thread|crew list|read|status`. The grant then covers that subcommand with any plain arguments and, for `git` only, the flags `--oneline`, `-s`, `--stat`, `--name-only` and `-n`. Any other flag (anything starting with `-`: `--force`, `-m`, `-exec`, `-toolexec`, `--upload-pack`, `--output`, `-c`, `--`), any argument with `=`, and any shell operator make the grant the exact command only. Every other command (`git push`, `npm|pnpm|yarn install`, `gh api`, `docker`, `kubectl`, `make`, `npx`, `run`) is granted only as the exact command. `WebFetch` per host, `WebSearch` never, file tools per path, other tools per exact call.
- **Fork lifetime.** Park, close and lost stop the fork (`TaskStop` on its agent id, waited on for at most 5 s; then the pane closes anyway); the module still consumes its last report and denies any later call. The fork's prompt tells it to ask the operator to park and never run `thread park` / `thread close` itself.
- **Open placeholder.** `thread open` writes the record (open, pane, no agent id) before offering `thread.open`, under a per-project lock: it reserves the id and counts toward `defaults.maxThreads`. `thread list` shows it as `[pane, opening]`. Only the module's `rejected` (no fork started) removes it and opens a tab; a `failed`, a daemon bounce after pickup (`registry closed`) or the 120 s wait running out is unconfirmed and keeps it (park or close it if no fork turns up); a late `done` fills in the agent id. The pane's park of such a placeholder is refused (`pane thread has no agent recorded`): the pane stays open and shows the decision with `squadrant thread park <project> <id> --decision-file -`, which parks it and stops the fork. The unconfirmed text for an open adds `If it lists the thread as [pane, opening] and no pane shows up, end it with 'squadrant thread close <project> <id>'.` If the pane opened undrawn, `thread open` prints `note: opened, but not drawn: press its button in the band above the prompt, or widen the terminal`.
- **`pluginControl: off` with open pane threads.** The daemon then refuses the module's park and lost events, so `/park` in the pane answers "Park not recorded: off". Use `squadrant thread park <project> <id> --decision-file …` or `squadrant thread close`, or turn the switch back on.
- **Park.** The pane's `/park` (or `squadrant thread park <project> <id>` with no decision file) asks the fork for the decision record, merges the actions the module saw it take, and posts `thread.park`; the daemon runs `parkThread` under a per-thread lock (exactly once), and the module stops the fork and closes the pane. `thread park --decision-file <file>` parks directly and offers `thread.close` (the module stops the fork). The pane's **Hide pane** button only hides it (the band reopens it); `thread close` or `/park` ends the thread. `thread resume` of a pane record opens a fresh tab thread from its decisions. `/discuss` is not built (follow-up).
- **RPC kinds (CLI → daemon).** `plugin-thread-open`, `plugin-thread-park`, `plugin-thread-close`, `plugin-thread-park-request`. `plugin-thread-open` waits up to 120 s for the module's result (a later `done` still writes the record). CLI rule: only a known not-sent (daemon unreachable, older daemon, `opened: false`) falls back to a tab or a direct park/close; a timeout or lost reply fails as unconfirmed (`Thread open unconfirmed — check 'squadrant thread list <project>'; nothing was opened as a tab.`). The squadrantd client re-sends only while the socket is unreachable, never after the daemon answered. The fork's own hook events (`agent_id`) are ignored by the captain receipts, except `pre-tool-use` for busy and `permission-request` (a subagent's dialog shows on the captain's screen, so it opens the prompt mark). While a fork runs tools, its `pre-tool-use` keeps refreshing the captain's busy mark even if the main session is idle, which holds mailbox re-offers until it stops.
- **Daemon log lines.** `plugin-control: thread <id> opened` / `parked` / `park refused (<reason>)` / `closed` / `lost`; `thread <id>: opened late, in the captain's pane …`, `thread <id>: not opened (<reason>)` (late rejection), `thread <id>: open outcome unknown (<why>) …`, `thread <id>: could not record the module's result (<error>)`, and `plugin-control: could not list open pane threads for <project> (<error>); hello goes on without them`.
- **Code:** `packages/core/src/plugin-control/` (registry, HTTP server, `submit.ts`, `createPluginControl`, `pane-threads.ts`, `thread-rpc.ts`), module `plugin/hooks/thread-controller.ts` + `thread-pane.tsx`, wired in `packages/core/src/daemon/start.ts`; `resolvePluginControlMode` and `pluginControlSocketPath` in `@squadrant/shared`.

## MCP server (`squadrant mcp`, #1029)

`squadrant mcp` is a stdio [MCP](https://modelcontextprotocol.io) server (agent → squadrant only). Slice A: the crew signal tools, so a crew signals through a typed tool call instead of a Bash command (no Bash approval, no shell quoting, a structured result). Slice B: the captain-side tools (below), so a captain drives squadrant without shelling out. Which tools a session sees depends on its role: a crew (`SQUADRANT_CREW_TASK_ID`) sees only `crew_signal_*`, a captain (`SQUADRANT_ROLE=captain`) only the captain tools, and a thread, side or plain session sees no tools; a call to a tool that is not in the session's list is refused with `isError` (#1103).

| Tool | Same as | Args (all optional strings) |
|---|---|---|
| `crew_signal_done` | `squadrant crew signal done` | `message` |
| `crew_signal_blocked` | `squadrant crew signal blocked` | `question` |
| `crew_signal_failed` | `squadrant crew signal failed` | `error` |
| `crew_signal_review` | `squadrant crew signal review` | `message` |

Every tool also takes `task_id` / `project`, which default to `SQUADRANT_CREW_TASK_ID` / `SQUADRANT_CREW_PROJECT` from the environment. The MCP child inherits those from the agent session that spawned it, so the model passes neither.

- **One implementation.** The CLI verb and the tools both call `performCrewSignal` (`packages/core/src/crew-signal.ts`): the already-terminal check (#557), the `_results/<id>.txt` write, the #901 citation scan and the #1039 confirmation line. The tool schemas and handler live in `packages/core/src/crew-signal-tools.ts`; `packages/cli/src/commands/mcp.ts` only wires them to the SDK.
- **Errors are tool errors** (`isError: true`) with a clear message: no crew env, task already terminal, daemon unreachable.
- **A signal the daemon would ignore is never a success (#1069).** `done` while the task is in `review` is liveness-only by design (#605; only `crew approve` leaves review), so `runCrewSignal` reads the record first and refuses: the CLI exits 1 and the tool returns `isError: true` with `task is in review (held for captain approval) — done not applied`. The crew's message is never lost: every refused signal (this pre-check and the post-reduce mismatch below) is forwarded to the captain as a `captain.message` from `crew:<name>` (`crew <name> → done (not applied: task is in review …): <message>`, notice-only when there is no message), and the error tells the crew so. Only an exact repeat (same signal, same text) is deduped, via a hash in the marker file `_review-done-notified/<taskId>`; a different message always goes through, and a new `signal review` clears the marker. The same holds for every other refusal: the terminal pre-check (`task is already <state>` — the error says the captain can reopen it with `crew send`), a missing/pruned record or a daemon error on the emit (`task record not found` / the daemon error), and a request that timed out or lost its connection (the mailbox is a file write, so the message is queued; the error says so). A daemon whose socket cannot be reached is not a refusal: the signal is kept and applied later (see "A crew's signal is not lost either"). State handling never blocks a message. A repeat `blocked` stays an intentional no-op (#174). The daemon's reply to an `event` is the post-reduce record; if a `done`/`failed`/`review` signal comes back in a different state (a race past the pre-check) it is an error too. Same rule elsewhere: `crew send` still delivers when the daemon can't record the reopen/started event, but exits non-zero / `isError` with `task state not updated`; the same when the task lookup itself fails (`task lookup failed (…)`, #1124): with no task record there is no control channel to try, so the message goes by pane, and `crew send <name>: no task record (…) — control channel skipped, delivering by pane` is logged to stderr; `crew answer` exits 1 when the prompt still looks open; `ping` to a captain with no receipt says `Queued … (mailbox — not yet delivered)`, and `ping` / `runtime send` queue to the mailbox (printing `Queued`) when the daemon is down or the captain workspace is not running (#1098; an unknown project is still an error); `side send` and `thread park` deliver over the peer channel and name the path used (see below). Only `runtime send` waits for a delivery receipt (when it could not reach the captain it queues instead).
- **Completion protocol prefers the tool.** The `COMPLETION PROTOCOL` appended to a claude/opencode crew's first turn (`buildCompletionProtocol`) and the codex developer instructions say: call `crew_signal_done` (or `_blocked` / `_failed` / `_review`) from the `squadrant` server if available, passing the explicit `task_id` / `project` (codex needs them — one app-server serves many tasks), otherwise run the `squadrant crew signal …` CLI.
- **Skipping the ToolSearch step.** Under a crew (`SQUADRANT_CREW_TASK_ID` set) `tools/list` marks every `crew_signal_*` tool with `_meta: { "anthropic/alwaysLoad": true }` (`crewSignalToolList`, tested); a non-crew, non-captain session keeps them deferred (a captain session lists the captain tools instead, see below), though a server-level `alwaysLoad` in the registration overrides that either way; Claude Code >= 2.1.285 then loads the tools upfront instead of deferring them, other MCP clients ignore `_meta` ([Claude Code MCP docs](https://code.claude.com/docs/en/mcp), "Mark a tool to load upfront or stay deferred"). That per-tool flag does **not** make session startup wait for the server, so the very first turn of a freshly spawned crew can still race the MCP connect (the protocol's "No such tool → ToolSearch once → CLI" fallback covers it). **Recommended registration:** also set the server-level `alwaysLoad` on the `squadrant` server entry — startup then waits (up to ~5 s) for the server to connect. squadrant documents this but does not write it for you (nothing edits your agent config); set it in the entry `claude mcp add` created in `~/.claude.json` (`"alwaysLoad": true`), and check the exact key against the docs page for your Claude Code version.
- **Lazy SDK.** `@modelcontextprotocol/sdk` is imported inside `runMcpServer`, so no other command pays for it (tested).
- **Claude Code defers MCP tools and prefixes them:** the tool is `mcp__squadrant__crew_signal_done` (a bare `crew_signal_done` is "No such tool"), but they load upfront (per-tool `alwaysLoad`, below). The claude completion protocol (`buildCompletionProtocol(…, "claude")`), `templates/crew.claude.md` and `captain-ops` name the exact tools and give one fallback order: call the tool directly; only on "No such tool" load it once with ToolSearch `select:mcp__squadrant__crew_signal_done` and retry; if it still does not exist, use the CLI; opencode, codex and generic text use the plain tool name "from the `squadrant` MCP server" (no `mcp__` prefix).
- **Install is manual in this slice** (config projection, #34, is a later slice; nothing writes to your agent config):

  ```
  claude mcp add --scope user squadrant -- squadrant mcp
  ```

  Sessions opened before the install need a restart to see the tools. The CLI `squadrant crew signal` stays as the fallback and is not removed.
- Not in this slice: daemon → agent delivery over MCP. The spike ([report](specs/2026-10-26-mcp-spike-report.md)) found that a self-post from the session's own MCP child keeps Claude's "Another Claude session" framing on 2.1.310.

### Role scoping and captain tools

The server is registered once at user scope, so every Claude session on the machine starts it; `tools/list` is therefore scoped by the session's env (`mcpRole`, `packages/cli/src/lib/captain-mcp-tools.ts`):

| Session | Env | Tools listed |
|---|---|---|
| Crew | `SQUADRANT_CREW_TASK_ID` set (wins over the role) | `crew_signal_*` only, each `alwaysLoad` |
| Captain | `SQUADRANT_ROLE=captain`, no crew id | the captain batch below only, each `alwaysLoad`; no `crew_signal_*` |
| Commander ([#1298](#commander-task-records-and-goals-1298)) | also `SQUADRANT_COMMANDER=1` | `planner_status`, `planner_task`, `planner_find`, `planner_events`, `planner_do`, `captain_compact`, `status`, `rules_search`, `check_inbox`. It starts sessions only through task records |
| Captain of a task | `SQUADRANT_PLANNER_TASK`, `SQUADRANT_PLANNER_ROLE=captain` | the five `planner_*` tools, the crew tools (`crew_spawn` also takes `title`, `step`, `task_id`), `rules_search` |
| Anything else (thread, side, operator shell, unknown role) | neither | `crew_signal_*` deferred, as before; **no captain tools** |

`tools/call` enforces the same scope, so a hidden tool cannot be called by guessing its name.

| Group | Tools | Same as |
|---|---|---|
| Crew | `crew_spawn` (`task`, `name`, `agent`, `model`, `thinking`, `backend`, `shared`, `approval`) · `crew_send` · `crew_list` · `crew_tasks` (`id`, `state`, `json`) · `crew_read` (`lines`, `full`) · `crew_msg` (`seq`) · `crew_compact` (`name`, `keep`) · `crew_close` · `crew_resume` (`target`, `message`) | `crew spawn/send/list/tasks/read/msg/compact/close/resume` |
| Thread / side | `thread_open` (`topic`, `crews`) · `thread_park` (`id`, optional `decision` JSON) · `thread_resume` · `thread_list` (`all`) · `side_spawn` (`topic`, `role`, `name`, `agent`) · `side_resume` (`name`) · `side_send` | `thread open/park/resume/list`, `side spawn/resume/send` |
| Cross-project | `ping` (`project`, `message`) · `dispatch` (`project`, `task`, `provider`, `mode`) | `ping`, `dispatch` |
| Captain | `captain_compact` (`focus`) · `status` | `captain compact`, `status` |
| Knowledge | `rules_search` (`query`, `limit`; brief, read-only) | `rules search --brief` |
| Inbox | `check_inbox`: the captain's undelivered mailbox entries, a pull for agents without push (read one in full with `crew_msg`) | none (reads `readUndelivered`) |

- `project` is optional everywhere except `ping` / `dispatch`, where it is the target: it defaults to the session's own project (`resolveCurrentProject`, from the cwd); if that fails the tool errors and asks for it.
- **Never exposed over MCP** (operator in the loop, CLI only): `crew approve` / merge, `crew answer`, `crew close --force`, `crew takeover/handback`, task purge, config and profile edits. A test pins the absence.
- **One implementation.** Each tool calls the function its CLI command already runs (`runCrewSpawn`, `runCrewSend`, `crewListLines`, `renderCrewTasks`, `runThreadOpen`, `runPing`, `runDispatch`, …); where that logic sat inside a commander `.action` it was extracted so the CLI and the tool share it, with no CLI behaviour change. Results are the CLI's own short text with ANSI stripped; failures are `isError: true`. While the server runs, `console.log` is routed to stderr so shared code can't corrupt the stdio protocol.
- **No daemon reconcile at startup.** `mcp` is in `READ_ONLY_TOP_LEVEL_COMMANDS`, so the CLI's startup `ensureDaemon` is skipped for it: every session start would otherwise run it, and under `SQUADRANT_ROLE=captain` it may re-register and restart the launchd daemon beneath live crews. Tools reach the daemon on demand and report when it is down.
- Claude captains call them as `mcp__squadrant__<tool>` directly (ToolSearch only on "No such tool", then the CLI); the captain template and `captain-ops` say so. Other agents' text never uses `mcp__` names.

### Crew resume (#1064)

`squadrant crew resume <project> <name|taskId> [--message "<next turn>"]` (MCP `crew_resume`) brings back a crew whose tab was closed (`crew close`, a closed workspace, a dead tab), with the context it built, e.g. to apply review fixes after its PR is open.

- **Which task:** a task id (full, or an 8+ char prefix), else the most recent task with that name. The SAME TaskRecord is reopened (same taskId, briefSeq, sessionId, history): `crew tasks` / `crew list` show the same task.
- **Same launch as spawn.** Spawn and resume share one function (`launchClaudeCrewPane`): same env (`SQUADRANT_CREW_TASK_ID`, project, role env, isolated config), flags, `-n` name, permission mode, `--add-dir` brief folder, per-crew hooks, router `--settings`, model/effort/backend (recorded at spawn in `<stateRoot>/<project>/<taskId>/resume.json`), and the task's own `--messaging-socket-path`. The only differences: `--resume <sessionId>` instead of `--session-id <sessionId>`, and no init prompt unless `--message` is given (then the framed message is the launch-time prompt, `resume.md`). A test pins the argv/env equality.
- **State:** without `--message` the task reopens to `awaiting-input` (`task.reopened` with `awaitingInput`; no CREW IDLE push, the captain asked for it); with `--message` it reopens to `working`. The resumed session's `SessionStart(source=resume)` is not activity. From there `crew send`, receipts, `crew_signal_done` (terminalizes the same task), compact and close work as for any crew: the socket path and task id did not change.
- **Worktree:** `crew close` records the branch the crew had checked out (crews often leave `crew/<name>`); resume recreates a pruned worktree on it (fallback `crew/<name>`) and refuses when the branch is gone.
- **Is it open?** Only a running agent counts, not the tab title ([#1306](https://github.com/tu11aa/squadrant/issues/1306)): the recorded session id against claude's own status file, then what runs in the tab's terminal. A tab with only a shell is closed and the crew resumed; a tab running another program is left alone and the resume refuses; if squadrant cannot tell, it refuses. One start or resume of a conversation runs at a time: a resume right after a spawn is refused with "is being started". A launch that fails is an error and fails the task. A claude that does not come up (not registered after the boot watch, and no agent process runs the session) is an error too, as for a side session, but the task stays reopened: a claude that comes up late goes on in it, and a card that showed "Resuming failed" reads "Reopened" at its first sign of life.
- **Refuses:** a crew that is open (use `crew send`), a non-claude crew (no recorded session to reopen; spawn a new crew), a crew without a recorded session id or socket (spawned before v0.32), and a resume past `defaults.maxCrew` live crew tabs (operator-held crews not counted).
- `crew close` now prints `resume: squadrant crew resume <project> <name>` next to the transcript path.

### Side send and thread park request: delivery path (#1096)

`side send` (and the MCP `side_send`) and the `thread park <project> <id>` request are captain → session messages. They used to be a raw paste + Enter, which the session saw as the operator typing. Now (`deliverToSession`, `packages/core/src/session-delivery.ts`):

1. **Peer channel first.** A claude side session or thread is launched with a socket path squadrant pins at spawn (`--messaging-socket-path /tmp/cc-socks/squadrant-<side|thread>-<hash of project + name|id>.sock`, under an isolated config with the root's tag in the hash too; the same trick as the captain's and crews'; a hash because a unix socket path is capped near 104 bytes). The message goes through the same `ClaudePeerChannel` as `crew send` (same `@captain-<project>` envelope and receipt), so the session sees `› Message from @captain-<project>: …`, a `<cross-session-message>`, not a user turn. Pinning was chosen over a registry lookup by launch name: the path is derivable from the project and name alone, needs no registry read, and cannot match another session.
2. **Pinned means peer only.** The pin is recorded at spawn (side: a `socket` file next to `init.md`; thread: `socketPinned` on the thread record). A pinned session whose socket does not accept the message (claude exited and removed its socket, or the operator denied it / it expired) **fails**: `not delivered: the session is no longer running … Relaunch it (thread resume / side spawn)`. The pane is never touched: after a clean `/exit` the tab is a bare shell and a paste would execute the message as shell commands.
3. **Pane fallback only for unpinned sessions** (non-claude, or launched before #1096): the message goes through the #1087 confirmed-submit chokepoint (`confirmedSendToPane`: draft guard, paste → settle → Enter → confirm). If that does not confirm (draft in the box, open dialog, submit stranded) the command fails (`not delivered: …`, exit 1; `isError` over MCP). It never reports a paste it could not confirm.
4. The success line names the path: `✔ Sent to <project>:<name> (peer channel, accepted)` / `(pane, submit confirmed)`. `accepted` (the line says `no turn observed yet` when claude's silent accept was not confirmed), `queued` (session mid-turn) both mean the message reached the session; neither is retried and neither touches the pane. A message that is `held` (waiting for approval in that session) is an error: not delivered (#1266).

A side/thread launched before #1096 has no pin record, so it takes the pane fallback until relaunched (a resumed thread is pinned again).

## Side sessions: record and resume (#1065)

A side session (`squadrant side spawn`, research or debug) often runs for more than a day. Closing its tab, closing the workspace or a cmux restart used to lose it with no trace. Now each side session has a record, and an unfinished one comes back with its context. Spec: [`docs/specs/2026-12-07-session-resume.md`](specs/2026-12-07-session-resume.md). Diagram: [`docs/diagrams/2026-12-07-session-resume.html`](diagrams/2026-12-07-session-resume.html).

| Command | Does |
|---|---|
| `squadrant side list <project> [--all]` | Live side tabs plus unfinished sessions that have no tab (`open … no tab`); `--all` adds finished ones with the reason. Works with the captain workspace down (records only). |
| `squadrant side resume <project> <name>` | Reopens an unfinished session in a new tab: claude `--resume <recorded session id>` in its original cwd, through the same launch path as `side spawn` (fresh pinned messaging socket, `SQUADRANT_SIDE_SESSION=1`, role env, side model/effort, template). No new first turn. MCP: `side_resume`. |
| `squadrant side done <project> <name>` | Marks it finished without a handoff, so it is never auto-resumed. A live tab stays open. |
| `squadrant side close <project> <name>` | Closes the tab, prunes a debug worktree (branch kept) and marks the record finished. |

- **Record:** `<stateRoot>/<project>/side/<name>/record.json`, next to `init.md`: `{ name, project, role, topic, agent, cwd, branch?, sessionId?, state: open|finished, createdAt, lastActiveAt, autoResumedAt?, finishedAt?, finishedBy?: handoff|close|done|task }`. Claude sessions get their session id at spawn (`--session-id`), so a resume reopens exactly that session. Agent-neutral: other agents are recorded without a session id and `side resume` refuses them with a clear message (mark them done instead).
- **Closing report (#1292).** Before the short handoff message, the side session writes the whole result: `record-side-handoff.sh <workspace> <topic> <role> "<summary>" - <<'SIDE_REPORT'`. With `-`, stdin is written under the summary byte for byte; without it (or with empty stdin) the report ends at the summary. A second report with the same name gets a `-2`, `-3`, … suffix, never an overwrite. The message to the captain carries a `Report: <path>` line.
- **Finished = ended on purpose.** Sending the handoff (`runtime send --from side:<name> <project> "🗒 Side handoff …"`, as the side templates do; a queued handoff counts too), `side close`, or `side done`. A tab closed by hand, a closed workspace or a reboot leaves the session **open**.
- **Open means running.** The same rule as [crew resume](#crew-resume-1064): a dead tab with only a shell is closed and the session resumed. A resume whose claude draws no input box is an error. `side close` and `crew close` fail when the tab could not be closed.
- **Never resumed:** a finished session, a session whose agent runs (`side send` it instead), a session with no recorded session id. A debug session whose scratch worktree was pruned gets it recreated on its recorded branch (`git worktree add <path> <branch>`, then the usual dependency install); if the branch is gone too, resume refuses.
- **Names:** `side spawn --name` refuses a name held by an unfinished session (resume it or mark it done); auto names skip them. A finished session's name can be reused; the new spawn starts from a clean dir.
- **Auto-resume on launch.** When `squadrant launch <project>` creates (or recreates) the captain workspace, every unfinished side session whose agent is not running is resumed, after the claude captain has registered its own session. **Only once:** a session squadrant resumed by itself is not resumed again at a later launch (`autoResumedAt` on its record). It stays unfinished in `side list`, and launch prints one line with its name and the two commands: `side resume` to reopen it, `side done` to finish it. A prompt you type in the session (its `UserPromptSubmit` hook; messages squadrant or Claude Code send do not count) gives it one more automatic resume. A resume that failed does not count, and `side resume` by hand always works. Switching to an already-running workspace resumes nothing. One failure is reported and never stops the others. Opt out with `defaults.sideAutoResume: false`.
- **The captain never resumes a side session (#867).** A non-fresh claude captain launch (also `captain restart`) resumes its own newest session from the captain session registry (`captain-sessions.jsonl`, written by its `SessionStart` hook) whose transcript exists, with `claude --resume <id>`, skipping any id a side record owns. `claude -c` (newest session in the cwd, which research side sessions share) is used only when nothing is recorded. Reproduced live before this guard: a relaunch with `-c` reopened a finished research side session as the captain.
- **Not crews.** A resumed side session is still outside the crew lifecycle: no task record, no CREW events.

## Captain discussion threads (#1016)

The captain coordinates crews; deep discussion with the operator happens in a **thread**, a fork of the captain session scoped to one topic. Crew lifecycle events never go to a thread (threads are not crews; the daemon delivers only to the captain). When the decision is settled, the thread **parks**: the captain receives ONE decision message, never the discussion, which keeps it small enough to roll over. Spec: [`docs/specs/2026-10-21-captain-threads.md`](specs/2026-10-21-captain-threads.md). Diagram: [`docs/diagrams/2026-10-21-captain-threads.html`](diagrams/2026-10-21-captain-threads.html).

| Command | Does |
|---|---|
| `squadrant thread open <project> "<topic>" [--crew <name>...]` | Forks the captain into a new tab `💬 <project>:<id>` (id = topic slug) and sends the thread prompt as the first turn. Claude: `claude --resume <captain> --fork-session --session-id <new>` plus the captain's own flags under its own name `-n squadrant-thread-<project>-<id>` (plugins, model, effort, and the captain prompt as a byte-identical copy `threads/thread.claude.md`, so cmux liveness never counts the thread as a second captain). |
| `squadrant thread park <project> <id>` | Asks the open thread to write its decision record, over the peer channel (`<cross-session-message>`) with a confirmed pane fallback; fails if neither delivers ([delivery path](#side-send-and-thread-park-request-delivery-path-1096)). The thread launches with its own pinned messaging socket. |
| `squadrant thread park <project> <id> --decision-file <path\|->` | Run by the thread itself: stores the record, appends ONE `captain.message` to the captain mailbox, appends one line `[thread <id>] <topic>: <decision>` to `handoff.json` `session.decisions`, saves the decision document, closes the tab. The session id is kept. |
| `squadrant thread resume <project> <id>` | Parked thread. Within 1h of its last activity: `claude --resume <thread session>` plus a delta (crew ledger now, decisions from other threads since it parked). Later: a fresh fork of the current captain plus this topic's earlier decision records. |
| `squadrant thread close <project> <id>` | Marks it closed (terminal) and closes a live tab. |
| `squadrant thread list <project> [--all]` / `show <project> <id> [--json]` | Read the registry. |

- **Registry:** `<stateRoot>/<project>/threads/<id>.json`, next to crew task records: `{ id, project, topic, crews, state: open|parked|closed, agent, mode: fork|seed, sessionId, forkedAt, lastActiveAt, parkedAt, surfaceId, decisions[] }`. States: `open → parked | closed`, `parked → open | closed`, `closed` is terminal.
- **Decision record** (JSON the thread writes): `{ "question", "decision", "reasons": [], "rejected": [], "actions": [{ "crew", "action" }] }`; `at` is stamped by the CLI. `question` and `decision` are required.
- **Decision document (#1292):** every park with a decision (tab or pane) also writes question, decision, reasons, rejected options, actions, thread id, date and related crews to the path `squadrant workspace new --kind decision --project <project> --title "<topic>"` would give (`workspace/<project>/artifacts/decisions/`). A later park of the same thread gets a new file, never overwriting one. A decision starting with "not decided" writes none. If writing fails, the park goes on and one line (CLI stderr, or the daemon log) says why. The catalog picks the file up on its next scan.
- **Captain message** (short form):

  ```text
  💬 Thread decision — Auth cache (thread auth-cache)
  Q: Cache auth tokens in app-core?
  Decision: Yes, 10 min TTL, invalidate on logout
  Why: cuts p95 login by 40%; logout path already emits an event
  Rejected: no cache — too slow; 1h TTL — stale roles
  Actions: crew-a → add TTL cache in app-core; crew-b → no change
  Full record: squadrant thread show app auth-cache
  ```
- **Handoff:** if no live `handoff.json` exists (startup archives it), the line is appended to a copy of the newest archived handoff, so a later compact still re-injects it. `write-handoff.sh` replaces the file; the captain carries over the `[thread …]` lines whose work is still open and moves the rest verbatim to the decision log (#1207).
- **Cap:** `defaults.maxThreads` (default 3) open threads; `open` and `resume` refuse past it. Parked threads run no process.
- **Prompt cache.** The thread instructions go in the first turn, never in the system prompt: a fork keeps the captain's cache prefix only while system prompt, tools and model match. Measured on a throwaway 188k-token session: the fork's first call read 171,960 tokens from cache and wrote 15,790 (a plain `--resume` read 171,960 and wrote 18,651); with `--session-id` 187,726 read / 7,355 written. Wall time was about 6 s per call, the same as a resume.
- **Environment:** the thread runs with `SQUADRANT_ROLE=thread SQUADRANT_THREAD_ID=<id>`, so it is not registered as the captain (`captain-sessions.jsonl`) and is gated like the captain by the U7 permission gate.
- **Agents without fork (codex, opencode, gemini):** `thread open` starts a fresh interactive session seeded with the thread prompt, the live crew ledger and the topic's decision records, and prints a note (not an error). Resume always re-seeds. opencode uses its interactive driver command. codex and gemini run their plain interactive CLI, because their drivers build only headless one-shots. A Claude captain with no registered session falls back the same way.
- **Triage:** the captain templates and `squadrant:captain-ops` carry the 3-level triage of crew questions (1 operator ↔ crew: a permission or approval for a step inside one crew's own task; 2 captain answers with a cited source; 3 thread: a choice of direction, develop/main/shared code or another crew, or a changed settled decision). Crews list what they settled directly with the operator in their done message (`Decided with operator: …`).
- **Second trigger (2026-10-27):** when the operator's design or decision discussion runs 3 or more turns on one topic, or an operator answer turns into a discussion, the captain offers "Move this to thread `<topic>`?" and opens it only after a yes.
- **Operator answers in the captain pane:** a clear answer is forwarded verbatim with `crew send` ("Operator answered (in captain pane): …"; `crew answer` for an open rendered prompt; a level-3 decision also gets a handoff `decisions` line) and covers that one prompt only. A discussion turn gets a thread offer. An ambiguous answer gets one short question before forwarding.

## Local verify and evidence (#1136)

`squadrant verify` is the local CI-equivalent (named `verify`, not `gate`, to avoid clashing with the permission gate `squadrant gate`): it runs the repo's declared steps and writes SHA-keyed evidence, so a push can be judged without hosted CI. Config is plain JSON; it works for any agent.

- **Config** `.squadrant/verify.json`: `{ "base": "develop", "steps": [{ "name", "command", "kind"?: "unit"|"db"|"integration", "required"?: true, "parse"?: "json" }] }`. With `parse: "json"` the command must write a vitest/jest JSON report to `$SQUADRANT_VERIFY_JSON` (e.g. `--reporter=json --outputFile.json="$SQUADRANT_VERIFY_JSON"`); ran/skipped/failed counts come from it. Unparsed steps record the exit code only (`counts: null`).
- **Run** `squadrant verify [--repo <path>] [--base <branch>] [--test-change <reason>]` writes `.squadrant/evidence/<HEAD-sha>.json` plus a `.md` summary and exits non-zero on a failed required step or meta-check. `.squadrant/evidence/` is added to `.gitignore`; evidence is never committed. `dirty: true` records an uncommitted tree.
- **Meta-checks** (fail verification even when exit codes are 0): (1) a `db`/`integration` step that ran 0 tests, or a spec file in one whose tests are all skipped; (2) an assertion line removed/modified in a **high-tier** spec (per the risk-map) with no `test-change:` line in a commit message in `base..HEAD`, no `--test-change`, and no `SQUADRANT_TEST_CHANGE` env; (3) touched high-tier files and their invariants are always listed in the evidence.
- **Hook** `squadrant verify install-hook --mode run|check` installs `pre-push`. `run` runs verify and blocks on failure; `check` (`squadrant verify --check`) only verifies green, clean-tree evidence exists for HEAD (fast). An existing foreign hook is chained (moved to `pre-push.pre-squadrant` and run after the gate); a second foreign hook is refused.
- **Risk-map** `.squadrant/risk-map.json`: `{ "entries": [{ "glob", "tier": "high"|"med"|"low", "invariants"?: [], "requiredSteps"?: [] }] }`. Globs support `**`, `*`, `?`. `squadrant verify risk [--base develop] [--repo <path>]` prints `{ label, files, invariants, requiredSteps }` as JSON (label = highest tier touched; low when nothing matches; `invariants` is always an array of `{ file, glob, invariant }`, one per invariant of each high entry matching a changed file, `[]` when none). Evidence records `riskLabel`, and every `requiredSteps` name of a touched high entry must exist in `verify.json` as a required step, else verify fails (meta-check `required-step`). This repo's map and gate config are the reference example.
- **Crew signal gate** `verifyGate: "off" | "warn" | "refuse"` (default `warn`). `squadrant crew signal done|review` (CLI and the `squadrant mcp` `crew_signal_*` tools, so every agent) looks up `.squadrant/evidence/<HEAD sha>.json` in the crew worktree and gets one of: **GREEN** (`green:true`, no `metaFailures`, clean tree), **RED**, **STALE** (evidence exists only for other commits), **MISSING**. Under `warn` a non-green verdict prints a warning with the `squadrant verify` command and the signal still goes through; under `refuse` the signal is rejected (nothing is emitted; commit, run `squadrant verify`, signal again); `off` skips the check. A repo with no `.squadrant/verify.json` or no declared steps is always skipped. `blocked` and `failed` are never gated. Layering: built-in `warn` → global `defaults.verifyGate` in `config.json` → per-project `~/.config/squadrant/projects/<name>.json` key `verifyGate`; an invalid value is ignored (never silently `off`). Crew templates tell crews to run `squadrant verify` at HEAD before signaling; the captain's review gate checks evidence SHA == branch head before any merge ask.

## Test slots

Several sessions that run tests or builds at the same time fill the CPU: each vitest alone starts up to one worker per core. So heavy commands of all sessions on the machine wait for one of a few **slots** (2). On by default, for every project, in squadrant's own Claude sessions.

**What is heavy:** the tools `vitest` and `tsc`, and every script called `test`, `build`, `typecheck` or `lint`, also with a suffix (`test:unit`), in a workspace run (`pnpm -r test`) or given to another tool (`playwright test`). It makes no difference who starts it: `make test` that calls `pnpm test` is caught too. **Not heavy:** installs and other work of the package manager itself, watch mode, `--help` and `--version`, and a run that names one to three test files and nothing else (`vitest run a.test.ts`), which uses about one core per file.

**What a session sees.** With a free slot, nothing. Else one line on stderr says what runs and how many are ahead. After 90 seconds the command stops with **exit code 75** without having run, because an agent's own time limit would end it soon after. To wait as long as needed, start it in the background with `SQUADRANT_SLOT_WAIT=0` in front; the messages say so. [`squadrant verify`](#local-verify-and-evidence-1136) sets that for its steps, so a busy machine is never recorded as a failed test. Everything else is passed on unchanged: arguments, output, exit code and Ctrl-C.

**Limits inside a slot:** `pnpm` runs 2 packages at a time (`npm_config_workspace_concurrency`), and a `vitest` that is called directly gets `--maxWorkers=4`. Both only where nobody chose a number: not when the caller, the project's vitest config or its `.npmrc` / `pnpm-workspace.yaml` says something about it, not when the vitest config comes from another file or package, and not when the command may run vitest in another folder (`pnpm --filter`, `yarn workspace`), because the config cannot be read safely then. `VITEST_MAX_WORKERS` is never set: it also overrides `fileParallelism: false`, which suites that share a database need. A vitest that pnpm starts inside a package still chooses its own number of workers.

**Priority.** Each project is `high`, `normal` or `low`; all start at `normal`.

- A higher level goes first, and within a level who came first.
- The highest level that is set may use every slot. All projects below it share one, so they never hold the others. With only a `low` set, `normal` is the highest.
- A command that has waited 10 minutes goes next, whatever its level, in any slot.
- A run that has started is never paused or slowed: a test that is stopped for a few seconds fails with a timeout.

**Settings**, `defaults.heavy` in `config.json`. They change with `squadrant slots set`, in the box "Test slots" in System > Live of the [dashboard](#web-dashboard), or in a chat through the skill `set-slots` (on the operator's word only). Commands that wait already follow a change.

| Key | Unset | Meaning |
|---|---|---|
| `mode` | `"on"` | `"off"`: heavy commands start at once, in every session. Switched on again, it reaches sessions that started meanwhile at their next start |
| `slots` | `2` | heavy commands at once (`SQUADRANT_HEAVY_MAX` wins over it) |
| `workers` | `4` | the `--maxWorkers` above |
| `priority` | `{}` | projects that are not normal, such as `{ "web": "high", "docs": "low" }` |
| `commands` | see above | the list of heavy tools and scripts; what you write replaces it. Only in the file |

**How it works.** [`shims/`](../shims) is copied to `~/.config/squadrant/shims/` by the runtime sync, which also makes a link to `_shim` for `pnpm`, `npm`, `npx`, `yarn`, `vitest` and `tsc`. The session-start hook puts that folder first on PATH through Claude's `CLAUDE_ENV_FILE`, and names the project and the session (`packages/cli/src/lib/shims-on-path.ts`). `_shim` finds the real tool and asks `slot.mjs` if the command is heavy. `slot.mjs` keeps one file per slot and per waiting command in `<stateRoot>/heavy-slots/`:

- A slot is taken by a hard link, which is made with its content in one step or not at all.
- It stays taken while the wrapper or the command it started lives. So a `kill -9` of the wrapper alone frees nothing while its tests run on, and a slot whose processes are both gone is given to one waiting command only. A number that the system gave to a newer process does not count as the holder.
- `SQUADRANT_SLOT` is set inside, so a script that calls another one takes no second slot.
- When the queue itself fails, the command runs without a slot and says so.

A [dev daemon](#dev-daemon-squadrant-dev-1046) has slots of its own, because its settings and state are its own.

This repo's own `npm test` calls `slot.mjs` directly, so it takes a slot from any terminal, without the 90 seconds.

**Not covered:** other terminals of yours, commands the daemon runs itself (the steps of a Done workflow), a tool called by its path (`node_modules/.bin/vitest`), and agents other than Claude. `command -v yarn` finds the shim in a session also when yarn is not installed; running it then says "command not found" as usual.

## Human review guide (#1012, v2 #1136)

`squadrant:human-review-guide` (`plugin/skills/human-review-guide/`, `/squadrant:human-review-guide` in any session) gives the operator a local, interactive review page for a PR. Machine gates run first; the human reviews **core logic only**, and how much attention a PR gets depends on its risk tier (`squadrant verify risk`, see the risk-map above).

- **Tiers.** `high`: human review needed, the page shows only the changed core-logic hunks. `med`: "No human review needed (captain-reviewed)" plus evidence. `low`: "No human review needed" plus evidence.
- **Every page.** A Context card first (what the PR is, problem, root cause with `file:line`, approach, issues), then the local evidence chip (GREEN / RED / STALE / MISSING, read from `.squadrant/evidence/<head-sha>.json`), then the file list. A MISSING, STALE or RED evidence chip is stated at the top and the PR is never presented as ready to merge.
- **High-tier hunks.** Each hunk card has a plain-words what / why-care / impact table (affected callers and kind), the raw risk-map rule as a small secondary line, tests that claim to cover it, one question only a human can judge, and OK / Concern / Note buttons, "Ask for explainer" and "Copy findings".
- **Written by the owner** (normally the captain), never a fresh crew or subagent. **Local only**: never posted on a PR, issue, ticket or chat. Anchors are pinned to the PR head SHA. Bilingual VI/EN toggle.
- Template: `templates/guide.template.html`. It is in `CREW_SKILLS`, so crew and side sessions get it too; captains load it from the full `plugin` dir.

## Live-check skill (#1082)

`squadrant:live-check` (`plugin/skills/live-check/`) guides an agent to build a live-check tool that fits a project, then to run and improve it. It ships no runner, only the page every live check ends in and a helper that fills it.

- **Two phases.** It first asks "is the tool set up here?" from a list of six checks. If not, the agent answers nine questions, shows a one-page tool plan and waits for a yes before building. If so, it goes straight to running the check.
- **Tokens.** A plain process drives the product and writes everything to files; the session reads FAIL lines and a totals line. A judged check goes to a small session on a cheap model.
- **What a tool writes.** `log.md`, `review.html` (from the skill's versioned template, one JSON data block, with the pictures and the log inside), and the numbers of each run in `metrics.json` and `runs.jsonl`.
- **Files.** `SKILL.md`, `contract.md`, `metrics.md`, `checks.mjs`, `templates/`, `CREDITS.md`. Design: [docs/specs/2026-12-22-live-check-skill-design.md](specs/2026-12-22-live-check-skill-design.md).

The skill is in `CREW_SKILLS`, so a crew that checks a whole goal can load it.

### One page per live check

Every run of a live check, of one card or of a whole goal, ends in one `review.html` in the folder of the run. "Finished" is refused without it ([the local gate](#what-finished-needs-the-local-gate)).

- **`squadrant live-check page <folder>`** makes it from `<folder>/review.json`: title, build, result, how it was run, the checks with their status, what was seen and picture names, defects, what is not covered. `--help` shows the format; the skill explains it. The command needs no daemon.
- **Everything is inside the file**, pictures and logs too, because the board and the Documents tab show a page in a sandbox without the folder beside it. Every `.md` file of the folder is added as a log, other files when they are named. A picture no check names is shown under "Other pictures" and counts as no check.
- **It opens** from the card's "live check" link, from the Documents tab (the run's folder opens its `review.html`) and from disk.
- **It refuses**, naming everything at once: no title, build, result or checks; an unknown status; a picture or file that is not in the folder; a FAIL without expected and found; a page over 60 MB (the board serves up to 64).
- **`checks.mjs`** in the skill is for a check script. It runs the checks one at a time and writes `review.json`, with the console, the requests, the server's log lines and the steps of each check (200 lines of a kind at most, values that look like a token or password blanked). A failed expectation is a FAIL; any other error is UNSURE, as the step broke. With a Playwright `page`, or without a browser.
- **The page** has the result on top, then what needs your eyes (or everything, when nothing does), OK and Concern for each check and "Copy my feedback". A passed check without a picture is one line. "Debug details" is off when the page opens. Marks are kept by the browser only for a page opened from disk; from the board they are lost on reload, so copy the feedback first.

#### Every run is kept (t133)

The folder of a card's live check holds one folder per run, `run-YYYYMMDD-HHMMSS` (with `-2` and so on within one second). `checks.mjs` makes a new one each time a script runs; by hand, `squadrant live-check run <folder>` does. Nothing writes into the folder of an earlier run. A corrected `review.json` with the page made again is the same run.

- **What is reported** is the folder of the live check. Given it, `live-check page` and the check of "finished" take the newest run that wrote a `review.json` or a page.
- **On the card** the "live check" link says how many runs there are and opens the newest page. Documents lists every run, newest first: which of how many, when, the commit (`build`) and the number of checks per status.
- **A run whose script broke** before it wrote `review.json` is listed as "no result" and opens in Finder. A step that broke inside a run counts as `unsure`.
- **A folder from before** there were runs works as it did. When a run is added to it, what was in it counts as the first one, by the time it was written.

## Config

**An unreadable config is never treated as empty.** `loadConfig()` returns the defaults only when `config.json` does not exist. A file that cannot be read or parsed throws `ConfigUnreadableError` (it names the path), and `saveConfig()` refuses to write over an unparseable file. CLI commands stop with that error. The daemon keeps running on the last config it loaded (the defaults, i.e. no projects, if it booted on a broken file), logs the error once, and writes nothing back; the reactor and knowledge ticks skip, and `config-reload` reports the error. Hooks fail open. `config.json` and `~/.claude/settings.json` are written through a temp file plus rename, keeping the file mode and symlinks. A broken `settings.json` is left byte-identical.

`~/.config/squadrant/config.json`

```json
{
  "commandName": "command",
  "hubVault": "~/squadrant-hub",
  "runtime": "cmux",
  "workspace": "obsidian",
  "notifier": "cmux",
  "telegram": {
    "botToken": "123456:ABC...",
    "supergroupId": -1001234567890,
    "chats": [-1001234567890],
    "users": [987654321],
    "remoteControl": true,
    "pollMs": 1000
  },
  "projects": {
    "brove": {
      "path": "~/projects/brove",
      "captainName": "⚓ brove-workspace",
      "spokeVault": "~/squadrant-hub/spokes/brove",
      "host": "local",
      "runtime": "cmux",
      "workspace": "obsidian",
    }
  },
  "defaults": {
    "maxCrew": 5,
    "maxThreads": 3,
    "sideAutoResume": true,
    "worktreeDir": ".worktrees",
    "teammateMode": "in-process",
    "permissions": {
      "command": "default",
      "captain": "acceptEdits"
    },
    "models": {
      "command": "opus",
      "captain": "opus",
      "crew": "sonnet",
      "exploration": "haiku",
      "review": "opus"
    },
    "roles": {
      "captain": { "agent": "claude", "model": "fable", "thinking": "medium" }
    }
  }
}
```

The `telegram` block is **optional** — omit it and the Telegram bridge is never constructed. `botToken` may be left out of the file and supplied via the `TELEGRAM_BOT_TOKEN` env var instead. `chats` is the inbound `chat_id` allowlist; `users` is the per-user-id allowlist for **control** actions and `remoteControl` (default `false`) is the master opt-in for auto-launch + the General command channel — both must be set for any remote control to act (fail-closed, [#321](https://github.com/tu11aa/squadrant/issues/321)). `pollMs` (default `1000`) is the inbound long-poll cadence. See [Telegram (Two-Way, opt-in)](#telegram-two-way-opt-in).

`projects.<name>.captainName` is the title of the project's workspace, see [names](#workspace-tab-and-session-names).

`projects.<name>.commander` (`true`) and `defaults.planner` (`{ "morningAt": "08:30", "eveningAt": "21:00" }`, local times; `automatic`: [the mode](#the-mode-who-decides)) belong to the [commander](#commander-task-records-and-goals-1298); `defaults.roles.commander` sets its model.

The `defaults.router` block is also **optional** — omit it and every role/rule stays on the `native` backend, so behavior is unchanged. When present, roles and routing rules select `backend: "direct"` or `"proxy"` to route the `claude` harness through an Anthropic-Messages upstream. Full schema, the OpenRouter walkthrough, CCR/LiteLLM alternatives, and the backward-compat guarantee are in [Router Backend (Harness/Provider Decoupling)](#router-backend-harnessprovider-decoupling).

The `defaults.gate` block is **optional** too — omit it and the U7 permission gate is off (`mode` defaults to `auto`, a no-op, so the agent's normal permission flow is untouched). With `mode: "on"`, the new `engine` field selects **who** decides a claude `PermissionRequest`:

```jsonc
{
  "defaults": {
    "gate": {
      "mode": "on",
      "engine": "router",       // "router" (default) | "auto-gate"
      "model": "sonnet",        // router engine only
      "policy": "deny-dangerous",
      "tools": ["Bash", "Write", "Edit", "MultiEdit", "NotebookEdit"],
      "cache": true,
      "deny": ["^\\s*sudo\\b"]
    }
  }
}
```

| `engine` | Behaviour |
|---|---|
| `router` **(default)** | U7's in-repo classifier: squadrant calls the configured router model directly (no Anthropic credential). Unchanged. |
| `auto-gate` | The standalone [`@squadrant-ai/auto-gate`](https://www.npmjs.com/package/@squadrant-ai/auto-gate) package decides (Jev-backed by default; its own config/keys, e.g. `TYPESAFE_API_KEY`). `allow`/`deny` print `hookSpecificOutput.decision.behavior`; `ask` prints nothing and emits exactly one `task.blocked`. |

Env vars override every field at runtime: `SQUADRANT_GATE` (mode), `SQUADRANT_GATE_ENGINE` (engine), `SQUADRANT_GATE_POLICY`, `SQUADRANT_GATE_TOOLS`, `SQUADRANT_GATE_MODEL`. Router-backed crews/captains inject `SQUADRANT_GATE=on`; the auto-gate host honours that env override even when no `defaults.gate` block is present.

**opencode ([#828](https://github.com/tu11aa/squadrant/issues/828) P6-C phase 2).** opencode has no `PermissionRequest` hook, so `engine: "auto-gate"` works differently there: instead of a per-prompt hook call, an opencode crew/captain launch is wrapped end-to-end. With `mode: "on"` + `engine: "auto-gate"` + the engine credential present (`hasAutoGateCredential` — env `TYPESAFE_API_KEY` or `~/.auto-gate-key`), squadrant launches the pane with `squadrant gate opencode-run --port <n> [--session <id>]` instead of a bare `opencode …`. That hidden command calls the package's `buildRunPlan({ args, allocate })` with `allocate` resolving to the **same port** squadrant already allocated for its own SSE bridge (turn-end detection, CREW DONE, approval answering) — never a second port — then runs opencode and the package's `opencode watch` watcher as one supervised unit (`supervise`). **Ownership:** once a crew is gate-wrapped, the auto-gate watcher is the sole answerer of opencode `permission.asked` events; squadrant's own CP3 `--approval`/`gateBash` crew-approval flag (which also answers permission prompts, via the SSE bridge) is suppressed for that crew to avoid two answerers racing the same prompt. **The wrapped crew/captain's per-task `opencode.json` sets `bash` and `edit` to `"ask"`** (everything else, incl. `external_directory`, unchanged; unwrapped configs are byte-identical to before) — opencode only emits `permission.asked` for `ask` rules, so an allow-all config would leave the watcher nothing to decide. squadrant's SSE bridge only records/surfaces the prompt (`task.approval.requested` → blocked → captain/Telegram) and never answers on its own, so if auto-gate answers `ask` (uncertain) the prompt stays open and reaches the operator. For a gate-wrapped crew (detected from its per-task config having both `bash` and `edit` at `ask`) the bridge holds each `permission.asked` for a ~5s grace window and drops it if `permission.replied` arrives first — so prompts auto-gate answers never ping the captain/Telegram; only still-open ones surface (and a later reply returns the task blocked → working). CP3 `--approval` crews surface immediately, unchanged; auto-gate is the only automatic answerer. **Gate log ([#866](https://github.com/tu11aa/squadrant/issues/866)):** the watcher's output and squadrant's own supervise log never touch the pane TTY (they garbled the TUI and broke `squadrant crew answer`); both append to `<stateRoot>/<project>/auto-gate-opencode.log` (`_shared` when no project env is set), or are discarded if that file can't be opened. **Safety fallback:** if the credential is absent, or building/running the plan throws for any other reason, squadrant logs one warning and launches opencode directly, byte-identical to the gate-off command — a gate defect must never stop a crew from starting. `mode: "on"` + `engine: "router"` is a no-op for opencode (that engine only owns Claude's `PermissionRequest` hook); opencode is unaffected either way. See [Router Backend](#router-backend-harnessprovider-decoupling).

**Switching the mode without a shell ([#854](https://github.com/tu11aa/squadrant/issues/854)).** `squadrant gate mode [on|off|auto]` reads or writes `defaults.gate.mode` directly — no arg prints the effective mode and its source (`env`/`config`/`default`); an argument validates, writes, and reports `old → new`. No daemon bounce is needed: unlike `defaults.router` (see [Managed `~/.claude/settings.json`](#managed-claudesettingsjson-615)'s daemon-cached-key note), `defaults.gate.mode` is not in `DAEMON_CACHED_PREFIXES`, so every hook invocation reads the file live. `squadrant gate status` additionally shows the resolved `engine`, the resolved classifier `model`, and whether that engine's credential resolves (`present`/`absent` — the value itself is never printed). The same toggle is available as a portable slash command — mirrors the [effort dial](#effort-dial-tokenomics)'s two-skill pattern (`plugin/skills/set-gate` owns the logic, `plugin/skills/gate` is the thin `/gate` alias) — in **both** Claude Code (the Skill tool) and opencode (the shipped skill is projected verbatim into `~/.config/opencode/skills/`, same mechanism as every other squadrant skill). `defaults.gate.mode` is also in the Telegram `WRITABLE_CONFIG_KEYS` allowlist (see [Telegram (Two-Way, opt-in)](#telegram-two-way-opt-in)), with `on`/`off`/`auto` value validation on `/config set` so a malformed value never reaches the CLI.

### Daemon restarts: attribution and the restart notice

Every CLI path that restarts, re-registers or kickstarts the launchd daemon appends one line to the daemon log (`logsRoot()/squadrantd.log`) **before** it acts, so the daemon's own `exit … reason=SIGTERM` / `boot` lines can be matched to their cause:

```
[squadrant-cli] <ts> restart-trigger action=<kickstart-k|reregister+kickstart-k|bootout+bootstrap|plist-write (no restart)> reason="<why; drift=version|path|plist …>" pid= ppid= argv="<subcommand>" role=<SQUADRANT_ROLE|-> crewTask=<id|-> install=<argv[1]>
```

Sources: `squadrant heal daemon`, `heal captain`, `config set <boot-cached key>` / `telegram setup` (all `kickstart -k`; `projects add` and `config set projects.*` no longer restart — see [Live config reload](#live-config-reload)), and `ensureDaemon` when it finds plist drift. A no-drift `ensureDaemon` only does a plain `kickstart`, which cannot restart a running daemon, and is not logged. The full trigger list is in [the restart audit](specs/2026-10-26-daemon-restart-audit.md).

### CPU priority of the daemon

The launchd entry sets `ProcessType` to `Interactive`, so the daemon (and what it starts, such as the dashboard) runs at the same CPU priority as a program started from a terminal. Without the key launchd treats a job as "Standard" and gives it less CPU than the tests, builds and agents beside it: on a full machine the daemon then answered later than the 5 s its callers wait, and looked down while it was running.

launchd reads the key only when the job is loaded. `squadrant heal daemon` (which `squadrant update` runs too) unloads and loads the job when the loaded one still has another type, and its restart line says `process type daemon -> interactive`. An implicit `ensureDaemon` only rewrites the plist and leaves the running daemon alone. Check it with `launchctl print gui/$(id -u)/com.squadrant.daemon | grep "spawn type"`.

A heartbeat of the daemon that comes more than 2 s late leaves one line in the daemon log: `heartbeat 3.2s late (load average 60.3 on 10 cores) — answers were as late`. A gap that holds an OS sleep is not logged, nor one the OS cannot explain (non-macOS).

### Live config reload

`squadrant projects add` and `squadrant config set projects.…` do not restart the daemon. The CLI sends a `config-reload` request over the daemon socket; the daemon re-reads `config.json` (`daemon/config-reload.ts`), logs `config reload: N project(s)`, and tops up the router's per-project tokens (add-only; a removed project's token lingers until the next boot). Everything else that reads the project registry already calls `loadConfig()` on demand, so health, snapshot, delivery and spawn see the new project immediately. If the socket is unreachable or the reload errors, the CLI falls back to the old `kickstart -k` (logged by the restart attribution above); with no daemon running the next boot reads the new config. `projects remove` never restarted and still needs nothing.

| Config the daemon derives | Applied by `config-reload`? |
|---|---|
| `projects.*` — registry (health/snapshot/advisor/telegram prune/captain names) | Yes — read live via `loadConfig()` |
| `projects.*` — router per-project tokens | Yes — added on reload |
| `telegram.*` (bridge, topics, polling) | No — built once at boot, restart |
| `defaults.router` (shim upstream, port, models) | No — restart |
| `defaults.taskTimeoutMs` (captured into the reducer deps) | No — restart |
| `defaults.cmuxEventsBridge` (bridge start/stop) | No — restart |
| `defaults.claudeEnv`, `defaults.gate.mode` (hook install at boot) | No — apply on next boot (not in the auto-restart key set) |
| `defaults.roles` / `crewRouting` / `controlChannel` and other keys read per call | Already live, no action needed |

The "⚠️ Daemon restarted → vX" captain notice fires only when the daemon's **version or install path** changed since the last boot (a same-version reinstall + `heal daemon`, a config restart, or a crash stays silent), and never within 5 minutes of the previous notice.

`squadrantdCall` (the CLI → daemon socket call) retries and self-heals only when the socket cannot be reached (the connection failed before the request was written). A timeout or a daemon-reported error is returned as-is: the daemon already has the request, and re-sending it would deliver it twice. A connection lost **after** the request was written (`ECONNRESET`, or the daemon closing without a reply) fails at once with `connection lost after the request was sent — it may or may not have been delivered; check … before retrying`. Check the result (e.g. `squadrant crew list`) before you retry by hand.

`ensureDaemon` never takes over the launchd entry implicitly in two cases. **(1)** The plist names a different `squadrantd.js` that is missing: it re-checks for about 3 s (the `npm i -g` gap), then leaves it alone with a note to run `squadrant heal daemon`. **(2)** The running build is inside a linked git worktree (a crew's `.worktrees/…` build): it never registers itself. In both cases `squadrant heal daemon` is the explicit way to register this install.

## Rules audit log (#935)

Every KB push and pull is logged, so you can tell whether an item is ever surfaced and used. One JSON line per event is appended to `~/.local/state/squadrant/audit/YYYY-MM.<hostname>.jsonl` (override the directory with `SQUADRANT_AUDIT_DIR`). Fields: `ts, kb, level, project, domain, category, itemId, event, trigger, score, chars, agent, session`, where `domain` is the KB domain (`rules|decisions|wiki|profile`), `category` is a rule's category, `level` is `shared|project`, and a project-level event carries its home KB (`repo:<project>` for a `repo:docs` home), plus `task` on delivery events (`item.surfaced`/`item.shown`/`item.searched`) when `SQUADRANT_CREW_TASK_ID` is set. That's stamped in `appendAudit`, so every agent's delivery path (Claude hooks, `rules match --agent codex|opencode`, `rules search`/`show`) records it the same way (#945).

- `item.surfaced` / `item.suppressed` come from the SessionStart and UserPromptSubmit injection (`trigger: "session"|"prompt"`). Suppressed = past the session cap, or a prompt hit that was already shown, under the strength bar, or over the 3-rule cap (the top 10 are logged).
- `item.searched` (`rules search`: one event per printed hit, attributed to that rule's KB and id, query truncated to 200 chars; a search with no hits logs one event with an empty `itemId`) and `item.shown` (`rules show`).
- Write events (`item.proposed`/`applied`/`rejected`/…) from extraction and review also use `domain:"rules"` (the KB domain, not the rule's subject domain). They count toward domain writes only and never make an id a stats row.
- Event names follow the generic KB schema (spec §7), so other domains can reuse them. Writes are best-effort: a failure prints one stderr line and never blocks a hook or command. Each process appends directly to its machine's file; phase 2 dropped the planned daemon single writer (D1).
- **Older lines are normalized on read, never rewritten** (#979): a rule category in `domain` reads as `domain: rules` plus that `category`; `level: "group"` reads as `shared`; `kb: ""` with a project reads as that project's home KB. Lines whose `kb` is not a KB, `_user` or project home in the current config (e.g. `"t"` from test runs before the test env was made hermetic, or a KB since removed from config) are ignored by scoring and counted by `knowledge doctor`, never dropped silently. Tests run with `SQUADRANT_AUDIT_DIR` set to a temp dir; a guard in `test/setup-env.ts` fails any test file that leaves it unset or outside the temp dir.

### Citations, feedback and scores (#901)

Injected blocks end with one line asking the agent to list the rule ids it applied as `Rules: <id>, <id>` at the end of its `signal done` message (commit messages count too). Every crew template (claude, opencode, and the generic one used by codex and gemini) asks the same. That is what makes "used" measurable.

- **`item.cited`** is logged when a delivered (surfaced, shown or returned by a search) item id appears as a whole token in a message. That includes `prof.*` ids surfaced by the profile hook. Hook points:
  - **Automatic:** `squadrant crew signal done|review` scans the `--message` and the crew branch's own commits: commits on `HEAD` that no other local branch and no remote ref other than the branch's own has, so no base branch is needed and a pushed branch still counts. It is in the CLI signal path, so it works for every agent. It is bounded (at most 200 commits, 2s git timeout, one audit-log read) and never affects the signal: a failure prints one stderr line. Each commit is cited once, deduped by sha.
  - **Manual:** `squadrant knowledge cite-scan --project p --text "<message>"` (handoff text or anything else), and `squadrant knowledge cite-scan --project p --git <repo> [--since-days 30]` (commit messages on every local branch, deduped by sha). The `--git` form is the backstop for commits made outside a crew signal, or for a branch that a later branch was stacked on before it signalled.
  - Only deliveries made before the text or commit count. Only ids the audit log shows were delivered to that project in the last 7 days can be cited.
- **`squadrant knowledge feedback <id> --followed|--violated|--noise|--wrong [--project p] [--source s] [--task id]`** logs an `item.outcome` with a `source` (`operator` by default; also `review`, `crew`, `reconcile`, `judge`, `check`) and an optional crew `task`. Records written before #945 have no `source` and count as `operator`. Reconcile's code-violation flag logs `violated` with `source: "reconcile"` itself.
- **`squadrant knowledge surfaced --task <id> [--json]`** lists the rules delivered to that crew task (surfaced, shown or searched), deduped, as `<id>  [<modality>]  <statement>`. The captain runs it at review and grades the rules that apply to the diff with `knowledge feedback <id> --followed|--violated --source review --task <id>` (captain-ops skill).
- **Scores** are computed by code, never by a model, over the last 30 days: fire rate (surfaced), pull rate (shown + searched; the `pulled` column), use rate (cited ÷ surfaced), noise rate, violation rate, evaluated (followed + violated), compliance rate (followed ÷ evaluated, `n/a` below 3 evaluations; the `Compliance` column next to `Violated`), code violations, `last_surfaced`/`last_used`, never-fired-30d; per domain writes/month, reads/month, chars injected per citation and a **dead-domain alarm** (no writes and no reads for 30 days); tier contribution; per-agent coverage; reviewer agreement (operator `approve` resolutions ÷ all operator resolutions in the per-machine verdict files, see Verdicts above); outcomes by source (`bySource`). Only `operator`, `review`, `judge` and `check` outcomes count toward followed/violated/noise/wrong and the rates. `crew` outcomes are shown in `bySource` but not counted. Reconcile `violated` outcomes are counted as `codeViolations` instead: they measure codebase drift, so they stay out of violation rate and out of the full pass's "reword" list. Every reconcile pass writes `<kb>/scores.json` (git-ignored) and a `## Scores` section in `REPORT.md` (committed). Scores cover every domain: the never-fired set comes from every domain's items (active rules and profile traits, accepted decisions), and the dead-domain alarm checks a fixed list (`profile` for `_user`, `rules`, `decisions`, `wiki` for every other KB), so a domain with no events at all still alarms (never for the `(no home)` group, which is not a KB).
- **`squadrant knowledge stats [--kb k] [--project p] [--domain d] [--category c] [--item id] [--json]`** prints them on demand. With no `--kb`/`--project` it covers every configured KB, then `_user`, then each `repo:<project>` home, then `(no home)` for events of projects with no home yet, grouped by KB and then domain. `--kb _user` and `--domain profile` work; `_user` is scored on the fly (it has no reconcile). `--project p` shows only the KBs of p's read set.
- **Rotation**: logs are monthly files. A full pass folds every month that ends before the 30-day scoring window into `YYYY-MM.<machine>.stats.json` (per-item counts, so lifetime totals and `last_used` survive) and removes the raw file. Verdict files (`~/.local/state/squadrant/verdicts/`) are never compacted.
- **Privacy**: query text is truncated to 200 characters, REPORT.md and notifications carry ids and counts only.

## Rules KB reconcile (#898)

A KB with `homeProject` and `sources.yaml` is reconciled on a schedule kept in `stateRoot/knowledge-schedule.json` and driven by the daemon's 60s tick: an incremental pass 7 days after the first source change (the window is fixed; later edits do not push it back), a full pass every 30 days, and a full pass right away for an empty KB. One pass runs per KB at a time (a `running` entry older than 6h is taken over); a full pass absorbs a due incremental one; sources are snapshotted when the pass starts, so edits made during the pass open the next window. The daemon only appends a `captain.message` to the `homeProject` captain's mailbox; the captain spawns a crew with the `knowledge-review` skill. The daemon never spawns.

Per-KB settings (`knowledgeBases.<kb>.reconcile`, all optional): `incrementalAfterDays` (7), `fullEveryDays` (30), `autoApproveConfidence` (0.8).

| Command | Purpose |
|---|---|
| `knowledge reconcile <kb> [--full] [--now] [--dry-run]` | no flags: show schedule state. `--now`: request a pass from the home captain. `--dry-run`: show what would be requested |
| `knowledge reconcile <kb> [--full] --finish` | close the pass: full-pass checks, `REPORT.md`, schedule update, one-line captain message with the count. When the KB is its own git repo, `--finish` leaves it clean (#1002): it appends any missing never-committed lines to `.gitignore` (including `scores.json`, derived from the audit log, and `escalations.json`, open review state) and commits `REPORT.md` and `.gitignore` through the shared KB writer (`Approved-by: auto`), so nothing else is swept in. A failed commit is logged and the file is kept |
| `knowledge review <kb> --json` | reviewer packet |
| `knowledge review <kb> --apply decisions.json` | apply typed reviewer decisions; at or above `autoApproveConfidence` they apply, otherwise they escalate |
| `knowledge review <kb>` | interactive walk-through of open escalations (approve / reject / edit; keep-doc / supersede-with-code); `--resolve <key> --approve\|--reject\|--keep-doc\|--supersede-with-code --reason …` is the scripted form |
| `knowledge sources <kb> --remove <path> [--dry-run]` | drop the `sources.yaml` entry whose `path` is exactly `<path>`, strip every rule ref it covers (glob matched, so it works after the files moved; a legacy relative ref like `kb/extracted/x.md` counts as the `~/saitex/kb/extracted/x.md` it names), mark rules left with no source `stale`, recompile the index cache. Rules with another source stay `active`. Stale rules are still delivered until the reviewer retires them. `--dry-run` lists the effect and writes nothing. Comments and other entries in `sources.yaml` are kept. `_proposed/` files are not touched. `sources.yaml` and the stripped rules are committed together in one commit |
| `knowledge propose --kb <kb> "<statement>" --evidence "<where>"` | agent learning: writes to `_proposed/` with `agent` priority |

Always escalated, regardless of confidence: a conflict between two `company` sources, retiring a `must`/`must-not` rule, anything the reviewer flags, any proposal from a `review: required` source (reason `review-required`; the reviewer agent can never approve it), and **code-vs-doc** conflicts where the code is newer than the doc (by git dates). Those are never auto-superseded; the operator's answer is stored as a `decision` block on the rule (who, when, `keep-doc | supersede-with-code`, doc and code revisions, reason) and is not asked again unless the doc gets a new revision or the anchored code changes after the decision date. When the doc is newer, the code is flagged as a violation in `REPORT.md`.

The full pass also reports duplicate candidates, usage findings from the audit log (never surfaced, noisy, violated), domains over the cap, and `override.base-changed` for project overrides whose KB rule changed. Open escalations live in `<kb>/escalations.json` (git-ignored); reviewer and operator verdicts are appended to the per-machine files under `~/.local/state/squadrant/verdicts/` (see "KB writes and a clean repo"). Rule changes made by `review --apply`, `--resolve` and the interactive review are committed by the command itself, so the reviewer never commits by hand. Write-stage events (`item.proposed|approved|rejected|applied|superseded|archived`) go to the audit log.

### Delivery gaps (#1100, #1073)

- **`crew send` wording.** The success line says what happened: `✔ Sent` (delivered, confirmed), `✔ Queued for <crew> — the crew is mid-turn; it handles the message when its turn ends` (control channel `queued`), `✔ Accepted by <crew> — receipt not confirmed` (channel `accepted` with `confirmed: false`). Same for the `crew_send` MCP tool.
- **First turns.** The codex first turn is awaited. A crew or side first turn that was not delivered is part of the spawn's result, not an error (the tab is open): the CLI and the MCP tools `crew_spawn`, `side_spawn` and `dispatch` add one `⚠️  First turn not delivered …` line with the command that sends it. With the commander on, the card's start is a failed step with that line as the reason, at once. A thread first turn prints the line to stderr (the tab stays open).
- **Captain channel at boot.** Captain delivery waits (`captainChannelBuilding`) until the first build attempt of the captain peer channels finishes, instead of typing into the pane; after a failed attempt (#712 retries go on) delivery falls back to the pane as before.
- **Compact resume.** A resume message the captain channel does not take is appended to the mailbox (delivered after the compact hold) instead of only logged.
- **Telegram inbound.** A throw in the inbound delivery is logged and the message goes to the mailbox; later updates are no longer blocked.
- **Changed text.** An explicit `crew signal blocked` with a different question on an already blocked crew, and a repeated `review` with a different note, push a fresh CREW BLOCKED / CREW REVIEW line (state unchanged). Auto-detected, permission and re-nudge blocks keep the first-question-wins rule (#174); an identical repeat stays suppressed.
