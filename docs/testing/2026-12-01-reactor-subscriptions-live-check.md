# Reactor subscriptions: live check on an isolated dev daemon (2026-12-01)

Branch `feat/reactor-subscriptions` (build of e52d7f2c), squadrant 0.39.0, node 22.23.1, cmux 0.65.2, Claude Code captains, macOS.
Dev root `$TMPDIR/squadrant-dev` (stateRoot `$TMPDIR/squadrant-dev/state`). The production daemon and `~/.config/squadrant` were not touched.
Test repo: private throwaway `tu11aa/autopilot-trial-tmp`, PR #4 (authored by the gh user).

| Step | Result |
|---|---|
| 1. Dev daemon, two projects on one repo, captains up | PASS (2 deviations, below) |
| 2. Comment reaches both captains once, one pool line, child process per tick | PASS |
| 3. Closed captain misses it, gets it once after relaunch | PASS |
| 4. v1 `github-reactor/appA.json` migrated, no message for pre-existing comments | PASS, with one defect found next to it (below) |
| 5. `dev down`, results written | PASS |

## Defect found: a pending reactor message is lost if the daemon restarts more than 5 minutes after it was enqueued

The daemon's captain delivery loop silently acks any mailbox entry older than `daemon start - 5 min` (`STALE_THRESHOLD_MS`) unless it is a terminal kind or a non-daemon `captain.message` (`packages/core/src/daemon/delivery-loop.ts:502-512`, exemption at :508). Reactor messages are `captain.message` with `source: "daemon"`, so they are not exempt. The reactor's receipt (`isDelivered`, `packages/cli/src/squadrantd.ts:700`) only reads the captain cursor's `lastAckedSeq`, so it takes that silent ack as delivery and moves the project cursor past the events. They are then gone.

Seen live (step 4): the gap comment C2 was enqueued for appA at 10:12:09 (`pending.mailboxSeq: 1`). The dev daemon restarted at 10:17:29:

```
10:17:30.575Z delivery seq=1 kind=captain.message outcome=stale-skipped
appA cursor before: {"acked":{"github":0},...,"pending":{"mailboxSeq":1,"upTo":{"github":1}}}
appA cursor after the next tick: {"acked":{"github":1},"since":{"github:tu11aa/autopilot-trial-tmp":0}}
```

The appA pane never showed C2. This contradicts docs/reference.md → Reactor ("a pending message stays pending, so nothing is replayed and nothing is lost"; "catches up when the captain is back (within the 7 days)") whenever a daemon restart, including the upgrade restart that runs the v1 migration, happens while a reactor message has been pending for more than 5 minutes. The stale-skip rule predates this branch (v1 had the same exposure). Possible fixes: exempt reactor messages from the stale-skip, or record the skip so the reactor re-sends.

## Deviations from the brief

1. **Comments come from a bot.** The reactor skips the gh user's own comments, and only one GitHub account was available. So the PR branch carries a workflow (`.github/workflows/reactor-live-check-comment.yml`, `on: pull_request [opened, synchronize]`) that posts `live-check/comment.txt` as `github-actions` on each push. One own comment (OWN1) was also posted to check that own comments are skipped.
2. **Dev daemon restarted once.** `dev up` writes a fresh config with only `devtest`. The daemon's delivery loop reads the project list once at start (`packages/core/src/daemon/delivery-loop.ts:366`), and under an isolated config `projects add` does not restart the daemon. So appA/appB mailbox entries were never delivered until the dev daemon restarted (the reactor itself re-reads config each tick and enqueued correctly). There is no `dev restart`, so a small script killed the dev daemon pid and respawned `dist/squadrantd.js` the same way `dev up` does. Production was not involved. This is a dev-tooling gap, not a reactor defect. The restart was done after the 5-minute mark, which is what exposed the defect above.

Also: the trust dialog appeared once per clone on first launch. This is expected, because `launch` pre-trusts only paths under the dev root and the clones live outside it.

## Setup (step 1)

```bash
pnpm build
# v1 state from the develop build (08ed30b4), before dev up (step 4):
git show develop:packages/cli/src/lib/github-reactor.ts > live/v1/github-reactor.ts
node --experimental-strip-types live/v1/run-v1.mts $TMPDIR/squadrant-dev/state live/appA
#   -> "github-reactor: appA: baseline of 2 open PR(s) recorded"  (writes state/github-reactor/appA.json)
node dist/index.js dev up
# isolated config (SQUADRANT_CONFIG=$TMPDIR/squadrant-dev/config.json, checked before each edit):
#   reactor: { enabled: true, intervalMs: 30000 }; projects appA, appB -> live/appA, live/appB (two clones)
#   projects/appB.json: { "reactor": { "subscribe": { "github": ["tu11aa/autopilot-trial-tmp"] } } }
squadrant launch appA --headless; squadrant launch appB --headless
squadrant ping appA|appB "Throwaway live-check captain: stay idle, do nothing, and just reply \"ack\" to each incoming message."
```

Comments on PR #4, in order:

| id | author | created (UTC) | role |
|---|---|---|---|
| C1 | github-actions | 10:09:20 | before the v1 baseline: must never be reported |
| C2 | github-actions | 10:10:15 | after the v1 baseline, before the dev daemon's first poll |
| OWN1 | gh user | 10:19:03 | own comment: must be skipped |
| C3 | github-actions | 10:19:14 | step 2 |
| C4 | github-actions | 10:21:11 | step 3, appB captain closed |
| C5 | github-actions | 10:24:23 | step 2 repeat, to capture the pool line |

