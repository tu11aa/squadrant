// Pane threads inside the captain's session (#1196): the module's state and behaviour for them, dependency-injected
// so vitest drives it. register.ts wires it to the engine; thread-pane.tsx draws what it holds.
import type { PluginResult, ThreadRef } from "./control-loop.ts";
import {
  addAsk, addThread, askSummary, describeAction, makeAskDecider, makeThreadCloseHandler, makeThreadOpenHandler, makeThreadParkHandler,
  mergeDecision, parseForkRecord, resolveAsk, say, setStatus, takeAction, type AskEvent, type PresentChoice, type ThreadView, type Turn,
} from "./threads.ts";

export const PARK_PROMPT = [
  "PARK NOW. The operator ended this thread.",
  "Reply with ONLY one JSON object, no prose, no code fence:",
  '{"question": "...", "decision": "...", "reasons": ["..."], "rejected": ["option - why not"], "actions": [{"crew": "<crew name, or thread>", "action": "..."}]}',
  "List every action you took in this thread. If nothing was settled, use \"not decided: <the open question>\" as the decision.",
].join("\n");

/** Body of POST /v1/event for a pane thread. Mirrors PluginEvent in packages/core/src/plugin-control/types.ts. */
export type ThreadEventBody =
  | { kind: "thread.park"; threadId: string; agentId: string; decision: string }
  | { kind: "thread.lost"; threadId: string; agentId: string; reason: string };

export interface ControllerDeps {
  /** Starts the fork; a refusal comes back as deny. */
  spawn(a: { topic: string; prompt: string }): Promise<{ agentId: string } | { deny: string }>;
  /** True when the pane was placed. */
  openPane(a: { paneId: string; title: string; focus: boolean }): Promise<boolean>;
  closePane(paneId: string): Promise<void>;
  send(agentId: string, text: string): Promise<{ isDelivered: boolean; reason?: string }>;
  /** Ids of the session's agents now. */
  agentIds(): Promise<string[]>;
  /** The daemon's reply to the event; a lost reply throws. */
  postEvent(body: ThreadEventBody): Promise<{ ok: boolean; reason?: string }>;
  redraw(): void;
}

export type Verdict = { decision: "allow" | "ask" | "deny"; reason?: string };
/** A fork's call; `signal` is the hook's next.signal, aborting when the engine abandons the call. */
type Call = { agentId: string; tool: string; input: unknown; signal?: AbortSignal };
/** The pane's answer to an ask; "note" denies with the pane's input text. */
export type AskAnswer = Exclude<PresentChoice, { deny: string }> | "note";

/** The daemon's park replies that mean the record is no longer this thread's to park: close the pane. */
const PARKED_ELSEWHERE = new Set(["not open", "not an open pane thread of this agent"]);

const toVerdict = (v: { decision: "allow" | "deny"; reason?: string }): Verdict =>
  v.decision === "allow" ? { decision: "allow" } : { decision: "deny", reason: v.reason ?? "denied in the thread's pane" };
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
const paneIdOf = (threadId: string) => "thread-" + threadId;
/** The pane's title. */
export const threadTitle = (topic: string) => "Thread: " + topic;

/** The newest turns that fit `rows` rows of `columns` cells; the newest one always shows. */
export function fitLog(log: Turn[], rows: number, columns: number): { shown: Turn[]; hidden: number } {
  const width = Math.max(10, columns - 2);
  const height = (t: Turn) => t.text.split("\n").reduce((n, line) => n + Math.max(1, Math.ceil((line.length + 2) / width)), 0);
  const shown: Turn[] = [];
  let used = 0;
  for (let i = log.length - 1; i >= 0; i--) {
    const h = height(log[i]!);
    if (shown.length > 0 && used + h > rows) break;
    shown.unshift(log[i]!);
    used += h;
  }
  return { shown, hidden: log.length - shown.length };
}

