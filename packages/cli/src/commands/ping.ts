// src/commands/ping.ts
//
// Cross-project reach, fire-and-forget tier: deliver a message into ANY
// registered project's captain pane. No tracked task, no report-back.
// Reuses the same delivery mechanism as `squadrant runtime send`.

import { Command } from "commander";
import chalk from "chalk";
import { loadConfig, slotRole, type SlotRole, resolveCaptainChannelMode, stateRoot as defaultStateRoot, DAEMON_SOCK_PATH } from "@squadrant/shared";
import { currentSenderLabel } from "../lib/sender-label.js";
import { appendCaptainMessage, deliverToCaptain, frameMessage, isValidSender, sendRequest, type DeliveryOutcome, describeOutcome, type ControlChannel } from "@squadrant/core";
import { buildRegistry, resolveTarget, needRef } from "./runtime.js";
import { queueIfCaptainUnreachable } from "../lib/queue-if-unreachable.js";
import { requireDaemon } from "../lib/require-daemon.js";
import { buildCaptainChannels } from "../lib/captain-channel-factory.js";

/** #1179: true while a captain restart holds the project's delivery (false when the daemon can't say). */
export async function captainRestarting(project: string, call: (req: unknown) => Promise<unknown> = (req) => sendRequest(DAEMON_SOCK_PATH, req, 2000)): Promise<boolean> {
  try { return ((await call({ kind: "captain-hold", project })) as { reason?: unknown } | null)?.reason === "restart"; } catch { /* harmless: no answer means that no restart is known */ return false; }
}

/** Pure so it is testable without a socket. */
export function formatPingResult(project: string, outcome?: DeliveryOutcome, role: SlotRole = "captain"): string {
  if (!outcome) return `✔ Queued for '${project}' (mailbox — not yet delivered)`;
  switch (outcome.status) {
    case "accepted":
      return outcome.confirmed === false
        ? `✔ Sent to '${project}' (${describeOutcome(outcome)})`
        : `✔ Delivered to '${project}' (${describeOutcome(outcome)})`;
    case "queued":
      return `✔ Queued for '${project}' (${describeOutcome(outcome)})`;
    case "held":
      if (!outcome.msgId) return `⏸ Queued for '${project}' — ${outcome.reason}; it is delivered when the session runs again`;
      return `⏸ Held for '${project}' — awaiting approval in that session: ${outcome.reason}`;
    case "gone":
      return `⚠ The ${role} of '${project}' is not reachable — fell back to its pane mailbox`;
    case "unsupported":
      return `✔ Queued for '${project}' (mailbox — not yet delivered)`;
  }
}

export async function runPing(project: string, message: string, fromOpt?: string): Promise<DeliveryOutcome | undefined> {
  if (fromOpt !== undefined && !isValidSender(fromOpt)) throw new Error(`Invalid --from '${fromOpt}' — use a label like side:research-1`);
  const config = loadConfig();
  const from = fromOpt ?? currentSenderLabel(config);
  const registry = buildRegistry();
  const resolved = resolveTarget(registry, config, project, false);
  
  // R1 (#1098): queue instead of losing the message when the daemon or the captain is down.
  const stateRoot = defaultStateRoot();
  if (await queueIfCaptainUnreachable(
    async () => { await requireDaemon(); await needRef(resolved); },
    () => appendCaptainMessage({ stateRoot, project, text: message, source: "cli", from }),
  )) return undefined;
  // #1179: during a restart a direct send could reach the session that is about to exit. The mailbox
  // keeps it under the hold and delivers it to the new session.
  if (await captainRestarting(project)) {
    await appendCaptainMessage({ stateRoot, project, text: message, source: "cli", from });
    return undefined;
  }

  const mode = resolveCaptainChannelMode(config.defaults);
  // #786: route by the captain's agent (launch record, else config) so an
  // opencode captain is reached over its HTTP channel, not the claude socket.
  const { channels, agentFor } = mode === "off"
    ? { channels: {} as Record<string, ControlChannel>, agentFor: () => undefined }
    : await buildCaptainChannels({ stateRoot, configAgent: config.defaults.roles?.captain?.agent });
  const channel = channels[agentFor(project) ?? ""];
  const { handled, outcome } = await deliverToCaptain(project, frameMessage({ from, project, kind: "captain.message" }, message), {
    channel,
    mode,
    log: (m) => console.error(chalk.dim(m)),
  });

  if (!handled) {
    await appendCaptainMessage({
      stateRoot,
      project,
      text: message,
      source: "cli",
      from,
    });
  }
  return outcome;
}

export const pingCommand = new Command("ping")
  .description("Fire-and-forget: deliver a message into a registered project's captain pane (no tracked task, no report-back)")
  .argument("<project>", "Target project name (must be registered)")
  .argument("<message>", "Message to deliver")
  .option("--from <sender>", "Sender label shown to the captain, e.g. side:research-1 (default: from the session's role — crew:<project>/<name>, captain:<project>, … — else cli)")
  .action(async (project: string, message: string, opts: { from?: string }) => {
    try {
      const outcome = await runPing(project, message, opts.from);
      console.log(formatPingResult(project, outcome, slotRole(loadConfig().projects[project])));
    } catch (err) {
      console.error(chalk.red((err as Error).message));
      process.exit(1);
    }
  });
