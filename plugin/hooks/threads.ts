// Pane-thread logic for the module: pure or dependency-injected, with no claude-code value import, so vitest drives it.
// #1196. Hook wiring lives elsewhere.
import type { PluginResult } from "./control-loop.ts";

// ---- thread state -------------------------------------------------------------------------------

export type ThreadStatus = "starting" | "thinking" | "idle" | "parking" | "closing" | "lost";
export interface Turn {
  who: "you" | "fork" | "note";
  text: string;
}
export interface Ask {
  id: string;
  tool: string;
  /** What will run, up to ASK_TEXT_MAX characters. */
  summary: string;
  /** Characters of it the card could not show (0: none). */
  more: number;
  /** What "allow for the rest of this thread" would grant; absent: the card offers no such button. */
  grant?: GrantScope;
  /** Claude Code's reason for asking, when it gave one. */
  reason?: string;
}
export interface ThreadView {
  id: string;
  topic: string;
  agentId: string;
  paneId: string;
  status: ThreadStatus;
  log: Turn[];
  activity?: string;
  asks: Ask[];
  /** Grant keys the operator chose "for this thread" on. */
  grants: string[];
  /** Observed actions (describeAction lines), in order. */
  actions: string[];
}

const patch = (list: ThreadView[], id: string, fn: (t: ThreadView) => ThreadView): ThreadView[] =>
  list.map((t) => (t.id === id ? fn(t) : t));

export function addThread(list: ThreadView[], t: Pick<ThreadView, "id" | "topic" | "agentId" | "paneId"> & Partial<ThreadView>): ThreadView[] {
  return [...list, { status: "starting", log: [], asks: [], grants: [], actions: [], ...t }];
}
export const say = (list: ThreadView[], id: string, turn: Turn): ThreadView[] => patch(list, id, (t) => ({ ...t, log: [...t.log, turn] }));
export const setStatus = (list: ThreadView[], id: string, status: ThreadStatus, activity?: string): ThreadView[] =>
  patch(list, id, (t) => ({ ...t, status, activity }));
export const takeAction = (list: ThreadView[], id: string, action: string): ThreadView[] =>
  patch(list, id, (t) => (t.actions.includes(action) ? t : { ...t, actions: [...t.actions, action] }));
export const addAsk = (list: ThreadView[], id: string, ask: Ask): ThreadView[] => patch(list, id, (t) => ({ ...t, asks: [...t.asks, ask] }));
export const resolveAsk = (list: ThreadView[], id: string, askId: string): ThreadView[] =>
  patch(list, id, (t) => ({ ...t, asks: t.asks.filter((a) => a.id !== askId) }));
export const addGrant = (list: ThreadView[], id: string, key: string): ThreadView[] =>
  patch(list, id, (t) => (t.grants.includes(key) ? t : { ...t, grants: [...t.grants, key] }));

// ---- grants -------------------------------------------------------------------------------------

const FILE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
/**
 * The only Bash commands a thread grant covers by prefix: subcommands that read, build or test, never ones that push,
 * install, call an API or run arbitrary code (git push, npm install, gh api, docker, kubectl, make, npx, run...).
 * Everything else is exact.
 */
