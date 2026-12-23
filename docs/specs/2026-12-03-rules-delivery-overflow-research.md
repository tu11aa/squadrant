# Rules delivery when MUST/MUST-NOT rules overflow: research

- **Date:** 2026-12-03
- **Status:** research note for the operator and captain. No code or KB changes were made.
- **Trigger:** #1208 (MUST rules silently overflow at session start, nothing matches at tool time). Draft PR #1210 (tool-time rule hints) was judged too shallow: the overflow is the root cause.
- **Related:** #1183 (rules KB hygiene), #979 (KB phase 2 shared core, `appliesTo`), #902 (deferred delivery follow-ups), #893 (knowledge epic), specs `2026-10-07-rules-kb-design.md` §6 and `2026-11-12-knowledge-storage-model-design.md` §6.

## Names used in this note

| Name | What it is |
|---|---|
| #1208 | Issue: two active MUST rules about stacked PRs were missed; nothing warned the captain |
| #1210 | Draft PR: PreToolUse rule hints for Bash commands and `crew_send` text, plus a louder overflow line |
| #1183 | Issue: rules KB hygiene (usage, size caps, compact index, consolidation) |
| #979 | Issue: KB phase 2 shared core; its 2b-2 part adds `appliesTo` and the propose/review write path |
| #902 | Issue: deferred rules-KB follow-ups (T2 rerank, mechanical checks, PreToolUse(Edit) reminder) |
| #556 / #1007 / #1068 | Existing PreToolUse deny guards: crew memory writes, AI attribution trailers, subagent crew signals |
| hard rule | An active rule with modality `must` or `must-not` |
| orphan rule | A hard rule with no `triggers.keywords`, `triggers.expanded`, `triggers.globs` and no `anchors` |
| channel | A point where squadrant injects rules: session start, prompt (UserPromptSubmit), read (PostToolUse on a file read), command (#1210) |
| the group KB | The shared rules KB behind the #1208 incident (two projects subscribe to it) |

## 1. Question and definition of done

**Question.** How should squadrant get every MUST/MUST-NOT rule in front of an agent at the moment it matters, when a project has far more hard rules than fit in the session-start block?

**Done** for this note: the root-cause chain backed by data, options with trade-offs, one recommendation with an order of work, and a verdict on #1210.

**Done** for the eventual fix (proposed acceptance criteria):
1. A coverage report lists 0 active hard rules that no channel can reach.
2. Replaying #1208: `gh stack link <a> <b>` and `gh pr edit <n> --base <branch>` put the two stacking rules in front of the agent **before** the command runs.
3. The session-start block stays within a stated budget however many hard rules the KB holds.
4. Audit metrics separate the channels (session / prompt / read / command / gate), so a gap shows up in numbers before an operator catches it.

## 2. What was measured

Method: read-only. Frontmatter parsed for every rule file in the group KB; audit log `~/.local/state/squadrant/audit/*.jsonl` read for 2026-11-03 to 2026-12-03; `squadrant rules match` replayed with `SQUADRANT_AUDIT_DIR` pointed at a scratch dir so the replay did not touch the real audit log.

### 2.1 Size

| Measure | Value |
|---|---|
| Rule files (minus `_proposed/`, `_archive/`) | 268: 206 active, 62 retired |
| Active by modality | 117 must, 67 must-not, 22 should |
| Hard rules | 184 (all in the shared layer; no project-layer rules) |
| Hard rules with `session: false` | 24, so 160 compete for the session block |
| Shown at session start (replay) | 17 lines, then `+143 more: squadrant rules list --brief` |
| Session budget | `INJECT_MAX_CHARS` = 3,200 chars (≈800 tokens), `SESSION_RULE_CAP` = 20 |
| All 184 hard rule lines | 34,782 chars (≈8.7k tokens), about 11× the budget |
| Line length | median 140, p90 366, max 932 chars (one process rule bundles about eight obligations) |
| Ids only, grouped by category | 4,436 chars (≈1.1k tokens) for all 184 |

### 2.2 What the channels actually delivered (30 days)

| Channel (audit `trigger`) | Surfacings of hard rules | Distinct hard rules reached |
|---|---|---|
| session | 10,137 | 86 |
| prompt | 6,982 | 171 |
| read (`tool`) | 285 | 37 |
| any | | 184 of 184 |

December session starts alone: 1,370 surfaced vs 11,074 suppressed, so about 11% of the hard set is in context at start.

Every hard rule reached *some* session in 30 days, so "no trigger" does not mean "unreachable": the prompt matcher also scores rule ids and statements. The problem is timing and odds, not total absence.

### 2.3 The two #1208 rules

- At session start they were **suppressed in every session for 30 days** (zero session surfacings).
- On the prompt channel they were surfaced on some prompts and suppressed on more: scores from 2 to 18, dropped by the 3-per-prompt cap (`PROMPT_RULE_CAP`) or the whole-word bar.
- Once a prompt surfaces a rule, the per-session seen set hides it for the rest of that session. The seen set is never cleared on compaction (only a 7-day TTL prunes it), so in a long captain session that was compacted, a rule shown before the compaction does not come back.
- Replay on one subscribing project:
  - English prompt "stack these PRs on top of each other so they merge easily" → `git.stacked-prs-gh-stack` surfaces.
  - Operator's Vietnamese prompt "stack tụi nó lên nhau cho dễ merge" → only a related review rule surfaces, not the stacking rule.

### 2.4 Orphan rules and where they come from

- 34 of 184 hard rules are orphans by the definition above. (The captain counted 32 using only keywords/expanded; the small gap comes from the counting rule, not from a different KB.)
- **31 of the 34 come from the agent/operator write path** (source ref `agent:…` or `operator:…`), 3 from documents. Of the 34 hard rules written from chat, 31 are orphans.
- Cause in code: `proposeAgentRule` (`packages/core/src/knowledge/review.ts`) writes no `triggers`, and review computes `anchors` *from* triggers (`computeAnchor(p.root, fm.triggers, …)`), so a chat-born rule gets neither. Doc extraction (knowledge-extract skill) does write triggers.
- These are the corrections the operator made after an incident, so they are the rules most likely to matter and the least likely to be delivered.

### 2.5 When each rule matters (rough hand classification)

| Moment the rule matters | Hard rules | Chars | Orphans |
|---|---|---|---|
| Writing code in some area (content of a file) | 111 | 15.9k | 3 |
| Running a command or taking an action (git, gh, PR, DB, tests, make) | 47 | 9.0k | 11 |
| A workflow step (writing a brief, reviewing, reporting, asking the lead) | 26 | 9.9k | 20 |

Workflow rules are 77% orphans and mostly captain-only. Code rules already carry triggers and anchors (the read channel reaches them). Command rules are the class behind #1208, and the command text names the tool in English whatever language the operator wrote in. That is the real strength of #1210.

## 3. Root-cause chain

1. **Premise.** The design (rules-KB spec §6) puts *all* hard rules in the always-on session block and treats the prompt and read channels as best-effort extras for anything else.
2. **Growth.** The group KB reached 184 hard rules, 11× the budget. The guarantee silently became "about 10%", and nothing but a `+N more` line said so.
3. **Selection is relevance-blind.** Order is project layer (a no-op: every rule is shared), then smoothed cite rate, then modality, then id. A hidden rule is never surfaced at start, so it never gets data and stays hidden; a new rule starts at the prior. Nothing about the session (role, project, current work) enters the choice.
4. **The fallback channels were built for hints, not for guarantees.** Lexical, English, at most 3 per prompt, a strict bar, a seen set that survives compaction. They reach most rules sometimes (171 of 184 in 30 days), but nothing ties a rule to the moment its action happens.
5. **The write path makes orphans.** Rules captured from the operator's corrections are written with no triggers or anchors, so they can match only on words of their id or statement and never on a file read.
6. **There was no action-time channel.** In Claude Code a PreToolUse `additionalContext` lands next to the tool result: the agent reads it after the command ran (hooks reference: "Claude reads the reminder on the next model request"; for PreToolUse it is placed next to the tool result). A deny is different: it "blocks the tool call, and shows Claude the reason" before anything runs.
7. **Nothing measured coverage.** No report says "this hard rule has no channel that fires at its moment", and no metric counts overflowed sessions.

The operator's framing holds with one refinement: overflow is the root, but the orphans have their own cause (step 5). While every rule fitted in the session block, triggers did not matter, so the overflow is what exposed the write-path gap.

## 4. Prior art

Checked today: IFScale and the Claude Code hooks reference. The rest is summarised from public docs as remembered; re-check before quoting any of it in a public issue.

- **Activation tiers are the common shape.** Cursor project rules: *Always*, *Auto Attached* (file globs), *Agent Requested* (the model pulls a rule by its description), *Manual*. Windsurf: *Always On*, *Glob*, *Model Decision*, *Manual*. Kiro steering: *always*, *fileMatch*, *manual*. In all three the always-on part is meant to stay small, and most rules attach to a file pattern or are pulled by name and description.
- **Progressive disclosure.** Claude Code skills keep only name and description in context and load the body on demand. #1183 already asks for "a compact rules index in the prompt, full text on demand".
- **Deterministic enforcement beats reminders for must-happen-before rules.** Claude Code presents hooks as the deterministic layer next to advisory instruction files. squadrant already ships three deny guards in the same PreToolUse entry (#556, #1007, #1068) with pure decision functions in `packages/agents/src/interactive/claude.ts`. For code content, repos use linters, CI and branch protection; #902 already lists "mechanical checks generated from rules" and a "PreToolUse(Edit) reminder/blocking", both gated on evidence. #1208 is that evidence.
- **More instructions in context is not free.** IFScale ("How Many Instructions Can LLMs Follow at Once?", arXiv 2507.11538, NeurIPS 2025): instruction-following accuracy falls as the count of simultaneous instructions grows, the best models reached about 68% at 500, and earlier instructions are favoured. Showing all 184 rules at once would put many instructions in one block and lower the odds for each one.

## 5. Options

| | Option | Gains | Costs / risks | Verdict |
|---|---|---|---|---|
| A | Raise the budget; show all hard rules | Trivial | ≈8.7k tokens at every start and compaction; grows with the KB; per-rule compliance drops with density (IFScale) | No |
| B | Compact index: every in-scope hard rule id, grouped by category, replaces `+N more` | The agent knows each rule exists by name; no schema change; ≈1.1k tokens for all 184, less after scoping | The agent must still pull the text; id quality matters (the ids here are descriptive slugs) | Yes, first |
| C | Scope by project (`appliesTo`, planned in #979 2b-2) and by role (new `roles: [captain, crew]`) | Drops rules that can't apply to this session | Not enough alone: captain-relevant hard rules ≈73 (≈19k chars), crew ≈158 | Yes, with D |
| D | **Delivery class per rule** (`always` / `path` / `command` / `workflow`) and a **coverage invariant** | Every rule gets a moment; the always tier stays small by construction; admission can be checked | One new field; backfill of existing rules; a wrong class = a missed rule (the invariant catches empty matchers, not wrong ones) | Yes, core of the fix |
| E | **Enforce** rules that must hold before an action: (E1) PreToolUse deny with the rule text for flagged command rules; (E2) repo lint/CI for code-content rules | The only channel that lands *before* the action, in any language | A false positive costs one turn; deny policy is the operator's call; E2 lives in the target repo, not squadrant | E1 yes for a short flagged list; E2 as review suggestions |
| F | Consolidate (#1183): merge duplicates, split bundled rules into atomic ones, cap statement length (≈200 chars) | Fewer tokens; sharper matching | Does not change how cost scales with KB size | Yes, steady hygiene |
| G | Language-independent prompt matching (normalise/translate or embeddings, #902 T1) | Helps non-English prompts | The prompt is the weakest moment for command rules; adds latency or a model; still capped at 3 | Defer; the command channel covers #1208 |

## 6. Recommendation

Three jobs, each with its own channel, and one invariant that ties them together.

### 6.1 Know (session start)

- Full text only for the **`always`** class, kept within the current budget (≈20 lines, 3,200 chars). These are rules with no better moment: behavioural ones such as "never merge a PR".
- After them, a **compact index of every other in-scope hard rule**, ids grouped by category (`git: stacked-prs-gh-stack, gh-stack-base-develop-no-sync, …`), with one line: "before acting in one of these areas, `squadrant rules show <id>`". This replaces `+N more`.
- Scope both by project (`appliesTo`) and by role (new optional `roles`; absent = both).
- Expected size: ≈800 + ≤1.1k tokens before scoping, less after. That is about twice today's block, and it holds as the KB grows because index lines are short.

### 6.2 Remind at the moment (action time)

| Class | Matcher (data on the rule) | Channel |
|---|---|---|
| `path` | `triggers.globs`, `anchors` (exist today) | read (exists); add Edit/Write before the edit (#902 item) |
| `command` | new `triggers.commands`: command heads with optional flags, e.g. `gh stack link`, `gh pr edit --base`; derived at review from the code spans in the statement (23 hard rules already name a command in their text) | #1210's pre-tool matcher, keyed on these heads first, its heuristic as the fallback |
| `workflow` | the skill or brief the rule belongs to | loaded with that skill; matched on the crew brief text (the prompt channel already reads spilled brief files) |

Clear the per-session seen set on `SessionStart(source=compact)`, as #1210 already does for its own hint file. A rule shown before a compaction is no longer in context.

### 6.3 Enforce what must hold before (gates)

- A rule may carry `gate: soft | hard` (operator sets it at review; default none).
  - **soft:** when the command matches and does not already comply, deny once per (rule, command head) per session, with the rule text as the reason. The agent reads it before anything ran and can retry with a compliant command.
  - **hard:** always deny; for absolute must-nots on irreversible actions (merge, force push to a shared branch, push to a protected branch, DB work against a non-local target).
- Implement as an agent-neutral decision function in core, next to the existing guards, sharing #1210's matcher. Codex, Gemini and OpenCode wire it from their own pre-tool hooks where they have one (CLAUDE.md multi-agent direction).
- A "complies" check is per rule and optional (e.g. "has `--base develop`"). Without one, a soft gate is a plain speed bump.
- Do **not** use `updatedInput` to rewrite commands silently: it hides the rule from the agent and the operator.
- Code-content rules that a linter could check get a "make this a check" note at review. The check itself goes in the target repo.

### 6.4 Guarantee and measure

- **Coverage invariant**, checked at approve and at every reconcile (`knowledge doctor` reports it): every active hard rule is `always`, or its class has a non-empty matcher. Violations block approval of new rules and list existing ones for review.
- **Fix the write path:** `proposeAgentRule` and the reviewer must set a class and its matcher; review computes anchors from those.
- **Backfill** the 34 orphans through knowledge-review, as data in the KB with operator approval. No code change touches rule files.
- **Metrics per channel:** surfaced, suppressed and cited by trigger (`session`, `prompt`, `read`, `command`, `gate`). Add the count of uncovered hard rules, the size of the always tier and how often the index is used (`rules show` after an index entry).

### 6.5 Order of work

| Step | Content | Size | Depends on |
|---|---|---|---|
| P0 | Merge #1210 with the changes in §7; clear the seen set on compaction; compact index replaces `+N more`; read-only `rules coverage` report | small | none |
| P1 | Delivery class + `triggers.commands` + `roles` + coverage invariant + write-path fix; backfill via review | medium | `appliesTo` from #979 2b-2 (can ship without it; scoping by project lands with 2b-2) |
| P2 | Gates (`soft`/`hard`) for a short operator-chosen list; Edit/Write path channel; consolidation pass (#1183) | medium | P1 heads; operator's gate list |
| Later | Language-independent prompt matching, embeddings, T2 rerank | | data from P0/P1 metrics |

## 7. Verdict on draft PR #1210

**Keep it as the `command` channel, with three changes.** It is the only channel whose input is language-free and names the tool, which is exactly the #1208 failure.

1. **Separate audit trigger.** It logs `trigger: tool`, the same value the read channel uses, so the metrics cannot tell the two apart. Use `command`.
2. **Prefer structured heads.** Keep the current heuristic (head phrase vs id/statement, flags, stop-list) as the fallback, and look up `triggers.commands` first once P1 adds it. Stop tuning keyword heuristics in this PR: more stop-list work gives little back.
3. **Say what it is.** In Claude Code the hint arrives after the command ran. The docs and the PR body should call it a nudge for the next step and point to the gate (P2) for the "before" guarantee.

The loud overflow line can merge as is. The compact index (P0) replaces it.

## 8. Open questions for the operator

1. **Gates.** Which actions may deny: soft speed bump only, or hard deny too? Which rules go on the first list?
2. **`roles` field.** Accept a new optional rule field? Who sets it: the reviewer agent at approve, with the operator confirming?
3. **Budget.** Is ≈2k tokens at session start (always tier + index) acceptable, against ≈800 today?
4. **Backfill.** Run the 34-orphan backfill as one knowledge-review batch that the operator approves?
