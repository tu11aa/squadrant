# Crew work environment: worktree recipes, cleanup and test toolkits (epic #1072)

Status: design agreed with the operator 2026-10-27 (side session). Child issues listed at the end.

## Why

In a real monorepo (pnpm + uv, a git submodule, gitignored per-service `.env` files, a shared local
Docker stack with per-service databases) crews spend a large part of each run preparing their
worktree by hand. Every crew rediscovers the steps through many Bash round trips, and each round trip
re-reads the whole context. On one project a fresh crew spent 4 of 14 minutes on bootstrap. Another
relearned it inside a 31-minute, 149-call run (27.8M cache-read tokens). A follow-up run that happened
to reuse a prepared environment took 14 minutes and 7M tokens. Live and smoke checks are the other big
cost: each crew writes its own harness.

Every project prepares a worktree differently, so squadrant should not hardcode the steps. Squadrant
provides a **convention plus skills**. The operator writes each project's steps once, with help from a
skill, and crews follow them.

## Decisions (operator, 2026-10-27)

1. **`crew spawn` is unchanged.** It creates the worktree and launches the crew as today. Squadrant
   runs no setup hook at spawn.
2. **The crew prepares its own worktree** by following the project's *worktree recipe* (markdown plus
   scripts). The crew prompt tells it where the recipe is. No agent hooks are needed.
3. **Recipes live in the squadrant workspace**, not in the project repo:
   `~/squadrant/workspace/<project>/worktree/`.
4. **Missing recipe → crew reports it, the captain asks the operator.** The operator works out the
   project's steps (or says the project needs none), helped by an authoring skill.
5. **Cleanup happens only at `crew close`**: the recipe's cleanup first, then the dirt check. The crew
   does not clean up before signalling done. After done the captain reviews and may send fixes, and a
   torn-down environment would have to be rebuilt.
6. **Test toolkits are optional, and squadrant nudges for them.** A shared smoke/live-check toolkit per
   project, plus per-feature add-ons when the project has large feature areas. The operator writes them
   with an authoring skill. Squadrant reminds the operator they exist because smoke tests are expensive
   in tokens.
7. **Prepared-environment reuse** is filed as a child and labelled `blocked`, blocked by #1064
   (`squadrant crew resume`, reopen a closed crew with its session).

## Non-goals and anti-goals

- No project-specific logic in squadrant. Steps live in the project's recipe scripts.
- No Claude-only surface. The recipe is plain markdown plus shell, and every crew template
  (`templates/crew.{generic,claude,opencode}.md`) references it the same way.
- No behavior change for a project without a recipe, except one blocked question per project (below).
- Anti-goal: a recipe that is prose the crew turns into ten Bash calls. The token saving comes from the
  crew running **one script call**, so recipes should be scripts, with the markdown kept for when and why.
- Anti-goal: symlinking a whole `node_modules` from the main checkout. In a workspace monorepo,
  `node_modules/@scope/<pkg>` points at the main checkout's package source, so tests would silently run
  the main checkout's code instead of the branch's. Install from the shared cache instead
  (`pnpm install --frozen-lockfile --offline` hardlinks from the store, and `uv sync` uses its global
  cache). The authoring skill says this. A project recipe may still link when it knows it is safe.

## The recipe

```
~/squadrant/workspace/<project>/worktree/
  RECIPE.md     when to prepare (e.g. skip for docs-only tasks), what prepare/cleanup do, known pitfalls
  prepare.sh    one call, run from the worktree root; idempotent
  cleanup.sh    one call, run by `crew close`; stops what carries no crew marker (containers, Tilt
                resources), undoes shared-resource changes; idempotent
  NONE          marker: the operator said this project needs no recipe (no more questions)
~/squadrant/workspace/<project>/tools/<toolkit>/README.md   optional test toolkits (shared + per feature)
```

**Where the scripts come from (operator, 2026-10-27).** Squadrant hardcodes no project steps. It ships
**templates** (`RECIPE.md`, `prepare.sh`, `cleanup.sh` skeletons with the checklist below as commented
sections) with the authoring skill. The skill copies them into `workspace/<project>/worktree/` and fills
them in with the operator for that project. Squadrant's own code only *calls* the files: the crew prompt
points at `prepare.sh`, and `crew close` runs `cleanup.sh` if it exists. Squadrant's built-in close steps
(dirt check, marker reap, worktree removal) stay as they are.

