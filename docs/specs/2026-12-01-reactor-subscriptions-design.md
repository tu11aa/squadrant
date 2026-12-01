# Reactor subscriptions: shared event pool, per-project delivery

Date: 2026-12-01 · Status: draft for review · Epic: #1171 · Related: #1170 (GitHub reactor v1), #1172 (untrusted-data framing)

## Intent

Today the GitHub reactor (`packages/cli/src/lib/github-reactor.ts`) is one global switch (`githubReactor.enabled`). For each project it runs `gh pr list --author @me` in that project's directory and tells **only that project's captain**. A typical case: an app project pins packages from a core project in the same group, so the app captain needs core's PR events too (a core PR merged → bump the pin), but it never hears them.

This change lets each project turn the reactor on for itself and **subscribe to other repos' events**. Each repo is polled once per tick, the events go into one shared pool, and every project reads that pool through its own cursor. So one project being broken or down never blocks another. A project counts an event batch as delivered only when the daemon sees the captain's delivery cursor pass it (the receipt).

A second intent: **how a source polls and what counts as a change will be user-defined later** (user scripts, epic #1171 phase 2). For now GitHub stays built in with today's detection rules, but it sits behind the same seam a user script will use. Replacing it later should then be a config change, not a rewrite.

## Goals

- Per-project enable, with the global value as the default.
- Per-project subscriptions to other repos' GitHub PR events.
- Poll each watched repo at most once per tick, however many projects subscribe to it.
- Isolation: delivery state, batching and receipt are per project. A project whose captain is down keeps its place and catches up later.
- Receipt: a project's cursor advances only after the captain delivery cursor has acked the message carrying those events.
- Sources run out of process (child process per poll, stdin/stdout JSON, timeout). The daemon only runs the cheap queue and delivery, so a source can never slow or crash it. Change detection is owned entirely by the source.
- Names and layout that a second source (ClickUp, Teams chat, …) can reuse without changing the schema.

## Non-goals (this change)

- PR selection options (PRs tagging me, ready PRs, other people's PRs). Still `--author @me` only. Follow-up issue under #1171.
- Registering user source commands in config (the runner exists, but only the built-in GitHub command is wired), webhook ingress, any non-GitHub source.
- Untrusted-data framing (#1172). It lands on top of this, rendering from the event envelope.
- `squadrant reactor status` (epic phase 4).

## Anti-goals (failure even if it "works")

- One project's failure (path missing, captain down, mailbox error) delays or loses another project's events.
- Duplicate notifications for the same event (after a crash, a retry or the migration).
- A flood of old events: on upgrade, on first enable, or when a project adds a new subscription.
- Any regression in today's GitHub rules: silent baseline, conflict only on a known MERGEABLE→CONFLICTING change, skip own comments, skip the empty inline-only COMMENTED review, one pending message per project.

## Approaches considered

1. **Shared pool + per-project cursor (chosen by the operator).** Each source writes deduped events once into an append-only pool. Each project keeps per-source cursors and reads the events for the topics it subscribes to. This matches epic #1171's single durable queue, makes replay and status cheap, and turns the receipt into "advance the cursor on ack". Cost: pool retention/compaction.
2. **Fan-out at write time.** Each new event is copied into every subscriber's own outbox. No shared retention problem, but data is duplicated, there's no single log to inspect, and it fits the epic's queue model less well.
3. **Each project polls its own watch list.** Smallest code change, but a shared repo is polled and baselined once per subscriber, which is exactly what the operator wants to avoid.

## Design

### 1. Config

Global (`~/.config/squadrant/config.json`):
```json
{ "reactor": { "enabled": true, "intervalMs": 120000 } }
```
Per project (`~/.config/squadrant/projects/<name>.json`, the existing override layer in `packages/shared/src/project-config.ts`):
```json
{ "reactor": { "enabled": true, "subscribe": { "github": ["acme/core"] } } }
```
- Effective enable for a project: `project.reactor.enabled ?? global.reactor.enabled ?? false`. Global `intervalMs` only; minimum 30000, default 120000, re-read after each tick (as today).
- Legacy `githubReactor: { enabled, intervalMs }` is read when `reactor` is absent, so existing configs keep working unchanged. Docs move to `reactor`.
- `subscribe` maps **source id → topic list**. Each source defines what a topic is. For `github`, a topic is `owner/repo`. The project's own repo is always subscribed implicitly; `subscribe.github` lists extra repos only.
- Config is read every tick; no daemon restart is needed for any of it.

### 2. Topics and who gets polled

- A project's own GitHub topic is its repo's `nameWithOwner` (`gh repo view --json nameWithOwner` in the project path), cached in memory per daemon run. A project without a GitHub remote has no own topic. That is logged once, and its subscriptions still work.
- Each tick builds two lists per source in memory:
  - **topics**: the union of the topics of all **enabled** projects, whether or not their captain is up. This is what the source keeps state for.
  - **live**: the subset that has at least one enabled subscriber **whose captain is up**. This is what the source polls this tick.
- A topic in `topics` but not in `live` is not polled, but its state is kept. So when a subscriber comes back, the source's diff covers the gap (today's behaviour: a captain outage loses nothing).
- The watch list is computed, not stored as a source of truth.

### 3. Sources run out of process

The daemon keeps only the cheap, mailbox-owning part: watch lists, pool, cursors, receipt, captain message. **Every source poll runs in a child process**, so a slow, hung, memory-hungry or crashing source never slows or takes down the daemon. This is also the plugin boundary user scripts will use. The mailbox lock (`withProjectLock`) is in-process only, which is a second reason delivery stays in the daemon.

**Protocol (one run = one child process):**
- The daemon spawns the source's command. The built-in GitHub source is `process.execPath <dist dir>/reactor-github.js`, a bundled entry next to `squadrantd.js`.
- **stdin:** `{ "source": "<id>", "topics": [...], "live": [...], "state": <opaque | null>, "config": {} }`
- **stdout:** `{ "events": [ SourceEvent… ], "state": <opaque>, "errors": [ { "topic"?: "<topic>", "message": "…", "kind"?: "rate_limit", "retryAfter"?: "<ISO>" } ] }`. `errors` is optional. An entry without `topic` means the whole source (e.g. a per-account rate limit). See §10.
- **stderr:** logged by the daemon, prefixed `reactor:<id>:`, capped at 2000 chars per run.
- **Failure:** a non-zero exit, stdout that isn't JSON, a missing `events` array, any event missing a string `id`/`topic`/`summary`, or a timeout (**120 s**, then SIGKILL) means the run failed. The daemon logs it, queues nothing and leaves the state unchanged. The check is strict: one bad event fails the whole run, so a half-valid output never moves state forward.
- Inside the daemon a source is the same object either way:
  ```ts
  interface ReactorSource {
    id: string; label: string; // "github", "GitHub"
    poll(input: { topics: string[]; live: string[]; state: unknown }): Promise<{ events: SourceEvent[]; state: unknown }>;
  }
  ```
  `execSource(id, label, command, timeoutMs)` adapts a command to it. Tests inject in-process sources directly.
- **`state` is opaque** to squadrant. squadrant stores it (`<stateRoot>/reactor/sources/<id>.state.json`) and passes it back on the next run, so a source script needs no storage of its own.
- Sources run one child per source per tick, and ticks never overlap. If `live` is empty, the source is still run, with no network calls, so it can drop state for topics that left `topics`.
- All daemon-side reactor file I/O (pool, state, cursors) uses `fs/promises`, so nothing blocks the daemon's event loop.

**Contract for every source:**
- **Change detection belongs to the source.** squadrant does not interpret transitions; it only dedupes by event `id`. The epic's queue-side "state events" idea is dropped in favour of this (see Epic impact).
- The GitHub source is today's logic moved behind `poll`. Its state is `{ topics: { "<owner/repo>": ProjectState } }` (the existing `ProjectState` shape: `initializedAt` and `prs`; `pendingSeq` moves to the project side). Per **live** topic it runs `gh pr list -R <owner/repo> --author @me …`, the inline-comments API call and `gh pr view -R` for finals, then the existing pure `diffProject`. A topic seen for the first time is baselined silently. A topic that leaves `topics` (no enabled project subscribes to it any more) has its state removed by the source, so re-subscribing gives a fresh silent baseline. A topic that is only out of `live` keeps its state untouched.
- A failing topic (gh error, repo gone) keeps its old state and yields no events. Other topics still proceed. A whole-source failure (gh unusable) logs and skips the tick for that source.

### 4. Event envelope

What a source returns (`SourceEvent`), and what the pool stores with `seq` and `source` added:
```json
{ "seq": 121, "source": "github", "id": "gh:acme/core#88:comment:IC_kw…",
  "topic": "acme/core", "kind": "comment", "subject": "PR #88",
  "summary": "💬 PR #88 new review (APPROVED) from @alice: \"…\" (https://…)",
  "url": "https://…", "occurredAt": "2026-12-01T08:00:00Z" }
```
- `id` is stable and unique **per occurrence**: comments use the comment id, merge/close use `#<pr>:merged` / `#<pr>:closed`, and conflicts use `#<pr>:conflict:<n>`, where `n` is a per-PR conflict counter kept in the source state (a PR can conflict, be fixed and conflict again).
- **Rule for every source (part of the contract):** an event id must come from upstream data or from the source's stored state, never from the poll time. A re-poll after a crash must produce the same ids, or the dedupe in §5 cannot work.
- `summary` is today's rendered line. #1172 will add structured untrusted fields; this change doesn't.
- Only `seq`, `source`, `id`, `topic` and `summary` are required by squadrant. Everything else is the source's own.

### 5. Shared pool

- `<stateRoot>/reactor/pools/<source>.jsonl`, append-only, one event per line, `seq` monotonic **per source**.
- Write order per poll: append new events (skipping ids already in the pool), then write the source state. If the daemon crashes in between, the next poll re-emits the same events and the id dedupe drops them. No duplicates, no loss.
- A torn last line (crash mid-append) is ignored on read and overwritten by the next append.

### 6. Per-project delivery and receipt

`<stateRoot>/reactor/projects/<project>.json`:
```json
{ "acked":   { "github": 100 },
  "since":   { "github:acme/core": 95 },
  "pending": { "mailboxSeq": 57, "upTo": { "github": 120 } } }
```
Per project per tick (enabled and captain up only), after the sources have polled:
1. **Receipt.** If `pending` exists and the captain delivery cursor (`readCursor(..., "captain").lastAckedSeq`) is ≥ `mailboxSeq`, set `acked = upTo` and clear `pending`. If it isn't acked yet, stop here for this project (one pending message per project, as today).
2. **Collect.** For each source, take pool events with `seq > acked[source]` whose topic is in the project's topics and `seq > since[source:topic]`.
3. **Send.** If there are any, render ONE captain message (grouped by topic, the project's own repo first) and call `appendCaptainMessage(..., source: "daemon")`. Then write `pending = { mailboxSeq, upTo: <pool head per source at read time> }`. If there are none, set `acked` to the pool head directly.
- **New project file:** `acked` starts at the current pool head per source, so there is no backlog on first enable.
- **New subscription:** when a topic first appears in a project's topic list, `since[source:topic]` is set to the current pool head, so events another project already pulled in are not replayed. When a topic leaves the project's list, its `since` entry is deleted, so adding it back later counts as a new subscription again.
- **Captain down ≠ reactor turned off.** Captain down (workspace closed, crashed) is a pause: the cursor stays, and the project catches up when its captain returns (within retention). Reactor turned off means the operator set `reactor.enabled: false` for that project in config: the project forgets its place (its file is deleted), and turning it back on starts at head like a first enable. This keeps the "no flood of old events" anti-goal.
- Every step is per project inside its own try/catch. Mailbox or cursor errors in one project never touch another.
- The receipt means "reached the captain pane" (delivery cursor), not "the captain acted on it". That is the same guarantee as today.

### 7. Retention

- After delivery, per pool: drop events with `seq <= min(acked[source])` over enabled projects that subscribe to any topic of that source, and any event older than **7 days** regardless. Rewrite via tmp + rename, and only when something would be dropped.
- If a lagging project's unread events expire, the daemon logs it, and that project's next message starts with one line saying N events expired before delivery.

### 8. Migration from v1

Migration runs **per legacy file**, on every tick while any `<stateRoot>/github-reactor/<project>.json` remains, before the sources poll. For each one:
- resolve that project's `owner/repo` and import its `prs`/`initializedAt` as that topic's GitHub source state (keeps the baseline, so nothing is replayed and nothing is lost);
- turn a legacy `pendingSeq` into `pending = { mailboxSeq: pendingSeq, upTo: { github: 0 } }` for that project;
- create every project file with `acked` at pool head (0).
Once a file is imported, it is renamed to `<project>.json.migrated` (kept, not deleted). A file whose `owner/repo` can't be resolved this tick (gh offline, auth expired, path missing) stays as it is and is retried next tick, logged once per daemon run. Its project is not delivered to until then, so a temporary failure never throws away the baseline or the pending receipt. A file for a project no longer in config is left alone. If two legacy files map to the same repo, the newer `initializedAt` wins.

### 10. Source health and rate limits

A failing topic never blocks the others (§3), but a topic that **keeps** failing must not go quiet. A subscriber's captain would otherwise trust the silence, for example while waiting for a core PR to merge so it can bump a pin. So squadrant tells the subscribed captains.

- **Where errors come from:** the source's `errors` (per topic, or source-wide without `topic`), plus any whole-run failure (crash, timeout, invalid output), which counts as a source-wide error. The GitHub source marks an error `kind: "rate_limit"` when `gh` reports a rate limit (primary or secondary). It then asks `gh api rate_limit` (which is not itself rate-limited) for the reset time of the exhausted resource (graphql or core) and returns it as `retryAfter`; a secondary rate limit exhausts neither, so it has no `retryAfter` and the source is retried next tick.
- **Health file:** `<stateRoot>/reactor/sources/<id>.health.json` holds, per topic (and `*` for source-wide), `{ since, lastError, kind, alerted }`. A success clears that topic's entry; a source-wide success clears `*`.
- **When the captain is told:**
  - **rate limit:** at once, on the first failure. The daemon does not run that source again until `retryAfter` (or the next tick, if there is none).
  - **anything else:** after the topic has failed continuously for **30 minutes**.
  - Each outage is announced only once. When the topic recovers after an announced outage, the captain gets one recovery line.
- **How it reaches the captain:** as an ordinary pool event, so delivery, batching, the receipt and retention all apply unchanged. Its `kind` is `reactor.health`, and its ids come from stored state (`reactor:<source>:<topic>:down:<since>` / `…:up:<since>`), following the id rule. A source-wide event has `topic: "*"` and goes to every project subscribed to any topic of that source.
- **Message text (inform only, the operator decides):**
  - down: `⚠️ GitHub reactor cannot read acme/core since 15:20: <error>. Its events are delayed until it recovers.`
  - rate limit: `⚠️ GitHub reactor hit the GitHub API rate limit (resets 16:05). It polls 3 repo(s) every 120s; to poll less, raise reactor.intervalMs in the squadrant config.`
  - recovery: `✅ GitHub reactor reads acme/core again (was failing since 15:20).`
- Operator notifications (cmux/Telegram) are not used for this: the captain message is the channel.

### 9. Where the code goes (Claude's call)

- Daemon side: `packages/cli/src/lib/reactor/` (`config.ts`, `pool.ts`, `delivery.ts`, `runner.ts` with `execSource`, `migrate.ts`, `tick.ts`), wired from `squadrantd.ts`.
- GitHub source logic: `packages/cli/src/lib/reactor/sources/github.ts` (pure diff + `gh` calls + `poll`). Its process entry is `packages/cli/src/reactor-github.ts` (read stdin, `poll`, write stdout), added as a third `tsup` entry → `dist/reactor-github.js`.
- Moving the queue into `@squadrant/core` is deferred until something outside the CLI host needs it.

## Verification

- Health: a topic failing under 30 min is not announced, and at 30 min it is announced once to each subscriber; recovery is announced once; a rate limit is announced at once and the source is not run again before `retryAfter`; a source-wide event reaches every subscriber of that source; whole-run failures count as source-wide.
- Runner: success, non-zero exit, non-JSON stdout, invalid event, timeout kill, and stderr capture, all against tiny `node -e` scripts. The bundled `dist/reactor-github.js` round-trips stdin to stdout after `pnpm build`.
- Port the 14 existing `github-reactor.test.ts` cases onto the GitHub source and keep them green, which proves the detection rules are unchanged.
- New unit tests: fan-out of one topic to two projects; one project's captain down while another receives, and its own-repo state survives the outage; re-enable after disable starts at head; re-subscribe after unsubscribe starts at head; conflict→fixed→conflict gives two distinct, re-poll-stable ids; migration retries after a transient resolve failure; receipt gating per project; new project and new subscription start at head; crash between pool append and state write gives no duplicate; retention by min-cursor and by age, with the expiry line; migration from v1 state (baseline kept, pending kept); legacy `githubReactor` config fallback.
- Live check on an isolated dev daemon (never the production daemon): two projects, both subscribed to one test repo. Comment on a PR and see both captains get one message. Stop one captain, comment again, restart it, and see it catch up while the other was unaffected.

## Docs

- `docs/reference.md`: rewrite the "GitHub reactor (opt-in)" section as "Reactor": config, subscriptions, pool and receipt semantics, migration note.
- `docs/diagrams/`: update the architecture diagram if it shows the reactor.
- **Handbook `docs/guides/reactor-sources.md` (new, in this change):** the mental model in plain words (source, topic, event, pool, cursor, receipt) with one picture of the flow; how a project subscribes; and a "how to add a new event source" checklist: what the source must do (poll the `live` topics, own its change detection, keep everything it needs in `state`, build ids from upstream data or stored state, return the envelope), what squadrant does for it (dedupe, pool, per-project delivery, receipt, retention), and what a source must never do (act on events, send to captains itself, keep its own files). The page documents the real stdin/stdout protocol (§3), because the built-in GitHub source already uses it. Today only built-in sources are registered, in code. When registering a user command in config lands (#1171), the page gains that config block and the contract test kit, along with a portable skill (`plugin/skills/reactor-source/`) that walks a user through writing a source script.

## Epic #1171 impact (to edit into the epic after approval)

1. **Routing:** the event field `project` ("deliver to") becomes `source` + `topic` ("came from"). Who receives an event is decided by per-project subscriptions, not by the event.
2. **Config:** move from source-centric (`reactors.<src>.projects`) to project-centric (`projects/<name>.json → reactor.subscribe.<source>: topics`). Global `reactor` holds the source definitions and defaults.
3. **Change detection:** the queue no longer does "state event" transition detection. The source owns all change detection and gets an opaque `state` round-tripped by squadrant. The queue only dedupes by id.
4. **Queue model:** one append-only pool per source with per-source `seq`, plus per-project cursors and `since` per topic. Delivery state, batching and receipt are per project. Add retention as a requirement.
5. **Runner protocol:** stdin gains `topics` (keep state for these), `live` (poll these now) and `state`, and the id rule (ids from upstream data or stored state, never poll time) becomes part of the contract. Stdout returns `state` in place of a separate cursor.
6. **Polling gate:** a source runs only for topics with at least one live, enabled subscriber.
7. **Observability (phase 4):** per project, lag per source and pending receipt age; per source, last poll and last error.
8. **Phase 2** is mostly delivered by this change: the queue, and the exec runner with GitHub as an out-of-process source. What remains is registering user commands from config (`reactor.sources.<id>.command`) and the contract test kit.
9. **New follow-up issue:** GitHub source PR selection options (authored / review-requested / mentioned / ready / all), configured per subscription.
