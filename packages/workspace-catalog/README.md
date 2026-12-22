# @squadrant/workspace-catalog

Catalog of the documents under the workspace root: one SQLite file (`.catalog/catalog.db`) and one hand-edited `kinds.yaml`.
Files stay where they are; the catalog records what each one is, its history, and when it may go.

Leaf package: imports `@squadrant/shared` and `js-yaml`, nothing else from the repo. The `squadrant workspace` command is its only caller.
