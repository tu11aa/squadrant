// #1327: the tickets of a card, and the look for what exists before a card is made. Pure: who calls it fetches the issues.
import type { PlannerCard, PlannerTask, PlannerTicket } from "@squadrant/shared";

// The key of each is its last captured group.
const TICKET = /https:\/\/(?:github\.com\/[\w.-]+\/[\w.-]+\/issues\/(\d+)|app\.clickup\.com\/t\/(?:\d+\/)?([\w-]+)|linear\.app\/[\w-]+\/issue\/([A-Za-z0-9]+-\d+)|[\w-]+\.atlassian\.net\/browse\/([A-Z][A-Z0-9]+-\d+))/g;
/** Two addresses of one ticket: GitHub ignores case, and ClickUp may name the workspace. */
const same = (url: string) => url.toLowerCase().replace(/(app\.clickup\.com\/t\/)\d+\//, "$1");

/** Every issue link in a text, each once, in the order they come. */
export function ticketsIn(text: string): { url: string; key: string }[] {
  const seen = new Set<string>();
  return [...text.matchAll(TICKET)].flatMap((m) => {
    if (seen.has(same(m[0]))) return [];
    seen.add(same(m[0]));
    const key = m.slice(1).find(Boolean)!;
    return [{ url: m[0], key: m[1] ? `#${key}` : key }];
  });
}

/** The tickets of a card: those in its title and text, then those attached to it. */
export function ticketsOf(t: PlannerTask): PlannerTicket[] {
  return ticketsIn([t.title, t.text, ...(t.links ?? []).map((l) => l.url)].join("\n")).map((k) => {
    const at = t.ticketState?.[k.url];
    const title = at?.title ?? t.links?.find((l) => ticketsIn(l.url)[0]?.url === k.url)?.title;
    return { ...k, ...(title ? { title } : {}), ...(at ? { state: at.state } : {}) };
  });
}

/** The first of these cards that has one of these tickets. */
export function whoHas(urls: string[], cards: PlannerTask[]): { card: PlannerTask; ticket: PlannerTicket } | undefined {
  const want = new Set(urls.map(same));
  for (const card of cards) {
    const ticket = ticketsOf(card).find((k) => want.has(same(k.url)));
    if (ticket) return { card, ticket };
  }
  return undefined;
}

export interface FoundIssue { url: string; number: number; title: string; body: string; state: "open" | "closed" }

const LIMIT = 10;
const plain = (s: string) => s.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "");
const words = (query: string) => [...new Set(plain(query).split(/[^\p{L}\p{N}]+/u).filter((x) => x.length > 1))];
/** How many of the words occur; a word in the title counts for more than all that are only in the text. */
function score(want: string[], title: string, text: string): number {
  const a = plain(title), b = plain(text);
  return want.reduce((n, x) => n + (a.includes(x) ? want.length + 1 : b.includes(x) ? 1 : 0), 0);
}
function best<T>(of: T[], want: string[], says: (x: T) => [title: string, text: string]): T[] {
  return of.map((x) => ({ x, n: score(want, ...says(x)) })).filter((r) => r.n > 0).sort((a, b) => b.n - a.n).slice(0, LIMIT).map((r) => r.x);
}

/** What exists already about this, for the reader who decides if it is the same work. `issues`: a text when they could not be read. */
export function findText(query: string, cards: PlannerCard[], issues: FoundIssue[] | string): string {
  const want = words(query);
  if (!want.length) throw new Error("say in a few words what to look for");
  const where = (c: PlannerCard) => (c.mergedInto ? `merged into ${c.mergedInto}` : c.column);
  // An address is found as it is; the words of one would match every other ticket of the repository.
  const urls = ticketsIn(query).map((k) => k.url);
  const hits = urls.length ? cards.filter((c) => whoHas(urls, [c])) : best(cards, want, (c) => [`${c.id} ${c.title}`, `${c.text}\n${(c.tickets ?? []).map((k) => `${k.key} ${k.title ?? ""}`).join("\n")}`]);
  const found = typeof issues === "string" ? [] : urls.length ? issues.filter((i) => urls.some((u) => same(u) === same(i.url))) : best(issues, want, (i) => [`#${i.number} ${i.title}`, i.body]);
  const open = cards.filter((c) => c.stage !== "dropped");
  return [
    `Cards (${hits.length}):`, ...hits.map((c) => `  ${c.id} "${c.title}" (${where(c)})${c.tickets?.length ? `, ${c.tickets.map((k) => k.key).join(", ")}` : ""}`),
    ...(typeof issues === "string" ? [`GitHub issues were not searched: ${issues}`] : [
      `GitHub issues (${found.length}):`, ...found.map((i) => { const has = whoHas([i.url], open)?.card; return `  #${i.number} "${i.title}" (${i.state}) ${i.url}${has ? `, on ${has.id}` : ""}`; }),
    ]),
    "Matched by words only: read the ones that could be the same work. ClickUp, Linear and Jira were not searched; look there with your own tools when the project uses them.",
  ].join("\n");
}
