// PostToolUse(Write) hook: puts a file a session just wrote under the workspace into the catalog (#1268).
import { loadConfig } from "@squadrant/shared";
import { actor, addItem, allRoots, catalogExists, isSkipped, loadKinds, locate, openStore } from "@squadrant/workspace-catalog";

export const WORKSPACE_HOOK_SUB = "workspace-record";

/** The session waits for this hook, so it gives up on a locked catalog early; the daily scan picks the file up. */
const BUSY_MS = 1000;

/** Never throws and never creates a catalog: only the operator's first scan does that. */
export function recordWrittenFile(payload: unknown, env: NodeJS.ProcessEnv): void {
  try {
    const p = payload as { session_id?: unknown; tool_input?: { file_path?: unknown } } | null | undefined;
    const file = p?.tool_input?.file_path;
    if (typeof file !== "string" || !file || !catalogExists()) return;
    const kinds = loadKinds(undefined, { create: false });
    const roots = allRoots(kinds, Object.keys(loadConfig().projects));
    const at = locate({ roots }, file);
    if (!at || isSkipped(at.rel, at.mode)) return;
    const session = typeof p?.session_id === "string" && p.session_id ? p.session_id : undefined;
    const store = openStore(undefined, { busyMs: BUSY_MS });
    try {
      addItem({ store, kinds, roots, by: actor(env, session), now: () => new Date() }, file, { meta: session ? { session } : {} });
    } finally { store.close(); }
  } catch { /* fail-open: a hook must never disturb the session */ }
}
