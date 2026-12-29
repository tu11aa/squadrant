// PURE render of the Home page and the panel tabs: "Needs you" across panels,
// the priorities block, then one card per panel (failing ones first).
import type { PanelNeed, PanelSummary } from "@squadrant/shared";
import { esc } from "./esc.js";
import type { PanelState } from "./panels.js";
import type { FullSnapshot } from "./snapshot-merge.js";

export interface HomeData {
  panels: PanelState[];
  /** Text of priorities.md, or null when there is no such file. */
  priorities: string | null;
}

const PATHS = {
  home: '<path d="M4 11l8-7 8 7v9H4z"/><path d="M10 20v-5h4v5"/>',
  panel: '<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/>',
  shield: '<path d="M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6z"/><path d="M9 12l2 2 4-4"/>',
  system: '<rect x="4" y="5" width="16" height="11" rx="2"/><path d="M9 20h6M12 16v4"/>',
  info: '<circle cx="9" cy="9" r="3"/><circle cx="17" cy="10" r="2.4"/><path d="M3 19c1-3.5 3.5-5 6-5s5 1.5 6 5M15 15c2.5 0 4.5 1.2 5.5 4"/>',
  attention: '<path d="M4 6h16M7 12h10M10 18h4"/>',
  error: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5M9.5 9.5a1.6 1.6 0 1 1 2 1.6V12M11 14.5v.01"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>',
  auto: '<circle cx="12" cy="12" r="8"/><path d="M12 4v16a8 8 0 0 0 0-16z" fill="currentColor"/>',
};

export function icon(name: keyof typeof PATHS, size = 18): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PATHS[name]}</svg>`;
}

/** The tab badge of each panel, as HTML ("" when it has none). */
export function panelBadges(panels: PanelState[]): Record<string, string> {
  return Object.fromEntries(panels.map((p) => {
    if (p.error !== undefined) return [p.id, `<span class="sh-cnt err">!</span>`];
    const n = p.summary?.badge;
    const cls = p.summary?.level === "error" ? "sh-cnt err" : "sh-cnt";
    return [p.id, n ? `<span class="${cls}">${esc(String(n))}</span>` : ""];
  }));
}

interface Need extends PanelNeed { from: string; go: string }

interface System {
  working: number;
  waiting: number;
  failed: number;
  uptimeMs: number;
}

function system(snap: FullSnapshot): System | null {
  if (snap.daemon === "unreachable") return null;
  const count = (state: string) =>
    snap.daemon === "unreachable" ? 0 : snap.daemon.tier2.projects.reduce((n, p) => n + ((p.store.byState as Record<string, number>)[state] ?? 0), 0);
  return {
    working: count("working"),
    waiting: count("blocked") + count("review"),
    failed: count("failed"),
    uptimeMs: snap.daemon.tier0.uptimeMs,
  };
}

function uptime(ms: number): string {
  const h = Math.floor(ms / 3_600_000);
  if (h >= 48) return `${Math.floor(h / 24)} days`;
  return h >= 1 ? `${h} h` : `${Math.floor(ms / 60_000)} min`;
}

function needs(panels: PanelState[], sys: System | null): Need[] {
  const out: Need[] = [];
  for (const p of panels) {
    const go = `panel:${p.id}`;
    if (p.error !== undefined) out.push({ level: "error", text: `${p.title} panel failed`, from: p.title, go });
    for (const n of p.summary?.needs ?? []) out.push({ ...n, from: p.title, go });
  }
  if (!sys) out.push({ level: "error", text: "The daemon is unreachable", from: "System", go: "system:daemon" });
  else if (sys.waiting > 0) {
    out.push({ level: "info", text: sys.waiting === 1 ? "1 task is waiting on you" : `${sys.waiting} tasks are waiting on you`, from: "System", go: "system:live" });
  }
  return out;
}

function needRow(n: Need): string {
  const level = n.level === "info" || n.level === "error" ? n.level : "attention";
  const path = n.path ? ` data-path="${esc(n.path)}"` : "";
  const count = n.count === undefined ? "" : `<span class="h-count">${esc(String(n.count))}</span>`;
  const detail = n.detail ? `<span class="h-detail">${esc(n.detail)}</span>` : "";
  return `<button class="h-need" data-go="${esc(n.go)}"${path}><span class="h-ic ${level}">${icon(level, 20)}</span><span><span class="h-l">${esc(n.text)}</span>${detail}</span><span class="h-from">${count}${esc(n.from)}</span></button>`;
}

const MAX_PRIORITIES = 8;

/** Headings and list items of priorities.md; other text is shown as it is. */
function prioritiesBlock(text: string | null): { html: string; top?: string } {
  const none = (msg: string) => ({ html: `<p class="h-empty">${msg}</p>` });
  if (text === null) return none("No priorities file yet. Write <code>priorities.md</code> at the workspace root and it shows here.");
  const rows: string[] = [];
  let rank = 0, hidden = 0, top: string | undefined;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    if (rows.length >= MAX_PRIORITIES) { hidden++; continue; }
    const item = /^(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line)?.[1];
    if (item !== undefined && /^\S/.test(raw)) {
      top ??= item;
      rows.push(`<div class="h-p"><span class="h-rank">${++rank}</span><span>${esc(item)}</span></div>`);
    } else if (line.startsWith("#")) {
      rows.push(`<div class="h-ph">${esc(line.replace(/^#+\s*/, ""))}</div>`);
    } else {
      rows.push(`<div class="h-pt">${esc(item ?? line)}</div>`);
    }
  }
  if (!rows.length) return none("priorities.md is empty.");
  if (hidden) rows.push(`<div class="h-pt">${hidden} more lines in the file</div>`);
  return { html: rows.join(""), top };
}

