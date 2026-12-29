// #1246: offer a message to the in-session module through the daemon before the CLI's own typed path.
import { isDeliveryUnknownError, PICKUP_MS } from "@squadrant/core";
import type { PluginTarget } from "@squadrant/core";

/** sent: the module took it. typed-ok: it positively did not (the caller may type). unknown: no answer after the request was sent; never type. */
export type PluginSubmitVerdict = "sent" | "typed-ok" | "unknown";

/** Room for the daemon's reply on top of its own wait (answering wait + pickup window). */
const REPLY_MARGIN_MS = 10_000;

export const DELIVERY_UNCONFIRMED = "delivery unconfirmed — the message may have reached the session; check it before re-sending";

/** Only an unreachable daemon, a daemon error (an older daemon's unknown kind included) or `{sent:false}` is typed-ok. */
export async function pluginSubmitViaDaemon(
  call: (msg: object, opts: { timeoutMs: number }) => Promise<unknown>,
  target: PluginTarget,
  text: string,
  label: string,
  waitAnsweringMs?: number,
): Promise<PluginSubmitVerdict> {
  const timeoutMs = (waitAnsweringMs ?? 0) + PICKUP_MS + REPLY_MARGIN_MS;
  try {
    const r = await call({ kind: "plugin-submit", target, text, label, ...(waitAnsweringMs ? { waitAnsweringMs } : {}) }, { timeoutMs });
    return (r as { sent?: boolean } | undefined)?.sent === true ? "sent" : "typed-ok";
  } catch (e) {
    // harmless: the answer says whether it may be typed instead
    return isDeliveryUnknownError(e) ? "unknown" : "typed-ok";
  }
}

/** For senders whose fallback is typing: true = sent, false = type it; unknown throws so nothing is typed. */
export async function pluginSubmitOrType(
  call: (msg: object, opts: { timeoutMs: number }) => Promise<unknown>,
  target: PluginTarget,
  text: string,
  label: string,
): Promise<boolean> {
  const v = await pluginSubmitViaDaemon(call, target, text, label);
  if (v === "unknown") throw new Error(`${label}: ${DELIVERY_UNCONFIRMED}`);
  return v === "sent";
}
