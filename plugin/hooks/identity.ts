// Pure helpers for the squadrant Claude module. No `claude-code` import, so vitest loads it.
// The module cannot import @squadrant/*: these mirror packages/core/src/plugin-control/types.ts.

export interface PluginHello {
  protocol: number;
  role: "crew" | "captain" | "side" | "thread" | "command";
  project?: string;
  taskId?: string;
  threadId?: string;
  side?: string;
  /** By it the hooks of a session that is no crew find its tool mark. */
  paneKey?: string;
  sessionId?: string;
  claudeVersion?: string;
  verbs: string[];
}

type Env = (k: string) => string | undefined;

export function buildHello(env: Env, extra: { sessionId?: string; claudeVersion?: string }): PluginHello | null {
  // #1266: a background session has the environment of whichever session started Claude Code's supervisor, so its role
  // is another session's: it would take that one's messages and compacts.
  if (env("CLAUDE_CODE_SESSION_KIND") === "bg") return null;
  const base = { protocol: 1, sessionId: extra.sessionId, claudeVersion: extra.claudeVersion, ...(env("SQUADRANT_PANE_KEY") ? { paneKey: env("SQUADRANT_PANE_KEY") } : {}) };
  const taskId = env("SQUADRANT_CREW_TASK_ID");
  if (taskId) return { ...base, role: "crew", taskId, project: env("SQUADRANT_CREW_PROJECT"), verbs: ["compact", "submit"] };
  const role = env("SQUADRANT_ROLE");
  if (role === "thread") {
    const threadId = env("SQUADRANT_THREAD_ID");
    const project = env("SQUADRANT_THREAD_PROJECT");
    return threadId && project ? { ...base, role: "thread", project, threadId, verbs: ["submit"] } : null;
  }
  if (role === "captain") {
    const key = env("SQUADRANT_PANE_KEY") ?? "";
    const project = key.startsWith("captain:") ? key.slice("captain:".length) : undefined;
    return { ...base, role: "captain", project: project || undefined, verbs: ["compact", "submit", "thread.open", "thread.park", "thread.close"] };
  }
  if (env("SQUADRANT_SIDE_SESSION") === "1") {
    const project = env("SQUADRANT_SIDE_PROJECT");
    const side = env("SQUADRANT_SIDE_NAME");
    return project && side ? { ...base, role: "side", project, side, verbs: ["compact", "submit"] } : null;
  }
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
