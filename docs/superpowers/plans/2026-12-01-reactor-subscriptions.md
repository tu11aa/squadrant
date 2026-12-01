# Reactor Subscriptions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Projects subscribe to other repos' GitHub PR events. Each repo is polled once per tick into a shared per-source pool, and every project reads that pool through its own cursor, with a delivery receipt.

**Architecture:** `packages/cli/src/lib/reactor/` replaces `github-reactor.ts`. Sources run **out of process**: the daemon spawns `dist/reactor-github.js` per poll (stdin `{source, topics, live, state, config}` → stdout `{events, state}`, 120 s timeout), and `execSource` adapts that to `ReactorSource.poll`. The GitHub source keeps today's change detection. `pool.ts` owns the append-only JSONL pool. `delivery.ts` owns per-project cursors, the receipt and rendering. `tick.ts` orchestrates, and `migrate.ts` imports v1 state.

**Tech Stack:** TypeScript (ESM), Node fs, `gh` CLI via `execFile`, vitest.

**Spec:** `docs/specs/2026-12-01-reactor-subscriptions-design.md`

## Global Constraints

- Every tick never throws. A failure in one source, topic or project is logged and never affects another.
- Config is re-read every tick; no restart is needed. Interval: `config.reactor.intervalMs ?? config.githubReactor.intervalMs ?? 120000`, minimum 30000.
- Effective enable: `override.reactor.enabled ?? config.reactor.enabled ?? config.githubReactor.enabled ?? false`.
- GitHub topic = `owner/repo` (`nameWithOwner`). PR selection stays `--author @me`.
- Event id rule: derived from upstream data or stored source state, never poll time. Ids: `gh:<topic>#<n>:comment:<commentKey>`, `gh:<topic>#<n>:merged`, `gh:<topic>#<n>:closed`, `gh:<topic>#<n>:conflict:<k>` (`k` = per-PR conflict counter in source state).
- Daemon-side reactor file I/O uses `fs/promises` only (no `*Sync` calls in `pool.ts`, `delivery.ts`, `migrate.ts`, `tick.ts`).
- Runner: 120 s timeout then SIGKILL; stderr logged as `reactor:<id>: …`, capped at 2000 chars per run; strict output validation (any invalid event fails the run, state unchanged).
- Health: `HEALTH_ALERT_AFTER_MS = 30 * 60 * 1000`; a rate limit is announced at once; health events have `kind: "reactor.health"`, ids `reactor:<source>:<topic>:down:<since>` / `…:up:<since>`, and `topic: "*"` for source-wide. Exact message text: spec §10.
- Retention: 7 days (`POOL_MAX_AGE_MS = 7 * 24 * 3600 * 1000`), measured on the pool's own `at` stamp.
- State paths under `<stateRoot>/reactor/`: `pools/<source>.jsonl`, `sources/<source>.state.json`, `projects/<project>.json`. Whole-file writes use tmp + rename.
- Test command: `pnpm vitest run packages/cli/src/lib/reactor` (repo-wide `pnpm test` before the final commit). Lint: `pnpm lint`.
- Public repo: no company or private repo names in code, tests, docs or commits. Use `acme/app`, `acme/core`.
- Do not touch CHANGELOG.md.

## Review Focus

1. **A project's own repo with no other subscriber, while its captain is down:** the repo leaves `live` but stays in `topics`. State is kept, and events during the outage arrive when the captain is back. Test in Task 3 and Task 6.
2. **Two projects pointing at the same repo** (e.g. two checkouts): one topic, one poll, one baseline, and both projects get the event. Test in Task 6.
3. **A crash between pool append and source-state write:** a re-poll yields the same ids, and the pool dedupe drops them, so there is no second captain message. Test in Task 6.
4. **A torn last line in a pool file** (crash mid-append): reads skip it, and the next append doesn't fuse onto it. Test in Task 2.
5. **Dev daemon with an isolated config:** subscriptions are read from the isolated config dir, not `~/.config/squadrant/projects`. Wiring in Task 8; proven by the live check in Task 9.

