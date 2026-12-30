// The dashboard panel contract: types and one CSS constant, no logic.
// A module exports one DashboardPanel; the CLI host collects them and hands the
// list to the web server, which shows each as its own tab plus a card on Home.
//
// What a panel author needs to know:
//  - page() is one complete HTML document with no network requests. Put
//    PANEL_CSS in a <style> and colour everything with its variables.
//  - Theme: the shell sets class "light" or "dark" on your <html> element (at
//    load, and again in place when the operator switches). No class = follow the
//    system. Never set or remove that class yourself.
//  - The page is served at /panel/<id>/, so a relative URL such as "file/42"
//    reaches get("file/42", query).
//  - To change something, a page calls fetch("act", { method: "POST",
//    headers: { "Content-Type": "application/json" }, body }) with body
//    {"action": "...", "input": ...} and shows the answer's `message`.
//  - The dashboard reloads the whole page after an update. While something on
//    your page is open or typed, set window.sqHeld to a function that returns
//    true, and it waits. window.sqKeep, when set, is called just before the
//    reload, to save what the page restores by itself.
//  - A deep link (PanelNeed.path) arrives as location.hash without the "#".

export interface PanelFigure {
  label: string;
  value: string | number;
}

/** One segment of a segmented bar. */
export interface PanelPart {
  label: string;
  value: number;
  /** A PANEL_CSS variable name, e.g. "--f-plans". */
  color?: string;
}

/** One row of Home's "Needs you" block. */
export interface PanelNeed {
  level: "info" | "attention" | "error";
  text: string;
  /** One short plain-text second line under the row. */
  detail?: string;
  count?: number;
  /** Deep link into the panel; delivered to the page as location.hash. */
  path?: string;
}

export interface PanelSummary {
  level: "ok" | "attention" | "error";
  /** Shown on the tab. */
  badge?: number;
  /** At most 5 short plain-text lines for the Home card. */
  lines: string[];
  /** Big numbers on the Home card. */
  figures?: PanelFigure[];
  /** Segmented bar with a legend on the Home card. */
  parts?: PanelPart[];
  needs?: PanelNeed[];
}

export interface PanelResponse {
  contentType: string;
  body: string | Uint8Array;
  /** A page that may load the files beside it: those under its own path, and nothing else of this server. */
  folder?: true;
}

export interface PanelActResult {
  ok: boolean;
  /** One plain sentence for the operator: what was done, or why not. */
  message: string;
  /** What the action made, when the page needs to name it again, for Undo. */
  id?: string;
  /** The open work that held the action back; the page asks the operator and sends it again. */
  open?: string[];
  /** How many documents would get a delete date, when that held the action back; the page asks the operator and sends it again. */
  deletes?: number;
  /** Stands for what the page shows after this action, when it goes on without a reload and sends it with the next one. */
  mark?: string;
}

export interface DashboardPanel {
  /** URL-safe: lowercase letters, digits and "-". */
  id: string;
  title: string;
  /** The icon of its tab and Home card; a document when not named. */
  icon?: "shield";
  /** Tabs and Home cards sort by this, lowest first. */
  order: number;
  summary(): PanelSummary | Promise<PanelSummary>;
  page(): string | Promise<string>;
  /** `path` is what follows /panel/<id>/, percent-decoded. null = 404. */
  get?(path: string, query: URLSearchParams): PanelResponse | null | Promise<PanelResponse | null>;
  /**
   * The only way the dashboard changes anything. Called for POST
   * /panel/<id>/act from the dashboard's own origin. `action` and `input` come
   * from the browser: check them. A refused action is { ok: false }, not a throw.
   */
  act?(action: string, input: unknown): Promise<PanelActResult>;
  /** The largest body act() takes; 64 KB when left out. */
  maxActBytes?: number;
}

const LIGHT = "color-scheme:light;--bg:#f3f5f8;--s1:#ffffff;--s2:#f7f8fa;--line:#e4e8ee;--ink:#1a2230;--ink2:#5d6879;--ink3:#8a94a4;--accent:#257de0;--seq:#257de0;--seq-soft:#cce3fd;" +
  "--f-plans:#257de0;--f-work:#f47230;--f-records:#00b894;--f-short:#f2a600;--f-tools:#ee7fac;--f-unsorted:#9aa3b0;" +
  "--good:#0aac23;--good-text:#006c10;--warn:#fbb315;--warn-text:#8a5a00;--serious:#f18a59;--crit:#dc3c3d;";
const DARK = "color-scheme:dark;--bg:#121418;--s1:#191b20;--s2:#1f2228;--line:#2c3038;--ink:#eceef2;--ink2:#a2a9b5;--ink3:#727a87;--accent:#338ced;--seq:#338ced;--seq-soft:#1757ac;" +
  "--f-plans:#338ced;--f-work:#e76624;--f-records:#00a888;--f-short:#d28e05;--f-tools:#e24d8b;--f-unsorted:#6b7380;--good-text:#4cc96a;--warn-text:#fbb315;";
const SCALE = '--round:ui-rounded,"SF Pro Rounded",system-ui,sans-serif;--sans:system-ui,-apple-system,"Segoe UI",sans-serif;--mono:ui-monospace,Menlo,monospace;--gap:12px;--radius:12px;';

/** Colour, font and spacing variables, light and dark. */
export const PANEL_CSS: string =
  `:root{${LIGHT}${SCALE}}:root.dark{${DARK}}@media (prefers-color-scheme:dark){:root:not(.light){${DARK}}}`;
