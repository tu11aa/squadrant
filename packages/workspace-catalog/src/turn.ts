// What a session left in the workspace since its last turn end, however it was made. Reads names and times, no contents.
import fs from "node:fs";
import path from "node:path";
import { addItem, type Ctx } from "./catalog.js";
import { eachPlace, type Place } from "./scan.js";
import type { Item } from "./types.js";

/** More new documents than this in one turn is an unpacked archive, not somebody's writing: the daily scan takes them. */
const MAX_NEW = 100;

/** A document under artifacts/ is where documents live; one in <project>/<kind>/ or a loose one is not. */
const isHome = (rel: string) => rel.split("/")[1] === "artifacts";

/**
 * Returns the documents this session made or changed that nobody could sort, or that lie outside <project>/artifacts/,
 * each once per session, and records the ones the catalog did not know. `mine` says whether the session's own work
 * shows it: `at` is when the file last changed, `theirs` that another session is on record for it.
 */
export function newDocuments(ctx: Ctx, since: number, session: string, mine: (p: Place, at: number, theirs: boolean) => boolean): (Item & { rel: string })[] {
  const known = new Map(ctx.store.list({ status: ["current", "superseded", "expired"] }).map((i) => [i.location, i]));
  const found: Place[] = [];
  eachPlace(ctx, ctx.roots.filter((r) => !r.listed), (p) => {
    const i = known.get(p.location);
    // sorted, somebody answered, or this session was asked already
    if (i && ((!i.inbox && isHome(p.rel)) || i.meta.proposed_kind || ctx.store.getState(asked(session, i.id)))) return;
    // ctime: also a file copied or moved in, which keeps its old modification time.
    const st = fs.lstatSync(p.location, { throwIfNoEntry: false });
    if (!st || (!i && st.ctimeMs < since)) return;
    const recorded = i?.meta.session === session && Date.parse(ctx.store.events(i.id)[0].at) > since;
    if (recorded || mine(p, st.ctimeMs, !!i?.meta.session && i.meta.session !== session)) found.push(p);
  });
  if (found.length > MAX_NEW) return [];
  const docs = found.map((p) => ({ ...(known.get(p.location) ?? addItem(ctx, p.location, { meta: { session } })), rel: p.rel }))
    .filter((i) => i.inbox || !isHome(i.rel));
  for (const d of docs) ctx.store.setState(asked(session, d.id), "1");
  return docs;
}

const asked = (session: string, id: string) => `asked:${session}:${id}`;