---

## File structure

| File | Responsibility |
|---|---|
| `packages/shared/src/config.ts` (modify) | `reactor?: { enabled?: boolean; intervalMs?: number }` on `SquadrantConfig` |
| `packages/shared/src/project-config.ts` (modify) | `reactor?: { enabled?: boolean; subscribe?: Record<string, string[]> }` on `ProjectOverrideConfig` |
| `packages/cli/src/lib/reactor/types.ts` | `SourceEvent`, `PoolEvent`, `ReactorSource`, `ProjectCursor` |
| `packages/cli/src/lib/reactor/config.ts` | enable/interval resolution, per-project topic lists |
| `packages/cli/src/lib/reactor/pool.ts` | JSONL pool: read, append with dedupe, head, compact |
| `packages/cli/src/lib/reactor/sources/github.ts` | `GhApi`, `realGh`, `diffPrs`, `createGithubSource` |
| `packages/cli/src/lib/reactor/health.ts` | per-topic failure tracking → health events |
| `packages/cli/src/lib/reactor/runner.ts` | `execSource`: child-process source adapter + output validation |
| `packages/cli/src/reactor-github.ts` + `tsup.config.ts` (modify) | process entry → `dist/reactor-github.js` |
| `packages/cli/src/lib/reactor/delivery.ts` | project cursor I/O, receipt, collect, render |
| `packages/cli/src/lib/reactor/migrate.ts` | v1 `github-reactor/<project>.json` import |
| `packages/cli/src/lib/reactor/tick.ts` | `runReactorTick`: the whole pass |
| `packages/cli/src/lib/reactor/__tests__/*.test.ts` | one test file per module above |
| `packages/cli/src/squadrantd.ts` (modify) | wiring swap |
| `packages/cli/src/lib/github-reactor.ts` + its test (delete) | replaced, tests ported |
| `docs/reference.md` (modify), `docs/guides/reactor-sources.md` (create) | docs + handbook |

---

### Task 1: Config types and resolution

**Files:**
- Modify: `packages/shared/src/config.ts:284` (next to `githubReactor`, which stays, marked legacy in its doc comment)
- Modify: `packages/shared/src/project-config.ts:20-33`
- Create: `packages/cli/src/lib/reactor/types.ts`, `packages/cli/src/lib/reactor/config.ts`
- Test: `packages/cli/src/lib/reactor/__tests__/config.test.ts`

**Interfaces:**
- Produces (`types.ts`):
  ```ts
  export interface SourceEvent { id: string; topic: string; kind: string; summary: string; subject?: string; url?: string; occurredAt?: string }
  export interface PoolEvent extends SourceEvent { seq: number; source: string; at: string /* ISO, stamped on append */ }
  export interface SourceError { topic?: string; message: string; kind?: "rate_limit"; retryAfter?: string }
  export interface ReactorSource { id: string; label: string /* "GitHub" */; poll(input: { topics: string[]; live: string[]; state: unknown }): Promise<{ events: SourceEvent[]; state: unknown; errors?: SourceError[] }> }
  export interface ProjectCursor { acked: Record<string, number>; since: Record<string, number> /* key "<source>:<topic>" */; pending?: { mailboxSeq: number; upTo: Record<string, number> } }
  ```
- Produces (`config.ts`):
  - `DEFAULT_REACTOR_INTERVAL_MS = 120_000`
  - `reactorIntervalMs(config: SquadrantConfig): number`
  - `reactorEnabledFor(config: SquadrantConfig, override: ProjectOverrideConfig): boolean`
  - `projectTopics(sourceId: string, ownTopic: string | undefined, override: ProjectOverrideConfig): string[]`: own topic first (github only), then `override.reactor.subscribe[sourceId]`, deduped.

