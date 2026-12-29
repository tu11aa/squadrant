import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { ProjectOverrideConfig, SquadrantConfig } from "@squadrant/shared";
import { projectTopics, reactorEnabledFor, reactorIntervalMs } from "./config.js";
import { deleteCursorFile, deliverProject, readCursorFile } from "./delivery.js";
import { isOnline, measureSpan, type SpanClock } from "@squadrant/core";
import { markOffline, offlineRecoveryEvent, restartClocks, readHealth, updateHealth, writeHealth } from "./health.js";
import { isAway } from "@squadrant/patrol";
import { runMigration } from "./migrate.js";
import { appendEvents, compactPool } from "./pool.js";
import { realGh } from "./sources/github.js";
import type { ReactorSource, SourceError } from "./types.js";
import { reportFault } from "@squadrant/shared";

export interface ReactorTickOpts {
  stateRoot: string;
  config: SquadrantConfig;
  loadOverride: (project: string) => Promise<ProjectOverrideConfig | "invalid">;
  isOpen: (project: string) => Promise<boolean>;
  appendCaptainMessage: (project: string, text: string) => Promise<number>;
  isDelivered: (project: string, seq: number) => Promise<boolean>;
  /** t35: the pull requests of a project whose updates the daemon acts on itself. */
  quiet?: (project: string) => string[];
  sources: ReactorSource[];
  /** Own-topic lookup; default realGh.repoOf. */
  repoOf?: (cwd: string) => Promise<string>;
  /** For the rate-limit text; default reactorIntervalMs(config). */
  intervalMs?: number;
  /** Project path → nameWithOwner (null: not a GitHub repo). The daemon keeps one across ticks. */
  ownTopicCache?: Map<string, string | null>;
  /** "<project>\0<message>" of lookup failures already logged. The daemon keeps one across ticks. */
  loggedLookupFailures?: Set<string>;
  log?: (m: string) => void;
  now?: () => Date;
  /** Sleep detector clock (wall vs monotonic); default real. */
  spanClock?: SpanClock;
  /** Last wake time (epoch ms) for the just-woke check, read only after a failed or overlong poll; default sysctl kern.waketime on darwin. */
  wakeMs?: () => Promise<number | undefined>;
  /** Network check run only after a failed poll; default a DNS lookup of api.github.com. */
  isOnline?: () => Promise<boolean>;
}

