import { randomUUID } from "node:crypto";
import { reportFault, type PluginControlMode } from "@squadrant/shared";
import {
  ANSWERING_WINDOW_MS,
  MAX_COMPACT_INSTRUCTIONS,
  MAX_SUBMIT_TEXT,
  MAX_THREAD_DECISION,
  PICKUP_MS,
  PLUGIN_PROTOCOL,
  POLL_HOLD_MS,
  REGISTRY_CLOSED,
  RESULT_TIMEOUT_MS,
  type ModuleState,
  type PluginEvent,
  type PluginEventReply,
  type PluginThreadRef,
  type PluginHello,
  type PluginOffer,
  type PluginRequest,
  type PluginResult,
  type PluginRoute,
  type PluginTarget,
  type PluginToolReply,
  type PluginToolSignal,
  type PluginVerb,
} from "./types.js";
import type { ToolSignals } from "./tools.js";

export class UnknownSession extends Error {
  constructor() {
    super("unknown session");
    this.name = "UnknownSession";
  }
}

export class BadRequest extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BadRequest";
  }
}

export interface PluginRegistryDeps {
  tools?: Pick<ToolSignals, "hello" | "signal">;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
  newId?: () => string;
  log?: (line: string) => void;
  mode?: () => PluginControlMode;
  threads?: {
    openPane(project: string): PluginThreadRef[];
    onEvent(ev: {
      kind: "thread.park" | "thread.lost";
      project: string;
      threadId: string;
      agentId: string;
      decision?: string;
      reason?: string;
      isNewest: boolean;
    }): Promise<PluginEventReply>;
  };
}

export type PluginRegistry = PluginRoute & {
  hello(h: PluginHello): { session: string; threads?: PluginThreadRef[] };
  next(session: string, holdMs?: number, signal?: AbortSignal): Promise<PluginRequest | null>;
  ack(session: string, id: string): { ok: true } | { withdrawn: true };
  result(session: string, id: string, r: PluginResult): void;
  event(session: string, body: PluginEvent): Promise<PluginEventReply>;
  tool(session: string, body: PluginToolSignal): Promise<PluginToolReply>;
  /** Does the module of this session still poll? */
  isLive(session: string): boolean;
  close(): void;
};

const SEP = "\0";
const INPUT_STATES = ["empty", "draft", "dialog"];
const SESSION_STATUSES = ["busy", "waiting", "idle"];

/** Identity of a hello or a target; undefined for a role that is never a target (command). */
function targetKey(t: PluginHello | PluginTarget): string | undefined {
  const name = (t as PluginHello).side ?? (t as { name?: string }).name;
  switch (t.role) {
    case "crew": return t.taskId ? "crew:" + t.taskId : undefined;
    case "captain": return t.project ? "captain:" + t.project : undefined;
    case "side": return t.project && name ? "side:" + t.project + SEP + name : undefined;
    case "thread": return t.project && t.threadId ? "thread:" + t.project + SEP + t.threadId : undefined;
    default: return undefined;
  }
}

const readable = (key: string): string => key.replace(SEP, "/");

interface Session {
  hello: PluginHello;
  queue: PluginRequest[];
  waiter?: { resolve: (r: PluginRequest | null) => void; timer: unknown };
  lastPollEnd?: number;
  input?: ModuleState["input"];
  status?: NonNullable<ModuleState["session"]>;
}

interface Tracked {
  session: string;
  verb: PluginVerb;
  state: "offered" | "picked" | "withdrawn" | "done";
  timer?: unknown;
  settleOffer: (o: PluginOffer) => void;
  settleResult?: (r: PluginResult) => void;
  settleDropped?: (reason: string) => void;
  droppedSettled?: boolean;
}