- [ ] **Step 1: Write the failing tests** in `config.test.ts`:
  - `reactorIntervalMs`: default 120000; `reactor.intervalMs: 300000` → 300000; legacy `githubReactor.intervalMs: 300000` → 300000 when `reactor` is absent; 1000 → 30000.
  - `reactorEnabledFor`: all absent → false; `githubReactor.enabled: true` → true; `reactor.enabled: true` + override `{reactor:{enabled:false}}` → false; `reactor.enabled` absent + override `enabled: true` → true.
  - `projectTopics("github", "acme/app", {reactor:{subscribe:{github:["acme/core","acme/app"]}}})` → `["acme/app","acme/core"]`; own `undefined` → `["acme/core"]`; `projectTopics("clickup", "acme/app", …)` with no clickup subscriptions → `[]`.
- [ ] **Step 2:** `pnpm vitest run packages/cli/src/lib/reactor/__tests__/config.test.ts` → FAIL (module not found).
- [ ] **Step 3:** Add the two config fields and implement `types.ts` and `config.ts`. The own topic is prepended only for `sourceId === "github"`.
- [ ] **Step 4:** Re-run → PASS. `pnpm lint` → clean.
- [ ] **Step 5:** Commit `feat(reactor): per-project reactor config and subscription topics`.

### Task 2: Pool

**Files:**
- Create: `packages/cli/src/lib/reactor/pool.ts`
- Test: `packages/cli/src/lib/reactor/__tests__/pool.test.ts`

**Interfaces:**
- Consumes: `SourceEvent`, `PoolEvent` (Task 1).
- Produces:
  - `readPool(stateRoot: string, source: string): Promise<PoolEvent[]>`: skips unparsable lines.
  - `poolHead(stateRoot: string, source: string): Promise<number>`: last seq, 0 if empty or missing.
  - `appendEvents(stateRoot: string, source: string, events: SourceEvent[], now: Date): Promise<PoolEvent[]>`: returns the appended events (ids already in the pool, or repeated within the batch, are skipped). Seqs continue from the head.
  - `compactPool(stateRoot: string, source: string, keepAfterSeq: number, now: Date, maxAgeMs?: number): Promise<number>`: drops `seq <= keepAfterSeq` and `at` older than `maxAgeMs` (default `POOL_MAX_AGE_MS`). Returns the dropped count and rewrites only if > 0. A rewrite keeps the original seqs, so they are never renumbered.
  - `POOL_MAX_AGE_MS`

