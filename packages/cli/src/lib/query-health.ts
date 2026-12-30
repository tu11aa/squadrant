// src/lib/query-health.ts
//
// The daemon's service health (#77) for `heal`, `doctor`, `status` and `update`.
// A RAW socket call: it never kickstarts the daemon. What the rows mean and how
// they are drawn is in @squadrant/patrol (health.ts, health-view.ts).
import { sendRequest } from "@squadrant/core";
import type { ComponentHealth } from "@squadrant/patrol";
import { DAEMON_SOCK_PATH } from "@squadrant/shared";

export const SOCK = DAEMON_SOCK_PATH;

/**
 * Query the daemon for component liveness. Returns null when the daemon is
 * unreachable (the surface shows "daemon unreachable" rather than kickstarting
 * it). Optionally scoped to one project.
 */
export async function queryHealth(project?: string): Promise<ComponentHealth[] | null> {
  try {
    const reply = await sendRequest(SOCK, { kind: "health", project });
    return Array.isArray(reply) ? (reply as ComponentHealth[]) : [];
  } catch {
    // harmless: null says that the daemon is not reached, and that is shown
    return null;
  }
}
