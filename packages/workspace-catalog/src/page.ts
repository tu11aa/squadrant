// The Documents page: one self-contained HTML document, used by the dashboard panel and by `squadrant workspace open`.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DRAWER_RESIZE_CSS, PANEL_CSS, workspaceRoot } from "@squadrant/shared";
import { alsoOf, featuresOf, foldedFiles, fromOf, innerDocuments, projectGroups, type Ctx } from "./catalog.js";
import { ruleHits } from "./kinds-change.js";
import { kindsMark, namedBySquadrant } from "./kinds-edit.js";
import { behindDefaults, DEFAULT_KINDS_YAML, folderOf, groupOf, keptText, kindsFile, parseKinds, unitOf, type GroupDef, type Kinds, type Retention } from "./kinds.js";
import { folderRule, MAX_FILE_BYTES } from "./actions.js";
import { ACTIONS_SCRIPT } from "./page-actions.js";
import { PAGE_STYLE, pageScript } from "./page-client.js";
import { SETTINGS_ACTIONS, SETTINGS_STYLE } from "./page-settings.js";
import { countsFrom, deletesAt, expiresAt, isDeletable, status } from "./retention.js";
import { SCAN_STATE_KEY } from "./scan.js";
import { catalogDir } from "./store.js";
import type { CatalogEvent, Item } from "./types.js";

const DAY = 86_400_000;

function deleteReason(i: Item, kinds: Kinds, now: Date): string {
  const r = kinds.kinds[i.kind].retention as Exclude<Retention, "keep">;
  const closed = i.closedAt !== null && r.closed_days !== undefined;
  const rule = r.delete_days ?? (closed ? r.closed_days! : r.fallback_days);
  const n = rule + Math.floor((now.getTime() - deletesAt(i, kinds)!.getTime()) / DAY);
  return closed ? `closed ${n} days ago (rule: ${rule})` : `unchanged for ${n} days (rule: ${rule})`;
}

/** Safe inside a <script> element: with every "<" escaped, no "</script>" can appear. */
const embed = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c");

/** Writes the page to .catalog/index.html, for a browser without the dashboard. Returns its path. */
export function writePage(ctx: Ctx): string {
  const file = path.join(catalogDir(), "index.html");
  fs.writeFileSync(file, renderPage(ctx, ctx.kinds, "file"));
  return file;
}

/**
 * ctx null = there is no catalog yet; the page then says how to start one.
 * links: how "Open" reaches a file. "panel" asks the panel by item id, because a page served over http cannot open
 * file:// links; "file" is for the page written to disk. Only the panel's page can change anything.
 */
