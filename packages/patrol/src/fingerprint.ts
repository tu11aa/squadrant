// One problem, however it is worded this time: the module, the kind of error and the place in the code, with ids,
// paths, numbers and line numbers left out.
import { createHash } from "node:crypto";
import type { FaultEntry } from "@squadrant/shared";

export function normalise(text: string): string {
  return text
    .replace(/(?:~|\.)?(?:\/[\w.@~+-]+)+\/?/g, "<path>")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<id>")
    .replace(/\b(?=[0-9a-f]*\d)[0-9a-f]{7,}\b/gi, "<id>")
    .replace(/'[^']{1,80}'|"[^"]{1,80}"/g, "<name>")
    .replace(/\d+/g, "#");
}

/** The first frame of the stack that is not Node's own: its function, else its file. Not both, as squadrant is built into more than one file. */
export function placeOf(stack: string | undefined): string | undefined {
  for (const l of stack?.split("\n") ?? []) {
    const m = /^\s*at (?:async )?(?:(.+?) \()?(.*?):\d+:\d+\)?$/.exec(l);
    if (!m || m[2].startsWith("node:")) continue;
    return m[1] ?? m[2].split("/").pop()!;
  }
  return undefined;
}

export const kindOf = (e: FaultEntry): string => e.error?.code ?? e.error?.name ?? "report";

export function fingerprint(e: FaultEntry): string {
  // A cmux timeout keeps the words it had while its reason was hidden (t132), so what was settled stays settled.
  const timedOut = e.error?.name === "CmuxTimeoutError" && /^cmux timeout after \d+ms on: (.*)$/.exec(e.error.message)?.[1];
  if (timedOut) return `${e.area}|Error||${normalise(`Command failed: /cmux ${timedOut}\n`)}`;
  const kind = kindOf(e);
  const place = placeOf(e.error?.stack);
  // A plain Error says what it is only in its words. A function without a name says nothing about where: two commands
  // that crash on the same words are two faults, or fixing the one would look like it came back (t58).
  const words = !place ? e.error?.message ?? e.what : place.includes("<anonymous>") ? `${e.error!.message} ${e.what}` : kind === "Error" ? e.error!.message : "";
  return `${e.area}|${kind}|${place ?? ""}|${normalise(words)}`;
}

export const faultId = (e: FaultEntry): string => `f-${createHash("sha1").update(fingerprint(e)).digest("hex").slice(0, 10)}`;
