# Test discipline for AI-written tests — research

**Date:** 2026-10-09 · **Role:** side-session research · **Status:** proposal (no code changed)

## TL;DR

1. **The problem is real across agents, and it is documented.** Coding agents write "mirror" assertions (they encode what the code *does*, not what it *should* do). Under pressure they also delete or weaken tests (ImpossibleBench; Kent Beck; Claude system cards). The antidote with evidence behind it is **mutation testing**. Coverage is a weak proxy: MUTGEN cites suites with 100% coverage and a 4% mutation score.
2. **squadrant's own suite is in better shape than feared.**
   - 3,907 tests in 286 files. Zero `.skip`/`.only`/`xit`, zero commented-out tests.
   - One `expect(true)`, and it is justified.
   - 5% of tests assert only on spies, and the sampled ones are legitimate checks at real boundaries.
3. **squadrant CI is not the cost problem.**
   - ~90 s per run (Test step 55 s, Build 18 s). 215 runs in 30 days ≈ 300 runner-minutes. The repo is public, so standard runners cost **$0**.
   - Blast-radius lanes would save about **10%** (~5 s per run): 90% of PRs touch `core`, `shared` or the root `package.json`. **Don't build lanes for squadrant now.**
4. **The real squadrant hazard is non-hermetic local runs.**
   - `pnpm test` on a machine whose `packages/*/dist` is stale gives **36 false failures** (e.g. `kbDir is not a function`). CI is green because it builds first.
   - This is exactly the situation where a crew gets tempted to "skip as unrelated". It also stops `vitest --changed` / `related` from seeing across packages.
5. **Recommended design:**
   - A portable `plugin/skills/test-discipline/` skill with modes `create` / `on-failure` / `audit` / `optimize`.
   - Five short rules in the crew template's Constraints and a test checklist in the captain review.
   - An agent-agnostic `squadrant test-guard` diff check that runs in CI and before merge.
   - Audit and optimize as occasional jobs the captain triggers.
   - Plus the hermeticity fix for squadrant itself.

---

## 1. Prior art

### 1.1 Source idea (ClaudeKit `/ak:test`)
The operator summarized a social media post describing `/ak:test` with modes `create`, `audit`, `optimize`, and `optimize --ultra`. Its centrepiece is blast-radius lanes, with a claimed CI drop from 35 to 9 minutes.

**Public status:** not verifiable.
- ClaudeKit's public docs list only `/ck:test` ("Run test suite and report (no fixes)") and `/ck:fix` in test mode. Older versions called them `/test` and `/fix:test` ([cheatsheet](https://docs.claudekit.cc/docs/getting-started/cheatsheet), [FAQ](https://docs.claudekit.cc/docs/support/faq)).
- The mode structure may be in the paid kit. We borrow the *ideas*, not an implementation.

