// What fails in the dashboard, told to Patrol: a panel that throws, and a script error in a page that is open in a browser.
import { isCrash, reportFault, wasReported } from "@squadrant/shared";

/**
 * A panel could not do its part. A message for the operator, a slow answer or a daemon that is down is no fault of the
 * dashboard: `strict` is for what a person asked for, where only a crash is one.
 */
export function panelFailed(title: string, what: string, error: unknown, strict = false): void {
  const { syscall, errcode } = (error ?? {}) as NodeJS.ErrnoException & { errcode?: number };
  // SQLite 5: another process writes at this moment. A catalog that does not open has told of it already.
  if (syscall === "connect" || errcode === 5 || wasReported(error) || (strict && !isCrash(error))) return;
  reportFault({ area: "dashboard", what: `the ${title} tab could not ${what}`, error, once: `${title}|${what}|${error instanceof Error ? error.message : ""}` });
}

/**
 * In every page the dashboard serves. Not told: a request that failed because the server restarts, an extension of the
 * browser, and more than five of one page.
 */
export const FAULT_SCRIPT = `<script>(function(){var n=0;function tell(e,m,at){m=String(e&&e.message||m||'');var s=String(e&&e.stack||at||'');if(n>=5||!m||/^Script error|Failed to fetch|Load failed|NetworkError|ResizeObserver|aborted/i.test(m)||/-extension:/.test(s))return;n++;fetch('/fault',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({page:location.pathname,name:String(e&&e.name||'Error'),message:m,stack:s})}).catch(function(){});}
addEventListener('error',function(e){tell(e.error,e.message,e.filename+':'+e.lineno);});addEventListener('unhandledrejection',function(e){tell(e.reason,e.reason);});})();</script>`;

/** Before any other script of the page. */
export function withFaults(html: string): string {
  const at = /^\s*(?:<!doctype[^>]*>)?\s*(?:<html\b[^>]*>)?\s*(?:<head\b[^>]*>)?\s*(?:<meta charset[^>]*>)?/i.exec(html)![0].length;
  return html.slice(0, at) + FAULT_SCRIPT + html.slice(at);
}

/** One post of the script above. It counts at the third time: a page is loaded again and again. False: it is none. */
export function takePageFault(body: string): boolean {
  let e: { page?: unknown; name?: unknown; message?: unknown; stack?: unknown } | null;
  try {
    e = JSON.parse(body) as typeof e;
  } catch {
    // harmless: text from outside; the sender gets a 400
    return false;
  }
  if (typeof e?.page !== "string" || typeof e.message !== "string") return false;
  const error = Object.assign(new Error(e.message), { name: typeof e.name === "string" ? e.name.slice(0, 50) : "Error", stack: typeof e.stack === "string" ? e.stack : "" });
  return reportFault({ area: "dashboard", what: `a script error in the page ${e.page.slice(0, 100)}`, error, first: false });
}