export function createPluginRegistry(deps: PluginRegistryDeps = {}): PluginRegistry {
  const now = deps.now ?? (() => Date.now());
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
  const newId = deps.newId ?? (() => randomUUID());
  const log = deps.log ?? (() => {});
  const mode = deps.mode ?? (() => "on" as PluginControlMode);

  const sessions = new Map<string, Session>();
  const requests = new Map<string, Tracked>();

  const getSession = (handle: string): Session => {
    const s = sessions.get(handle);
    if (!s) throw new UnknownSession();
    return s;
  };

  /** The newest hello for a target, with its handle. */
  const newest = (target: PluginTarget): { handle: string; s: Session } | undefined => {
    const key = targetKey(target);
    if (key === undefined) return undefined;
    let found: { handle: string; s: Session } | undefined;
    for (const [handle, s] of sessions) if (targetKey(s.hello) === key) found = { handle, s }; // newest hello wins
    return found;
  };

  const live = (s: Session): boolean =>
    s.waiter !== undefined || (s.lastPollEnd !== undefined && now() - s.lastPollEnd <= ANSWERING_WINDOW_MS);

  const answering = (target: PluginTarget, verb: PluginVerb): string | undefined => {
    const n = newest(target);
    if (!n) return undefined;
    if (n.s.hello.protocol !== PLUGIN_PROTOCOL || !n.s.hello.verbs.includes(verb)) return undefined;
    return live(n.s) ? n.handle : undefined;
  };

  const endPoll = (s: Session, value: PluginRequest | null): void => {
    const w = s.waiter;
    if (!w) return;
    clearTimer(w.timer);
    s.waiter = undefined;
    s.lastPollEnd = now();
    w.resolve(value);
  };

  return {
    hello(h) {
      const session = newId();
      const key = targetKey(h);
      if (key === undefined && h.role !== "command") throw new BadRequest(`hello for ${h.role} lacks its identifying fields`);
      log(`plugin-control: hello ${h.role} ${key === undefined ? "-" : readable(key.slice(key.indexOf(":") + 1))} claude ${h.claudeVersion ?? "?"} session ${h.sessionId?.slice(0, 8) ?? "?"} protocol ${h.protocol}`);
      if (key !== undefined) {
        for (const s of sessions.values()) if (targetKey(s.hello) === key) {
          log(`plugin-control: ${h.role} ${readable(key.slice(key.indexOf(":") + 1))} hello replaced an older session`);
          break;
        }
      }
      sessions.set(session, { hello: h, queue: [] });
      deps.tools?.hello(session, h);
      if (h.role === "captain" && h.project && deps.threads) {
        // A thread-dir error must not fail the hello: that would turn off all plugin control for the captain.
        try {
          return { session, threads: deps.threads.openPane(h.project) };
        } catch (e) {
          log(`plugin-control: could not list open pane threads for ${readable(h.project)} (${(e as Error)?.message ?? e}); hello goes on without them`);
        }
      }
      return { session };
    },

    next(handle, holdMs = POLL_HOLD_MS, signal) {
      const s = getSession(handle);
      endPoll(s, null); // a newer poll supersedes an older one
      const queued = s.queue.shift();
      if (queued) {
        s.lastPollEnd = now();
        return Promise.resolve(queued);
      }
      return new Promise<PluginRequest | null>((resolve) => {
        const timer = setTimer(() => endPoll(s, null), holdMs);
        const waiter = { resolve, timer };
        s.waiter = waiter;
        // The HTTP client hung up: stop counting this session as mid-poll.
        const cancel = () => {
          if (s.waiter === waiter) endPoll(s, null);
        };
        if (signal?.aborted) cancel();
        else signal?.addEventListener("abort", cancel, { once: true });
      });
    },

    ack(handle, id) {
      getSession(handle);
      const t = requests.get(id);
      if (!t || t.session !== handle) throw new BadRequest("request not offered to this session");
      if (t.state === "withdrawn") {
        requests.delete(id); // its late ack has come: nothing more can arrive for it
        return { withdrawn: true };
      }
      if (t.state !== "offered") throw new BadRequest("request already acked");
      clearTimer(t.timer);
      t.state = "picked";
      const result = new Promise<PluginResult>((resolve) => {
        t.settleResult = resolve;
      });
      t.timer = setTimer(() => {
        t.state = "done";
        requests.delete(id);
        const hello = sessions.get(t.session)?.hello;
        reportFault({ area: "plugin-control", what: `a request was picked up in a Claude session and never answered: ${t.verb}`, ...(hello?.project ? { project: hello.project } : {}) });
        t.settleResult?.({ status: "failed", reason: "no result from the module within 10 min" });
      }, RESULT_TIMEOUT_MS);
      const dropped = new Promise<string>((resolve) => {
        t.settleDropped = resolve;
      });
      t.settleOffer({ picked: true, result, dropped });
      return { ok: true };
    },

    result(handle, id, r) {
      getSession(handle);
      const t = requests.get(id);
      if (!t || t.session !== handle) throw new BadRequest("request not offered to this session");
      if (t.state !== "picked") throw new BadRequest("request not awaiting a result");
      clearTimer(t.timer);
      t.state = "done";
      // A queued submit is kept until it is dropped; anything else is finished.
      if (!(t.verb === "submit" && r.detail?.queued === true && !t.droppedSettled)) requests.delete(id);
      t.settleResult?.(r);
    },

    answering,

    offer(target, req) {
      if (mode() === "off") return Promise.resolve({ picked: false, why: "off" });
      if (req.verb === "compact") {
        const instructions = req.args.instructions;
        if (instructions !== undefined && instructions.length > MAX_COMPACT_INSTRUCTIONS) {
          return Promise.reject(new BadRequest("instructions exceed " + MAX_COMPACT_INSTRUCTIONS + " chars"));
        }
      } else if (req.verb === "submit") {
        const text: unknown = req.args?.text;
        if (typeof text !== "string" || text.length === 0) return Promise.reject(new BadRequest("submit text must be a non-empty string"));
        if (text.length > MAX_SUBMIT_TEXT) return Promise.reject(new BadRequest("submit text exceeds " + MAX_SUBMIT_TEXT + " chars"));
      } else if (req.verb === "thread.open") {
        const a: Record<string, unknown> = (req.args ?? {}) as Record<string, unknown>;
        for (const f of ["threadId", "topic", "prompt"]) {
          if (typeof a[f] !== "string" || a[f] === "") return Promise.reject(new BadRequest("thread.open " + f + " must be a non-empty string"));
        }
        if ((a.prompt as string).length > MAX_SUBMIT_TEXT) return Promise.reject(new BadRequest("thread.open prompt exceeds " + MAX_SUBMIT_TEXT + " chars"));
      } else if (req.verb === "thread.park" || req.verb === "thread.close") {
        const id: unknown = (req.args as { threadId?: unknown } | undefined)?.threadId;
        if (typeof id !== "string" || id === "") return Promise.reject(new BadRequest(req.verb + " threadId must be a non-empty string"));
      } else {
        return Promise.reject(new BadRequest("unknown verb"));
      }
      const handle = answering(target, req.verb);
      if (handle === undefined) return Promise.resolve({ picked: false, why: "not-answering" });
      const s = sessions.get(handle)!;
      const full = { id: newId(), ...req } as PluginRequest;
      return new Promise<PluginOffer>((resolve) => {
        const t: Tracked = { session: handle, verb: full.verb, state: "offered", settleOffer: resolve };
        t.timer = setTimer(() => {
          t.state = "withdrawn";
          const queued = s.queue.length;
          s.queue = s.queue.filter((q) => q.id !== full.id);
          // Never handed to a poll: no late ack can come. A received one waits for its late ack.
          if (s.queue.length < queued) requests.delete(full.id);
          log("plugin-control: " + full.verb + " " + full.id + " not picked up within " + PICKUP_MS + " ms; withdrawn");
          resolve({ picked: false, why: "not-picked" });
        }, PICKUP_MS);
        requests.set(full.id, t);
        if (s.waiter) endPoll(s, full);
        else s.queue.push(full);
      });
    },

    moduleState(target) {
      if (mode() === "off") return undefined;
      const n = newest(target);
      if (!n || !live(n.s)) return undefined;
      const out: ModuleState = {};
      if (n.s.input !== undefined) out.input = n.s.input;
      if (n.s.status !== undefined) out.session = n.s.status;
      return out;
    },

    async tool(handle, body) {
      const s = getSession(handle);
      return deps.tools ? deps.tools.signal(handle, s.hello, body) : { ok: false, reason: "no tool signals here" };
    },

    isLive: (handle) => {
      const s = sessions.get(handle);
      return s !== undefined && live(s);
    },

    async event(handle, body) {
      const s = getSession(handle);
      const b = body as Record<string, unknown>;
      if (b.kind === "input") {
        if (typeof b.state !== "string" || !INPUT_STATES.includes(b.state)) throw new BadRequest("bad input state");
        s.input = b.state as ModuleState["input"];
      } else if (b.kind === "session") {
        if (typeof b.status !== "string" || !SESSION_STATUSES.includes(b.status)) throw new BadRequest("bad session status");
        if (b.waitingFor !== undefined && typeof b.waitingFor !== "string") throw new BadRequest("waitingFor must be a string");
        s.status = { status: b.status as "busy" | "waiting" | "idle", ...(b.waitingFor !== undefined ? { waitingFor: b.waitingFor } : {}) };
      } else if (b.kind === "submit.dropped") {
        if (typeof b.id !== "string") throw new BadRequest("id must be a string");
        if (typeof b.reason !== "string") throw new BadRequest("reason must be a string");
        const t = requests.get(b.id);
        if (!t || t.session !== handle || t.verb !== "submit" || (t.state !== "picked" && t.state !== "done") || t.droppedSettled) {
          throw new BadRequest("no picked submit to drop");
        }
        t.droppedSettled = true;
        if (t.state === "done") requests.delete(b.id);
        t.settleDropped?.(b.reason);
      } else if (b.kind === "thread.park" || b.kind === "thread.lost") {
        const kind = b.kind;
        if (s.hello.role !== "captain" || !s.hello.project) throw new BadRequest(kind + " is only accepted from a captain session");
        if (typeof b.threadId !== "string" || b.threadId === "") throw new BadRequest("threadId must be a non-empty string");
        if (typeof b.agentId !== "string" || b.agentId === "") throw new BadRequest("agentId must be a non-empty string");
        const text = kind === "thread.park" ? b.decision : b.reason;
        const field = kind === "thread.park" ? "decision" : "reason";
        if (typeof text !== "string") throw new BadRequest(field + " must be a string");
        if (text.length > MAX_THREAD_DECISION) throw new BadRequest(field + " exceeds " + MAX_THREAD_DECISION + " chars");
        if (mode() === "off") return { ok: false, reason: "off" };
        if (!deps.threads) return { ok: false, reason: "threads not available" };
        const project = s.hello.project;
        return deps.threads.onEvent({
          kind,
          project,
          threadId: b.threadId,
          agentId: b.agentId,
          ...(kind === "thread.park" ? { decision: text } : { reason: text }),
          isNewest: newest({ role: "captain", project })?.handle === handle,
        });
      } else if (b.kind === "fault") {
        if (typeof b.what !== "string" || b.what === "") throw new BadRequest("what must be a non-empty string");
        const e = b.error as { name?: unknown; message?: unknown; stack?: unknown } | undefined;
        const error = e && typeof e.message === "string" ? Object.assign(new Error(e.message), { name: String(e.name ?? "Error"), stack: typeof e.stack === "string" ? e.stack : "" }) : undefined;
        reportFault({ area: "plugin-control", what: `in a Claude session (${s.hello.role}): ${b.what}`, ...(error ? { error } : {}), ...(s.hello.project ? { project: s.hello.project } : {}) });
      } else {
        throw new BadRequest("unknown event kind");
      }
      return { ok: true };
    },

    close() {
      for (const s of sessions.values()) endPoll(s, null);
      for (const t of requests.values()) {
        if (t.timer !== undefined) clearTimer(t.timer);
        if (t.state === "offered") t.settleOffer({ picked: false, why: "not-picked" });
        if (t.state === "picked") t.settleResult?.({ status: "failed", reason: REGISTRY_CLOSED });
        t.state = "done";
      }
      sessions.clear();
      requests.clear();
    },
  };
}
