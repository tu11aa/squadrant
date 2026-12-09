export const PLUGIN_PROTOCOL = 1;
export const ANSWERING_WINDOW_MS = 30_000;
export const PICKUP_MS = 5_000;
export const POLL_HOLD_MS = 25_000;
export const RESULT_TIMEOUT_MS = 10 * 60_000;
/** Settled as the failure reason when the registry closes (daemon bounce) with a compact in flight; callers log it and send no notice. */
export const REGISTRY_CLOSED = "registry closed";
export const MAX_COMPACT_INSTRUCTIONS = 20_000;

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

export type PluginTarget = { role: "crew"; taskId: string } | { role: "captain"; project: string };

export interface PluginRequest {
  id: string;
  verb: "compact";
  args: { instructions?: string };
}

export interface PluginResult {
  status: "done" | "rejected" | "failed";
  reason?: string;
  detail?: Record<string, unknown>;
}

export type PluginOffer =
  | { picked: false; why: "off" | "not-answering" | "not-picked" }
  | { picked: true; result: Promise<PluginResult> };

export interface PluginRoute {
  offer(target: PluginTarget, req: Omit<PluginRequest, "id">): Promise<PluginOffer>;
}
