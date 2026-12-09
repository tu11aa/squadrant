// Pure helpers for the squadrant Claude module. No `claude-code` import, so vitest loads it.
// The module cannot import @squadrant/*: these mirror packages/core/src/plugin-control/types.ts.

export interface PluginHello {
  protocol: number;
  role: "crew" | "captain" | "side" | "thread" | "command";
  project?: string;
  taskId?: string;
  threadId?: string;
  sessionId?: string;
  claudeVersion?: string;
  verbs: string[];
}

type Env = (k: string) => string | undefined;

export function buildHello(env: Env, extra: { sessionId?: string; claudeVersion?: string }): PluginHello | null {
  const base = { protocol: 1, sessionId: extra.sessionId, claudeVersion: extra.claudeVersion };
  const taskId = env("SQUADRANT_CREW_TASK_ID");
  if (taskId) return { ...base, role: "crew", taskId, project: env("SQUADRANT_CREW_PROJECT"), verbs: ["compact"] };
  const role = env("SQUADRANT_ROLE");
  if (role === "thread") return { ...base, role: "thread", threadId: env("SQUADRANT_THREAD_ID"), verbs: [] };
  if (role === "captain") {
    const key = env("SQUADRANT_PANE_KEY") ?? "";
    const project = key.startsWith("captain:") ? key.slice("captain:".length) : undefined;
    return { ...base, role: "captain", project: project || undefined, verbs: ["compact"] };
  }
  if (env("SQUADRANT_SIDE_SESSION") === "1") return { ...base, role: "side", verbs: [] };
  return null;
}

/** Mirrors stateRoot() in packages/shared/src/lib/state-paths.ts. */
export function socketPathFrom(env: Env): string {
  const home = env("HOME") ?? "";
  let root: string;
  const config = env("SQUADRANT_CONFIG");
  if (env("SQUADRANT_STATE_DIR")) {
    root = env("SQUADRANT_STATE_DIR")!;
  } else if (config && config !== home + "/.config/squadrant/config.json") {
    root = config.replace(/\/[^/]*$/, "") + "/state";
  } else {
    root = (env("XDG_STATE_HOME") || home + "/.local/state") + "/squadrant";
  }
  return root + "/plugin-control/control.sock";
}