- [ ] **Step 1: Write the failing tests:**
  - appending 2 events to an empty pool gives seqs 1 and 2 with `source` and `at` set, and `poolHead` = 2;
  - appending a batch whose ids repeat an existing id (and repeat within the batch) appends only the new ones, and the returned length matches;
  - a file ending in a torn line (`'{"seq":3,"id":'`, no newline): `readPool` returns the 2 good events, and the next append writes a valid line 3 that `readPool` returns (the torn fragment is not fused onto it);
  - `compactPool(…, 1, now)` drops seq 1 and keeps seq 2, and `poolHead` is still 2; an event with `at` 8 days old is dropped even above `keepAfterSeq`; with nothing to drop the file's mtime is unchanged.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. Append: before writing, if the file is non-empty and doesn't end in `\n`, truncate it back to after the last `\n`. Then `fs.promises.appendFile` the new lines. Compact uses tmp + rename.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(reactor): append-only per-source event pool with id dedupe and retention`.

### Task 3: GitHub source

**Files:**
- Create: `packages/cli/src/lib/reactor/sources/github.ts` (move `PrSnapshot`, `CommentInfo`, `TrackedPr`, `PrFinal`, `gh()`, `mapLimit`, `REACTOR_CONCURRENCY = 4` from `github-reactor.ts`)
- Test: `packages/cli/src/lib/reactor/__tests__/github-source.test.ts` (port the `diffProject` and `diffProject review lines` cases from `packages/cli/src/lib/__tests__/github-reactor.test.ts`)

**Interfaces:**
- Consumes: `ReactorSource`, `SourceEvent` (Task 1).
- Produces:
  - `TrackedPr` gains `conflicts?: number`.
  - `interface TopicState { initializedAt: string; prs: Record<string, TrackedPr> }`, `interface GithubState { topics: Record<string, TopicState> }`
  - `diffPrs(topic: string, prev: TopicState, open: PrSnapshot[], finals: Record<string, PrFinal | undefined>, me?: string): { events: SourceEvent[]; next: TopicState }`: today's `diffProject` rules unchanged, and each event's `summary` is today's line text verbatim.
  - `interface GhApi { viewer(): Promise<string>; rateLimitReset(): Promise<string /* ISO, max of graphql and core reset */>; repoOf(cwd: string): Promise<string>; listOpen(repo: string): Promise<PrSnapshot[]>; final(repo: string, num: number): Promise<PrFinal | undefined> }` and `realGh: GhApi` (`gh pr list -R <repo> --author @me …`, `gh api repos/<repo>/pulls/<n>/comments --paginate --slurp`, `gh pr view <n> -R <repo> …`, `repoOf` = `gh repo view --json nameWithOwner -q .nameWithOwner` run in `cwd`, which throws `project path not found: <cwd>` when the path is missing).
  - `createGithubSource(api?: GhApi, log?: (m: string) => void): ReactorSource` (`id: "github"`, `label: "GitHub"`).

- [ ] **Step 1: Write the failing tests:**
  - the ported diff cases, asserting `events.map(e => e.summary)` where they asserted `lines`;
  - ids: a new comment `b` on PR 7 of `acme/core` gives `gh:acme/core#7:comment:b`; merged gives `gh:acme/core#7:merged`; MERGEABLE→CONFLICTING gives `…#7:conflict:1` and `next.prs["7"].conflicts === 1`; then CONFLICTING→MERGEABLE→CONFLICTING gives `…#7:conflict:2`; diffing the same `prev` twice gives identical ids (re-poll stability);
  - `poll`: a topic first in `live` is baselined silently (no events, state has it); a topic in `topics` but not in `live` causes no `listOpen` call and its state is unchanged; a topic absent from `topics` is removed from state; `listOpen` throwing for one topic keeps that topic's old state and returns `errors: [{topic, message}]`, while another topic still yields its events; a throw whose message matches `/rate limit/i` gives `kind: "rate_limit"` with `retryAfter` from `api.rateLimitReset()` (if that throws, `retryAfter` is omitted); `viewer` is not called when `live` is empty; at most `REACTOR_CONCURRENCY` `listOpen` calls are in flight.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. `poll` parses `state` as `GithubState` (anything else → `{ topics: {} }`), polls `live` topics through `mapLimit`, and returns the next state. Finals are fetched only for tracked PRs missing from the open list (today's rule).
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(reactor): GitHub source behind ReactorSource with stable event ids`.

### Task 4: Source runner and GitHub process entry

**Files:**
- Create: `packages/cli/src/lib/reactor/runner.ts`, `packages/cli/src/reactor-github.ts`
- Modify: `tsup.config.ts` (add entry `"reactor-github": "packages/cli/src/reactor-github.ts"`)
- Test: `packages/cli/src/lib/reactor/__tests__/runner.test.ts`

**Interfaces:**
- Consumes: `ReactorSource`, `SourceEvent` (Task 1); `createGithubSource` (Task 3).
- Produces:
  - `execSource(id: string, label: string, command: string[], opts?: { timeoutMs?: number /* 120_000 */; log?: (m: string) => void }): ReactorSource`. `poll` spawns `command`, writes `JSON.stringify({ source: id, topics, live, state, config: {} })` to stdin, and resolves `{events, state}`. It **rejects** on a non-zero exit, a signal, non-JSON stdout, a missing `events` array, any event without string `id`/`topic`/`summary`, an `errors` value that is present but not an array of `{message: string}`, or a timeout (SIGKILL). stderr goes to `log` as `reactor:<id>: <text>`, capped at 2000 chars.
  - `packages/cli/src/reactor-github.ts`: reads all of stdin, `createGithubSource(realGh, (m) => process.stderr.write(m + "\n")).poll(input)`, writes the JSON result to stdout, and exits 0; it exits 1 on any throw.
  - `githubSourceCommand(distDir: string): string[]` in `runner.ts` → `[process.execPath, path.join(distDir, "reactor-github.js")]`.

- [ ] **Step 1: Write the failing tests**, each source being `[process.execPath, "-e", <script>]`:
  - an echo script returning `{events:[{id:"a",topic:"t",summary:"s"}], state:{n:1}}` resolves to exactly that, and the script received `{source:"x", topics:["t"], live:["t"], state:null, config:{}}` on stdin (the script echoes the input back inside `state` for the assertion);
  - `process.exit(3)` rejects with a message containing `exit 3`;
  - stdout `not json` rejects;
  - an event missing `summary` rejects;
  - `setInterval(()=>{},1000)` with `timeoutMs: 300` rejects within 2 s, and the child is gone (`process.kill(pid, 0)` throws);
  - stderr `boom` is logged as `reactor:x: boom`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement with `child_process.spawn` (not `execFile`, so stdin can be written and the timeout kill is explicit). Write the entry and add the tsup entry.
- [ ] **Step 4:** Run → PASS. Then `pnpm build` and `echo '{"source":"github","topics":[],"live":[],"state":null,"config":{}}' | node dist/reactor-github.js` → prints `{"events":[],"state":{"topics":{}}}` without calling `gh`.
- [ ] **Step 5:** Commit `feat(reactor): out-of-process source runner; GitHub source as dist/reactor-github.js`.

### Task 5: Delivery

**Files:**
- Create: `packages/cli/src/lib/reactor/delivery.ts`
- Test: `packages/cli/src/lib/reactor/__tests__/delivery.test.ts`

**Interfaces:**
- Consumes: `ProjectCursor`, `PoolEvent`, `ReactorSource` (Task 1); `readPool`, `poolHead` (Task 2).
- Produces:
  - `readCursorFile(stateRoot, project): Promise<ProjectCursor | undefined>`, `writeCursorFile(stateRoot, project, c): Promise<void>`, `deleteCursorFile(stateRoot, project): Promise<void>`
  - `syncSubscriptions(c: ProjectCursor | undefined, topicsBySource: Record<string, string[]>, heads: Record<string, number>): ProjectCursor`: a missing cursor gets `acked = heads`; every `<source>:<topic>` key without a `since` entry gets `since = heads[source]`; `since` keys no longer subscribed are deleted.
  - `collect(c: ProjectCursor, topicsBySource: Record<string, string[]>, pools: Record<string, PoolEvent[]>): { events: PoolEvent[]; upTo: Record<string, number>; expired: Record<string, number> }`: picks events with `seq > acked[source]`, a subscribed topic (or `topic === "*"` when the project has any topic for that source) and `seq > since[key]` (`*` events check only `acked`). `upTo` = last seq per pool, or `acked` if the pool is empty. `expired[source] = max(0, firstSeq - acked - 1)` when the first retained seq is past `acked + 1`.
  - `renderMessage(project: string, ownTopics: Record<string, string | undefined>, labels: Record<string, string>, events: PoolEvent[], expired: Record<string, number>): string`: groups by source+topic, own topic first. The own topic's header is `${label} update for ${project}:` (exactly today's `GitHub update for <project>:`). Others use `${label} update from ${topic}:`. Each line is the event's `summary`. `*` events go first, under the header `${label} reactor:`. A first line `(up to N ${label} events expired before delivery)` is added only when `expired[source] > 0`.
  - `deliverProject(o: { stateRoot; project; topicsBySource; ownTopics; labels; isDelivered(project, seq): Promise<boolean>; appendCaptainMessage(project, text): Promise<number> }): Promise<void>`: receipt → collect → send per spec §6. It writes `pending` only after `appendCaptainMessage` resolves; if there are no events, `acked = upTo`.

- [ ] **Step 1: Write the failing tests:**
  - `syncSubscriptions(undefined, {github:["acme/app"]}, {github:5})` → `{acked:{github:5}, since:{"github:acme/app":5}}`; adding `acme/core` later with head 9 sets `since["github:acme/core"]=9` and leaves the app key alone; removing it deletes the key;
  - `collect` skips other topics, `seq <= acked` and `seq <= since`; `expired` = 3 when `acked=2` and the first pool seq is 6;
  - `renderMessage` with only own-topic events starts with `GitHub update for app:`; mixed events put `GitHub update from acme/core:` after the own section;
  - `deliverProject`: an undelivered pending → no send, cursor unchanged; a delivered pending → `acked = upTo`, `pending` cleared, and new events sent as ONE message with a new `pending`; `appendCaptainMessage` throwing → cursor file unchanged.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(reactor): per-project cursors, receipt and batched captain message`.

