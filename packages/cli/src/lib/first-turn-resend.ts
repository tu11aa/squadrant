import type { PluginTarget } from "@squadrant/core";

/** #1246 / #466 self-heal: offer the first-turn resend to the crew's in-session module; type it only when the module did not take it. */
export async function resendFirstTurnViaModule(
  rec: { id: string; project: string; name?: string },
  message: string,
  pluginSubmit: ((target: PluginTarget, text: string, label: string) => Promise<{ sent: boolean }>) | undefined,
  typed: () => Promise<{ delivered: boolean }>,
): Promise<{ delivered: boolean }> {
  const out = await pluginSubmit?.({ role: "crew", taskId: rec.id }, message, `${rec.project}:${rec.name}`).catch(() => /* harmless: typed into the pane, as without the module */ undefined);
  return out?.sent ? { delivered: true } : typed();
}
