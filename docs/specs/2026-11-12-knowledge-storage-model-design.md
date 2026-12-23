# Knowledge storage model: what goes where, for how long, and how it links: Design

- **Status:** brainstormed with the operator 2026-11-09..12. Every decision below is the operator's unless marked *builder's call* or *captain's call*.
- **Epic:** #893 (knowledge architecture). **Touches:** #979 2b-2 (propose / review / promote + dedup), #980 (phase 3: decisions), #981 (phase 4: distill + wiki), #983 (phase 6: workspace / state paths).
- **Parent specs:** [`2026-10-10-knowledge-base-architecture-design.md`](2026-10-10-knowledge-base-architecture-design.md) ("arch spec", decisions K1–K12), [`2026-10-27-kb-phase2-shared-core-design.md`](2026-10-27-kb-phase2-shared-core-design.md) ("phase 2 spec", decisions D1–D10), [`2026-10-13-kb-raw-lifecycle-design.md`](2026-10-13-kb-raw-lifecycle-design.md).
- **Amends:** arch spec K5 and §3 "level routing on write", phase 2 spec D5 rule 2 (see §6); arch spec K1 "plugin skills are product code, not KB" (see §9a: the operator's and the group's own skills become a KB domain; squadrant's shipped skills stay product code). Everything else in those specs stands.

## Names used in this document

| Name | Meaning | Defined in |
|---|---|---|
| raw | A source kept as it arrived: transcript, pasted chat, prototype, PDF, slide deck | §3.1 |
| extracted | An item an agent derived from raw: decision, rule, wiki page | §3.1 |
| direct | An item the operator states or decides while working, with no raw behind it | §3.1 |
| retention class | How long a workspace file is kept: scratch, evidence, report, permanent | §7 |
| promotion | Moving a workspace file into the KB because something permanent depends on it | §7.2 |
| intake | The one entry point for raw the operator hands over | §8 |
| `appliesTo` | Item field that limits automatic injection to some projects | §6 |
| tier 1/2/3 | The three layers of a decision record: line, body, provenance | §5 |
| skills domain | The operator's and the group's own skills (procedure + optional script kit), stored in the KB | §9a |
| D5, D10 | Phase 2 spec decisions: write-home resolution; two gate modes with `confirmed` | phase 2 spec §3 |
| K5, K7, K12 | Arch spec decisions: one home per project; storage by lifecycle; unused expiry | arch spec §2 |

## 1. Why

The operator cannot remember where anything is. Measured on 2026-11-09 on the operator's machine (one group KB with two projects, plus squadrant itself):

1. **Eleven places hold knowledge** for about ten kinds of information. Decisions alone sit in six: KB `shared/decisions/` (team process records), workspace decision logs of each project (feature design decisions, two logs for the same feature area in two projects), handoff `decisions`, thread decision records, a reference HTML file, and pointers in native memory.
2. **The same kind of thing lands in different places.** Feature design decisions live in `workspace/<project>/artifacts/decisions/`, outside the KB: not searchable, not injected, invisible to the sibling project. A KB rule (`must`) even pins the decision log of one feature area to one project's workspace.
3. **Project-level KB folders are unused.** `<kb>/projects/<p>/rules/` holds 0 files; one project has no folder at all. All ~260 rules are in `shared/`.
4. **Nothing links.** A decision row cites "chat 26 Oct". Raw files do not know what was extracted from them. Two meeting transcripts sit in a project workspace and were never extracted.
5. **No lifecycle for work files.** ~380 MB of workspace artifacts mix throwaway evidence (screenshots, browser logs, review HTML) with files that became sources of decisions (a crew report cited by five decision rows).
6. **Reconcile never re-reads raw** unless it changed, so superseded raw (an older prototype) and never-extracted raw (transcripts outside `sources.yaml`) go unnoticed.

Prior art reviewed with the operator: another team's agent-memory design (layered memory, typed facts with validity time, deterministic reconcile with authority order, review-mode channel memory), Hermes Agent (hard-capped always-loaded memory, raw session search, "lessons, not logs", optional write approval), Letta (background memory reorganisation), MADR and W3C PROV for decision records and provenance (§11).

## 2. Goals

1. **One rule decides where a thing goes.** Given any piece of knowledge or work file, an agent and the operator can say where it lives without asking.
2. **Session context stays clean.** Only current, applicable items are injected; history, provenance and archive are read only on demand.
3. **Everything permanent links both ways** to its sources (extracted → raw) and back (raw → what was extracted).
4. **Every workspace file has a lifetime**, and nothing that a permanent item depends on is ever deleted.
5. **The operator is not distracted.** Proposals wait quietly; only contradictions interrupt.

**Non-goals:** automatic capture from chat channels or meeting tools (raw always arrives by hand, §8); a knowledge graph, embeddings or vector search; a usefulness judge model (Jev stays parked); migrating or cleaning native memory; reworking `_user/profile` (it keeps its own spec); the GitHub status poller ("reactor", a separate future project, §7.3).

**Anti-goals (a failure even if it works):** a second copy of the same decision in two places; a provenance or archive text injected into a session by default; a file deleted while a permanent item cites it; a contradiction resolved silently by whichever item is newer; any company or private name in this public repo.

## 3. The model: three axes plus trust fields

### 3.1 Origin: raw / extracted / direct

| Origin | Examples | Arrives by |
|---|---|---|
| **raw** | meeting transcript, pasted chat, prototype snapshot, vendor PDF, onboarding deck | the operator hands it over (intake, §8) or `sources.yaml` declares it |
| **extracted** | a decision, rule or wiki page derived from raw | an agent proposes it from raw |
| **direct** | "save this", a decision made mid-task, a gap decided by the captain | the operator (or captain/crew) records it with no raw behind it |

**Origin is a field, not a location.** A direct decision and one extracted from a transcript live in the same folder and differ only in their trust fields (§4). Location is decided by the kind of item (decision, rule, wiki, raw) and by lifetime (§3.2), never by origin.

### 3.2 Lifetime: permanent vs temporary, with two kinds of time

- **Retention:** how long a file is kept. Temporary files live in the workspace with a retention class (§7). Permanent things live in the KB.
- **Validity:** how long the content is true. Permanent items are never deleted for being old; they are superseded and moved to `_archive/` with a reason (§7.4).

**The boundary rule:** *the KB holds what is permanent; the workspace holds what expires.* Permanence is earned, not declared at creation (§7.2), except raw, which is permanent on arrival because it cannot be recreated.

**Raw stays local.** The KB's `raw/` (and `.converted/`) stay git-ignored, as today (#951) and per the operator's standing rule that source documents are never pushed, not even to a private KB remote. "Permanent" for raw and promoted files means *never deleted on this machine*; items (decisions, rules, wiki) are committed as today. A `raw:` / `artifact:` ref that does not resolve on another clone is reported as "source not available on this machine", never as an error that blocks reads.

### 3.4 Where raw goes for each kind of home

Raw, promoted files and intake never go into a project repo (anti-goal: a public repo). *Captain's call:*

| Project home | Items written to | Raw / promoted files go to |
|---|---|---|
| group mapped to a KB | `<groupKB>/shared/` | `<groupKB>/raw/` |
| `kb:<name>` | that KB | that KB's `raw/` |
| `repo:docs` (open-source projects, e.g. squadrant) | the repo, as today (D6: files only, PR review) | the `personal` KB's `raw/` (created on first write, D5 rule 4 mechanism) |
| no group, no home | `personal` KB | `personal/raw/` |

The workspace expiry sweep (§7.3) runs **per workspace project**, driven by the daemon tick, independent of whether the project has a KB.

### 3.3 Scope: the group by default

Projects in one group are related; no project can be sure a sibling never needs its knowledge. So **everything in a group KB is shared and visible to every project in the group.** The only per-project distinction is whether an item is **injected automatically** into a project's sessions, controlled by `appliesTo` (§6). `_user/profile` stays the operator's own scope across groups.

## 4. Trust fields (common to decisions, rules, wiki, raw metadata)

These unify fields that exist today under different names (`decidedBy`, `decidedAt`, `approvedBy`, `supersedes`, free-text `sources`). Exact field names are the *builder's call*; the meanings below are fixed.

| Field | Meaning | Used for |
|---|---|---|
| `origin` | `raw` / `extracted` / `direct` | trust; reporting |
| `assertedBy` | who stated it: `operator` > human (lead, colleague, named in the source) > `captain` > `agent` (crew) > `extractor` | authority in conflicts (§9) |
| `verification` | `explicit` (said outright) / `inferred` (agent's reading) | trust; an inferred item never overrides an explicit one |
| `observedAt` | when squadrant learned it (paste date, session date) | ordering, noise removal |
| `validFrom` (optional `validUntil`) | when it takes effect / stops | "which is current"; a decision heard on day X may take effect on day Y |
| `sources[]` | each: `ref` (stable id, never a path) + `locator` (line, section, timestamp) + `quote` (short verbatim) | provenance (tier 3), audit, quote check |
| `supersedes` / `supersededBy` | the chain of replaced items | history; `as of` questions during audit |
| `appliesTo` | optional list of projects for automatic injection | §6 |

**Conflict order.** This restates the operator's thread decision of 2026-11-02, which is not yet written into #979 or the phase 2 spec; the 2b-2 brief must carry it: (a) a `dispute` outcome next to D2's duplicate / extends / new, judged by the proposing agent on the dedup candidates (no judge model); (b) authority order extractor/bridge < agent < captain < operator, and an auto-imported memory never overrides an operator-confirmed item; (c) a correction that dedups onto an existing profile trait logs a "missed" outcome on it instead of a duplicate.

One precedence, *captain's call*: a new item **may supersede** a current one only if its `assertedBy` is at least as high, its `verification` is `explicit`, and its `validFrom` is not older. In every other contradicting case it is a **dispute**. `verification` is a gate, not a separate ranking: an inferred item never supersedes anything on its own, whoever it is attributed to. What happens to a supersede the order allows is in §9.1.

**Refs are ids, not paths, for new items.** Files move twice (workspace → KB → `_archive/`), so a source ref in decisions, wiki and raw metadata names a stable id (`artifact:<id>`, `raw:<id>`, `session:<id>`, `issue:#N`, `commit:<sha>`) and squadrant resolves the current location. `session` is already a source ref kind (`SOURCE_REF_KINDS`).

**Rules keep their file format** (phase 2 anti-goal: no change to the rule format or the live rule files). *Captain's call:* rules do not adopt the trust fields or id refs in this work; their path refs, sha, offsets and quote checks stay. When a raw file that rules cite is archived (§9 b), it goes through the existing source-removal path (`knowledge sources --remove` semantics: refs stripped, rules left with no source become `stale` and go to review), never a silent move.

## 5. Decision records: three tiers

The operator's rule: *when an agent extracts, the result is just a decision; the detail is there only when an audit goes deeper.* MADR and Nygard ADRs agree (status carries supersession; an accepted body is not edited, a new record supersedes it), and W3C PROV separates *derived from what*, *attributed to whom* and *generated by which activity*.

| Tier | Content | Read when |
|---|---|---|
| **1. Line** | id, one sentence, status, date, `appliesTo` | injected (index line) |
| **2. Body** | context, options considered, chosen option and why, consequences (MADR-lite, arch spec §4.1) | an agent opens the file to understand why |
| **3. Provenance** | `sources[]` with locator and quote, `assertedBy`, `verification`, the activity (meeting, chat, extraction run), the supersede chain, rules and PRs derived from it | audit only, together with `_archive/` and git history |

**Direct decisions** (made in a captain or crew chat) cite the session: `session:<id>` + timestamp as the pointer, plus the operator's words copied as the `quote` **as a backup** in case the transcript is gone (Claude Code prunes old transcripts). The quote is tier 3: it is never injected.

Feature design decisions (today's per-project decision logs) and team process decisions (today's `dec.*`) are the **same domain** and use this one format. A decision log file with many rows becomes one record per decision (one file per decision, arch spec §4), *builder's call* on splitting existing logs (§10).

## 6. Scope: shared by default, `appliesTo` for injection

**Amends K5 / arch spec §3 "level routing on write" / D5 rule 2:** for a project whose group maps to a KB, the write home is `<kb>/shared/`, not `<kb>/projects/<p>/`. A new item never goes to a project folder by default. (Rules 1, 3 and 4 of D5, and `repo:docs` homes, are unchanged.)

- An item that should only be **injected** into some projects carries `appliesTo: [<project>, …]`. It stays visible to every project: `rules search/show` and `knowledge search/show` list it with a label ("applies to projB only").
- **Implementation point (checked in code):** all three rule injection points (session start, every prompt, after a file read) call `resolveProjectRules(cfg, project)` (`packages/core/src/knowledge/layers.ts:12`), and the project is already known (`SQUADRANT_CREW_PROJECT` for crews, cwd for captains, `resolveInjectProject`, `inject.ts:351`). The filter is one condition there; other domains get the same condition where `liveItems` builds the read set.
- `appliesTo` is kept on the item, not in config, so a rule carries its own scope and a project that joins the group later does not inherit siblings' project-only rules. The existing config list `projects.<p>.rulesDisabled` stays for the inverse case (turn a shared rule off for one project).
- **Existing project folders:** `<kb>/projects/<p>/` keeps loading (read compatibility). Moving their items into `shared/` with `appliesTo: [<p>]` is part of the migration (§10); new writes never land there.
- **Project overrides of a shared rule** (same id in the project folder, `overridesBase`, `override.base-changed`) are retired for group KBs, *captain's call*: an override becomes `rulesDisabled: [<shared id>]` plus a new shared item with `appliesTo: [<p>]`. The planned `knowledge promote <id>` (project → shared) is no longer needed for group KBs. Zero project items exist today, so this removes code paths, not data. `repo:docs` homes keep their overlay behaviour.
- **Wiki** is group-shared; each project gets its own page(s) for "current state of project p" inside the shared wiki.

## 7. Lifetime: retention classes, promotion, archive

### 7.1 Retention classes (workspace only)

A file in `~/squadrant/workspace/<project>/` gets a default class from its kind at creation. Nobody has to classify by hand.

| Class | Examples | Expires when | Fallback if no event can be found |
|---|---|---|---|
| **scratch** | intermediate files, dumps, crew scratch output | its crew closes or its task settles | 7 days |
| **evidence** | screenshots, browser console / network logs, live-check output, review-guide HTML | its PR merges or ticket closes, + 14 days | 30 days |
| **report** | crew final reports, research notes, explainers, audits | 90 days, then archived | 90 days |
| **permanent** | (none in the workspace: permanent things are promoted into the KB) | never | — |

Handoffs, side-handoffs and daily logs keep their current handling (#983 decides their final home). How a file's class and its PR / ticket / task are recorded (frontmatter, a sidecar manifest, the folder name) is the *builder's call*.

### 7.2 Promotion: permanence is earned

The operator's observation: at creation time it is often unclear whether a file will matter (a crew report later became the source of five decisions; a screenshot became meeting evidence). So:

- A workspace file is **promoted** when (a) a permanent item cites it as a source, or (b) the operator or the captain says "keep this".
- **Promotion moves the file into the KB** (operator: one place is easier to manage), under the group KB's raw area, keeping its id. Links do not break because refs are ids (§4).
- Raw handed over by the operator (§8) is permanent on arrival and goes straight to the KB.

### 7.3 Expiry and the sweep

- Expiry runs as part of the full reconcile pass (§9.2), asking `gh` at sweep time whether the linked PR / issue is closed. *Captain's call:* no dependency on the future GitHub status poller ("reactor"); when it exists, the sweep reads its state instead.
- **Nothing a permanent item cites is deleted** (it is promoted instead).
- **No per-file approval** (operator, 2026-11-12): an expired file is not hard-deleted; it moves to a trash, `~/squadrant/archive/workspace/<project>/`, kept 30 days and then deleted for good. Every pass lists what it moved in the reconcile report.
- **Legacy files** (everything that exists before the first sweep, with no linked PR / ticket / task): their clock starts at the **first sweep**, not at file mtime, and the first sweep only lists what it would move, changing nothing.
- **Sweep before delete:** before a report expires or a PR's evidence is deleted, an agent checks whether it holds a decision, rule or wiki fact that was never extracted; if so it proposes it (with the file as source, which promotes the file) before the delete. Same role as that design's pre-compaction memory flush.

### 7.4 Archive for outdated permanent items

- A permanent item that is outdated is **moved to `_archive/`** in its folder, with a record: reason (`superseded by <id>` / `outdated`), date, who decided. Existing conventions already point this way (`_user/profile/_archive/`, `_dropped.yaml`, rule `retired` + `supersedes`, decisions `supersededBy`); this makes it uniform across domains and raw.
- **`_archive/` is never injected and never ingested** (loaders already skip it per phase 2 spec §4.1; ingest skips it since #1111, sources.yaml exclude globs + built-in junk skip).
- Deep audit ("why did we decide X back then?") reads `_archive/`, the supersede chain and git history, only when the operator asks.

## 8. Intake: raw handed over by the operator

Raw always arrives by hand: the operator's own transcription tool, a transcript from a colleague, or a chat they copy. There is no automatic channel capture.

1. **Store.** The agent moves the material into the group KB raw area: pasted text becomes a new file; a file or link is copied in. Metadata: kind (meeting / chat / document / prototype), when it happened (`validFrom`-like, distinct from `observedAt` = paste date), participants, where it came from.
2. **Analyse and report.** The agent analyses it (it would anyway, KB or not) and tells the operator the context it found.
3. **Propose.** It proposes what it can extract: decisions, rules, or wiki updates (current state of a project), each citing the raw with locator and quote. The raw records which items came from it (the reverse link).
4. **Two lanes:**
   - **Quiet lane:** ordinary proposals go to the existing proposal queue (`_proposed/`, `knowledge review`). If the operator ignores them, they wait for the next reconcile, which gathers them for review. The operator is not interrupted.
   - **Interrupt lane:** a proposal that **contradicts** a current item (a dispute under §4's conflict order) is asked about **immediately**, so the operator notices. It never waits silently in the queue and neither side wins on its own.
5. **Explicit "save this":** when the operator says so, the item is written directly as accepted and confirmed (`assertedBy: operator`, `verification: explicit`), with no queue (phase 2 D10 mode b, already confirmed).

Who asks in the interrupt lane is the session the operator is in (captain); a crew that hits a contradiction reports it to the captain instead of writing (crews only propose, K10). Detecting decisions said mid-work is **not** a goal: decision capture already works through the operator's decision-log habit; only where it lands changes. *Optional later:* turn handoff `decisions` lines into proposals at handoff consolidation.

## 9. Reconcile cadence

| When | What happens to raw and items |
|---|---|
| **Intake** (operator hands over raw) | extract now (§8); do not wait for the incremental window |
| **Incremental** (7 days after the first source change, unchanged) | re-extract only changed raw sections (by hash), as today. Intake raw lands under the KB's existing `raw/**` source entry (`review: required`), so the rules pipeline sees it with no `sources.yaml` edit. Producing **decision and wiki** proposals from raw is new extraction work that belongs to #981 (*captain's call*: the same pass, a second extractor, sharing ingest's section hashing) |
| **Full** (every 30 days, unchanged cadence) | today's checks (unused, noisy, duplicate pairs, domain caps, overrides) **plus**: (a) raw that produced no item yet → listed for extraction; (b) raw superseded by a newer version of the same series → archived, and items whose only source it was are queued for review; (c) items whose quote is no longer found in their source → stale; (d) workspace expiry sweep (§7.3) |
| **Deep audit** | on the operator's request only: archive, supersede chains, git history |

### 9.1 Contradictions: clear winner vs dispute

- **Clear winner** (the §4 precedence allows the supersede, e.g. the operator states explicitly something that contradicts a captain-inferred decision): **supersede at once**, move the old item to `_archive/` with `superseded by <id>` (restorable), and **tell the operator immediately in one line**. No question is asked (operator, 2026-11-12).
- **Dispute** (no clear winner): never resolved by recency alone. It is raised on the interrupt lane at intake, and listed under "Needs you" in the reconcile report when found during a pass.

## 9a. Skills: procedural knowledge (operator, 2026-11-12)

Repeated workflows become skills, like the live-check kit (scripts + README) one project uses today. Measured: that kit sits in one project's workspace (`workspace/<project>/tools/live-check/`, the "temporary" zone, with no lifecycle); two group skills sit in the operator's global `~/.claude/skills/`, Claude-only and loaded into **every** project's sessions, including unrelated ones; the KB rules that require the kit live in the KB while the kit does not.

- **The operator's and the group's own skills are a KB domain**: `<groupKB>/shared/skills/<name>/` holding `SKILL.md` and an optional script kit (`kb:<name>` and `personal` homes likewise; skills never go into a `repo:docs` project repo). Squadrant's shipped `plugin/skills/` stay product code (K1 stands for them). Hermes Agent treats skills the same way, as procedural memory beside factual memory.
- **`appliesTo` works for skills exactly as for rules.** Example: a host-app live-check skill `appliesTo: [projA]`, a fixture-based UI playground `appliesTo: [projB]` (projB has no host UI), and the parts both use (helpers, the report template a rule requires) as a shared kit with no `appliesTo`, referenced by both. Every project can find and read every skill; only applicable skills are **loaded**. How to split shared kit code is the *builder's call*.
- **Delivery never writes into a project repo** (no mis-commit risk). Claude: a per-group plugin dir outside every repo and worktree, passed at launch next to the existing `--plugin-dir` (`~/.config/squadrant/plugin`, `plugin-crew` for crews), filtered by `appliesTo` per project. opencode: today squadrant projects skills into the **user-scope** opencode dir, which would leak group skills into every project; the builder must check whether opencode can load skills per session or per project dir outside the repo; if not, opencode gets only the skill index through AGENTS.md, no copied files. Other agents: the index through AGENTS.md.
- **Loading is progressive:** sessions see name + description; the full skill opens on demand.
- **When a skill is proposed** (quiet lane, §8): a workflow repeated several times, a working path found after errors, or the operator correcting how something is done. Content follows "lessons, not logs": no incident narration, dates or quoted chat in the skill body; provenance goes in tier-3 style metadata.
- **Skill output** (screenshots, logs, reports a skill produces) stays workspace evidence (§7). Only the procedure and its kit are permanent.
- **Migration:** the existing kit and the two global group skills move into the group KB with `appliesTo`; the global copies are removed once the per-group plugin dir delivers them.

## 10. Migration (operator: move, do not reconcile)

- **Move** the existing decision logs (both projects' workspace decision logs, including the one a KB rule points to) and the meeting transcripts into the new structure as they are. No re-extraction, no merging of content. Splitting a multi-row log into one record per decision is *builder's call* (allowed only if it is mechanical and loses nothing; otherwise move the log as one raw file and cite rows by locator).
- **Update the KB rule** that pins the decision-log location to the old workspace path, so it names the new location (a KB data change, done by that group's captain through the normal propose / review path).
- **Existing `<kb>/projects/<p>/` items** move to `shared/` with `appliesTo: [<p>]`.
- **The workspace artifact folder migrated from the old KB location on 2026-10-19 stays where it is**; its files just get retention classes. Files there that permanent items already cite are promoted.
- **Native memory:** left alone.

## 11. Prior art: borrowed and rejected

| From | Borrowed | Rejected (and why) |
|---|---|---|
| **Another team's memory design** (article, 2026-10-28) | layering by role (raw experience → distilled facts); origin/authority/verification as fields; `observedAt` ≠ `validFrom`; deterministic reconcile with create/extend/supersede/dispute/skip; newer ≠ truer, history kept; review mode for chat-derived memory; pre-compaction flush → sweep before delete | knowledge graph, embeddings, vector search (one operator, git + markdown); automatic dreaming from every run (noise; the operator wants gates); usefulness judge (Jev parked); multi-tenant governance; subject/predicate/value triples (decisions and rules are prose) |
| **Hermes Agent** | small always-loaded core with a hard budget; raw sessions kept whole and searched on demand (→ `session:` refs); a "do not store" list (re-discoverable facts, logs, dumps, session ephemera); "lessons, not logs" for tier 1/2; staged approval with diffs | free writes by default; no provenance at all; per-agent memory (squadrant serves several agent types) |
| **Letta** | background reorganisation pass (→ #981 distill) | rewriting whole memory blocks in place (we supersede and archive) |
| **MADR / Nygard ADR** | status carries supersession; accepted body is immutable; options + consequences body | sequence-numbered files (ids are slugs, arch spec §4) |
| **W3C PROV** | derived-from / attributed-to / generated-by split for tier 3 | the full ontology and serializations |

## 12. Where the work lands

| Piece | Lands in |
|---|---|
| Trust fields, conflict order, dispute with interrupt lane, explicit-save direct write | #979 2b-2 (propose / review / promote + dedup), which already gains dispute + authority order |
| Shared-by-default write home, `appliesTo` filter, project-folder migration | #979 2b-2 (home resolution / write path), amending D5 |
| Decision record format (3 tiers), one domain for team-process and feature decisions, `session:` sources with backup quote, decision injection | #980 (decisions) |
| Intake flow, raw metadata, reverse links, wiki "current state" pages, full-pass raw checks | #981 (distill + wiki) |
| Retention classes, promotion (move into KB), sweep, workspace expiry | #983 (workspace / state paths) |
| Skills domain, per-group plugin dir, opencode delivery check (§9a) | a new child issue of #893 (after 2b-2, which provides `appliesTo` and the write path) |
| Migration of decision logs and transcripts (§10) | the first PR that ships the decision format (#980), plus one KB data change by the group's captain |

## 13. Left to the builder

- Exact field names and their mapping from today's `decidedBy` / `decidedAt` / `approvedBy` / free-text `sources`.
- Where raw metadata lives (frontmatter on converted text, a sidecar file, a manifest) and the raw folder layout inside the group KB.
- How retention class and the linked PR / ticket / task are recorded for workspace files.
- How the reverse link (raw → items) is stored (computed from sources at index time is acceptable).
- Whether splitting multi-row decision logs is mechanical enough to do in migration.
- The UI of the interrupt lane (an AskUserQuestion-style prompt in the captain is enough).

## 14. Acceptance criteria

- [ ] Given any item or workspace file, its location follows from §3 (kind + lifetime) with no per-project exception for group KBs.
- [ ] A new KB write for a grouped project lands in `<kb>/shared/`; an item with `appliesTo: [projA]` is injected in projA sessions and not in projB sessions, and is found by search from both.
- [ ] A decision record injects only its tier-1 line; tier 2 and tier 3 never appear in session context.
- [ ] A direct decision recorded from a chat cites `session:<id>` + timestamp and carries a backup quote.
- [ ] A file cited by a permanent item is never deleted by the sweep; promotion moves it into the KB and its refs still resolve.
- [ ] An outdated permanent item moves to `_archive/` with reason, date and who; nothing under `_archive/` is injected or ingested.
- [ ] Pasting a transcript stores it as raw with metadata, reports the context, and queues proposals; a contradicting proposal is asked immediately; "save this" writes directly as accepted and confirmed.
- [ ] A full pass lists never-extracted raw, archives superseded raw, marks items with lost quotes stale, and runs the workspace sweep.
- [ ] A group skill with `appliesTo: [projA]` is loaded in projA sessions, not in projB or unrelated projects, and is found by search from projB; delivering it creates no file inside any project repo or worktree.
- [ ] No company or private name appears in squadrant code, docs, issues or PRs for this work.