const BENIGN_SUBCOMMANDS: Record<string, string[]> = {
  git: ["status", "diff", "log", "show", "add", "commit", "branch", "fetch"],
  npm: ["test", "ls"],
  pnpm: ["test", "ls"],
  yarn: ["test", "ls"],
  cargo: ["build", "test", "check"],
  go: ["build", "test", "vet"],
  gh: ["pr view", "pr list", "pr status"],
  squadrant: ["thread list", "thread read", "thread status", "crew list", "crew read", "crew status"],
};
/** The only flags a prefix grant lets through after the subcommand; any other flag keys the call exactly. */
const ALLOWED_FLAGS: Record<string, Set<string>> = {
  git: new Set(["--oneline", "-s", "--stat", "--name-only", "-n"]),
};
const SHELL_OPERATORS = /[;&|><`\n]|\$\(/;
/** Options that take a command or a file to write: never under a prefix grant (already caught as unlisted flags; named for clarity). */
const COMMAND_OPTIONS = /^--?(exec|toolexec|upload-pack|output|c)(=|$)/;
/** An argument that keys the call exactly: a flag not on the CLI's list, an option taking a command, or a value with =. */
const riskyArg = (cli: string) => (a: string) =>
  a.includes("=") || COMMAND_OPTIONS.test(a) || (a.startsWith("-") && !(ALLOWED_FLAGS[cli]?.has(a) ?? false));

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const clipText = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

/** What "allow for the rest of this thread" grants: the key a grant is stored and matched under, and the button's label. */
export interface GrantScope {
  key: string;
  label: string;
}

const scoped = (what: string): string => "Allow " + what + " for the rest of this thread";

/** The grant an ask may offer, or undefined where none is offered (WebSearch). A compound command only matches itself. */
export function grantScope(tool: string, input: unknown): GrantScope | undefined {
  const i = obj(input);
  if (tool === "Bash") {
    const cmd = typeof i.command === "string" ? i.command.trim() : "";
    const exact = { key: "Bash=" + cmd, label: scoped("this exact command") };
    if (SHELL_OPERATORS.test(cmd)) return exact;
    const argv = cmd.split(/\s+/);
    for (const sub of BENIGN_SUBCOMMANDS[argv[0] ?? ""] ?? []) {
      const words = sub.split(" ");
      if (!words.every((w, k) => argv[k + 1] === w)) continue;
      if (argv.slice(1 + words.length).some(riskyArg(argv[0]!))) return exact;
      const prefix = argv[0] + " " + sub;
      return { key: "Bash:" + prefix, label: scoped('any "' + prefix + '" command') };
    }
    return exact;
  }
  if (tool === "WebSearch") return undefined;
  if (tool === "WebFetch" && typeof i.url === "string") {
    let host = "";
    try {
      host = new URL(i.url).host;
    } catch {
      /* harmless: not a URL: exact */
    }
    return host ? { key: "WebFetch@" + host, label: scoped("WebFetch from " + host) } : { key: "WebFetch=" + i.url, label: scoped("WebFetch of this exact URL") };
  }
  if (FILE_TOOLS.has(tool) && typeof i.file_path === "string") return { key: tool + "=" + i.file_path, label: scoped(tool + " of " + clipText(i.file_path, 60)) };
  let json = "";
  try {
    json = JSON.stringify(input) ?? "";
  } catch {
    /* harmless: unserialisable: the name and nothing else would be too broad, so no grant */
    return undefined;
  }
  return { key: tool + "=" + json, label: scoped("this exact " + tool + " call") };
}

// ---- action log ---------------------------------------------------------------------------------

export interface ObservedAction {
  crew: string;
  action: string;
}

const CREW_ACTIONS = new Set(["spawn", "send", "answer", "compact", "stop", "close", "approve"]);
const READ_MCP = /(^|_)(read|get|list|search|show|status|describe|view|fetch)(_|$)/;

/** Line the park merges into the decision's actions, or undefined for a read. Format: "<crew>\t<action>". */
export function describeAction(tool: string, input: unknown): string | undefined {
  const i = obj(input);
  if (tool === "Bash" && typeof i.command === "string") {
    const m = /^\s*squadrant\s+crew\s+(\w+)((?:\s+\S+)*)/.exec(i.command);
    if (!m || !CREW_ACTIONS.has(m[1]!)) return undefined;
    const words = (m[2] ?? "").trim().split(/\s+/).filter(Boolean);
    let name: string | undefined;
    const positional: string[] = [];
    for (let k = 0; k < words.length; k++) {
      if (words[k] === "--name") name = words[++k]?.replace(/^["']|["']$/g, "");
      else if (!words[k]!.startsWith("-")) positional.push(words[k]!.replace(/^["']|["']$/g, ""));
    }
    const crew = name ?? (m[1] === "spawn" ? undefined : positional[1]) ?? "thread";
    return crew + "\t" + i.command.trim().replace(/\s+/g, " ").slice(0, 160);
  }
  if (tool.startsWith("mcp__squadrant__")) {
    const verb = tool.slice("mcp__squadrant__".length);
    if (READ_MCP.test(verb)) return undefined;
    const crew = typeof i.name === "string" ? i.name : typeof i.crew === "string" ? i.crew : "thread";
    return crew + "\t" + verb;
  }
  if (FILE_TOOLS.has(tool)) {
    const p = i.file_path ?? i.notebook_path;
    return typeof p === "string" ? "thread\t" + tool + " " + p : undefined;
  }
  if (tool === "SendMessage") {
    return "thread\tSendMessage" + (typeof i.to === "string" ? " to " + i.to : "");
  }
  return undefined;
}

/** Split a describeAction line back into the record's {crew, action}. */
export function toObserved(line: string): ObservedAction {
  const k = line.indexOf("\t");
  return k < 0 ? { crew: "thread", action: line } : { crew: line.slice(0, k), action: line.slice(k + 1) };
}

// ---- decision record ----------------------------------------------------------------------------

/** Mirrors the shape parseDecisionRecord (packages/core/src/threads.ts) accepts. */
export interface ForkRecord {
  question?: string;
  decision?: string;
  reasons: string[];
  rejected: string[];
  actions: ObservedAction[];
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim() !== "") : []);

/** Tolerant of prose or a code fence around one JSON object. Undefined when no usable object is there. */
export function parseForkRecord(answer: string): ForkRecord | undefined {
  const start = answer.indexOf("{");
  const end = answer.lastIndexOf("}");
  if (start < 0 || end <= start) return undefined;
  let o: Record<string, unknown>;
  try {
    o = obj(JSON.parse(answer.slice(start, end + 1)));
  } catch {
    // harmless: an answer in plain words has no record in it
    return undefined;
  }
  if (typeof o.decision !== "string" && typeof o.question !== "string") return undefined;
  return {
    question: typeof o.question === "string" ? o.question : undefined,
    decision: typeof o.decision === "string" ? o.decision : undefined,
    reasons: strings(o.reasons),
    rejected: strings(o.rejected),
    actions: Array.isArray(o.actions)
      ? o.actions
          .filter((a) => typeof obj(a).action === "string")
          .map((a) => ({ crew: typeof obj(a).crew === "string" ? (obj(a).crew as string) : "thread", action: obj(a).action as string }))
      : [],
  };
}

/** The JSON string for `squadrant thread park`: the fork's record plus the actions the module saw, de-duplicated. */
export function mergeDecision(rec: ForkRecord | undefined, topic: string, observed: string[]): string {
  const seen = new Set<string>();
  const actions: ObservedAction[] = [];
  for (const a of [...(rec?.actions ?? []), ...observed.map(toObserved)]) {
    const k = a.crew + "\t" + a.action;
    if (seen.has(k)) continue;
    seen.add(k);
    actions.push(a);
  }
  return JSON.stringify({
    question: rec?.question?.trim() || topic,
    decision: rec?.decision?.trim() || "not decided: " + topic,
    reasons: rec?.reasons ?? [],
    rejected: rec?.rejected ?? [],
    actions,
  });
}

/** What will actually run, whole (a Bash command as written); the card shows up to ASK_TEXT_MAX of it. */
export function askSummary(tool: string, input: unknown): string {
  const i = obj(input);
  if (tool === "Bash" && typeof i.command === "string") return i.command.trim();
  for (const k of ["url", "file_path", "path", "pattern"]) {
    if (typeof i[k] === "string") return tool + " " + (i[k] as string);
  }
  let json = "";
  try {
    json = JSON.stringify(input) ?? "";
  } catch {
    /* harmless: unserialisable input: name only */
  }
  return json && json !== "{}" ? tool + " " + json : tool;
}

/** The most of an ask's text a card shows. Past it the card says how much is hidden and offers no thread grant. */
export const ASK_TEXT_MAX = 4000;

/** What a card draws beyond the text: the hidden-length note and the thread button's label (absent: no button). */
export function askCard(ask: Pick<Ask, "more" | "grant">): { note?: string; threadLabel?: string } {
  return {
    ...(ask.more > 0 ? { note: "truncated, " + ask.more + " more chars" } : {}),
    ...(ask.more === 0 && ask.grant ? { threadLabel: ask.grant.label } : {}),
  };
}

// ---- asks ---------------------------------------------------------------------------------------

export type PresentChoice = "once" | "thread" | "deny" | { deny: string };
export interface AskEvent {
  threadId: string;
  tool: string;
  input: unknown;
  /** Claude Code's reason for asking, shown on the card. */
  reason?: string;
  /** Aborts when the engine abandons the call: the ask ends as a deny and its card is withdrawn. */
  signal?: AbortSignal;
}
export interface AskVerdict {
  decision: "allow" | "deny";
  reason?: string;
}
export interface AskDeps {
  judge?(e: AskEvent): Promise<{ decision: string; reason?: string }>;
  /** Shows the ask to the operator; `e` is the call it is for. */
  present(ask: Ask & { threadId: string }, e: AskEvent): Promise<PresentChoice>;
  /** An ask that ended with no answer (thread cancelled, call abandoned): take its card down. */
  withdraw?(ask: Ask & { threadId: string }): void;
  /** Something here failed that nobody else tells of. */
  failed?(what: string, error: unknown): void;
}

/**
 * Decides a thread fork's tool call Claude already voted "ask" on. Fails closed: anything thrown, or a cancelled
 * thread, is a deny.
 */
export function makeAskDecider(deps: AskDeps) {
  const grants = new Map<string, Set<string>>();
  const pending = new Map<string, Set<() => void>>();
  const closed = new Set<string>();
  let n = 0;

  const decide = async (e: AskEvent): Promise<AskVerdict> => {
    if (closed.has(e.threadId) || e.signal?.aborted) return { decision: "deny" };
    try {
      const scope = grantScope(e.tool, e.input);
      if (scope && grants.get(e.threadId)?.has(scope.key)) return { decision: "allow" };
      if (deps.judge) {
        const j = await deps.judge(e);
        if (j.decision === "allow" || j.decision === "deny") return { decision: j.decision, reason: j.reason };
      }
      const full = askSummary(e.tool, e.input);
      const more = Math.max(0, full.length - ASK_TEXT_MAX);
      // A card that cannot show the whole call offers no grant for the rest of the thread.
      const grant = more === 0 ? scope : undefined;
      const ask = {
        id: "ask-" + ++n, threadId: e.threadId, tool: e.tool, summary: full.slice(0, ASK_TEXT_MAX), more,
        ...(grant ? { grant } : {}), ...(e.reason ? { reason: e.reason } : {}),
      };
      let cancel!: () => void;
      const cancelled = new Promise<"cancelled">((r) => (cancel = () => r("cancelled")));
      let set = pending.get(e.threadId);
      if (!set) pending.set(e.threadId, (set = new Set()));
      set.add(cancel);
      const onAbort = () => cancel();
      e.signal?.addEventListener("abort", onAbort);
      let choice: PresentChoice | "cancelled";
      try {
        choice = await Promise.race([deps.present(ask, e), cancelled]);
      } catch (e) {
        deps.failed?.("an ask of a thread could not be shown, so it was denied", e);
        deps.withdraw?.(ask);
        return { decision: "deny" };
      } finally {
        set.delete(cancel);
        e.signal?.removeEventListener("abort", onAbort);
      }
      if (choice === "cancelled") deps.withdraw?.(ask);
      // A choice that lands after the thread was cancelled (park, close, lost) is a deny and stores nothing.
      if (closed.has(e.threadId)) return { decision: "deny" };
      if (choice === "once") return { decision: "allow" };
      if (choice === "thread") {
        // Only a card that offered the grant stores it; otherwise the answer counts once.
        if (grant) {
          let g = grants.get(e.threadId);
          if (!g) grants.set(e.threadId, (g = new Set()));
          g.add(grant.key);
        }
        return { decision: "allow" };
      }
      if (typeof choice === "object") return { decision: "deny", reason: choice.deny };
      return { decision: "deny" };
    } catch (e) {
      deps.failed?.("an ask of a thread could not be decided, so it was denied", e);
      return { decision: "deny" };
    }
  };

  /** Resolves the thread's pending asks as deny (park, close, lost). Also forgets its grants. */
  const cancelAsks = (threadId: string): void => {
    closed.add(threadId);
    for (const c of pending.get(threadId) ?? []) c();
    pending.delete(threadId);
    grants.delete(threadId);
  };

  /** Lets a thread ask again after cancelAsks (it was reopened). */
  const reopen = (threadId: string): void => void closed.delete(threadId);

  /** True when the operator allowed this call for the rest of its (open) thread. */
  const isGranted = (e: AskEvent): boolean => {
    const key = grantScope(e.tool, e.input)?.key;
    return key !== undefined && !closed.has(e.threadId) && grants.get(e.threadId)?.has(key) === true;
  };

  return { decide, cancelAsks, reopen, isGranted };
}

// ---- verb handlers ------------------------------------------------------------------------------

export interface ThreadOpenDeps {
  /** True when the session already holds a thread of this id: the open is refused before any spawn. */
  has?(threadId: string): boolean;
  /** Starts the fork. A refusal (no fork exists, or the engine denied it) comes back as deny. */
  spawn(a: { topic: string; prompt: string }): Promise<{ agentId: string; sessionId?: string } | { deny: string }>;
  /** Places the pane; false when it could not be placed. */
  openPane(a: { threadId: string; topic: string; agentId: string }): Promise<boolean>;
  add(a: { threadId: string; topic: string; agentId: string; paneId: string }): void;
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v : undefined);

export function makeThreadOpenHandler(d: ThreadOpenDeps): (args: { threadId?: unknown; topic?: unknown; prompt?: unknown }, ctx: { id: string }) => Promise<PluginResult> {
  return async (args) => {
    const threadId = str(args?.threadId);
    const topic = str(args?.topic);
    const prompt = str(args?.prompt);
    // "rejected" means no fork was started (the daemon may open a tab instead); "failed" means one may have been.
    if (!threadId || !topic || !prompt) return { status: "rejected", reason: "threadId, topic and prompt must be non-empty strings" };
    if (d.has?.(threadId)) return { status: "rejected", reason: "thread " + threadId + " is already open in this session" };
    let spawned: Awaited<ReturnType<ThreadOpenDeps["spawn"]>>;
    try {
      spawned = await d.spawn({ topic, prompt });
    } catch (e) {
      return { status: "failed", reason: e instanceof Error ? e.message : String(e) };
    }
    if ("deny" in spawned) return { status: "rejected", reason: "fork refused: " + spawned.deny };
    d.add({ threadId, topic, agentId: spawned.agentId, paneId: "thread-" + threadId });
    let placed = false;
    try {
      placed = await d.openPane({ threadId, topic, agentId: spawned.agentId });
    } catch {
      /* harmless: the fork runs; the operator can reopen the pane */
    }
    return { status: "done", detail: { agentId: spawned.agentId, sessionId: spawned.sessionId, placed } };
  };
}

const makeThreadIdHandler = (run: (threadId: string) => Promise<void>) => async (args: { threadId?: unknown }): Promise<PluginResult> => {
  const threadId = str(args?.threadId);
  if (!threadId) return { status: "failed", reason: "threadId must be a non-empty string" };
  try {
    await run(threadId);
    return { status: "done" };
  } catch (e) {
    return { status: "failed", reason: e instanceof Error ? e.message : String(e) };
  }
};

export const makeThreadParkHandler = (d: { startPark(threadId: string): Promise<void> }) => makeThreadIdHandler((id) => d.startPark(id));
export const makeThreadCloseHandler = (d: { close(threadId: string): Promise<void> }) => makeThreadIdHandler((id) => d.close(id));
