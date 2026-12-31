// Tells the daemon of the session's tool calls, which hook processes did before (t104). Pure: the post is injected.

export type ToolSignal =
  | { phase: "start" | "end"; tool: string; at?: number; agentId?: string; failed?: boolean; file?: string }
  | { phase: "broken" };

export interface ToolSignals {
  start(tool: string, agentId?: string): void;
  /** Resolves with the project rules for the file of a Read, if there are any. */
  end(tool: string, o: { agentId?: string; failed?: boolean; file?: string }): Promise<string | undefined>;
  /** Rules that came too late for their own file: the daemon gives each once in a session, so the next Read takes them. */
  keep(rules: Promise<string | undefined>): void;
  kept(): string[];
  /** A tool hook of the module failed: say so once, then say nothing more, so that the hook processes take over. */
  broken(): void;
}

/** `post` gives the daemon's answer; undefined when there was none. */
export function createToolSignals(post: (s: ToolSignal) => Promise<{ context?: unknown } | undefined>): ToolSignals {
  let isBroken = false;
  let late: string[] = [];
  // One after the other: the end of a call must not arrive before its start.
  let last: Promise<unknown> = Promise.resolve();
  const send = (s: ToolSignal) => {
    const sent = last.then(() => post(s)).catch(() => /* harmless: with the daemon gone there is nobody to tell */ undefined);
    last = sent;
    return sent;
  };
  return {
    start(tool, agentId) {
      if (!isBroken) void send({ phase: "start", tool, at: Date.now(), ...(agentId ? { agentId } : {}) });
    },
    async end(tool, o) {
      if (isBroken) return undefined;
      const answer = await send({ phase: "end", tool, ...(o.agentId ? { agentId: o.agentId } : {}), ...(o.failed ? { failed: true } : {}), ...(o.file ? { file: o.file } : {}) });
      return typeof answer?.context === "string" && answer.context ? answer.context : undefined;
    },
    keep(rules) {
      void rules.then((r) => { if (r) late.push(r); });
    },
    kept() {
      const all = late;
      late = [];
      return all;
    },
    broken() {
      if (isBroken) return;
      isBroken = true;
      void send({ phase: "broken" });
    },
  };
}
