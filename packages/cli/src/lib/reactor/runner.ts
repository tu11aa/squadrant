import { spawn } from "node:child_process";
import path from "node:path";
import type { ReactorSource, SourceError, SourceEvent } from "./types.js";

const STDERR_CAP = 2000;

function isStr(v: unknown): v is string {
  return typeof v === "string";
}

function validate(out: unknown): { events: SourceEvent[]; state: unknown; errors?: SourceError[] } {
  const o = out as { events?: unknown; state?: unknown; errors?: unknown } | null;
  if (!o || typeof o !== "object" || !Array.isArray(o.events)) throw new Error("invalid output: missing events array");
  for (const e of o.events as Record<string, unknown>[]) {
    if (!e || !isStr(e.id) || !isStr(e.topic) || !isStr(e.summary)) throw new Error("invalid output: bad event");
  }
  if (o.errors !== undefined) {
    if (
      !Array.isArray(o.errors) ||
      !o.errors.every(
        (e: Record<string, unknown>) =>
          e &&
          isStr(e.message) &&
          (e.topic === undefined || isStr(e.topic)) &&
          (e.kind === undefined || isStr(e.kind)) &&
          (e.retryAfter === undefined || isStr(e.retryAfter)),
      )
    ) {
      throw new Error("invalid output: bad errors");
    }
  }
  return o as { events: SourceEvent[]; state: unknown; errors?: SourceError[] };
}

export function execSource(
  id: string,
  label: string,
  command: string[],
  opts: { timeoutMs?: number; log?: (m: string) => void } = {},
): ReactorSource {
  const timeoutMs = opts.timeoutMs ?? 120_000;
  const log = opts.log ?? (() => {});
  return {
    id,
    label,
    poll(input) {
      return new Promise((resolve, reject) => {
        const child = spawn(command[0], command.slice(1), { stdio: ["pipe", "pipe", "pipe"] });
        let stdout = "";
        let stderr = "";
        let settled = false;
        const finish = (fn: () => void) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          fn();
        };
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
          finish(() => reject(new Error(`reactor:${id}: timeout after ${timeoutMs}ms`)));
        }, timeoutMs);
        child.stdout.setEncoding("utf8").on("data", (d: string) => (stdout += d));
        child.stderr.setEncoding("utf8").on("data", (d: string) => {
          if (stderr.length < STDERR_CAP) stderr += d;
        });
        child.on("error", (err) => finish(() => reject(err)));
        child.on("close", (code, signal) => {
          const text = stderr.slice(0, STDERR_CAP).trim();
          if (text) log(`reactor:${id}: ${text}`);
          finish(() => {
            if (signal) return reject(new Error(`reactor:${id}: killed by ${signal}`));
            if (code !== 0) return reject(new Error(`reactor:${id}: exit ${code}`));
            try {
              resolve(validate(JSON.parse(stdout)));
            } catch (e) {
              reject(e instanceof Error ? e : new Error(String(e)));
            }
          });
        });
        child.stdin.on("error", () => {});
        child.stdin.end(JSON.stringify({ source: id, ...input, config: {} }));
      });
    },
  };
}

export function githubSourceCommand(distDir: string): string[] {
  return [process.execPath, path.join(distDir, "reactor-github.js")];
}
