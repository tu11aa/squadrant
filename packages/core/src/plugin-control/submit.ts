// #1246: the one helper every daemon-side typed sender calls first. It offers a message to the
// in-session module; only when that is not picked does the caller fall through to its typed path.
// After pickup the typed path never runs for the request, so a later failure is reported, not retyped.
import { MAX_SUBMIT_TEXT, REGISTRY_CLOSED } from "./types.js";
import type { PluginResult, PluginRoute, PluginTarget } from "./types.js";
import { reportFault } from "@squadrant/shared";

export type SubmitOutcome = { sent: true } | { sent: false; why: "off" | "not-answering" | "not-picked" | "error" };

const ANSWERING_STEP_MS = 500;

export function notDeliveredNotice(label: string, reason: string): string {
  return `MESSAGE NOT DELIVERED [${label}] — ${reason.replace(/\.$/, "")}. Nothing was typed into the session; send it again if it is still needed.`;
}

export async function offerSubmit(
  route: PluginRoute | undefined,
  target: PluginTarget,
  text: string,
  o: { label: string; log(l: string): void; notify?(text: string): void; waitAnsweringMs?: number; sleep?(ms: number): Promise<void> },
): Promise<SubmitOutcome> {
  const { label, log } = o;
  const typed = (why: "off" | "not-answering" | "not-picked" | "error", detail = ""): SubmitOutcome => {
    log(`${label}: plugin ${why}${detail} — typed path`);
    return { sent: false, why };
  };
  if (!route) return typed("not-answering");
  const tell = (reason: string): void => { o.notify?.(notDeliveredNotice(label, reason)); };

  let offer;
  try {
    if (o.waitAnsweringMs) {
      const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
      let waited = 0;
      while (!route.answering(target, "submit")) {
        if (waited >= o.waitAnsweringMs) return typed("not-answering");
        await sleep(ANSWERING_STEP_MS);
        waited += ANSWERING_STEP_MS;
      }
    }
    offer = await route.offer(target, { verb: "submit", args: { text } });
  } catch (e) {
    return typed("error", ` (${(e as Error).message})`);
  }
  if (!offer.picked) return typed(offer.why);

  log(`${label}: sent via plugin`);
  // Settles later, never awaited here: the caller's send is already done.
  void offer.result
    .then((r): PluginResult => r, (e: unknown): PluginResult => ({ status: "failed", reason: (e as Error)?.message ?? "plugin error" }))
    .then((r) => {
      if (r.reason === REGISTRY_CLOSED) { log(`${label}: plugin control closed (daemon stopping) — no notice`); return; }
      if (r.status === "done") {
        // The module reports a slow submit as queued; only that kind can still be dropped later.
        if (r.detail?.queued === true) {
          void offer.dropped.then((reason) => {
            log(`${label}: plugin dropped the queued message (${reason})`);
            tell(reason);
          });
        }
        return;
      }
      const why = (r.reason ?? r.status).replace(/\.$/, "");
      log(`${label}: plugin ${r.status} (${why}) — message not delivered`);
      tell(why);
    });
  return { sent: true };
}

/** The longest the `plugin-submit` RPC may ask the daemon to wait for a module to answer. */
const MAX_WAIT_ANSWERING_MS = 120_000;

/** Binds offerSubmit to the daemon: notices go to the target's project captain (none for a captain target). */
export function createPluginSubmit(deps: {
  route: PluginRoute | undefined;
  log(l: string): void;
  notify(project: string, text: string): void | Promise<unknown>;
  projectOfTask(taskId: string): string | undefined;
}) {
  return (target: PluginTarget, text: string, label: string, waitAnsweringMs?: number): Promise<SubmitOutcome> => {
    const project = target.role === "crew" ? deps.projectOfTask(target.taskId) : target.role === "captain" ? undefined : target.project;
    const notify = project === undefined ? undefined : (t: string) => { void Promise.resolve(deps.notify(project, t)).catch((error) => reportFault({ area: "messages", what: "the captain was not told that a message is lost", error, project, first: true })); };
    const wait = waitAnsweringMs === undefined ? undefined : Math.min(waitAnsweringMs, MAX_WAIT_ANSWERING_MS);
    return offerSubmit(deps.route, target, text, { label, log: deps.log, notify, waitAnsweringMs: wait });
  };
}

/** The shape check the daemon RPC applies before offering; throws a message the CLI shows. */
export function parseSubmitTarget(t: unknown): PluginTarget {
  const o = (t ?? {}) as Record<string, unknown>;
  const s = (k: string): string => {
    const v = o[k];
    if (typeof v !== "string" || !v) throw new Error(`plugin-submit: target.${k} must be a non-empty string`);
    return v;
  };
  switch (o.role) {
    case "crew": return { role: "crew", taskId: s("taskId") };
    case "captain": return { role: "captain", project: s("project") };
    case "side": return { role: "side", project: s("project"), name: s("name") };
    case "thread": return { role: "thread", project: s("project"), threadId: s("threadId") };
    default: throw new Error("plugin-submit: target.role must be crew, captain, side or thread");
  }
}

export function parseSubmitText(text: unknown): string {
  if (typeof text !== "string" || !text) throw new Error("plugin-submit: text must be a non-empty string");
  if (text.length > MAX_SUBMIT_TEXT) throw new Error(`plugin-submit: text too long (max ${MAX_SUBMIT_TEXT} chars)`);
  return text;
}