### Task 6: Tick

**Files:**
- Create: `packages/cli/src/lib/reactor/tick.ts`
- Test: `packages/cli/src/lib/reactor/__tests__/tick.test.ts` (port the `runGithubReactorTick` cases from the old test file, with `sources: [createGithubSource(fakeApi)]`, an in-memory `GhApi` keyed by repo)

**Interfaces:**
- Consumes: Tasks 1–5.
- Produces:
  ```ts
  export interface ReactorTickOpts {
    stateRoot: string; config: SquadrantConfig;
    loadOverride: (project: string) => ProjectOverrideConfig;
    isOpen: (project: string) => Promise<boolean>;
    appendCaptainMessage: (project: string, text: string) => Promise<number>;
    isDelivered: (project: string, seq: number) => Promise<boolean>;
    sources: ReactorSource[];              // daemon: [execSource("github", "GitHub", githubSourceCommand(distDir), { log })]; tests: [createGithubSource(fakeApi)]
    repoOf?: (cwd: string) => Promise<string>; // own-topic lookup, default realGh.repoOf
    intervalMs?: number;                   // for the rate-limit text; default reactorIntervalMs(config)
    ownTopicCache?: Map<string, string | null>; // project path → nameWithOwner; the daemon keeps one across ticks
    log?: (m: string) => void; now?: () => Date;
  }
  export function runReactorTick(o: ReactorTickOpts): Promise<void>;
  ```
  Order: per project, resolve enable (disabled → `deleteCursorFile`), up-ness and own topic (a lookup failure logs `<project>: <message>` once per cache miss and caches `null` only for a "not a GitHub repo" result, never for a missing path or a gh outage) → `runMigration` (Task 7; a no-op stub until then) → per source (skipped while `health.pausedUntil > now`): `topics` = union over enabled projects, `live` = union over enabled and up projects, then `poll` → `appendEvents` → write source state → `updateHealth` (exported pure function `updateHealth(prev: SourceHealth, live: string[], errors: SourceError[], runFailed: string | undefined, now: Date, ctx: { label: string; intervalMs: number; liveCount: number }): { next: SourceHealth; events: SourceEvent[] }` in `packages/cli/src/lib/reactor/health.ts`, file `sources/<id>.health.json`) → `appendEvents(health events)` → per enabled and up project: `syncSubscriptions` + `deliverProject` → per source: `compactPool` with `min(acked[source])` over enabled projects that have any topic for that source. Each stage is wrapped per unit.

