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
 * Returns the documents to ask this session about, each once per session: new since `since` and nobody could sort them
 * or they lie outside <project>/artifacts/, or there before, changed, and still without a kind. Records the ones the
 * catalog did not know. `mine` says whether the session's own work
 * shows it: `at` is when the file last changed, `theirs` that another session is on record for it.
 * ask: false records them and leaves the asking to a later call.
 */
export function newDocuments(ctx: Ctx, since: number, session: string, mine: (p: Place, at: number, theirs: boolean) => boolean, o: { ask?: boolean } = {}): (Item & { rel: string })[] {
  const known = new Map(ctx.store.list({ status: ["current", "superseded", "expired"] }).map((i) => [i.location, i]));
  const found: Place[] = [];
  eachPlace(ctx, ctx.roots.filter((r) => !r.listed), (p) => {
    const i = known.get(p.location);
    const isNew = !!i && Date.parse(ctx.store.events(i.id)[0].at) > since;
    // somebody answered, this session was asked already, or it has a kind and is in its place or was there before
    if (i && (i.meta.proposed_kind || ctx.store.getState(asked(session, i.id)) || (!i.inbox && (isHome(p.rel) || !isNew)))) return;
    // ctime: also a file copied or moved in, which keeps its old modification time.
    const st = fs.lstatSync(p.location, { throwIfNoEntry: false });
    if (!st || (!i && st.ctimeMs < since)) return;
    const recorded = isNew && i?.meta.session === session;
    if (recorded || mine(p, st.ctimeMs, !!i?.meta.session && i.meta.session !== session)) found.push(p);
  });
  if (found.length > MAX_NEW) return [];
  const docs = found.map((p) => ({ ...(known.get(p.location) ?? addItem(ctx, p.location, { meta: { session } })), rel: p.rel }))
    .filter((i) => i.inbox || !isHome(i.rel));
  if (o.ask === false) return [];
  for (const d of docs) ctx.store.setState(asked(session, d.id), "1");
  return docs;
}

const asked = (session: string, id: string) => `asked:${session}:${id}`;
