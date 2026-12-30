# Workspace module: design (2026-12-20, updated 2026-12-22)

Issue #1268. The catalog behind `squadrant workspace` and the Documents tab: track, sort, find and clean up the documents of every project. Files stay where they are; a small catalog holds one entry per document and its history, also after the file is gone. How to use it: [reference](../reference.md#workspace-catalog-1268). Picture: [diagram](../diagrams/2026-12-20-workspace-catalog.html).

Status words: **decided** = the operator decided it; **proposal** = from the design session, built as written unless "As built" below says otherwise.

## As built (2026-12-22)

- Only `scan` and `reconcile` create the catalog. The other commands, the Write hook and the daily pass do nothing or refuse until the operator has run the first scan.
- The browse view is a panel of the squadrant dashboard (Documents); `open` writes the same page to a file.
- `sweep --apply` lists, asks once (default No), and deletes only what was listed.
- **Operator delete (2026-12-26):** the Documents tab's drawer has Open in Finder and Delete. Delete asks first and removes that one file or folder for good, of any kind, linked ones too; a folder holding other documents is refused.
- A folder of reports with their screenshots is one `report` item, and side-session records are reports: neither reaches the delete list.
- A file rule placed above the "unknown folder" rule opens the folders it reaches into.
- A scan also sorts inbox items that a new rule recognises. Items that are already sorted keep their kind.
- **Shape (2026-12-23):** a kind states its folder and what one document of it is, and its home is `<project>/artifacts/<folder>/`; `kinds.yaml` lists the features of a project; a root may give a badge (`from`) and a `kind`; `find` looks at the names of documents inside a folder item. Section 3's table and section 5 are updated.
- **Move and turn end (2026-12-23):** `workspace move` moves files with an undo list; a second Stop hook asks once about new documents without a place. See [document shape](2026-12-23-document-shape-design.md).
- `kinds.yaml` has a fourth part, `groups`: how the dashboard groups the kinds.
- The Documents tab has a Settings view (2026-12-30): kinds and groups are added, changed, renamed and removed there, and differences from the defaults taken over. Rules, features and outside folders are only shown, because a slip in them can unsort hundreds of documents; a tidy changes them. A raw YAML editor was left out for the same reason. Not built: reordering, undo of a merge, and marking a difference from the defaults as wanted.

## 1. What it holds and what it does not (decided)

One rule: **each module keeps and cleans its own machine state; anything a person or a later session will look for again is a workspace item.**

| Thing | Home |
|---|---|
| Messages between sessions (mailbox), the captain's `handoff.json`, archived handoffs, session registries, the board | core (the scan skips them) |
| Briefs and handoff documents one session writes for another | workspace |
| Reports, research, specs, prototypes, tool runs, logs, scripts | workspace |
| Source files the knowledgebase needs (transcripts, PDFs, pasted chat) | workspace; the knowledgebase keeps only item id + content hash + quote |
| Decisions, rules, wiki pages | knowledgebase |
| Status of work (tasks, goals, progress) | planner; an item may carry a task or PR reference as plain text in `meta` |

The modules do not call each other. A session or one of the operator's scripts registers a file and hands the item id to the knowledgebase. 

## 2. The contract (proposal, small and fixed)

**Item** — one catalog entry for a file, a folder or a URL.

