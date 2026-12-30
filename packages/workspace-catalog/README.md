# @squadrant/workspace-catalog

The document catalog behind `squadrant workspace` and the dashboard's Documents tab (#1268). For users: [reference](../../docs/reference.md#workspace-catalog-1268). Why it is built this way: [design](../../docs/specs/2026-12-20-workspace-module-design.md).

Imports `@squadrant/shared` and `js-yaml`, nothing else from the monorepo.

| File | Holds |
|---|---|
| `store.ts` | `.catalog/catalog.db`: items, the event log, a key/value state table |
| `kinds.ts` | `kinds.yaml`: defaults, parsing, and `classify` (path → kind) |
| `fingerprint.ts` | how a file or folder is recognised after a move |
| `catalog.ts` | one document at a time: add, find, features, show, supersede, close, snapshot, new path |
| `filing.ts` | copies a document someone hands over into its place, and Undo |
| `move.ts` | moves files with their entries, undo lists, where an old path leads |
| `turn.ts` | what a session left in the workspace since its last turn end |
| `scan.ts` | the whole disk against the catalog |
| `retention.ts` | expiry, `reconcile`, `sweep`, `status` |
| `page.ts`, `page-client.ts`, `panel.ts` | the Documents page and its `DashboardPanel` |
| `page-settings.ts` | the Settings view of that page, and its dialogs |
| `actions.ts`, `page-actions.ts` | what the dashboard's page may change, and its dialogs (the page on disk gets none of it) |
| `preview.ts` | the glance at a file shown in the drawer and the sort dialog |
| `kinds-change.ts` | changing `kinds.yaml` with its documents: checking a whole draft and putting it in place |
| `kinds-edit.ts` | the dashboard's changes of `kinds.yaml`: line edits, read again before they count |

The CLI adds the command (`commands/workspace.ts`), the Claude hooks (`lib/workspace-hook.ts`) and the daemon's daily pass (`lib/workspace-tick.ts`).

## Rules to keep

- Only `sweep` with `apply` on a terminal removes a catalogued file. Only `move.ts` moves one, and always writes the undo list first. `undoFiling` moves a copy it just filed to `.catalog/undone/`. Nothing else edits, moves or deletes one.
- Only `scan` and `reconcile` may create `catalog.db`. Everything else checks `catalogExists()` first.
- `kinds.yaml` belongs to the operator: it changes only when they ask, always through `applyKinds` (backup kept), and a mistake in it is an error, never a silent default.
- A file's text reaches a page only escaped, and a catalogued file never runs with the dashboard's origin.
- A change to the tables or to the `kinds.yaml` format must still open a catalog made by an earlier build, with a test that proves it.
- `panel.ts`: `summary()` runs every few seconds; keep it cheap.

## Tests

```bash
pnpm vitest run packages/workspace-catalog
```

To try it by hand, set `SQUADRANT_WORKSPACE_DIR` and `SQUADRANT_CONFIG` to a temp folder first.
