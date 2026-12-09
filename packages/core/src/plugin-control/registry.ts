import { randomUUID } from "node:crypto";
import type { PluginControlMode } from "@squadrant/shared";
import {
  ANSWERING_WINDOW_MS,
  MAX_COMPACT_INSTRUCTIONS,
  PICKUP_MS,
  PLUGIN_PROTOCOL,
  POLL_HOLD_MS,
  REGISTRY_CLOSED,
  RESULT_TIMEOUT_MS,
  type PluginHello,
  type PluginOffer,
  type PluginRequest,
  type PluginResult,
  type PluginRoute,
  type PluginTarget,
} from "./types.js";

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
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
  newId?: () => string;
  log?: (line: string) => void;
  mode?: () => PluginControlMode;
}

export type PluginRegistry = PluginRoute & {
  hello(h: PluginHello): { session: string };
  next(session: string, holdMs?: number, signal?: AbortSignal): Promise<PluginRequest | null>;
  ack(session: string, id: string): { ok: true } | { withdrawn: true };
  result(session: string, id: string, r: PluginResult): void;
  answering(target: PluginTarget, verb: string): string | undefined;
  close(): void;
};

interface Session {
  hello: PluginHello;
  queue: PluginRequest[];
  waiter?: { resolve: (r: PluginRequest | null) => void; timer: unknown };
  lastPollEnd?: number;
}

interface Tracked {
  session: string;
  state: "offered" | "picked" | "withdrawn" | "done";
  timer?: unknown;
  settleOffer: (o: PluginOffer) => void;
  settleResult?: (r: PluginResult) => void;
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

  const matches = (h: PluginHello, t: PluginTarget): boolean =>
    t.role === "crew" ? h.role === "crew" && h.taskId === t.taskId : h.role === "captain" && h.project === t.project;

  const answering = (target: PluginTarget, verb: string): string | undefined => {
    let handle: string | undefined;
    for (const [id, s] of sessions) if (matches(s.hello, target)) handle = id; // newest hello wins
    if (handle === undefined) return undefined;
    const s = sessions.get(handle)!;
    if (s.hello.protocol !== PLUGIN_PROTOCOL || !s.hello.verbs.includes(verb)) return undefined;
    const polling = s.waiter !== undefined;
    const recent = s.lastPollEnd !== undefined && now() - s.lastPollEnd <= ANSWERING_WINDOW_MS;
    return polling || recent ? handle : undefined;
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
      const key = h.role === "crew" ? h.taskId : h.role === "captain" ? h.project : undefined;
      log(`plugin-control: hello ${h.role} ${h.taskId ?? h.project ?? "-"} claude ${h.claudeVersion ?? "?"} session ${h.sessionId?.slice(0, 8) ?? "?"} protocol ${h.protocol}`);
      if (key !== undefined) {
        for (const s of sessions.values()) if (s.hello.role === h.role && (h.role === "crew" ? s.hello.taskId : s.hello.project) === key) {
          log(`plugin-control: ${h.role} ${key} hello replaced an older session`);
          break;
        }
      }
      sessions.set(session, { hello: h, queue: [] });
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
      if (t.state === "withdrawn") return { withdrawn: true };
      if (t.state !== "offered") throw new BadRequest("request already acked");
      clearTimer(t.timer);
      t.state = "picked";
      const result = new Promise<PluginResult>((resolve) => {
        t.settleResult = resolve;
      });
      t.timer = setTimer(() => {
        t.state = "done";
        t.settleResult?.({ status: "failed", reason: "no result from the module within 10 min" });
      }, RESULT_TIMEOUT_MS);
      t.settleOffer({ picked: true, result });
      return { ok: true };
    },

    result(handle, id, r) {
      getSession(handle);
      const t = requests.get(id);
      if (!t || t.session !== handle) throw new BadRequest("request not offered to this session");
      if (t.state !== "picked") throw new BadRequest("request not awaiting a result");
      clearTimer(t.timer);
      t.state = "done";
      t.settleResult?.(r);
    },

    answering,

    offer(target, req) {
      if (mode() === "off") return Promise.resolve({ picked: false, why: "off" });
      const instructions = req.args.instructions;
      if (instructions !== undefined && instructions.length > MAX_COMPACT_INSTRUCTIONS) {
        return Promise.reject(new BadRequest("instructions exceed " + MAX_COMPACT_INSTRUCTIONS + " chars"));
      }
      const handle = answering(target, req.verb);
      if (handle === undefined) return Promise.resolve({ picked: false, why: "not-answering" });
      const s = sessions.get(handle)!;
      const full: PluginRequest = { id: newId(), ...req };
      return new Promise<PluginOffer>((resolve) => {
        const t: Tracked = { session: handle, state: "offered", settleOffer: resolve };
        t.timer = setTimer(() => {
          t.state = "withdrawn";
          s.queue = s.queue.filter((q) => q.id !== full.id);
          log("plugin-control: " + full.verb + " " + full.id + " not picked up within " + PICKUP_MS + " ms; withdrawn");
          resolve({ picked: false, why: "not-picked" });
        }, PICKUP_MS);
        requests.set(full.id, t);
        if (s.waiter) endPoll(s, full);
        else s.queue.push(full);
      });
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