export function renderPage(ctx: Ctx | null, kinds: Kinds, links: "panel" | "file"): string {
  const items = ctx?.store.list() ?? [];
  const now = ctx?.now() ?? new Date();
  const groups: Record<string, GroupDef & { kinds: string[] }> = {};
  for (const [id, g] of Object.entries(kinds.groups)) groups[id] = { ...g, kinds: [] };
  // Kinds of existing items too: one taken out of the file must not make its documents vanish.
  for (const k of new Set([...Object.keys(kinds.kinds), ...items.map((i) => i.kind)])) {
    const { id, ...g } = groupOf(kinds, k);
    (groups[id] ??= { ...g, kinds: [] }).kinds.push(k);
  }
  const events: Record<string, Omit<CatalogEvent, "seq" | "item">[]> = {};
  for (const { item, type, at, by, detail } of ctx?.store.events() ?? []) (events[item] ??= []).push({ type, at, by, detail });

  const folded = ctx ? foldedFiles(ctx) : new Map() as ReturnType<typeof foldedFiles>;
  const href = (i: Item) => (i.mode === "url" ? i.location : i.status === "deleted" || i.missing ? null
    : links === "file" ? pathToFileURL(i.location).href : `item/${i.id}`);
  const tidy = ctx && status(ctx).tidy;
  const lastScan = ctx?.store.getState(SCAN_STATE_KEY);
  const actions = links === "panel";
  const data = {
    actions, projects: [...new Set(ctx?.roots.filter((r) => !r.listed).map((r) => r.project) ?? [])].sort(), features: kinds.features, projectGroups: projectGroups(), maxFile: MAX_FILE_BYTES,
    catalog: ctx !== null, root: workspaceRoot(), kindsFile: kindsFile(), groups, events, lastScan: lastScan ? JSON.parse(lastScan) : null,
    kinds: Object.fromEntries(Object.entries(kinds.kinds).map(([k, d]) => [k, { describe: d.describe, kept: keptText(d.retention), retention: d.retention, group: groupOf(kinds, k).id, folder: folderOf(kinds, k), unit: unitOf(kinds, k), stated: { folder: d.folder, unit: d.unit } }])),
    // mark: the kinds.yaml this page shows. named: kinds squadrant itself files under. defaults: how long each default kind is kept.
    settings: {
      mark: kindsMark(), named: ctx ? [...namedBySquadrant(ctx)] : [], behind: behindDefaults(kinds), roots: kinds.roots, rules: ctx ? ruleHits(ctx).rules : [],
      defaults: Object.fromEntries(Object.entries(parseKinds(DEFAULT_KINDS_YAML, "default kinds").kinds).map(([k, d]) => [k, d.retention])),
    },
    items: items.map(({ hash: _hash, ...i }, n) => {
      const inner = innerDocuments(ctx!, items[n]);
      return {
        ...i, features: featuresOf(kinds, items[n]), also: alsoOf(items[n]), from: fromOf(ctx!.roots, items[n]), inner: inner.files, innerTotal: inner.total,
        // What the search box also reads for a folder: the entries its files had before it was one document.
        folded: (folded.get(i.id) ?? []).map((f) => ({ file: f.file, text: [f.item.title, f.item.location, f.item.kind, f.item.meta.pr?.replace(/^#?/, "#") ?? "", ...featuresOf(kinds, f.item), ...Object.values(f.item.meta)].join("\n") })),
        g: groupOf(kinds, i.kind).id, proposed: i.meta.proposed_kind ?? null, href: href(items[n]),
        del: ctx && isDeletable(ctx, items[n]) ? deleteReason(items[n], kinds, now) : null,
        ends: expiresAt(items[n], kinds)?.toISOString() ?? null,
        deletes: deletesAt(items[n], kinds)?.toISOString() ?? null,
        // Whole days it has counted so far, and the folder a rule could name: for what the sort dialog says before saving.
        quiet: Math.floor((now.getTime() - countsFrom(items[n])) / DAY),
        rule: actions && ctx && i.inbox ? folderRule(ctx, items[n])?.match ?? null : null,
      };
    }),
  };
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Documents</title>
<style>${PANEL_CSS}${PAGE_STYLE}${SETTINGS_STYLE}${DRAWER_RESIZE_CSS}</style></head><body>
<div class="wrap">
<div class="head"><div><h1>Documents</h1><p class="sub" id="totals"></p></div><div class="seg3" id="views" role="group" aria-label="View"></div>
<div class="recon"><span class="ok" id="okic"></span><span id="recon"></span><button class="btn" id="refresh"${links === "file" ? " hidden" : ""}>Refresh</button></div>${actions && ctx ? '<button class="btn" id="al">+ Add link</button>' : ""}</div>
<div class="needs" id="needs"></div>
${tidy ? `<p class="note">${tidy}</p>\n` : ""}<div id="main"></div>
</div>
<div class="drawer" id="drawer" role="dialog" aria-label="Document details"></div><div class="toast" id="toast" role="status"></div><div class="tip" id="tip"></div>
<script type="application/json" id="data">${embed(data)}</script>
<script>${pageScript(actions ? ACTIONS_SCRIPT + SETTINGS_ACTIONS : "")}</script>
</body></html>
`;
}