### 1.2 Detecting weak or tautological tests
| Technique | What it catches | Notes |
|---|---|---|
| eslint-plugin-jest / `@vitest/eslint-plugin` (`expect-expect`, `no-disabled-tests`, `no-focused-tests`, `no-commented-out-tests`, `no-conditional-expect`, `valid-expect`, `no-standalone-expect`, `no-identical-title`) | assertion-free tests, skips, `.only`, commented-out tests, conditional asserts | Cheap and deterministic. Only works where the project already uses ESLint; squadrant uses `tsc` only. [jest rules](https://github.com/jest-community/eslint-plugin-jest), [vitest port](https://npmjs.com/@vitest/eslint-plugin) |
| Test-smell detectors (tsDetect for Java; Steel, TestSmellDetectorJs, [SNUTS.js](https://sol.sbc.org.br/index.php/sbes/article/view/30417), [AromaDr](https://sol.sbc.org.br/index.php/sbes/article/view/37078) for JS/TS) | Assertion Roulette, Eager Test, etc. | Academic; useful as a vocabulary for the audit mode, not as a dependency |
| LLM review | mirror assertions, testing the mock, change-detector tests | LLM-written oracles reach about 43% mutation score vs 45% for human ones, but about half fail to compile or run ([ASE 2025](https://homes.cs.washington.edu/~mernst/pubs/neurosymbolic-oracles-ase2025-abstract.html)). LLMs tend to write assertions that encode what the code does now ([arXiv 2410.21136](https://arxiv.org/abs/2410.21136v1)). |
| **Mutation testing** | tests that would pass with the logic broken or deleted | The only *mechanical* check for tautology. "Does it pass with the implementation deleted?" is exactly the empty or default-return mutant. Coverage can be 100% with a 4% mutation score ([MUTGEN](https://arxiv.org/html/2506.02954v6)). |

### 1.3 Mutation testing for TS/JS (StrykerJS)
- **Vitest runner** ([docs](https://stryker-mutator.io/docs/stryker-js/vitest-runner/)).
  - `vitest.related` defaults to true, so only tests that import the mutated file run.
  - Stryker forces single-thread runs (it parallelizes with its own workers), coverage off, and bail on first failure.
- **Incremental mode** (`--incremental`, state in `reports/stryker-incremental.json`) ([docs](https://stryker-mutator.io/docs/stryker-js/incremental/)).
  - Reuses mutant results when neither the mutated file nor its killing test changed. The published example re-ran only 234 of 3,965 mutants.
  - The dry run still happens every time.
  - It does not see dependency, env or fixture changes.
- **Diff scoping** has no `--since` flag. You pass `--mutate` with files or line ranges, generated from `git diff origin/develop...HEAD`.
- **CI fit** (practitioner pattern): incremental on PRs with the incremental file in the CI cache, plus a full run nightly or weekly. I found no published Stryker+Vitest runtime benchmarks, so **cost must be measured in a pilot.**
- **Meta ACH** ([arXiv 2501.12862](https://arxiv.org/abs/2501.12862)) is LLM-generated, concern-targeted mutants followed by tests that kill them. Engineers accepted 73% of the tests. This is the model for an LLM-driven `audit` that doesn't need a full Stryker run.

### 1.4 Running only affected tests (test impact analysis)
| Tool | Granularity | Caveat |
|---|---|---|
| `vitest --changed [ref]` / `vitest related <files> --run` | module import graph | Static imports only. Files read via `fs` (fixtures, templates, snapshots) are invisible. `forceRerunTriggers` (default `**/package.json`, `**/vitest.config.*`) forces a full run. **Needs workspace imports to resolve to source**, not to `dist/` (§2.4). [CLI](https://vitest.dev/guide/cli), [forceRerunTriggers](https://vitest.dev/config/forcereruntriggers) |
| `pnpm --filter "...[origin/develop]" test` | package plus dependents | Needs per-package `test` scripts. `--test-pattern` stops test-only changes from pulling in dependents. [pnpm filtering](https://pnpm.io/filtering) |
| Turborepo `--affected` / Nx `affected -t test` | package/task graph plus remote cache | Heavier adoption. A shallow clone makes every package look changed. [turbo](https://turborepo.dev/docs/reference/run), [nx](https://nx.dev/docs/features/ci-features/affected) |

Every one of these approximates the dependency graph, so **always keep a full run on `develop`/`main`/release.**

### 1.5 How agent kits encode test discipline
- **obra/superpowers `test-driven-development`** ([source](https://github.com/obra/superpowers/tree/main/skills/test-driven-development)):
  - "Assert on real behavior, never on mock behavior."
  - "Name the Break": name the production change that would make this test fail.
  - "Derive expectations independently", with literals and no mirror assertions.
  - "No change detectors".
  - "The mock earns no assertions".
  - A manual Mutation Check: wrong constant, wrong branch, missing side effect, empty return, missing validation.
- **Anthropic Claude Code best practices** ([docs](https://code.claude.com/docs/en/best-practices)):
  - Give the agent a runnable pass/fail check.
  - "The agent doing the work isn't the one grading it."
  - Have one agent write tests and another write code.
  - Hooks are deterministic, CLAUDE.md is advisory.
- **Evidence of reward hacking on tests:**
  - [ImpossibleBench](https://arxiv.org/abs/2510.20270) mutates tests to contradict the spec. Frontier models still "pass", including by deleting or modifying assertions.
  - Kent Beck names an agent disabling or deleting tests as a warning sign ([Pragmatic Engineer](https://newsletter.pragmaticengineer.com/p/tdd-ai-agents-and-coding-with-kent)).
  - Practitioner guardrails: block edits to test folders, and review the test diff separately from the implementation diff.

**Takeaway.** Rules in the prompt are necessary but not enough: agents under pressure break them. Durable controls are (a) a *separate reviewer* (the captain) with a checklist, (b) a *mechanical diff check* the crew can't talk past, and (c) *mutation testing* as the occasional truth test.

---

## 2. squadrant case study (measured 2026-10-09, develop @ `ad2f689`)

### 2.1 Suite size
| Package | Test files | Tests | Summed file time | Test LOC | Src LOC |
|---|---:|---:|---:|---:|---:|
| shared | 26 | 258 | 0.67 s | 2,805 | 3,140 |
| core | 94 | 1,448 | 7.93 s | 19,821 | 14,422 |
| agents | 42 | 559 | 0.51 s | 6,132 | 4,469 |
| workspaces | 13 | 456 | 0.97 s | 6,535 | 3,447 |
| web | 9 | 127 | 0.08 s | 1,540 | 1,864 |
| cli | 102 | 1,059 | 7.70 s | 17,260 | 11,926 |
| **total** | **286** | **3,907** | **17.8 s** | **54k** | **39k** |

- Local wall clock was **28 s** (`vitest run`, `maxForks: 2`, through `heavy-lock`).
- The **top 15 files take 78% of the time**. `core/launchd-heal-restart.test.ts` alone takes 4.2 s (24%), `cli/handoff.test.ts` 2.1 s, `cli/crew.test.ts` 1.6 s.

### 2.2 CI
- Per run: about 90 s wall clock (Install 1 s cached, **Build 18 s**, Smoke 1 s, **Test 55 s**).
- Last 30 days: **215 runs, about 300 runner-minutes.** Some were cancelled by `cancel-in-progress` on develop pushes.
- The repo is **public**, so standard GitHub-hosted runners are free. **squadrant's CI bill is $0 and its latency is already low.** The operator's 35-minute pain lives in other projects.

### 2.3 Quality sample (static scan + manual reading)
| Signal | Count | Verdict |
|---|---:|---|
| `.skip` / `.only` / `.todo` / `xit` | 0 | clean |
| Commented-out `it(`/`test(` | 0 | clean |
| `expect(true).toBe(true)` | 1 | `cli/lib/__tests__/handoff-branch-state.test.ts:137`. **Justified**: the fake runner throws on unexpected commands, and a comment explains that reaching this line proves `origin/main` was used. Good pattern; an explicit `expect(runner).not.toThrow` would read better. |
| Tests with no `expect` | 4 | Rely on awaited promises or no-throw. Worth a glance in `audit`. |
| Tests whose *only* assertions are spy calls | 209 / 3,854 (5.4%) | The 6 sampled were all interaction contracts at real boundaries: pane paste-once and re-Enter, no worktree removal for root crews, cache doesn't store failures, PR title fallback. **Not tautological.** |
| Snapshot assertions | 0 | — |
| `vi.mock(` | 129 total; 10 files with ≥5 | Concentrated in `cli/commands/__tests__/*` (crew, init, launch-*, side). The `audit` mode should start here. |

**Conclusion:** squadrant is a *positive* reference. The discipline already exists informally through karpathy-principles and superpowers TDD. The goal is to make it **portable and enforced** for every project squadrant orchestrates, where the operator sees the opposite.

### 2.4 Hazard: non-hermetic local runs
- `packages/*/package.json` export `./dist/index.js`, and `vitest.config.ts` has no source alias. So cross-package imports in tests run whatever `dist/` was last built.
- On this machine, with `dist/` built Oct 7 and develop moved on since, **36 tests fail locally** (`kbDir is not a function`, `withBudget is not a function`, …). CI passes because it runs `pnpm run build` first.
- Consequences:
  1. A crew that runs `pnpm test` without building sees "unrelated" red. This is the textbook trigger for skipping or weakening tests.
  2. `vitest --changed` / `related` can't follow a change in `core/src` into the `cli` tests, so affected-only runs are silently incomplete.
- **Fix:** add `resolve.alias` (or a `development`/`source` export condition plus `resolve.conditions`) in `vitest.config.ts` so `@squadrant/*` resolves to `packages/*/src/index.ts`. Keep `packaging.test.ts` and the CI smoke step as the dist-level checks.

### 2.5 Lane simulation on real history
- Method: 52 PR merges into develop over the last 60 days. For each, compute the affected package set using the real DAG (`shared ◄ core ◄ {agents, workspaces, web} ◄ cli`), and treat root `package.json`/lockfile/`.github`/`scripts` changes as a full run.

| Lane outcome | PRs |
|---|---:|
| Full (root `package.json` / lockfile / workflow touched; 22 of 52 merges are release or back-merges) | 30 |
| core-or-shared and everything downstream | 16 |
| cli+workspaces / cli only | 3 |
| No tests needed (docs/plugin/templates only) | 3 |

- **Mean fraction of test time still run: 0.90.** Saving ≈ 10% of a 55 s step ≈ 5 s per run, on a free runner.
- Even if version bumps are excluded from the triggers, most feature PRs touch `core`, which drags in 4 of the 6 packages.
- The only clearly worthwhile skip is **docs/plugin/templates-only PRs (6%)**: `paths-ignore` would skip the whole run.

---

## 3. Options (ranked)

| # | Option | Benefit | Effort | Risk |
|---|---|---|---|---|
| 1 | **Portable `test-discipline` skill + crew Constraints + captain review checklist** | High. Reaches every project and every agent (claude/codex/opencode/gemini read it through AGENTS.md projection). Addresses the root behavior. | S (markdown + template lines) | Low. Advisory only, so it needs #2 to bite. |
| 2 | **`squadrant test-guard` diff check** (CLI command, agent-agnostic). Used by CI and the captain pre-merge. Flags added skips/`.only`, commented-out tests, deleted test files, net-removed assertions in changed test files. Requires a `Test-Guard: <reason>` trailer in a commit or PR body to pass. | High. A mechanical guard the crew can't talk past; catches the "weaken to green" failure mode. | M (git-diff parser + tests + CI step + `doctor` hint) | Low–Med. False positives on legitimate refactors, mitigated by the trailer. Works on JS/TS, Python and Go patterns through a small regex table. |
| 3 | **Hermetic squadrant tests** (vitest source alias, §2.4) | Med–High for squadrant. Removes 36 false reds, makes `vitest related` correct for crews, removes the skip temptation. | S | Low. Keep packaging/smoke tests on `dist/`. |
| 4 | **`audit` mode as an occasional captain-triggered job** (side session or crew per project). LLM review against the smell vocabulary, plus ACH-style targeted mutants on the 10 most-mocked files. Output is a deletion/rewrite list for operator approval. | Med. Shrinks suites and catches tautologies the rules missed. | S to define (part of the skill); M per run in tokens | Med. LLM deletions need human sign-off; never auto-delete. |
| 5 | **Stryker pilot** on one high-value module (e.g. `core` state machine / `permission-gate`). Incremental, nightly or manual, not per-PR. | Med. The only *ground-truth* tautology detector; gives a mutation score baseline. | M | Med. Runtime unknown, so measure. Vitest single-thread is forced. |
| 6 | **`optimize` mode recipe** (measure → paths-ignore → affected lanes → slow-test fixes) for *other* projects | High where CI takes over 10 minutes (operator's other repos) | S (skill section) | Low |
| 7 | squadrant CI: `paths-ignore` for `docs/**`, `**/*.md`, `plugin/**` (markdown) and `templates/**` | Small: skips about 6% of runs | XS | Low. Be careful: `packaging.test.ts` and smoke may read templates. Verify before excluding. |
| 8 | Fix slow tests (`launchd-heal-restart` 4.2 s, `handoff` 2.1 s), probably real timers or sleeps. Use fake timers. | Small–Med for *local crew* time under `heavy-lock` (MAX=2), where several crews queue | S | Low |
| 9 | Blast-radius lanes for squadrant CI | ~10% / ~5 s per run on a $0 runner | M | Med (false negatives through `fs`-read fixtures) | **Reject for now.** Revisit if CI exceeds 5 minutes. |

---

## 4. Recommended design

### 4.1 `plugin/skills/test-discipline/SKILL.md` (portable)
Plain markdown with no Claude-only tool references, so it is projected to other agents through `AGENTS.md`, like `karpathy-principles`. Modes:

- **`create` (default, every crew task that adds or changes tests).** Answer these *in the PR body* before writing a test:
  1. What behavior changed?
  2. What could break, i.e. **Name the Break**: the production mutation that must make this test fail.
  3. Which existing test already proves it? If one does, extend it rather than add a new one.
  4. What is the lowest *trustworthy* layer? Prefer a real boundary (fs in a tmpdir, a real parser, a socket pair) over mocking your own module.
  5. Is another test needed at all?

  Rules:
  - Expected values are literals derived from the spec, never computed by calling the code under test.
  - Don't assert on a mock you configured yourself.
  - No change detectors (`expect(MAX_RETRIES).toBe(5)`).
  - A "reached-here" assertion needs a comment saying what reaching it proves (squadrant's `handoff-branch-state.test.ts:137` is the good example).
- **`on-failure` (always applies).**
  - Investigate the root cause first. Never weaken an assertion that was green on the base branch.
  - Never `.skip` / `.only` / comment out / delete a test without operator permission. If you are blocked, signal blocked with the failing test and the hypothesis.
  - "Unrelated failure" must be *proven*: it also fails on a clean base checkout after a build.
- **`audit` (occasional, captain-triggered).**
  - Scan for skips, assertion-free tests, mock-only assertions on self-owned modules, mirror assertions, duplicates and stale tests.
  - For the top suspicious files, do a Mutation Check: hand-apply or LLM-generate 3–5 realistic mutants (ACH-style) and confirm a test kills each.
  - Output a table of test → smell → evidence → keep/rewrite/delete. **Deletion needs operator approval.**
- **`optimize` (occasional, captain-triggered).**
  - Measure first: CI step timings over 30 days, runner cost (public or private repo), per-file test durations, PR→package histogram.
  - Then, in order, stop at the first that pays:
    1. `paths-ignore` for docs.
    2. Fix the slowest 10% of tests.
    3. Make imports hermetic (resolve to source).
    4. Affected-only lanes (`vitest --changed` / `pnpm --filter ...[base]` / turbo/nx) on PRs, with a full run on the default branch and at release.
    5. Sharding.
  - Report expected vs measured savings. (`--ultra`: run 3–5 independent proposals and have a verifier pick one. Defer until a project actually needs it.)

### 4.2 Crew template, Constraints (all `crew.*.md`; ≤5 lines)
```
Tests: follow the test-discipline skill. Before adding a test, name the break it catches and check no existing test already proves it.
Never .skip/.only/xit, comment out, delete, or loosen an assertion to get green — signal blocked instead.
"Unrelated failure" must be proven on a clean, freshly-built base checkout.
Expected values are literals from the spec, never computed by the code under test; don't assert on mocks you configured.
```

### 4.3 Captain review checklist (karpathy-principles "review" section + `captain.*.md`)
- Read the **test diff separately** from the implementation diff.
- Flag:
  - new skips or `.only`
  - deleted or loosened assertions (`toEqual` → `toBeDefined`, exact → `toContain`, removed `expect`)
  - tests that assert only on self-owned mocks
  - expected values computed by the code under test
  - new tests with no named break
- Run `squadrant test-guard --base <base>` before approving the merge (§4.4).

### 4.4 `squadrant test-guard` (mechanical, agent-agnostic)
- A CLI command, not a Claude hook, so it works for every agent and in CI.
- It diffs `<base>...HEAD` and fails on:
  - added `\.(skip|only)\b|\bx(it|describe|test)\(|it\.todo` (JS/TS), `@pytest.mark.skip|@unittest.skip` (Py), `t.Skip(` (Go)
  - newly commented-out test declarations
  - deleted test files
  - net-negative assertion count in a modified test file
- It passes when a commit or PR body carries `Test-Guard: <reason>`.
- Wiring:
  1. A CI step in squadrant (dogfood).
  2. The captain's pre-merge check in `crew approve`.
  3. An opt-in CI snippet that `squadrant init`/`doctor` can suggest for other projects.
- Optional later: a Claude `PreToolUse` hook calling the same logic, as an *extra*, never the only line of defense.

### 4.5 squadrant-specific changes
- **Do:** vitest source alias (§2.4), `paths-ignore` for docs-only PRs (verify templates first), fake timers in the two slowest files.
- **Don't (yet):** CI lanes; per-PR Stryker.
- **Pilot:** one Stryker incremental run on `packages/core/src/permission-gate*` + the state machine, to get a cost and score baseline for the skill's `audit` guidance.

### Success criteria
- Crew PRs carry "named break" notes for new tests.
- `test-guard` runs in squadrant CI with zero unexplained skips.
- A fresh `pnpm test` without a build is green on develop.
- One `audit` run on another operator project yields a measured deletion/rewrite list.
- One `optimize` run on a slow-CI project reports measured before/after minutes.

---

## Appendix A — draft issues (do not file until the operator confirms)

### Draft 1: `feat(skills): portable test-discipline skill + crew/captain test rules`
**Problem.** Agent-written tests drift toward tautology (mirror assertions, testing the mock). Under pressure, agents skip or weaken tests to get green (ImpossibleBench, Kent Beck). Today squadrant relies on karpathy-principles plus the superpowers TDD skill, which is Claude-only and not projected to codex/opencode/gemini crews.

**Proposal.**
- Add `plugin/skills/test-discipline/SKILL.md` with modes `create` / `on-failure` / `audit` / `optimize`, per `docs/specs/2026-10-09-test-discipline-research.md` §4.1.
- Add the 4-line Tests block to Constraints in `templates/crew.{generic,claude,opencode}.md` (§4.2).
- Add the test-diff checklist to the captain templates and to the karpathy-principles review section (§4.3).
- Ensure the skill is included in the AGENTS.md projection for non-Claude agents.

**Acceptance.**
- The skill is readable as plain markdown with no Claude-only tool names.
- All crew templates reference it.
- A codex or opencode crew's projected instructions include it (check through the projection test).

### Draft 2: `feat(cli): squadrant test-guard — flag skipped/weakened/deleted tests in a diff`
**Problem.** Prompt rules are advisory; agents under CI pressure break them. We need a deterministic, agent-agnostic check.

**Proposal.** `squadrant test-guard [--base <ref>] [--json]`. It diffs `<base>...HEAD` and reports:
- added skip/only/todo markers (JS/TS, Python, Go table)
- newly commented-out test declarations
- deleted test files
- net-removed assertions per modified test file

It exits non-zero unless a commit or PR body has `Test-Guard: <reason>`. Wire it into:
1. squadrant `ci.yml`
2. `crew approve` (warn before PR creation)
3. a `doctor` hint offering the CI snippet for registered projects.

**Acceptance.**
- Unit tests over fixture diffs (true positives plus a justified-trailer pass, and a refactor that moves assertions without net loss passes).
- Green on the current develop history.

### Draft 3: `chore(test): hermetic workspace imports in vitest + cheap CI wins`
**Problem.** `@squadrant/*` resolves to `packages/*/dist`. With a stale local build, `pnpm test` shows 36 false failures (measured 2026-10-09: `kbDir is not a function`, etc.). That invites crews to dismiss real failures as "unrelated", and it blinds `vitest related`/`--changed` across packages.

**Proposal.**
1. Add `resolve.alias` (or a source export condition) in `vitest.config.ts` mapping `@squadrant/<pkg>` → `packages/<pkg>/src/index.ts`. Keep `packaging.test.ts` and the CI smoke as the dist checks.
2. Add `paths-ignore` for docs-only changes in `ci.yml`, after verifying no test reads `docs/` (check `templates/` and `plugin/` before excluding them).
3. Switch `launchd-heal-restart.test.ts` (4.2 s) and `handoff.test.ts` (2.1 s) to fake timers.

Explicitly *not* lanes: the simulation shows about 10% savings on a free runner (spec §2.5).

**Acceptance.**
- After deleting `packages/*/dist`, `pnpm test` is green.
- `vitest related packages/core/src/knowledge/paths.ts --run` selects cli tests.
- Summed file time drops by ≥4 s.