| Field | Meaning |
|---|---|
| `id` | Minted once, never reused. The identity; other modules cite it. |
| `kind` | One of the kinds in the kinds file (§3). |
| `project` | Project name. |
| `title` | Short human title; from the file name unless given. |
| `location` | An absolute path or a URL. |
| `mode` | `managed` (under the workspace root; the only mode sweep may delete), `linked` (a path elsewhere, e.g. the KB's raw folder or a repo), `url`. |
| `unit` | `file`, `folder` (the whole folder is one item) or `url`. |
| `hash` | A fingerprint used only to find the file again after a move or rename. |
| `status` | `current`, `superseded`, `expired`, `deleted`; plus a `missing` flag when the file is not where the catalog says. |
| `supersedes` | The id of the item this one replaces. |
| `inbox` | True while the kind is unknown. |
| `createdAt`, `updatedAt`, `closedAt` | For an existing file, created = its modification time, so old files age correctly. `closedAt` starts a retention clock. |
| `meta` | Free key/value pairs (`pr`, `task`, `url`, `session`, `proposed_kind` …). Never validated. |

**Event log** — append-only, one row per change, written in the same transaction as the item: `created`, `updated`, `moved`, `superseded`, `closed`, `snapshot`, `expired`, `missing`, `found`, `reclassified`, `deleted`; each with time and who (crew task, session or user). History stays after the file is gone.

**Versions** — a replacement (new prototype, new spec) is a new item with `supersedes`; the old item becomes `superseded` and its file stays where it is. Before a large rewrite of a living document, `snapshot` keeps a copy of the current content (an APFS clone, no extra disk until the file changes).

## 3. The kinds file (the part that is free to change)

`<workspace root>/kinds.yaml`, written with the defaults on first use and never overwritten. Three parts:

```yaml
kinds:                      # the closed list; adding one needs the operator
  proto:  { describe: "UI prototype: a folder with index.html or jsx screens", retention: keep }
  brief:  { describe: "brief or handoff one session writes for another",
            retention: { fallback_days: 90, then: hide } }
  report: { describe: "crew report, fix report, review, review guide",
            retention: { fallback_days: 90, then: hide } }
rules:                      # ordered; the first match wins
  - { kind: proto, unit: folder, match: "*/artifacts/proto/*" }
  - { kind: brief, match: "*/artifacts/briefs/**" }
  - { kind: unsorted, unit: folder, match: "*/*/*/*" }   # an unknown folder is one item, not a thousand
  - { kind: unsorted, match: "**" }
roots:                      # folders outside the workspace root, registered in place as linked
  - { path: "~/squadrant/kb/<name>/raw", project: "<name>" }
```

- A module can declare a root of its own (#1336); any root can have a `skip` pattern. See [reference.md](../reference.md#workspace-catalog-1268).

- A file under `<project>/<kind>/` (the layout for new files) gets that kind without any rule.
- **decided:** an agent classifies only into existing kinds, or registers the item as unknown with a proposed kind; the proposal takes effect when the operator adds the kind to the file. The item waits in the inbox.
- A malformed file is an error that names the problem. Nothing falls back to defaults. `unsorted` is required and must be `keep`.
- A document whose kind is no longer in the file goes to the inbox with the old name as its proposed kind, and returns when that name does.
- The default file in the public repo is generic. Rules that name company projects live only in the file on the operator's machine.

**Starting kinds (decided):**

| Kind | Unit | Kept |
|---|---|---|
| `spec`, `plan` | file | always; a new version supersedes |
| `research` | file, or a folder with its pages | always; a new version supersedes |
| `proto` | folder | always; a new version supersedes |
| `source` | file or folder | always |
| `meeting` | file (the recorder's link goes in `meta.url`) | always |
| `link` | URL | always (a pointer); without this kind in the file a URL is `unsorted` |
| `decision` | file | always |
| `backlog` | file | always |
| `backup` | file or folder | always |
| `report`, `log` | file (a report with its screenshots: folder) | hidden from find after 90 days; file not deleted |
| `brief` | file | hidden from find after 90 days; file not deleted |
| `draft` | file | 90 days; then on the delete list |
| `tool` | folder `<project>/artifacts/tools/<name>/`, one item per tool | always |
| `live-check` | folder, one item per run | hidden from find after 90 days; file not deleted |
| `scratch` | file | 90 days; then on the delete list |
| `unsorted` | file or folder | not swept until classified |

**decided (2026-12-22):** the runs of a tool get a kind named after that tool, added when a tool first needs it; `live-check` is the first. `evidence` is no kind: it says what a document is used for, not what it is. Proof for a PR or task is found by `meta.pr` / `meta.task` on the document, and loose screenshots live in the folder of the report or run they belong to. A kinds file that still has `evidence` keeps working.

Every rule has a fixed-age fallback, because event-based retention gets dropped when nobody reports the event.

## 4. Commands (the only door to the catalog)

**decided (2026-12-20):** the old `squadrant workspace` command (a bridge to the Obsidian vault: `read`, `write`, `list`, `exists`, `mkdir`) is old and is replaced at once. Checked on develop @ 3b369362: nothing in `plugin/` or `packages/` calls those subcommands; three lines in `docs/reference.md` describe them; the `WorkspaceDriver` behind them is still used by `projection`, `init`, `doctor` and the daily-log code, so the driver stays. Not checked: scripts outside the repo.

| `squadrant workspace …` | Does |
|---|---|
| `new --kind K --project P --title T [--ext md]` | Prints the path a new file or folder should be written to (section 5) and creates the parent folder. |
| `add <path or url> [--kind] [--project] [--title] [--meta k=v] [--supersedes id] [--propose-kind name]` | Registers or updates an item. An unknown `--kind` is refused with the list of kinds. Prints the id. |
| `find <words> [--kind] [--project] [--body] [--all] [--json]` | Current items only; says how many superseded, expired or missing ones it left out. Each hit carries its kind's description. `--body` also searches file contents. |
| `show <id>` | The item, its events and its supersede chain. |
| `supersede <new> <old>` | Writes both directions in one step. Moves no file. |
| `close <id> / --pr N / --task T` | Starts the retention clock of the matching items. |
| `move <from> <to>` / `--list <file>` / `--undo <list>` | Moves files with their entries. A plan by default; `--apply` moves and writes an undo list. |
| `snapshot <id>` | Keeps a copy of the current content. |
| `scan [--dry-run] [--project P]` | Registers unregistered files by the rules, re-links moved files by hash, flags missing ones, re-classifies inbox items whose proposed kind now exists. Never edits a file. |
| `reconcile` | scan, then recomputes expiry, lists duplicates, refreshes the page and stores one summary line. Deletes nothing. |
| `sweep [--apply]` | Lists what is on the delete list with sizes. `--apply` deletes, only `managed` items, only from the operator's own terminal. |
| `kinds [--check <draft>] [--apply <draft> --checked <code>] [--replace old=new] [--json]` | Documents per kind and hits per rule. `--check` shows what a changed kinds file would do; `--apply` puts it in place with a backup, carries the documents of a renamed or merged kind over, and refuses new documents on the delete list unless their number is given. |
| `status [--json]` | Counts per kind and status, inbox size, proposed kinds, the last summary line. |
| `open` | Writes one self-contained HTML page (filter by project, kind, status; search box; inbox and delete list on top) and opens it. |

## 5. Where files go

- **decided:** existing files are registered in place. Nothing is moved.
- New files: `<project>/artifacts/<kind folder>/<feature>-<title>-<YYYY-MM-DD>.<ext>` under the workspace root; `new` prints the path.
- scan covers the projects named in the config plus the `roots` of the kinds file. Other folders at the workspace root are listed in the scan report, not scanned.
- Archiving is a status change, never a move.

## 6. How items get registered

1. A Claude Code `PostToolUse` hook on `Write` records every file a session writes under a root, with the session or crew as origin. It never touches the file and never blocks. When a new document stays unsorted it tells the session once per folder, with the commands to sort it or to propose a kind (`defaults.documentSuggestions: off` stops that).
2. `scan` catches the rest (files made by scripts through Bash, other agents).
3. A session that knows more (kind, title, PR, what it supersedes) says so with `add`; the skill tells it to.

Two skills: `workspace` (any session: new, add, find, supersede, close, snapshot; how to file a meeting or a link with the tools the session already has) and `workspace-tidy` (the pass of §7).

## 7. The periodic pass 

- **Daily, no agent:** the daemon's 60 s tick starts `squadrant workspace reconcile` as a separate process when the last run is older than 24 hours.
- **When it is worth it (the page and `status` say so at 25 documents to sort, or 5 in one folder), an agent with the `workspace-tidy` skill:** sort the inbox, fix kinds and rules, find missed supersedes (two current items of one kind on one topic), and give the operator one proposal with numbers before and after. After the answer it makes the agreed changes, `kinds.yaml` included, through `kinds --apply`. Files move only when the answer says so, with `move`.
- Deleting stays with the operator: `sweep --apply`.

## 8. Store

One SQLite file under `<workspace root>/.catalog/`, opened in WAL mode with a busy timeout: several sessions and the hook write at once, and bare appends to a shared file can interleave. `node:sqlite` is already used in the repo. Search is plain SQL over the item fields; body search reads the text files of the current items. That is enough at about two thousand items.

## 9. Left out on purpose (YAGNI)

- Physically moving the KB's `raw/` (it is registered in place through `roots`).
- Automatic copies before every edit (`snapshot` is a command).
- Fetching or saving a URL's content inside the module, and watching links (a session saves the content with its own tools and registers the file with `meta.url`).
- MCP tools, hooks for agents other than Claude (they are covered by scan).
- Full-text index, embeddings, a learned classifier, inode tracking, rebuilding the item table from the log.
- Its own repo: it starts as a package in the monorepo that imports nothing from the core. Whether it moves out later is open.

## 10. Checks

- After the first scan every file under a root is covered by an item (its own or its folder's) or skipped by a stated rule.
- scan and reconcile change no file: a hash listing before and after is identical.
- Running scan twice creates nothing new the second time.
- A file renamed with `mv` is re-linked by the next scan.
- Two `add` calls at the same moment both land in the event log.
- After `supersede`, `find` returns the new item and says one was left out.
- `sweep --apply` from an agent's shell deletes nothing.
- Tested on a copy of the workspace (`SQUADRANT_WORKSPACE_DIR`), then a `scan --dry-run` on the real one is shown to the operator before the first real scan.
