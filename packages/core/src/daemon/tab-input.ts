// What is typed in a crew's tab (`crew attach`, codex only) on its way to the driver, and the end of those tabs'
// connections when the daemon stops (t121). A tab numbers each line and keeps it until its receipt: `taken` once
// the agent accepted it, `refused` with the reason. No receipt means: send it again to the next daemon.
// `crew send` to a codex crew goes the same way (t120), with the reply to its request as the receipt.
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
  /** What `crew send` has for a crew. Resolves once the agent accepted it, not when its turn is over; rejects with its reason. */
  say: (taskId: string, text: string) => Promise<void>;
  /** Take no more lines, wait for those on their way, end every tab's connection. Without any on its way it is done at once and returns nothing. */
  release: () => Promise<void> | undefined;
}

const reasonOf = (error: unknown): string => error instanceof Error ? error.message : String(error);

export function createTabInput(ctx: DaemonContext): TabInput {
  const { attachConns, log } = ctx;
  let stopping = false;
  /** Lines the driver has and the agent has not accepted yet. */
  const onTheWay = new Set<Promise<void>>();

  function write(conn: NetConn, frame: AttachFrame): void {
    if (!conn.writable) return;
    try { conn.write(encodeFrame(frame)); } catch { /* harmless: the tab is gone, and keeps its line */ }
  }

  /** Runs one of the two once, when the driver has answered. */
  async function hand(f: Extract<AttachInbound, { op: "say" | "answer" }>, from: string, receipt: { taken: () => void; refused: (error: unknown) => void }): Promise<void> {
    const { taskId } = f;
    let settle!: () => void;
    const line = new Promise<void>((done) => { settle = done; });
    onTheWay.add(line);
    let open = true;
    const answer = (give: () => void): void => {
      if (!open) return;
      open = false;
      onTheWay.delete(line);
      give();
      settle();
    };
    const taken = () => answer(receipt.taken);
    try {
      if (f.op === "say") await ctx.codexDriver.say(taskId, f.text, taken);
      else await ctx.codexDriver.answer(taskId, f.payload, f.requestId);
      taken();
    } catch (error) {
      log(`${f.op} err: ${error}`);
      if (isCrash(error)) reportFault({ area: "daemon", what: `${from} failed (${f.op})`, error, first: true });
      answer(() => receipt.refused(error));
    }
  }

  function handFromTab(conn: NetConn, f: Extract<AttachInbound, { op: "say" | "answer" }>): Promise<void> {
    const { taskId, n } = f;
    const give = (frame: AttachFrame) => { if (n !== undefined) write(conn, frame); };
    return hand(f, "a line typed in a crew's tab", {
      taken: () => give({ type: "taken", taskId, n: n! }),
      // Refused by an agent that is being stopped: the next daemon gets the line.
      refused: (error) => { if (!stopping) give({ type: "refused", taskId, n: n!, reason: reasonOf(error) }); },
    });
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
      if (f.op === "say" || f.op === "answer") void handFromTab(conn, f);
      else if (f.op === "steer")
        void ctx.codexDriver.steer(f.taskId, f.text).catch((e: unknown) => log(`steer err: ${e}`));
      else if (f.op === "interrupt")
        void ctx.codexDriver.interrupt(f.taskId).catch((e: unknown) => log(`interrupt err: ${e}`));
    },
    say(taskId, text) {
      if (stopping) return Promise.reject(new Error("the daemon is stopping; send it again"));
      return new Promise((resolve, reject) => {
        // Only the text: a crash is reported in `hand`, and the server would report it again.
        void hand({ op: "say", taskId, text }, "a message to a codex crew", { taken: resolve, refused: (error) => reject(new Error(reasonOf(error))) });
      });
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
