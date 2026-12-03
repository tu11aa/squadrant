# Reactor sources handbook

The reactor tells captains about things that happen outside squadrant, such as a pull request being merged or commented on. This page explains how it works and what an event source has to do. GitHub is the only source today, and it already follows everything below. Config and the GitHub rules are in [docs/reference.md](../reference.md#reactor-opt-in).

## The mental model

- **Source.** Something that can be polled for changes, with an id and a label: `github` / `GitHub`. A source runs as its own child process, once per tick.
- **Topic.** One thing a source watches. Each source defines what its topics are. For `github` a topic is a repo, `owner/repo`.
- **Event.** One change the source found, such as "PR #88 got a new review". It has a stable `id`, the `topic` it came from, and a one-line `summary` the captain reads.
- **Pool.** One append-only file per source holding every new event once, numbered by `seq`. Many projects read the same pool, so a repo is polled once however many projects care about it.
- **Cursor.** Each project's own place in each pool: how far it has read, and which topics it subscribes to.
- **Receipt.** A project's cursor moves forward only once the daemon sees that the captain message carrying those events was delivered to the captain pane.

```
 config: projects/<name>.json reactor.subscribe
        |
        v
 daemon tick ──► topics / live lists per source
        |
        v
 source process (stdin: topics, live, state)
        |
        |  stdout: events, state, errors
        v
 pool  <stateRoot>/reactor/pools/<source>.jsonl   (dedupe by id)
        |
        +──► project A cursor ──► one captain message ──► receipt ──► cursor moves
        |
        +──► project B cursor ──► one captain message ──► receipt ──► cursor moves
```

## How a project subscribes

A project with the reactor on is always subscribed to its own GitHub repo. To hear about other topics, list them per source id in `~/.config/squadrant/projects/<name>.json`:

```json
{ "reactor": { "enabled": true, "subscribe": { "github": ["acme/core"] } } }
```

Config is re-read every tick, so no restart is needed. A topic added later starts at the current end of the pool: the project does not get events another project already received. A topic removed and added again counts as new.

Each tick the daemon builds two lists per source:

- **topics**: every topic any enabled project subscribes to, whether or not its captain is up. The source keeps state for these.
- **live**: the topics with at least one enabled subscriber whose captain is up. The source polls only these.

A topic in `topics` but not in `live` is not polled, and its state is kept as it is, so when a subscriber comes back the next poll covers the gap. A topic that leaves `topics` should have its state dropped by the source.

## The protocol

One run is one child process. The daemon spawns the source's command, writes one JSON object to its stdin, closes stdin, and reads one JSON object from its stdout. The built-in GitHub source is `node <dist dir>/reactor-github.js`, a bundled entry next to `squadrantd.js`.

**stdin**

```json
{ "source": "github", "topics": ["acme/app", "acme/core", "acme/lib"], "live": ["acme/app", "acme/core"],
  "state": { "topics": { "acme/app": { "initializedAt": "2026-11-28T07:00:00Z", "prs": {} },
                         "acme/core": { "initializedAt": "2026-11-30T07:00:00Z", "prs": {} },
                         "acme/lib": { "initializedAt": "2026-11-29T07:00:00Z", "prs": {} } } },
  "config": {} }
```

- `state` is whatever the source returned last time (shortened here: real GitHub state lists the tracked PRs), or `null` on the first run. squadrant stores it in `<stateRoot>/reactor/sources/<source>.state.json` and never looks inside it.
- `config` is empty today.
- The source is run every tick, even when `live` is empty, while any project has the reactor on and the source is not paused by a rate limit, so it can drop state for topics that left `topics`. It should make no network calls then.

**stdout**

```json
{
  "events": [
    { "id": "gh:acme/app#88:comment:PRR_kw123", "topic": "acme/app", "kind": "comment", "subject": "PR #88",
      "summary": "💬 PR #88 new review (APPROVED) from @alice: \"looks good\" (https://github.com/acme/app/pull/88)",
      "url": "https://github.com/acme/app/pull/88" }
  ],
  "state": { "topics": { "acme/app": { "initializedAt": "2026-11-28T07:00:00Z", "prs": {} },
                         "acme/core": { "initializedAt": "2026-11-30T07:00:00Z", "prs": {} },
                         "acme/lib": { "initializedAt": "2026-11-29T07:00:00Z", "prs": {} } } },
  "errors": [
    { "topic": "acme/core", "message": "HTTP 502" },
    { "message": "API rate limit exceeded", "kind": "rate_limit", "retryAfter": "2026-12-01T09:05:00Z" }
  ]
}
```

- `events` is required. squadrant needs a string `id`, `topic` and `summary` on every event; `kind`, `subject`, `url` and `occurredAt` belong to the source.
- `state` is the new state, stored as given and passed back on the next run.
- `errors` is optional. Each entry needs a string `message`. An entry with a `topic` is about that topic; an entry without one is about the whole source. Set `kind: "rate_limit"` for a rate limit, and `retryAfter` (ISO time) when the source knows when it resets.

**stderr** is logged by the daemon, prefixed `reactor:<source>:`, capped at 2000 characters per run. Use it for diagnostics, never for results.

**Failure.** The run failed, and the daemon logs it, queues nothing and keeps the old state, when any of these happens:

- the process exits non-zero, or is killed;
- stdout is not JSON, or has no `events` array;
- any event is missing a string `id`, `topic` or `summary`;
- `errors` is present but is not an array of entries with a string `message` (and string `topic`, `kind`, `retryAfter` when given);
- the run takes longer than **120 seconds**; the process is then killed with SIGKILL.

The check is strict: one bad event fails the whole run, so a half-valid output never moves state forward. A failed run counts as a source-wide error for the health rules below.

### Event ids

An event id must be built from upstream data or from the source's stored state, never from the time of the poll. squadrant drops any event whose id is already in the pool. If the daemon crashes after storing the events but before storing the new state, the next run gets the old state and re-emits the same events; the same ids are what make that safe.

GitHub uses `gh:<topic>#<n>:comment:<comment id>`, `gh:<topic>#<n>:merged:<merged at>`, `gh:<topic>#<n>:closed:<closed at>` and `gh:<topic>#<n>:conflict:<k>`, where `k` is a per-PR conflict counter kept in the source state, because a PR can conflict, be fixed and conflict again.

### Health and rate limits

A topic that keeps failing must not go quiet: a captain waiting for a core PR to merge would trust the silence. squadrant tracks errors per topic (and `*` for the whole source) in `<stateRoot>/reactor/sources/<source>.health.json` and tells the subscribed captains:

- **Rate limit:** at once, on the first failure. squadrant does not run the source again before `retryAfter` (or before the next tick, if there is none). A rate limit is per account, so it is announced once for the whole source.
- **Any other error:** after the topic has failed continuously for 30 minutes.
- Each outage is announced once. When the topic reads again after an announced outage, the captain gets one recovery line.

The lines read like this:

- `⚠️ GitHub reactor cannot read acme/core since 15:20: <error>. Its events are delayed until it recovers.`
- `⚠️ GitHub reactor hit the GitHub API rate limit (resets 16:05). It polls 3 repo(s) every 120s; to poll less, raise reactor.intervalMs in the squadrant config.`
- `✅ GitHub reactor reads acme/core again (was failing since 15:20).`

The runner keeps the machine's environment out of this: a failed poll right after a wake is discarded and retried, and a failed poll with no TCP route to api.github.com is "offline" (backoff, no alert, at most one "Machine offline" line on recovery after 2 hours or more). Sources do not need to handle either. See [docs/reference.md](../reference.md#reactor-opt-in).

They go through the pool as ordinary events (`kind: "reactor.health"`, ids `reactor:<source>:<topic>:down:<since>` / `…:up:<since>`), so delivery, batching, the receipt and retention apply to them too. A source-wide line has `topic: "*"` and goes to every project subscribed to any topic of that source.

## How to add a source

**A source must:**

- poll only the `live` topics, and keep state for every topic in `topics`;
- drop the state of a topic that is no longer in `topics`, so subscribing again gives a fresh baseline;
- treat a topic it sees for the first time as a silent baseline, with no events for what already exists;
- own its change detection: decide what counts as a change by comparing with its stored state;
- keep everything it needs between runs in `state`;
- build every event id from upstream data or stored state, never from the poll time;
- return the envelope above: `events` with a string `id`, `topic` and `summary` each, the new `state`, and `errors` for topics it could not read;
- keep a failing topic's old state and report it in `errors`, while the other topics still proceed;
- finish well within 120 seconds.

**squadrant does for it:**

- builds the `topics` and `live` lists from project config, every tick;
- stores `state` and passes it back on the next run;
- dedupes events by id and appends them to the source's pool;
- delivers per project: one captain message per project, the receipt, one pending message at a time;
- removes events every subscriber has acked, and any event older than 7 days;
- tracks health and tells the subscribed captains about outages and rate limits.

**A source must never:**

- act on events (merge, comment, run commands);
- send anything to captains itself, or write to a mailbox;
- keep its own files; everything goes in `state`;
- put results on stderr or anything but the one JSON object on stdout.

## Today

Today, built-in sources are a process entry plus a line in the daemon's `sources` list; registering your own command in config is coming in #1171.