interface Project {
  name: string;
  override: ProjectOverrideConfig;
  up: boolean;
  /** undefined: unresolved this tick; null: not a GitHub repo. */
  own: string | null | undefined;
  topicsBySource: Record<string, string[]>;
  /** projects/<name>.json is invalid: keep its topics and cursor, deliver nothing this tick. */
  hold?: boolean;
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const NOT_GITHUB = /no git remotes|not a git repository|none of the git remotes/i;
const statePath = (stateRoot: string, source: string) =>
  path.join(stateRoot, "reactor", "sources", `${source}.state.json`);

async function readSourceState(stateRoot: string, source: string): Promise<unknown> {
  try {
    return JSON.parse(await fs.readFile(statePath(stateRoot, source), "utf8"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

async function writeSourceState(stateRoot: string, source: string, state: unknown): Promise<void> {
  const file = statePath(stateRoot, source);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(`${file}.tmp`, JSON.stringify(state));
  await fs.rename(`${file}.tmp`, file);
}

/** One reactor pass: poll every source once, then deliver per project. Never throws. */
export async function runReactorTick(o: ReactorTickOpts): Promise<void> {
  const log = o.log ?? (() => {});
  const now = (o.now ?? (() => new Date()))();
  const repoOf = o.repoOf ?? realGh.repoOf;
  const cache = o.ownTopicCache ?? new Map<string, string | null>();
  const logged = o.loggedLookupFailures ?? new Set<string>();
  const intervalMs = o.intervalMs ?? reactorIntervalMs(o.config);

  const logOnce = (name: string, m: string) => {
    if (logged.has(`${name}\0${m}`)) return;
    logged.add(`${name}\0${m}`);
    log(`${name}: ${m}`);
  };

  // The topics in a project's cursor (its since keys), for when its current topics can't be worked out.
  const lastKnownTopics = async (name: string): Promise<Record<string, string[]>> => {
    const since = Object.keys((await readCursorFile(o.stateRoot, name))?.since ?? {});
    return Object.fromEntries(
      o.sources.map((s) => [s.id, since.filter((k) => k.startsWith(`${s.id}:`)).map((k) => k.slice(s.id.length + 1))]),
    );
  };

  const ownTopic = async (name: string, cwd: string): Promise<string | null | undefined> => {
    if (cache.has(cwd)) return cache.get(cwd);
    try {
      // Topics are case-insensitive (GitHub repo names are).
      const topic = (await repoOf(cwd)).toLowerCase();
      cache.set(cwd, topic);
      return topic;
    } catch (e) {
      logOnce(name, msg(e));
      if (NOT_GITHUB.test(msg(e))) {
        cache.set(cwd, null);
        return null;
      }
      return undefined;
    }
  };

  const projects: Project[] = [];
  for (const [name, proj] of Object.entries(o.config.projects)) {
    try {
      const override = await o.loadOverride(name);
      // An unparseable projects/<name>.json is not read as an empty file: that could turn the project off and
      // delete its cursor. The project is held as it was: last-known topics, cursor kept, no delivery this tick.
      const hold = override === "invalid";
      if (hold) logOnce(name, `projects/${name}.json is unreadable or not a JSON object; reactor keeps its last-known topics`);
      else if (!reactorEnabledFor(o.config, override)) {
        await deleteCursorFile(o.stateRoot, name);
        continue;
      }
      const up = await o.isOpen(name).catch((e: unknown) => {
        log(`${name}: ${msg(e)}`);
        return false;
      });
      const own = await ownTopic(name, proj.path);
      const topicsBySource: Record<string, string[]> = {};
      if (!hold && own !== undefined) {
        for (const s of o.sources) topicsBySource[s.id] = projectTopics(s.id, own ?? undefined, override);
      } else {
        // Lookup failed this tick (or the config is held): keep the last known topics so no state or since entry is dropped.
        Object.assign(topicsBySource, await lastKnownTopics(name));
      }
      projects.push({ name, override: hold ? {} : override, up, own, topicsBySource, ...(hold ? { hold } : {}) });
    } catch (e) {
      log(`${name}: ${msg(e)}`);
    }
  }

  if (projects.length === 0) return;

  let blocked = new Set<string>();
  try {
    blocked = (
      await runMigration({
        stateRoot: o.stateRoot,
        ownTopics: Object.fromEntries(projects.map((p) => [p.name, p.own])),
        projects: projects.map((p) => p.name),
        log,
      })
    ).blocked;
  } catch (e) {
    log(`migration: ${msg(e)}`);
  }

  const topicsOf = (p: Project, source: string) => p.topicsBySource[source] ?? [];

  for (const s of o.sources) {
    try {
      const health = await readHealth(o.stateRoot, s.id);
      if (health.pausedUntil && Date.parse(health.pausedUntil) > now.getTime()) continue;
      const topics = [...new Set(projects.flatMap((p) => topicsOf(p, s.id)))];
      const live = [...new Set(projects.filter((p) => p.up).flatMap((p) => topicsOf(p, s.id)))];
      let errors: SourceError[] = [];
      let runFailed: string | undefined;
      // A poll that spanned a sleep says nothing (timers fire on wake, gh calls die): drop it untouched
      // (no events, no state, no health) so the next tick re-reads from the same cursors.
      const span = await measureSpan(
        async () => s.poll({ topics, live, state: await readSourceState(o.stateRoot, s.id) }),
        {
          clock: o.spanClock,
          wakeMs: o.wakeMs,
          failed: (r) => (r.errors ?? []).some((e) => e.kind !== "rate_limit"),
        },
      );
      if (span.slept) {
        log(`reactor:${s.id}: machine slept or just woke during the poll; result discarded, retrying next tick`);
        await writeHealth(o.stateRoot, s.id, { ...health, interrupted: true });
        continue;
      }
      try {
        if (!span.result.ok) throw span.result.error;
        const r = span.result.value;
        // Pool first, then state: a crash in between re-emits the same ids, which the pool dedupes.
        await appendEvents(o.stateRoot, s.id, r.events, now);
        await writeSourceState(o.stateRoot, s.id, r.state);
        errors = r.errors ?? [];
        for (const e of errors) log(`reactor:${s.id}: ${e.topic ? `${e.topic}: ` : ""}${e.message}`);
      } catch (e) {
        runFailed = msg(e);
        log(`reactor:${s.id}: ${runFailed}`);
      }
      // Only a failure can be the machine's fault; one DNS lookup then tells offline from a real problem.
      const failedRun = runFailed !== undefined || errors.some((e) => e.kind !== "rate_limit");
      if (failedRun && !(await (o.isOnline ?? (() => isOnline()))())) {
        if (!health.offline) log(`reactor:${s.id}: machine offline; retrying with backoff, no alert`);
        await writeHealth(o.stateRoot, s.id, markOffline(health, now, intervalMs));
        continue;
      }
      const h = updateHealth(restartClocks(health, now), topics, live, errors, runFailed, now, {
        source: s.id,
        label: s.label,
        intervalMs,
        liveCount: live.length,
      });
      for (const [topic, t] of Object.entries(h.next.topics)) {
        // In the words of its log line, so that both are one fault. An outage of the other side is none.
        if (t.alerted && !health.topics[topic]?.alerted && t.kind !== "rate_limit" && !isAway(t.lastError)) {
          reportFault({ area: "github", what: `reactor:${s.id}: ${topic === "*" ? "" : `${topic}: `}${t.lastError.split("\n")[0]}`, first: true, outside: true }, { stateRoot: o.stateRoot });
        }
      }
      const back = offlineRecoveryEvent(health, now, { source: s.id, label: s.label });
      if (back) h.events.push(back);
      // Events before the health file: their ids come from it, so a crash in between re-emits the same ids.
      await appendEvents(o.stateRoot, s.id, h.events, now);
      await writeHealth(o.stateRoot, s.id, h.next);
    } catch (e) {
      log(`reactor:${s.id}: ${msg(e)}`);
    }
  }

  const labels = Object.fromEntries(o.sources.map((s) => [s.id, s.label]));
  for (const p of projects) {
    if (!p.up || p.hold || blocked.has(p.name)) continue;
    try {
      const { expired } = await deliverProject({
        stateRoot: o.stateRoot,
        project: p.name,
        topicsBySource: p.topicsBySource,
        ownTopics: Object.fromEntries(o.sources.map((s) => [s.id, s.id === "github" ? (p.own ?? undefined) : undefined])),
        labels,
        isDelivered: o.isDelivered,
        appendCaptainMessage: o.appendCaptainMessage,
        ...(o.quiet ? { quiet: o.quiet(p.name) } : {}),
      });
      for (const [source, n] of Object.entries(expired)) {
        if (n > 0) log(`${p.name}: up to ${n} ${labels[source] ?? source} events expired before delivery`);
      }
    } catch (e) {
      log(`${p.name}: ${msg(e)}`);
    }
  }

  for (const s of o.sources) {
    try {
      let keepAfter: number | undefined;
      for (const p of projects) {
        if (topicsOf(p, s.id).length === 0) continue;
        const c = await readCursorFile(o.stateRoot, p.name);
        if (!c) continue;
        keepAfter = Math.min(keepAfter ?? Infinity, c.acked[s.id] ?? 0);
      }
      if (keepAfter !== undefined) await compactPool(o.stateRoot, s.id, keepAfter, now);
    } catch (e) {
      log(`reactor:${s.id}: ${msg(e)}`);
    }
  }
}