- [ ] **Step 1: Write the failing tests:**
  - ported: disabled by default (no files created); first tick is a silent baseline, then changes are reported; one pending message per project, then one combined message (the exact assertions from the old test); state not advanced when the captain message fails; missing project path logged as `project path not found:`;
  - fan-out: `app` (own `acme/app`, subscribes `acme/core`) and `core` (own `acme/core`). A new comment on `acme/core` reaches both captains in one tick, `listOpen("acme/core")` is called once, and app's message contains `GitHub update from acme/core:`;
  - isolation: `core`'s captain is down, `app` is up. `acme/core` is still polled (app is live) and app receives. Then core comes up and receives the same event once;
  - outage: only `app` subscribes to `acme/app`, and its captain is down for two ticks while a comment lands. Nothing is polled, then on the first tick after it comes up the comment is reported (state kept, not re-baselined);
  - same repo twice: projects `a` and `b` both resolve to `acme/app`. One `listOpen` per tick, and both get the event;
  - crash: snapshot `sources/github.state.json`, run a tick that reports a new comment (pool appended, state written, captain message sent and acked), restore the snapshot (as if the state write never happened), run again → the pool has no second line for that id and no second captain message;
  - re-enable: project disabled for a tick (cursor file deleted) and re-enabled after new events → no backlog sent;
  - re-subscribe: `acme/core` removed from app's subscribe and added back after new core events → those events aren't sent to app.
  - health (`health.test.ts`, pure `updateHealth`): an error at t0 and again at t0+29min → no event; at t0+30min → one `down` event with the spec §10 text; at t0+31min → none; a success → one `up` event; a rate limit → a `down` event at once with `reactor.intervalMs` and the reset time in the text, and `pausedUntil = retryAfter`; a whole-run failure → a `*` entry;
  - health end-to-end in `tick.test.ts`: `app` subscribes to `acme/core`, whose `listOpen` throws for 30 simulated minutes (`now` injected) → app gets exactly one `GitHub reactor`/`cannot read acme/core` message, while `acme/app` events still arrive meanwhile.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement `runReactorTick`. Append to the pool before writing source state (spec §5).
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(reactor): reactor tick — shared poll, fan-out, isolation`.

### Task 7: v1 migration

**Files:**
- Create: `packages/cli/src/lib/reactor/migrate.ts`; modify `tick.ts` to call it
- Test: `packages/cli/src/lib/reactor/__tests__/migrate.test.ts`

**Interfaces:**
- Consumes: `GithubState`, `TopicState` (Task 3); cursor I/O (Task 5).
- Produces: `runMigration(o: { stateRoot: string; ownTopics: Record<string, string | undefined /* unresolved */ | null /* no GitHub */>; projects: string[]; log }): Promise<{ blocked: Set<string> }>`. It reads `<stateRoot>/github-reactor/*.json` for projects in config. For a resolved project it imports `{initializedAt, prs}` into `sources/github.state.json` `topics[topic]` (on a collision the newer `initializedAt` wins), creates the project cursor with `acked`/`since` at the pool head plus `pending = { mailboxSeq: pendingSeq, upTo: { github: head } }` when `pendingSeq` is set, and renames the file to `<project>.json.migrated`. Unresolved projects stay and go into `blocked`, and `tick` skips delivery for them. A `null` (no GitHub) project's file is renamed with nothing imported. Projects not in config are untouched.

- [ ] **Step 1: Write the failing tests:**
  - a legacy file with PR 7 having seen comment `a` and `pendingSeq: 4`: after migration the source state has `topics["acme/app"].prs["7"].seenComments == ["a"]`, the cursor has `pending.mailboxSeq == 4`, the file is renamed, and a following tick with comment `a` + `b` sends only `b` (after the receipt);
  - unresolved own topic: the file stays, the project is in `blocked`, and on the next run (resolved) it migrates;
  - two legacy files on the same repo: the newer `initializedAt` wins;
  - a legacy file for a project not in config: untouched.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement and call it from `runReactorTick` before the sources poll.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(reactor): migrate v1 github-reactor state without re-baselining`.

### Task 8: Daemon wiring, removal, docs, handbook

**Files:**
- Modify: `packages/cli/src/squadrantd.ts:39` (import) and `:676-705` (the reactor block)
- Delete: `packages/cli/src/lib/github-reactor.ts`, `packages/cli/src/lib/__tests__/github-reactor.test.ts`
- Modify: `docs/reference.md` section "GitHub reactor (opt-in)" (line ~1069)
- Create: `docs/guides/reactor-sources.md`

**Interfaces:**
- Consumes: `runReactorTick`, `reactorIntervalMs`, `DEFAULT_REACTOR_INTERVAL_MS`, `execSource`, `githubSourceCommand`.

- [ ] **Step 1:** In `squadrantd.ts`, call `runReactorTick` with the same `isOpen`/`appendCaptainMessage`/`isDelivered` closures, plus `loadOverride: (p) => loadProjectOverride(p, isolatedConfigDir() ?? undefined)`, one `ownTopicCache` created outside `reactorTick`, and `sources: [execSource("github", "GitHub", githubSourceCommand(path.dirname(SELF_PATH)), { log })]` (`SELF_PATH` = the daemon bundle, so the entry sits next to it). Delete the old module and test. `rg -n "github-reactor" packages` → no hits.
- [ ] **Step 2:** `pnpm lint && pnpm test` → green, apart from the known relay-proxy baseline (3 fails).
- [ ] **Step 3:** Rewrite the reference section as "Reactor (opt-in)". Cover: the config (global + `projects/<name>.json` with `subscribe`), legacy `githubReactor` still read, topics, live vs kept topics, the pool and the 7-day retention, per-project receipt and the one-pending rule, captain down vs. reactor off, the migration note, the state paths, and the existing GitHub rules (baseline, conflict transition, own comments, inline-only review), kept verbatim where unchanged. Link the handbook.
- [ ] **Step 4:** Write `docs/guides/reactor-sources.md` per spec §Docs: the mental model (source, topic, event, pool, cursor, receipt) with a text flow diagram; how a project subscribes; and the stdin/stdout protocol with the failure rules and the 120 s timeout (spec §3); and a "how to add a source" checklist (must / squadrant does / must never). Add a closing section, "Today: built-in sources are a process entry plus a line in the daemon's `sources` list; registering your own command in config is coming in #1171".
- [ ] **Step 5:** Commit `feat(reactor): wire subscriptions reactor into the daemon; docs and source handbook`.

### Task 9: Live check on a dev daemon

No code. Never `npm i -g` and never restart the production daemon.

- [ ] **Step 1:** `pnpm build` in the worktree, then `eval "$(node dist/index.js dev up)"` (see `docs/reference.md` → Dev daemon). In the isolated config, register two throwaway projects, `appA` and `appB`, with separate clones of the private test repo `tu11aa/autopilot-trial-tmp`. Set `reactor.enabled: true` and `intervalMs: 30000`. Give appB `projects/appB.json` with `subscribe.github: ["tu11aa/autopilot-trial-tmp"]`; it shares the same repo as its own topic, which also exercises Review Focus 2. Launch both captains and open a PR authored by the gh user.
- [ ] **Step 2:** Comment on the PR. Expected: within ~60s each captain shows exactly one `GitHub update` message containing the comment, and `<stateRoot>/reactor/pools/github.jsonl` has one line for it. While a tick runs, `ps -ef | grep reactor-github.js` shows the child under the dev daemon, and it is gone afterwards.
- [ ] **Step 3:** Close appB's captain and comment again. Expected: appA gets it, appB doesn't. Relaunch appB. Expected: appB gets it once on the next tick.
- [ ] **Step 4:** Copy a v1 `github-reactor/<project>.json` into the dev state before `dev up` (from a run of the develop build). Expected: it is renamed `.migrated`, and there is no message for pre-existing comments.
- [ ] **Step 5:** `squadrant dev down`. Write the results (commands, observed messages, pool lines) to `docs/testing/2026-12-01-reactor-subscriptions-live-check.md` and commit it.
