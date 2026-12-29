// Runs module panels behind a guard: a panel that throws or takes too long
// yields an error for its own tab and Home card, never for the rest.
import { PANEL_CSS, type DashboardPanel, type PanelSummary } from "@squadrant/shared";
import { esc } from "./esc.js";
import { panelFailed } from "./page-faults.js";

export const PANEL_TIMEOUT_MS = 3000;
/** Longer than a read: an action that "timed out" is not cancelled. */
export const ACT_TIMEOUT_MS = 30_000;

export type Theme = "light" | "dark";

/** One panel's state as Home and the tab bar draw it. */
export interface PanelState {
  id: string;
  title: string;
  icon?: DashboardPanel["icon"];
  summary?: PanelSummary;
  error?: string;
}

class PanelTimeout extends Error {}

/** A synchronous busy loop inside a panel cannot be interrupted; everything
 *  asynchronous is cut off after `ms`. */
export function guard<T>(run: () => T | Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new PanelTimeout(`no answer after ${ms / 1000} seconds`)), ms);
    Promise.resolve()
      .then(run)
      .then(resolve, reject)
      .finally(() => clearTimeout(timer));
  });
}

export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function errorStatus(err: unknown): number {
  return err instanceof PanelTimeout ? 504 : 500;
}

// A panel's summary is checked here, inside the guard, so a malformed one breaks
// only its own card.
function checked(s: PanelSummary): PanelSummary {
  return {
    level: s.level,
    badge: s.badge,
    lines: s.lines.slice(0, 5).map(String),
    figures: s.figures?.map((f) => ({ label: String(f.label), value: String(f.value) })),
    parts: s.parts?.map((p) => ({ label: String(p.label), value: Number(p.value) || 0, color: p.color })),
    needs: s.needs?.map((n) => ({ level: n.level, text: String(n.text), detail: n.detail === undefined ? undefined : String(n.detail), count: n.count, path: n.path })),
  };
}

export function sortPanels(panels: readonly DashboardPanel[]): DashboardPanel[] {
  return [...panels].sort((a, b) => a.order - b.order);
}

export function readSummaries(panels: readonly DashboardPanel[], ms: number): Promise<PanelState[]> {
  return Promise.all(
    sortPanels(panels).map(async (p) => {
      const base = { id: p.id, title: p.title, ...(p.icon ? { icon: p.icon } : {}) };
      try {
        return { ...base, summary: await guard(async () => checked(await p.summary()), ms) };
      } catch (err) {
        if (errorStatus(err) === 500) panelFailed(p.title, "say how it is", err);
        return { ...base, error: errorText(err) };
      }
    }),
  );
}

/** Put the theme class on the page's <html> so it is right from the first paint. */
export function withTheme(html: string, theme: Theme | undefined): string {
  if (!theme) return html;
  const tag = /<html\b[^>]*>/i.exec(html)?.[0];
  if (!tag) return html.replace(/^(\s*<!doctype[^>]*>)?/i, (doctype) => `${doctype}<html class="${theme}">`);
  const themed = /\sclass\s*=\s*["']/i.test(tag)
    ? tag.replace(/(\sclass\s*=\s*["'])/i, `$1${theme} `)
    : tag.replace(/^<html/i, `<html class="${theme}"`);
  return html.replace(tag, () => themed);
}

/** What a panel's tab shows when page() failed. */
export function errorPage(title: string, message: string): string {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${PANEL_CSS}
body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.5 var(--sans)}
div{margin:40px auto;max-width:560px;border:1px solid var(--crit);border-radius:14px;padding:20px 22px;background:var(--s1)}
h3{margin:0 0 6px;color:var(--crit);font:650 17px var(--round)}
button{font:inherit;color:inherit;cursor:pointer;background:var(--s2);border:1px solid var(--line);border-radius:8px;padding:5px 12px}
</style></head><body><div><h3>${esc(title)} could not load</h3><p>${esc(message)}. Everything else keeps working.</p>
<button onclick="location.reload()">Try again</button></div></body></html>`;
}
