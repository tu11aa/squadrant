// One request to the daemon, with a start of a daemon that is not there. Apart from crew-control.ts so that
// dist/hook.js can use it without the crew commands.
import { sendRequest, isSocketUnreachableError, ensureDaemon } from "@squadrant/core";
import { DAEMON_SOCK_PATH } from "@squadrant/shared";

const SOCK = DAEMON_SOCK_PATH;

export async function squadrantdCall(req: unknown, opts: { timeoutMs?: number } = {}): Promise<unknown> {
  try {
    return await sendRequest(SOCK, req, opts.timeoutMs);
  } catch (e) {
    // Only an unreachable socket means the request never landed: then re-sending is safe and
    // starting a down daemon helps. A timeout (busy daemon) or a daemon-reported error means it
    // got the request — re-sending would deliver it twice and a daemon reconcile can't help.
    if (!isSocketUnreachableError(e)) throw e;
    ensureDaemon(undefined, { caller: "squadrantdCall fallback" }); // resolves its own entrypoint — never pass a path here
    // kickstart→socket is racy; bounded backoff. If all attempts fail,
    // throw the last error (fail loud, no scrape fallback).
    let lastErr: unknown;
    for (let i = 0; i < 3; i++) {
      try {
        return await sendRequest(SOCK, req, opts.timeoutMs);
      } catch (e) {
        // Only a still-unreachable socket is retried. A retry that reached the daemon (its error reply, a timeout, a
        // lost connection) may have been acted on: stop, never re-send it.
        if (!isSocketUnreachableError(e)) throw e;
        lastErr = e;
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    throw lastErr;
  }
}