export function createThreadController(d: ControllerDeps) {
  let list: ThreadView[] = [];
  const answers = new Map<string, { threadId: string; resolve(c: PresentChoice): void }>();
  const drafts = new Map<string, string>();
  const openCalls = new Map<string, number>();
  const hidden = new Set<string>();

  const set = (next: ThreadView[]) => {
    list = next;
    d.redraw();
  };
  const find = (threadId: string) => list.find((t) => t.id === threadId);
  const note = (threadId: string, text: string) => set(say(list, threadId, { who: "note", text }));

  const decider = makeAskDecider({
    present: (ask) =>
      new Promise<PresentChoice>((resolve) => {
        answers.set(ask.id, { threadId: ask.threadId, resolve });
        set(addAsk(list, ask.threadId, ask));
      }),
    withdraw: (ask) => {
      answers.delete(ask.id);
      set(resolveAsk(list, ask.threadId, ask.id));
    },
  });

  /** Denies the thread's pending asks and takes their cards down now. */
  const cancelAsks = (threadId: string) => {
    decider.cancelAsks(threadId);
    for (const [id, a] of answers) if (a.threadId === threadId) answers.delete(id);
    set(list.map((t) => (t.id === threadId && t.asks.length > 0 ? { ...t, asks: [] } : t)));
  };

  /** Forget the thread here and close its pane. Its pending asks are denied. */
  const drop = async (threadId: string) => {
    cancelAsks(threadId);
    drafts.delete(threadId);
    openCalls.delete(threadId);
    hidden.delete(threadId);
    set(list.filter((t) => t.id !== threadId));
    try {
      await d.closePane(paneIdOf(threadId));
    } catch {
      /* the pane may already be gone */
    }
  };

  const post = async (body: ThreadEventBody): Promise<{ ok: boolean; reason?: string }> => {
    try {
      return await d.postEvent(body);
    } catch (e) {
      return { ok: false, reason: errText(e) };
    }
  };

  /** A send did not reach the fork: lost when the fork is gone from the session, else a note. */
  const undelivered = async (t: ThreadView, reason: string) => {
    let ids: string[] | undefined;
    try {
      ids = await d.agentIds();
    } catch {
      /* cannot tell: keep the thread */
    }
    if (ids && !ids.includes(t.agentId)) {
      await post({ kind: "thread.lost", threadId: t.id, agentId: t.agentId, reason: "its fork could not be reached: " + reason });
      await drop(t.id);
      return;
    }
    set(say(setStatus(list, t.id, "idle"), t.id, { who: "note", text: "Not delivered to the fork: " + reason }));
  };

  const park = async (threadId: string): Promise<void> => {
    const t = find(threadId);
    if (!t) throw new Error("no such thread in this session");
    if (t.status === "parking") return;
    if (t.status !== "idle") throw new Error("the thread is " + t.status + "; park it once the fork has answered");
    // From here on the fork only writes its record: any ask it raises is denied.
    cancelAsks(threadId);
    set(say(setStatus(list, threadId, "parking"), threadId, { who: "note", text: "Parking: asking the fork for its decision record…" }));
    const sent = await d.send(t.agentId, PARK_PROMPT);
    if (!sent.isDelivered) {
      decider.reopen(threadId);
      await undelivered(t, sent.reason ?? "not delivered");
      throw new Error("the fork did not get the park request: " + (sent.reason ?? "not delivered"));
    }
  };

  /** The fork answered the park request: hand the decision to the daemon. */
  const finishPark = async (t: ThreadView, answer: string, reason: string) => {
    const retry = (why: string) => {
      decider.reopen(t.id);
      set(say(setStatus(list, t.id, "idle"), t.id, { who: "note", text: why + " The pane stays open; park again when ready." }));
    };
    if (reason !== "answer") return retry("The fork's park answer ended with " + reason + ".");
    const decision = mergeDecision(parseForkRecord(answer), t.topic, t.actions);
    const r = await post({ kind: "thread.park", threadId: t.id, agentId: t.agentId, decision });
    if (r.ok || PARKED_ELSEWHERE.has(r.reason ?? "")) return drop(t.id);
    retry("Park not recorded: " + (r.reason ?? "refused") + ".");
  };

  const close = async (threadId: string) => drop(threadId);

  /** A park the operator asked for in the pane: a refusal is a note there. */
  const parkFromPane = async (threadId: string) => {
    try {
      await park(threadId);
    } catch (e) {
      if (find(threadId)) note(threadId, "Cannot park: " + errText(e));
    }
  };

  return {
    threads: (): ThreadView[] => list,
    byAgent: (agentId: string | undefined) => (agentId === undefined ? undefined : list.find((t) => t.agentId === agentId)),
    byPane: (paneId: string) => list.find((t) => t.paneId === paneId),
    draft: (threadId: string) => drafts.get(threadId) ?? "",
    setDraft(threadId: string, text: string) {
      drafts.set(threadId, text);
      d.redraw();
    },
    /** True while a fork call of the thread may be waiting on Claude Code's own permission dialog. */
    hiddenAsk: (threadId: string) => hidden.has(threadId),

    handlers: {
      "thread.open": makeThreadOpenHandler({
        spawn: (a) => d.spawn(a),
        openPane: (a) => d.openPane({ paneId: paneIdOf(a.threadId), title: threadTitle(a.topic), focus: true }),
        add: (a) => {
          decider.reopen(a.threadId);
          set(addThread(list, { id: a.threadId, topic: a.topic, agentId: a.agentId, paneId: a.paneId }));
        },
      }),
      "thread.park": makeThreadParkHandler({ startPark: park }),
      "thread.close": makeThreadCloseHandler({ close }),
    } satisfies Record<string, (args: any, ctx: { id: string }) => Promise<PluginResult>>,

    /**
     * tool.check: Claude Code's allow and deny stand. Its ask is drawn in the pane, except in auto mode, where it goes on
     * to the classifier (see judged) unless the operator allowed it for the rest of the thread.
     */
    async check(e: Call, verdict: Verdict, isAuto = false): Promise<Verdict> {
      const t = list.find((x) => x.agentId === e.agentId);
      if (!t || verdict.decision !== "ask") return verdict;
      const ev: AskEvent = { threadId: t.id, tool: e.tool, input: e.input, reason: verdict.reason, signal: e.signal };
      if (isAuto) return decider.isGranted(ev) ? { decision: "allow" } : verdict;
      return toVerdict(await decider.decide(ev));
    },

    /** tool.judge: the auto-mode classifier's allow and deny stand; where it gives none, the pane asks. */
    async judged(e: Call, verdict: Verdict): Promise<Verdict> {
      const t = list.find((x) => x.agentId === e.agentId);
      if (!t || verdict.decision !== "ask") return verdict;
      return toVerdict(await decider.decide({ threadId: t.id, tool: e.tool, input: e.input, reason: verdict.reason, signal: e.signal }));
    },

    answer(threadId: string, askId: string, choice: AskAnswer) {
      const a = answers.get(askId);
      if (!a || a.threadId !== threadId) return;
      let picked: PresentChoice = choice === "note" ? "deny" : choice;
      if (choice === "note") {
        const text = (drafts.get(threadId) ?? "").trim();
        if (!text) return note(threadId, "Type the note in the box below, then press Deny with a note.");
        picked = { deny: text };
        drafts.set(threadId, "");
      }
      answers.delete(askId);
      set(resolveAsk(list, threadId, askId));
      a.resolve(picked);
    },

    callStarted(agentId: string, tool: string, input: unknown) {
      const t = list.find((x) => x.agentId === agentId);
      if (!t) return;
      openCalls.set(t.id, (openCalls.get(t.id) ?? 0) + 1);
      set(setStatus(list, t.id, t.status, clip(askSummary(tool, input), 80)));
    },

    callEnded(agentId: string, tool: string, input: unknown, ran: { deny?: string; isError?: boolean }) {
      const t = list.find((x) => x.agentId === agentId);
      if (!t) return;
      const left = Math.max(0, (openCalls.get(t.id) ?? 1) - 1);
      openCalls.set(t.id, left);
      let next = list;
      if (left === 0) {
        hidden.delete(t.id);
        next = setStatus(next, t.id, t.status, undefined);
      }
      const line = ran.deny === undefined && ran.isError !== true ? describeAction(tool, input) : undefined;
      set(line ? takeAction(next, t.id, line) : next);
    },

    /** True when the turn was a thread fork's. */
    async turnComplete(agentId: string | undefined, answer: string, reason: string): Promise<boolean> {
      const t = agentId === undefined ? undefined : list.find((x) => x.agentId === agentId);
      if (!t) return false;
      if (t.status === "parking") {
        await finishPark(t, answer, reason);
        return true;
      }
      set(say(setStatus(list, t.id, "idle"), t.id, { who: "fork", text: answer || "(" + reason + ", no text)" }));
      return true;
    },

    sessionState(status: string, waitingFor?: string) {
      if (status === "waiting" && waitingFor === "permission prompt") {
        for (const t of list) {
          if ((openCalls.get(t.id) ?? 0) === 0 || t.asks.length > 0 || hidden.has(t.id)) continue;
          hidden.add(t.id);
          note(t.id, "A permission prompt is open while this thread's call runs. If no card shows here, answer it in Claude Code's own dialog.");
        }
        return;
      }
      if (hidden.size === 0) return;
      hidden.clear();
      d.redraw();
    },

    /** The pane's input: `/park` parks, anything else goes to the fork. */
    async submit(threadId: string, raw: string) {
      const text = raw.trim();
      const t = find(threadId);
      if (!t || !text) return;
      drafts.set(threadId, "");
      if (text === "/park") return parkFromPane(threadId);
      if (t.status !== "idle") return note(threadId, "The fork is " + t.status + "; wait for its answer.");
      set(say(setStatus(list, threadId, "thinking"), threadId, { who: "you", text }));
      const sent = await d.send(t.agentId, text);
      if (!sent.isDelivered) await undelivered(t, sent.reason ?? "not delivered");
    },

    park,
    parkFromPane,

    /** The hello reply's open pane threads: attach each fork still in the session; report the others lost. */
    async reattach(refs: ThreadRef[]) {
      let ids: string[] | undefined;
      try {
        ids = await d.agentIds();
      } catch {
        /* cannot tell: attach, and a failed send finds out later */
      }
      for (const r of refs) {
        const known = find(r.threadId);
        if (known?.agentId === r.agentId) continue;
        // The daemon's record names another fork: the one known here is stale.
        if (known) await drop(known.id);
        if (ids && !ids.includes(r.agentId)) {
          await post({ kind: "thread.lost", threadId: r.threadId, agentId: r.agentId, reason: "its fork is not running in the captain's session" });
          continue;
        }
        decider.reopen(r.threadId);
        set(say(addThread(list, { id: r.threadId, topic: r.topic, agentId: r.agentId, paneId: paneIdOf(r.threadId), status: "idle" }), r.threadId, {
          who: "note",
          text: "Re-attached after a restart.",
        }));
        try {
          await d.openPane({ paneId: paneIdOf(r.threadId), title: threadTitle(r.topic), focus: false });
        } catch {
          /* the band reopens it */
        }
      }
    },
  };
}

export type ThreadController = ReturnType<typeof createThreadController>;
