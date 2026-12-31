// The tool signals of squadrant's module in a Claude session (t104): the daemon does with them what the hook processes
// did, with the same functions, and keeps the mark that lets those hooks leave at once.
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { reportFault, toolMarkName, toolMarksDir, type ControlEvent, type SquadrantConfig } from "@squadrant/shared";
import { computeRulesInjection } from "../knowledge/inject.js";
import { recordCaptainHook } from "../receipts.js";
import type { PluginHello, PluginToolReply, PluginToolSignal } from "./types.js";

/** How long a session that started may take to say hello. */
export const HELLO_WITHIN_MS = 30_000;

export interface ToolSignalsDeps {
  stateRoot: string;
  config: () => SquadrantConfig;
  /** The event path of the hooks. */
  applyEvent: (project: string, event: ControlEvent) => Promise<unknown>;
  on: () => boolean;
  log: (line: string) => void;
}

export interface ToolSignals {
  hello(handle: string, hello: PluginHello): void;
  signal(handle: string, hello: PluginHello, s: PluginToolSignal): Promise<PluginToolReply>;
  /** Take the marks of sessions away whose module does not answer any more. */
  sweep(isLive: (handle: string) => boolean): void;
  /** A Claude session of squadrant started: its module has to say hello. `isLive` as for sweep. */
  expect(paneKey: string, project: string, isLive: (handle: string) => boolean): void;
  close(): void;
}

/** One session as the hooks and the module both name it. */
const paneKeyOf = (h: PluginHello): string | undefined => (h.role === "crew" && h.taskId ? `crew:${h.taskId}` : h.paneKey);

export function createToolSignals(d: ToolSignalsDeps): ToolSignals {
  const dir = toolMarksDir(d.stateRoot);
  /** What each session's module has shown since its hello. */
  const seen = new Map<string, { start?: true; end?: true }>();
  /** Names whose module failed since their last hello. By name: two sessions of one name share the mark. */
  const broken = new Set<string>();
  /** Mark name → the session that has it. */
  const marks = new Map<string, string>();
  /** Pane key → its last hello. */
  const hellos = new Map<string, { at: number; handle: string }>();
  const waiting = new Map<string, NodeJS.Timeout>();

  const clear = () => rmSync(dir, { recursive: true, force: true });
  const unmark = (name: string, why: string) => {
    if (!marks.delete(name)) return;
    rmSync(join(dir, name), { force: true });
    d.log(`plugin-control: tool signals of ${name} come from the hooks again (${why})`);
  };
  // Marks of an earlier daemon: nobody has shown this one anything yet.
  clear();

  return {
    hello(handle, h) {
      seen.set(handle, {});
      const name = toolMarkName(h);
      if (name) { unmark(name, "a new hello"); broken.delete(name); }
      const key = paneKeyOf(h);
      if (!key) return;
      hellos.set(key, { at: Date.now(), handle });
      clearTimeout(waiting.get(key));
      waiting.delete(key);
    },

    async signal(handle, h, s) {
      const name = toolMarkName(h);
      const was = seen.get(handle) ?? {};
      seen.set(handle, was);
      if (s.phase === "broken") {
        // For good: a hook that failed once may fail at the next tool too. A new session starts anew.
        if (name) { broken.add(name); unmark(name, "a tool hook of the module failed"); }
        return { ok: true };
      }
      if (!d.on()) {
        if (name) unmark(name, "plugin control is off");
        return { ok: false, reason: "off" };
      }
      was[s.phase] = true;
      // Both ends of a call were heard, so neither of the module's hooks is skipped.
      if (name && was.start && was.end && !broken.has(name) && (marks.get(name) !== handle || !existsSync(join(dir, name)))) {
        mkdirSync(dirname(join(dir, name)), { recursive: true, mode: 0o700 });
        writeFileSync(join(dir, name), "");
        marks.set(name, handle);
        d.log(`plugin-control: tool signals of ${name} come from its module`);
      }
      if (h.role === "crew" && h.taskId && h.project) {
        const note = s.phase === "start" ? "pre-tool-use" : s.failed ? "posttoolusefailure" : "posttooluse";
        try { await d.applyEvent(h.project, { type: "task.progress", id: h.taskId, note }); }
        catch { /* harmless: a sign of life for a task the daemon does not hold any more; the hook says nothing either */ }
      } else if (h.role === "captain" && h.project && s.phase === "start") {
        await recordCaptainHook({ stateRoot: d.stateRoot, project: h.project, sub: "pre-tool-use", payload: { session_id: s.sessionId, tool_name: s.tool, agent_id: s.agentId }, calledAt: s.at });
      }
      if (s.phase !== "end" || s.failed || !s.file) return { ok: true };
      const context = computeRulesInjection({
        event: "post-read", cfg: d.config(), cwd: s.cwd ?? "", stateRoot: d.stateRoot,
        payload: { session_id: s.sessionId, cwd: s.cwd, tool_name: s.tool, tool_input: { file_path: s.file } },
        env: { ...process.env, SQUADRANT_CREW_PROJECT: h.role === "crew" ? h.project : undefined, SQUADRANT_RULES_INJECT: undefined },
      });
      return { ok: true, ...(context ? { context } : {}) };
    },

    sweep(isLive) {
      for (const [name, handle] of [...marks]) {
        if (!d.on()) unmark(name, "plugin control is off");
        else if (!isLive(handle)) unmark(name, "its module does not answer");
      }
      for (const handle of seen.keys()) if (!isLive(handle)) seen.delete(handle);
    },

    expect(paneKey, project, isLive) {
      // No hello from any session yet: this Claude may be one from before modules.
      if (!d.on() || hellos.size === 0) return;
      // The hello and the start of the session come at about the same time, in either order. And while the pane's own
      // session answers, the one that started is a `claude` it runs itself, which has its environment and no module.
      const last = hellos.get(paneKey);
      if (last && (Date.now() - last.at < HELLO_WITHIN_MS || isLive(last.handle))) return;
      clearTimeout(waiting.get(paneKey));
      waiting.set(paneKey, setTimeout(() => {
        waiting.delete(paneKey);
        if (d.on()) reportFault({ area: "plugin-control", what: "a Claude session started and squadrant's module in it said no hello", project });
      }, HELLO_WITHIN_MS).unref());
    },

    close() {
      for (const t of waiting.values()) clearTimeout(t);
      clear();
    },
  };
}