Scripts get the main checkout path and the worktree path, as env vars or arguments (the builder
chooses, and documents it in the authoring skill). A typical `prepare.sh` covers this checklist, which
the authoring skill walks through:

1. Submodules: init and check out the recorded sha (or a sha the brief names).
2. Dependencies: install from the shared cache. Do not symlink (see anti-goals).
3. Build the internal packages the code depends on (`dist`).
4. Clear stale build output (`tsbuildinfo`, old `dist`). This is what causes false type-check and test
   failures.
5. Code generation (ORM clients, API clients, i18n bundles).
6. Copy allow-listed gitignored files from the main checkout: `.env` files, local certs, config overrides.
7. Ports: never collide with the main checkout's running services.
8. Shared resources: a per-branch DB set and config applied with a recorded undo. Anything applied here
   or by the crew must have a matching step in `cleanup.sh`.
9. Git hooks (e.g. husky), if the project uses them.

`prepare.sh` ends with one summary line (ready, or the step that failed plus the log path), so the crew
reads one short result.

## Flows

**Spawn and prepare.**
1. `crew spawn` renders the recipe directory path into the crew prompt.
2. The crew's first steps, from the template:
   - If `RECIPE.md` exists, read it and run `prepare.sh` unless the recipe says this task can skip it.
   - If neither `RECIPE.md` nor `NONE` exists, `signal blocked` with one question: "No worktree recipe
     for `<project>`. Continue best-effort, or will the operator provide one?" The captain asks the
     operator and offers the authoring skill.
   - If `NONE` exists, go straight to work.
3. A failed `prepare.sh`: the crew tries to fix it within the task, and signals blocked with the failing
   step when it can't.

**Processes.** No new process registry. Every process a crew starts inherits `SQUADRANT_CREW_TASK_ID`,
and `crew close` already reaps by that marker (`reapCrewChildren`, `packages/core/src/crew-lifecycle.ts`).
The "crew kills itself" failure came from stopping by path pattern (`pkill -f <worktree>`,
`ps | grep | xargs kill`), which also matches the agent session. The fix is one template rule: stop a
process by the pid you recorded when you started it (or leave it to close), never by path or name.
Processes that don't carry the marker (Docker containers, Tilt-managed resources) belong to `cleanup.sh`.