## Step 2: comment while both captains are up (PASS)

C3 (10:19:14) was enqueued at 10:19:46, delivered to appA at 10:19:55 and to appB at 10:20:03, which is within about 50s. Each captain got exactly one message. OWN1 appears nowhere.

```
inbox/appA.log seq 2: "GitHub update for appA:\n💬 PR #4 new comment from @github-actions: \"reactor live check C3: step 2, both captains up\" (…#issuecomment-7308007868)"
inbox/appB.log seq 1: "GitHub update for appB:\n💬 PR #4 new comment from @github-actions: \"reactor live check C3: step 2, both captains up\" (…#issuecomment-7308007868)"
daemon: 10:19:55.607Z delivery seq=2 … outcome=delivered (appA, claude-peer) / 10:20:03.693Z delivery seq=1 … outcome=delivered (appB)
panes:  "› Message from @squadrant: 📨 daemon · seq: 2" → "⏺ ack" (appA);  "… seq: 1" → "⏺ ack" (appB)
```

appB lists the repo both as its own topic and as `subscribe.github`, and it still got one message: the topic is de-duplicated. The pool line was compacted before it was sampled, so the repeat C5 captured it (`github.meta.json` head 4):

```
10:24:48 pool=[{"id":"gh:tu11aa/autopilot-trial-tmp#4:comment:IC_kwDOWCcE4s8AAAABs5lkfw","topic":"tu11aa/autopilot-trial-tmp","kind":"comment","subject":"PR #4",…,"seq":4,"source":"github","at":"2026-12-01T10:24:42.929Z"}]
10:25:22 pool=[]          # compacted once appA (acked 4) and appB (acked 4) had both delivered
```

C5 went to appA seq 4 (delivered 10:24:56) and appB seq 3 (delivered 10:25:04), one each.

`ps -ef | grep reactor-github.js`, sampled every 0.5s. There is one child per tick, about every 33s (30s interval plus the tick). Its parent is the dev daemon (pid 31464 before the restart, 15469 after). Each child was visible for at most about 3s. A plain `ps` between ticks found none.

```
10:19:45   501 39146 15469 … node ~/me/squadrant/.worktrees/reactor-subs/dist/reactor-github.js
10:19:46   501 39146 15469 … (same child; last sample)
10:20:17   501 47822 15469 … (next tick's child)
10:20:43   (no reactor-github.js child right now)
```

## Step 3: closed captain (PASS)

`squadrant shutdown appB` → `✔ Closed: ⚓ appB-captain`, then `10:20:52 [captain/runtime] appB pid=38419 → gone`. C4 (10:21:11):

```
pool 10:21:26: [{"id":"gh:…#4:comment:IC_kwDOWCcE4s8AAAABs5gY9w",…,"seq":3,…}]
appA: inbox seq 3 "GitHub update for appA: … C4 …", delivered 10:21:34; cursor acked 3
appB: no inbox entry; cursor stayed {"acked":{"github":2},…}; the pool kept seq 3 for it
```

Relaunched appB (`squadrant launch appB --headless`, alive 10:22:25):

```
appB inbox seq 2 (10:22:33): "GitHub update for appB:\n💬 PR #4 new comment from @github-actions: \"reactor live check C4: step 3, appB captain closed\" …"
10:22:37.899Z captain-channel appB: queued via claude-peer (agent mid-turn) / delivery seq=2 … outcome=delivered
appB cursor → {"acked":{"github":3},…}; pool 10:23:06: []  (compacted)
```

appB got C4 once, on the first tick after it came back. No later tick repeated it (checked for 70s).

## Step 4: v1 migration (PASS, see the defect above)

The v1 file (develop build, 10:09:39) had PR #3 and PR #4, with C1 (`IC_kwDOWCcE4s8AAAABs5N9MA`) already seen. On the first tick (10:12:05):

```
10:12:06.496Z appA: migrated v1 github-reactor state
state/github-reactor/appA.json.migrated     (the original file, renamed)
reactor/sources/github.state.json: topics["tu11aa/autopilot-trial-tmp"].initializedAt = "2026-12-01T10:09:39.803Z"   (the v1 baseline, not re-baselined)
reactor/projects/appA.json: {"acked":{"github":0},"since":{"github:tu11aa/autopilot-trial-tmp":0}} (written at pool head 0)
pool: only C2 (seq 1). C1 was never pooled or sent to anyone.
appB (no v1 file, first enable): started at head, {"acked":{"github":1},…}, so no backlog.
```

The appA tick then enqueued C2 (the comment made between the v1 baseline and the new daemon), which shows the baseline was carried over rather than redone. That message was later stale-skipped by the delivery loop on the dev daemon restart; see the defect above.

## Step 5: teardown (PASS)

`squadrant shutdown appA` / `appB` (both `✔ Closed`), then `node dist/index.js dev down`:
`dev down: removed 2 trust entries from ~/.claude.json` / `dev daemon down (pid 15469); removed $TMPDIR/squadrant-dev`.
Afterwards: no dev root, no app workspaces in cmux, and no `squadrantd.js` or `reactor-github.js` process from the worktree. PR #4 and its branch stay open on the throwaway repo.
