// #1246: the module's reported input state may only DEFER daemon typing. "empty" (or no report, or no
// live module) never authorises it: the caller's own guard still runs before any keystroke.
import { DeferDelivery } from "../delivery/defer-delivery.js";
import type { PluginRoute, PluginTarget } from "./types.js";

/** A native verdict (draft = null): it is never probed. */
export function moduleInputDefer(route: PluginRoute | undefined, target: PluginTarget): DeferDelivery | undefined {
  const input = route?.moduleState?.(target)?.input;
  if (input === "draft") return new DeferDelivery(null, "draft");
  if (input === "dialog") return new DeferDelivery(null, "modal");
  return undefined;
}
