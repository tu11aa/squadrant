export const PLUGIN_PROTOCOL = 1;
export const ANSWERING_WINDOW_MS = 30_000;
export const PICKUP_MS = 5_000;
export const POLL_HOLD_MS = 25_000;
export const RESULT_TIMEOUT_MS = 10 * 60_000;
/** Settled as the failure reason when the registry closes (daemon bounce) with a compact in flight; callers log it and send no notice. */
export const REGISTRY_CLOSED = "registry closed";
export const MAX_COMPACT_INSTRUCTIONS = 20_000;
export const MAX_SUBMIT_TEXT = 100_000;

export type PluginRole = "crew" | "captain" | "side" | "thread" | "command";

export interface PluginHello {
  protocol: number;
  role: PluginRole;
  project?: string;
  taskId?: string;
  threadId?: string;
  side?: string;
  /** SQUADRANT_PANE_KEY, by which the hooks of a session that is no crew find its tool mark (t104). */
  paneKey?: string;
  sessionId?: string;
  claudeVersion?: string;
  verbs: string[];
}

export type PluginVerb = "compact" | "submit" | "thread.open" | "thread.park" | "thread.close";

export const MAX_THREAD_DECISION = 64 * 1024;

export type PluginTarget =
  | { role: "crew"; taskId: string }
  | { role: "captain"; project: string }
  | { role: "side"; project: string; name: string }
  | { role: "thread"; project: string; threadId: string };

export type PluginRequest =
  | { id: string; verb: "compact"; args: { instructions?: string } }
  | { id: string; verb: "submit"; args: { text: string } }
  | { id: string; verb: "thread.open"; args: { threadId: string; topic: string; prompt: string } }
  | { id: string; verb: "thread.park"; args: { threadId: string } }
  | { id: string; verb: "thread.close"; args: { threadId: string } };

/** Omit that keeps each member of a union separate. */
export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export type InputState = "empty" | "draft" | "dialog";

/** What the module last reported about its session; a field is absent until reported. */
export interface ModuleState {
  input?: InputState;
  session?: { status: "busy" | "waiting" | "idle"; waitingFor?: string };
}

/** Body of POST /v1/event. */
export type PluginEvent =
  | { kind: "input"; state: InputState }
  | { kind: "session"; status: "busy" | "waiting" | "idle"; waitingFor?: string }
  | { kind: "submit.dropped"; id: string; reason: string }
  | { kind: "thread.park"; threadId: string; agentId: string; decision: string }
  | { kind: "thread.lost"; threadId: string; agentId: string; reason: string }
  /** Something in the module failed; the daemon tells Patrol. */
  | { kind: "fault"; what: string; error?: { name: string; message: string; stack?: string } };

/** Body of POST /v1/tool (t104): a tool call of the session. `broken`: a tool hook of the module failed, the hooks take over. */
export type PluginToolSignal =
  | { phase: "start" | "end"; tool: string; agentId?: string; sessionId?: string; failed?: boolean; /** When the call was made (ms). */ at?: number; cwd?: string; /** The end of a Read whose rules are asked for. */ file?: string }
  | { phase: "broken" };

/** Reply to POST /v1/tool. `context`: the project rules for the file that was read. */
export interface PluginToolReply {
  ok: boolean;
  reason?: string;
  context?: string;
}

/** Reply to POST /v1/event; `ok:false` is still HTTP 200. */
export interface PluginEventReply {
  ok: boolean;
  reason?: string;
}

/** A thread pane agent the captain module should know about at hello. */
export interface PluginThreadRef {
  threadId: string;
  agentId: string;
  topic: string;
}

export interface PluginResult {
  status: "done" | "rejected" | "failed";
  reason?: string;
  detail?: Record<string, unknown>;
}

export type PluginOffer =
  | { picked: false; why: "off" | "not-answering" | "not-picked" }
  | { picked: true; result: Promise<PluginResult>; dropped: Promise<string> };

export interface PluginRoute {
  offer(target: PluginTarget, req: DistributiveOmit<PluginRequest, "id">): Promise<PluginOffer>;
  answering(target: PluginTarget, verb: PluginVerb): string | undefined;
  moduleState(target: PluginTarget): ModuleState | undefined;
}
