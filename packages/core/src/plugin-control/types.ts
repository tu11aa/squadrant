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
  sessionId?: string;
  claudeVersion?: string;
  verbs: string[];
}

export type PluginVerb = "compact" | "submit";

export type PluginTarget =
  | { role: "crew"; taskId: string }
  | { role: "captain"; project: string }
  | { role: "side"; project: string; name: string }
  | { role: "thread"; project: string; threadId: string };

export type PluginRequest =
  | { id: string; verb: "compact"; args: { instructions?: string } }
  | { id: string; verb: "submit"; args: { text: string } };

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
  | { kind: "submit.dropped"; id: string; reason: string };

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
