// src/control/daemon/gates.ts
// resolveInteractiveGate: route the captain's approve/deny to the owning driver.
// Reads ctx.codexDriver and ctx.opencodeBridge lazily (set by squadrantd.ts before
// any gate message can arrive on the socket).
import { isCrash } from "@squadrant/shared";
import type { DaemonContext } from "./context.js";

export function createGateResolver(ctx: DaemonContext) {
  return async (taskId: string, payload: unknown, requestId?: number): Promise<void> => {
    const rec = ctx.store.listAll().find((r) => r.id === taskId);
    const opencode = rec?.provider === "opencode";
    try {
      if (opencode) {
        // Only an explicit "approve" approves; any other reply denies —
        // never auto-approve a permission gate.
        const decision = (payload as { decision?: string })?.decision === "approve" ? "approve" : "deny";
        if (!(await ctx.opencodeBridge.answer(taskId, decision))) throw new Error("no permission request is open");
      } else {
        await ctx.codexDriver.answer(taskId, payload, requestId);
      }
    } catch (e) {
      ctx.log(`gate-resolve answer failed: ${(e as Error).message}`);
      if (isCrash(e)) throw e;
      // The sender hears it, and the gate is not stored as resolved (t129).
      throw new Error(`${opencode ? "opencode" : "codex"} did not take the answer: ${(e as Error).message}. The gate stays pending.`);
    }
  };
}
