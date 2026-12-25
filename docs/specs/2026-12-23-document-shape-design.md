# Document shape: where a document goes, and who makes sure

Decided by the operator on 2026-12-22 and 23, for the workspace module (#1268). It refines the [module design](2026-12-20-workspace-module-design.md). How to use it: [reference](../reference.md#workspace-catalog-1268).

## The problem

Agents chose folders from memory. In 14 days a third of the new documents (156 of 491) were made in ways the `Write` hook does not see, the same kind of document lived in up to five folders, and a whole folder counted as one document hid hundreds of files from search.

## The shape

```
<project>/artifacts/<kind folder>/<feature>-<title>-<YYYY-MM-DD>.<ext>
demo/artifacts/reports/order-list-speed-check-2026-12-23.md
demo/artifacts/plans/order-list-order-of-work.md          a living document: no date
demo/artifacts/live-check/order-list-2026-12-23/          a folder kind: one run is one document
```

- Project and kind come from the path, the feature from the start of the file name, matched against a short list per project. The operator looks for a document by those three together.
- A document that is about more than one feature has the others as a tag in the catalog; the file keeps its name.
- Living documents (plans, trackers, decision logs, tools) have no date.
- Squadrant's own state (`handoff.json`, `inbox/`, the session registry) stays outside `artifacts/`.
- Old names are not renamed; the default rules keep reading the older folder names.

## Kinds

All kinds are defaults in the code; `kinds.yaml` stays the operator's file. A kind states its folder, what one document of it is, and one line that says what it is for.

| Group | Kinds | Kept |
|---|---|---|
| Plans and designs | spec, plan, research, proto | for good |
| Work output | brief, report, log | hidden from search after 90 days, never deleted |
| | backlog | for good |
| | draft | on the delete list after 90 days |
| Records | decision, meeting, source, link, backup | for good |
| Tools | tool | for good |
| | live-check | hidden after 90 days |
| Short-lived | scratch | on the delete list after 90 days |

Since #1338 the default groups go by time (before the work, after the work, from outside, throwaway, tools), and reviews and review guides are their own kind, `review`.

Why briefs are no longer deleted: a record is read again later, to look up why something was done. Only text that was pasted elsewhere (draft) and throwaway files (scratch) go.

## Who makes sure

1. **One place to ask.** `workspace new` answers the path. Skills, templates and scripts name no folder; they ask. A module of squadrant that saves a document asks too, and a new kind is one line in the default kinds.
2. **Told once.** At session start a captain, crew or side session, or a plain session inside a project folder (#1339), gets the command, the kinds and the project's features in three lines. The `workspace` skill has the rest.
3. **Checked twice.** The `Write` hook records what a session writes. At the end of a turn a second hook looks for documents that came another way; if one has no place, the session is asked once.
4. **Never in the way.** A save is never refused, a session can always stop, every error lets it go on.
5. **Repairable.** `workspace move` moves a document with its entry and writes an undo list; the old path keeps working. The filing log says what went where.

## Outside places

Folders of other tools are listed as `roots:` and shown where they are, with a badge (`from`). Squadrant never moves or deletes anything in them.

## Decided against, or later

- Counting visits, a different keeping time per project, a second configuration file, a tool for saving over MCP.
- Later: recording files a prompt mentions, dated copies of links, a proposal to register an unknown outside folder.

## Choices made while building

- An explicit rule wins over a kind's home folder, so a rule for one place inside it works; only the "unsorted" rules come after the homes.
- A date in front of a file name is skipped when the feature is read, so documents with the older naming have a feature too.
- A new document belongs to the session whose transcript names it, because several sessions write in one project at the same time. A file that no transcript names waits for the daily scan.
- The question at a turn end comes from its own hook command. The lifecycle hook beside it reports the turn end unchanged, so the captain gets a crew's report before the crew sorts its files, not after.
- Names of documents inside a folder item are kept in the existing key/value table (at most 300 per folder), so the database did not change.