const cssVar = (c: string | undefined) => (c && /^--[\w-]+$/.test(c) ? `var(${c})` : "var(--seq)");

function cardBody(s: PanelSummary): string {
  const out: string[] = [];
  const parts = s.parts?.filter((p) => p.value > 0) ?? [];
  if (parts.length) {
    out.push(
      `<div class="h-seg">${parts.map((p) => `<span title="${esc(p.label)}: ${p.value}" style="flex:${p.value};background:${cssVar(p.color)}"></span>`).join("")}</div>`,
      `<div class="h-legend">${parts.map((p) => `<span><i style="background:${cssVar(p.color)}"></i>${esc(p.label)} <b>${p.value}</b></span>`).join("")}</div>`,
    );
  }
  if (s.figures?.length) {
    out.push(`<div class="h-figs">${s.figures.map((f) => `<div class="h-fig"><div class="h-n">${esc(String(f.value))}</div><div>${esc(f.label)}</div></div>`).join("")}</div>`);
  }
  for (const line of s.lines) out.push(`<div class="h-line">${esc(line)}</div>`);
  return out.join("");
}

function panelCard(p: PanelState): string {
  const level = p.error !== undefined ? "error" : p.summary!.level;
  const body = p.error !== undefined
    ? `<div class="h-err">${icon("error", 16)}<span>The panel failed: ${esc(p.error)}. Open the tab to retry.</span></div>`
    : cardBody(p.summary!);
  return `<button class="h-box h-mod${level === "error" ? " err" : ""}" data-go="panel:${esc(p.id)}"><div class="h-hd">${icon(p.icon ?? "panel")}${esc(p.title)}<span class="h-go">Open</span></div>${body}</button>`;
}

function systemCard(sys: System | null): string {
  const head = `<div class="h-hd">${icon("system")}System<span class="h-go">${sys ? `Daemon up ${uptime(sys.uptimeMs)}` : "Daemon unreachable"}</span></div>`;
  const fig = (n: number, label: string) => `<div class="h-fig"><div class="h-n">${n}</div><div>${label}</div></div>`;
  const body = sys
    ? `<div class="h-figs">${fig(sys.working, "Working")}${fig(sys.waiting, "Waiting on you")}${fig(sys.failed, "Failed")}</div>`
    : `<div class="h-err">${icon("error", 16)}<span>No live figures. Start it: squadrant heal daemon</span></div>`;
  return `<button class="h-box h-mod${sys ? "" : " err"}" data-go="system:live">${head}${body}</button>`;
}

/** The card for modules that have no panel yet. */
function laterCard(panels: PanelState[]): string {
  const ids = new Set(panels.map((p) => p.id));
  const missing = [["planner", "Planner"], ["knowledge", "Knowledge"]].filter(([id]) => !ids.has(id)).map(([, name]) => name);
  if (!missing.length) return "";
  return `<div class="h-box h-mod h-soon"><div class="h-hd">${icon("panel")}${missing.join(" and ")}</div><p>Not built yet. A module adds its own card here when it lands.</p></div>`;
}

/** Pure. The inner HTML of the Home view, re-pushed each tick. */
export function renderHome(snap: FullSnapshot, data: HomeData): string {
  const sys = system(snap);
  const list = needs(data.panels, sys);
  const prio = prioritiesBlock(data.priorities);
  const urgent = (p: PanelState) => (p.error !== undefined || p.summary?.level !== "ok" ? 0 : 1);
  const cards = [...data.panels].sort((a, b) => urgent(a) - urgent(b));
  const count = list.length === 0 ? "Nothing needs you right now." : list.length === 1 ? "1 thing needs you." : `${list.length} things need you.`;
  return [
    `<div class="h-hello"><h1 data-greet>Home</h1><p>${count}${prio.top ? ` Your top priority is ${esc(prio.top)}.` : ""}</p></div>`,
    `<section><h2>Needs you</h2><div class="h-needs">${list.map(needRow).join("") || `<p class="h-empty">All clear.</p>`}</div></section>`,
    `<section><h2>Priorities <small>from priorities.md, which you edit by hand</small></h2><div class="h-box">${prio.html}</div></section>`,
    `<div class="h-mods">${cards.map(panelCard).join("")}${systemCard(sys)}${laterCard(data.panels)}</div>`,
  ].join("");
}
