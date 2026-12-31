// What is typed in a crew's tab (`crew attach`, codex only) on its way to the driver, and the end of those tabs'
// connections when the daemon stops (t121). A tab numbers each line and keeps it until its receipt: `taken` once
// the agent accepted it, `refused` with the reason. No receipt means: send it again to the next daemon.
import { isCrash, reportFault } from "@squadrant/shared";
import { encodeFrame } from "../protocol.js";
import type { AttachFrame, AttachInbound, NetConn } from "../protocol.js";
import type { DaemonContext } from "./context.js";

/** How long a stop waits for what is on its way: lines to the agent, then the last connections. */
export const STOP_WAIT_MS = 2_000;

export interface TabInput {
  /** False: the daemon is stopping, and the tab was turned away. */
  attach: (conn: NetConn, taskId: string) => boolean;
  inbound: (conn: NetConn, frame: AttachInbound) => void;
  /** Take no more lines, wait for those on their way, end every tab's connection. Without any on its way it is done at once and returns nothing. */
  release: () => Promise<void> | undefined;
}

export function createTabInput(ctx: DaemonContext): TabInput {
  const { attachConns, log } = ctx;
  let stopping = false;
  /** Lines the driver has and the agent has not accepted yet. */
  const onTheWay = new Set<Promise<void>>();

  function write(conn: NetConn, frame: AttachFrame): void {
    if (!conn.writable) return;
    try { conn.write(encodeFrame(frame)); } catch { /* harmless: the tab is gone, and keeps its line */ }
  }

  async function hand(conn: NetConn, f: Extract<AttachInbound, { op: "say" | "answer" }>): Promise<void> {
    const { taskId, n } = f;
    let settle!: () => void;
    const line = new Promise<void>((done) => { settle = done; });
    onTheWay.add(line);
    let open = true;
    const answer = (frame?: AttachFrame): void => {
      if (!open) return;
      open = false;
      onTheWay.delete(line);
      if (frame && n !== undefined) write(conn, frame);
      settle();
    };
    const taken = () => answer({ type: "taken", taskId, n: n! });
    try {
      if (f.op === "say") await ctx.codexDriver.say(taskId, f.text, taken);
      else await ctx.codexDriver.answer(taskId, f.payload, f.requestId);
      taken();
    } catch (error) {
      log(`${f.op} err: ${error}`);
      if (isCrash(error)) reportFault({ area: "daemon", what: `a line typed in a crew's tab failed (${f.op})`, error, first: true });
      // Refused by an agent that is being stopped: the next daemon gets the line.
      answer(stopping ? undefined : { type: "refused", taskId, n: n!, reason: error instanceof Error ? error.message : String(error) });
    }
  }

  function endTabs(): void {
    for (const conns of attachConns.values()) for (const conn of conns) conn.end();
  }

  return {
    attach(conn, taskId) {
      if (stopping) { conn.end(); return false; }
      let conns = attachConns.get(taskId);
      if (!conns) attachConns.set(taskId, conns = new Set());
      conns.add(conn);
      write(conn, { type: "reattached", taskId, receipts: true });
      return true;
    },
    inbound(conn, f) {
      if (stopping) return;
      if (f.op === "say" || f.op === "answer") void hand(conn, f);
      else if (f.op === "steer")
        void ctx.codexDriver.steer(f.taskId, f.text).catch((e: unknown) => log(`steer err: ${e}`));
      else if (f.op === "interrupt")
        void ctx.codexDriver.interrupt(f.taskId).catch((e: unknown) => log(`interrupt err: ${e}`));
    },
    release() {
      stopping = true;
      if (onTheWay.size === 0) return void endTabs();
      let timer!: NodeJS.Timeout;
      const tooLong = new Promise<void>((done) => { timer = setTimeout(done, STOP_WAIT_MS); });
      return Promise.race([Promise.all(onTheWay), tooLong]).then(() => { clearTimeout(timer); endTabs(); });
    },
  };
}
