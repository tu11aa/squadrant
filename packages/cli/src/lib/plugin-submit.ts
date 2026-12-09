// #1246: offer a message to the in-session module through the daemon before the CLI's own typed path.
import type { PluginTarget } from "@squadrant/core";

/** True when the module took the message. Any failure (no daemon, older daemon, error) is false: the caller types as before. */
export async function pluginSubmitViaDaemon(
  call: (msg: object) => Promise<unknown>,
  target: PluginTarget,
  text: string,
  label: string,
  waitAnsweringMs?: number,
): Promise<boolean> {
  const r = await call({ kind: "plugin-submit", target, text, label, ...(waitAnsweringMs ? { waitAnsweringMs } : {}) }).catch(() => undefined);
  return (r as { sent?: boolean } | undefined)?.sent === true;
}