**Close.**
1. The crew does **not** clean up before signalling done. Its environment stays up for review fixes.
2. `crew close` order (operator, 2026-10-27):
   1. Dirt check, still before any mutation (#649). Gitignored files (`.env`, `node_modules`, `dist`)
      already don't count as dirt, so cleanup does not need to run first. A refused close leaves the
      crew, the worktree and the environment untouched.
   2. Terminalize the task and close the pane.
   3. Reap marked processes (`SQUADRANT_CREW_TASK_ID`), as today.
   4. Run the project's `cleanup.sh` if it exists. It runs after the processes are gone, so undoing DB
      and config changes is safe. A failure is reported with its log path and does not block the rest.
   5. Remove the worktree, handling submodules, and **report loudly if removal fails**.

   **Deliberate keeps (operator, 2026-10-27).** Some things are left behind on purpose, so cleanup must
   never sweep blindly:
   - The template convention is *record, then undo exactly that*: `prepare.sh` and the crew append each
     shared-resource change to a manifest in the worktree (e.g. `.squadrant/env-manifest`, a DB set, an
     applied realm role, a started container). `cleanup.sh` undoes only manifest entries. Anything not
     recorded is left alone.
   - An entry marked `keep` is skipped, and close lists it under "kept".
   - `crew close --keep-env` skips `cleanup.sh`. `--keep-worktree` skips removal (the branch is kept as
     always).
   - `prepare.sh` also records every file it copied from the main checkout (path + hash) in the manifest.
   - **Env-change check at close.** Before any mutation (next to the dirt check), close looks for
     env-related changes: copied files that now differ from what was copied or from the main checkout,
     and manifest entries not yet undone (DB sets, applied config, containers). If it finds any, close
     stops and lists them with a suggestion: `--keep-env` / `--keep-worktree` to keep, or `--clean-env`
     to confirm the undo. The captain puts the list to the operator and does not decide alone. If the
     operator already gave the answer, the captain passes the flag on the first call. With nothing
     env-related found, close proceeds without asking.
   - Close always prints what it cleaned, what it kept, and what it could not remove.

   Current behavior (read 2026-10-27): removal failure only prints `(worktree remove failed …)` and
   close reports success. `git worktree remove` without `--force` always refuses a worktree with
   initialized submodules, so on a submodule repo almost every close leaves its worktree on disk, which
   likely explains much of the 41 GB.
3. Dirt rules (agent-neutral, in `packages/shared/src/lib/git-worktree.ts`):
   - A submodule gitlink moved to a sha that exists on the submodule's remote is known-safe. A submodule
     with unpushed commits or dirty files still blocks.
   - The copied brief file (#870, crew close blocks on its own brief file) joins
     `SQUADRANT_GENERATED_PATHS`.
   - The refusal always prints a reason per file (untracked / modified / submodule has unpushed commits).
   - `git worktree remove` refuses a worktree with initialized submodules unless forced. Close must
     handle that once the dirt rules above have passed (builder's call how: deinit, then remove).

**Test toolkit nudge.** When the captain sees a crew build its own live or smoke harness, or a project
has a recipe but no `tools/`, it mentions the toolkit option to the operator once and offers the
authoring skill. Optional, never blocking.

## Child issues to file

Labels: `enhancement` unless noted. Parent: #1072.

| # | Title | Scope | Priority |
|---|---|---|---|
| 1 | Worktree recipe convention + crew template steps | Recipe dir layout; `crew spawn` renders the recipe path into all crew templates (and the AGENTS.md projection); template steps prepare / missing-recipe blocked / `NONE`; the stop-by-recorded-pid rule; reference.md section | **P1, first slice** |
| 2 | `crew close`: run recipe cleanup + dirt rules | New close order (dirt check → terminalize/pane → reap → `cleanup.sh` → remove); env-change check that stops and suggests keeping; `--keep-env` / `--keep-worktree`; cleaned/kept/not-removed report; submodule gitlink rule; brief file (#870); per-file reasons; submodule-aware worktree removal that fails loudly | **P1, first slice** (parallel with 1) |
| 3 | `worktree-recipe` authoring skill | Portable skill plus the `RECIPE.md` / `prepare.sh` / `cleanup.sh` templates: scan the repo (package manager, submodules, gitignored env files, compose files), walk the checklist with the operator, draft `RECIPE.md` / `prepare.sh` / `cleanup.sh` into the workspace; captain template offers it on a missing-recipe question | P2 |
| 4 | Test toolkit authoring skill + captain nudge | Portable skill to draft a shared smoke/live-check toolkit and per-feature add-ons under `workspace/<project>/tools/`, with recorded-pid process control and undo for anything applied; captain nudge rule. Cross-link #948 (portable test-discipline skill, `optimize` mode) | P3 |
| 5 | `squadrant worktree list` / `gc` | Per worktree: branch merged/pushed/unpushed, dirty, live crew, last use; `--size` opt-in; `gc` dry-run by default, removes only merged + clean + no live crew on confirm | P4 |
| 6 | Prepared-environment reuse for follow-up runs | Reopen a work track in its prepared worktree; `prepare.sh` gets a fresh/reuse mode. Label **`blocked`**, blocked by #1064 (crew resume) | P5, blocked |

No process-registry child: the existing `SQUADRANT_CREW_TASK_ID` reap plus the template rule cover it
(see Processes).

**First slice:** children 1 and 2, as two parallel crews. A good live test: a captain of a real
monorepo writes the first recipe by hand from its existing toolkit, then spawns a crew on a dev daemon
build.

## Left to the builder

- How the recipe path and main checkout path reach the scripts (env vars vs arguments).
- Exact template wording, kept short. The template tells the crew where to look, and the recipe says
  what to run.
- How close deinits submodules before removal.
- Whether the missing-recipe question is skipped for crews spawned `--shared` (no worktree), which seems
  right.
