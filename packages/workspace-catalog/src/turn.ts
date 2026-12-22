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
 * Records the documents that appeared since `since` and that `mine` says this session made, and returns those that
 * nobody could sort, or that lie outside <project>/artifacts/.
 */
export function newDocuments(ctx: Ctx, since: number, session: string, mine: (p: Place) => boolean): (Item & { rel: string })[] {
  const known = new Map(ctx.store.list({ status: ["current", "superseded", "expired"] }).map((i) => [i.location, i]));
  const found: Place[] = [];
  eachPlace(ctx, ctx.roots.filter((r) => !r.listed), (p) => {
    const i = known.get(p.location);
    if (!i) {
      // ctime: also a file copied or moved in, which keeps its old modification time.
      const st = fs.lstatSync(p.location, { throwIfNoEntry: false });
      if (st && st.ctimeMs >= since && mine(p)) found.push(p);
      return;
    }
    if ((!i.inbox && isHome(p.rel)) || i.meta.proposed_kind) return; // sorted, or somebody answered
    if (Date.parse(ctx.store.events(i.id)[0].at) > since && (i.meta.session ? i.meta.session === session : mine(p))) found.push(p);
  });
  if (found.length > MAX_NEW) return [];
  return found.map((p) => ({ ...(known.get(p.location) ?? addItem(ctx, p.location, { meta: { session } })), rel: p.rel }))
    .filter((i) => i.inbox || !isHome(i.rel));
}
