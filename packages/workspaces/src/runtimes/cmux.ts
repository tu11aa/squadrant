import { execFile, execFileSync } from "node:child_process";
import type { RuntimeDriver, RuntimeProbeResult, RuntimeSpawnOptions, WorkspaceRef, PaneRef, PaneInputOptions, PaneInputState, RuntimePaneOptions } from "./types.js";
import { reportFault, resolveCmuxBin } from "@squadrant/shared";
import { checkToolCompat } from "@squadrant/shared";
import { compatManifest } from "@squadrant/shared";
import { findTitled, isSlotTabTitle } from "@squadrant/shared";
import type { ModalOption, DialogMatch, PendingDialog } from "@squadrant/shared";

// 15s — cmux operations are local IPC (sub-50ms normally). 15s covers unusual
// system load or a momentarily stuck cmux server without causing the captain
// blindness that an unbounded hang would (see #209).
export const CMUX_TIMEOUT = 15_000;

export class CmuxTimeoutError extends Error {
  constructor(cmd: string) {
    super(`cmux timeout after ${CMUX_TIMEOUT}ms on: ${cmd}`);
    this.name = "CmuxTimeoutError";
  }
}

import { DeferDelivery, SubmitUnconfirmed, CC_WORKING_RE } from "@squadrant/core";
import { screenHasSplashMarker } from "@squadrant/core";

/** True when running inside a cmux workspace (CMUX_WORKSPACE_ID is set). */
export function isInsideCmux(): boolean {
  return !!process.env.CMUX_WORKSPACE_ID;
}

// Synchronous cmux invocation for select-workspace / current-workspace calls
// not yet abstracted behind RuntimeDriver. Uses execFileSync (no shell) with
// stderr piped so cmux diagnostic messages (e.g. "Pane not found") don't leak
// to the parent terminal. Returns trimmed stdout.
export function cmuxLocal(args: string[]): string {
  return execFileSync(resolveCmuxBin(), args, {
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: CMUX_TIMEOUT,
  }).trim();
}

/**
 * #1167: the ref of the workspace that holds surface `surfaceId` in a
 * `cmux tree --all --json --id-format both` payload, or undefined. A cmux
 * workspace move gives the workspace a new id but the surface id survives.
 */
export function workspaceRefOfSurface(treeJson: string, surfaceId: string): string | undefined {
  try {
    const tree = JSON.parse(treeJson) as {
      windows?: Array<{ workspaces?: Array<{ ref?: string; panes?: Array<{ surfaces?: Array<{ id?: string }> }> }> }>;
    };
    const want = surfaceId.toLowerCase();
    for (const ws of tree.windows?.flatMap((w) => w.workspaces ?? []) ?? []) {
      const has = (ws.panes ?? []).some((p) => (p.surfaces ?? []).some((s) => s.id?.toLowerCase() === want));
      if (has && ws.ref) return ws.ref;
    }
  } catch { /* harmless: an answer without this tab in it; the caller asks another way */ }
  return undefined;
}

/**
 * #1167: the caller's live workspace ref. `cmux current-workspace` trusts the
 * pane's launch-time CMUX_WORKSPACE_ID, which is dead after a workspace move,
 * so resolve through CMUX_SURFACE_ID first and use current-workspace only when
 * the surface id is unset or not found.
 */
export function currentWorkspaceRef(): string {
  const surfaceId = process.env.CMUX_SURFACE_ID;
  if (surfaceId) {
    try {
      const ref = workspaceRefOfSurface(cmuxLocal(["tree", "--all", "--json", "--id-format", "both"]), surfaceId);
      if (ref) return ref;
    } catch { /* harmless: cmux current-workspace is asked next */ }
  }
  const match = cmuxLocal(["current-workspace"]).match(/workspace:\d+/);
  if (!match) throw new Error("Could not detect current cmux workspace.");
  return match[0];
}

// Invoke cmux with an argv array and NO shell. Every element (especially crew
// prompt text passed through send/send-to-surface) reaches cmux as a single
// literal argument — backticks, $(), quotes are never parsed. See #118.
// Async to avoid blocking the Node.js event loop during daemon timer ticks.
/** The tty of one surface in `cmux tree --json`. */
export function surfaceTty(tree: string, surface: string): string | undefined {
  const t = JSON.parse(tree) as { windows?: { workspaces?: { panes?: { surfaces?: { ref?: string; tty?: string }[] }[] }[] }[] };
  return t.windows?.flatMap((w) => w.workspaces ?? []).flatMap((w) => w.panes ?? []).flatMap((p) => p.surfaces ?? []).find((s) => s.ref === surface)?.tty;
}

/** A shell at its prompt, or the login that started it. A script a shell runs has arguments and is a program. */
const IDLE_SHELL = /^(login( .*)?|-?(\S*\/)?(zsh|bash|sh|fish|dash|ksh|tcsh|nu)( -[\w-]+)*)$/;

/**
 * What `ps -o stat=,command=` shows in the foreground of a terminal (`+`): the first program that is not an idle
 * shell, null when there is none. Background helpers of a prompt do not count.
 */
export function foregroundProgram(out: string): string | null | undefined {
  const lines = out.split("\n").map((l) => /^\s*(\S+)\s+(.+?)\s*$/.exec(l)).filter((m) => m !== null);
  if (!lines.length) return undefined;
  const busy = lines.find((m) => m![1].includes("+") && !IDLE_SHELL.test(m![2]));
  return busy ? busy![2].split(" ")[0].split("/").pop()! : null;
}

function ps(tty: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("ps", ["-t", tty, "-o", "stat=,command="], { encoding: "utf-8", timeout: 5_000 }, (err, stdout) => (err ? reject(err) : resolve(String(stdout))));
  });
}

function cmux(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      resolveCmuxBin(),
      args,
      // CMUX_QUIET=1 silences cmux 0.64's one-time deprecation hints (e.g. the
      // "list-workspaces is now an alias for cmux workspace list" notice). Those
      // notices print to the command's stdout and would otherwise pollute the
      // output we parse. Inherit the rest of the environment unchanged.
      { encoding: "utf-8", timeout: CMUX_TIMEOUT, env: { ...process.env, CMUX_QUIET: "1" } },
      (err, stdout) => {
        if (err) {
          reject((err as NodeJS.ErrnoException).code === "ETIMEDOUT"
            ? new CmuxTimeoutError(args.join(" "))
            : err);
          return;
        }
        resolve((stdout as string).trim());
      },
    );
  });
}

// Same as cmux() but writes `input` to the child's stdin before it exits —
// used by showPatch (#604) for cmux's stdin-based diff mode (`cmux diff -`).
// execFile's callback form still returns the underlying ChildProcess
// synchronously, so its stdin is available immediately.
function cmuxStdin(args: string[], input: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      resolveCmuxBin(),
      args,
      { encoding: "utf-8", timeout: CMUX_TIMEOUT, env: { ...process.env, CMUX_QUIET: "1" } },
      (err, stdout) => {
        if (err) {
          reject((err as NodeJS.ErrnoException).code === "ETIMEDOUT"
            ? new CmuxTimeoutError(args.join(" "))
            : err);
          return;
        }
        resolve((stdout as string).trim());
      },
    );
    child.stdin!.end(input);
  });
}

// cmux 0.65.0 added input guards: `send` refuses text into an agent prompt
// holding a draft or dialog, and `send-key` refuses keys into a dialog, unless
// a leading `--force` is given. 0.64.x has no guard and types `--force` as
// literal text, so a caller may only pass it when this returns true. See
// docs/specs/2026-10-08-cmux-0.65.0-compat-study.md (B1/B2).
// Only a parsed version is cached; an unreadable one answers false (no
// --force — never typed into a 0.64 draft) and is retried on the next call.
// 0.65.0 also added `cmux paste` (bracketed paste), which pasteToPane gates on this too (#1124).
let inputGuardsCache: boolean | undefined;
export async function cmuxHasInputGuards(): Promise<boolean> {
  if (inputGuardsCache !== undefined) return inputGuardsCache;
  let version: string;
  try {
    version = await cmux(["--version"]);
  } catch {
    // harmless: without a version nothing is forced, and the next call asks again
    return false;
  }
  const m = version.match(/(\d+)\.(\d+)\.(\d+)/);
  if (!m) return false;
  const [major, minor] = [Number(m[1]), Number(m[2])];
  inputGuardsCache = major > 0 || minor >= 65;
  return inputGuardsCache;
}

// cmux Feed (0.65+): every claude AskUserQuestion / permission / plan prompt is
// a pending Feed item answerable over the control socket by request_id. Items
// carry no surface id, so a crew is matched by the claude session id embedded
// in workstream_id ("cmux-feed-v1:<b64 agent>:<b64 session id>") or by cwd.
interface FeedItem {
  request_id?: string;
  kind?: string;
  cwd?: string;
  workstream_id?: string;
  questions?: Array<{ options?: Array<{ label?: string }> }>;
}

function feedSessionOf(item: FeedItem): string | undefined {
  const parts = item.workstream_id?.split(":");
  if (parts?.[0] !== "cmux-feed-v1" || !parts[2]) return undefined;
  return Buffer.from(parts[2], "base64").toString("utf-8");
}

async function feedRpc(method: string, params: object): Promise<unknown> {
  return JSON.parse(await cmux(["rpc", method, JSON.stringify(params)]));
}

/** Test-only: forget the cached cmux version. */
export function resetCmuxInputGuardsCache(): void {
  inputGuardsCache = undefined;
}

// Shape of `cmux workspace list --json` (cmux 0.64.16, verified 0.65.0). Only the fields we
// consume are typed; everything else in the payload is ignored.
interface CmuxWorkspaceListJson {
  workspaces?: Array<{
    ref?: string;
    custom_title?: string | null;
    has_custom_title?: boolean;
    current_directory?: string | null;
  }>;
}

// Shape of `cmux tree --json` (cmux 0.64.16, verified 0.65.0). Surfaces nest as
// windows[].workspaces[].panes[].surfaces[]; only consumed fields are typed.
interface CmuxTreeJson {
  windows?: Array<{
    workspaces?: Array<{
      ref?: string;
      panes?: Array<{
        surfaces?: Array<{ ref?: string; surface_ref?: string; title?: string | null }>;
      }>;
    }>;
  }>;
}

// Parse `cmux workspace list --json` into WorkspaceRefs. Replaces the old
// regex over the human-readable `list-workspaces` text (audit B2). The display
// name is the workspace's custom title when set (byte-identical to what the
// text form showed, e.g. "⚓ squadrant-workspace" — this is what squadrant matches
// a project's workspace by), falling back to the cwd for untitled workspaces.
/** cmux is closed, or what was asked for is: an answer, and no failure. */
const NOT_THERE = /ENOENT|not[_ ]found|no such|not running|connect|socket|refused|unknown (?:method|command)|method_not_found/i;

/** The error of a cmux call without its arguments: they may hold a message. */
export function cmuxError(error: unknown): Error {
  if (error instanceof CmuxTimeoutError) return new Error(`cmux gave no answer within ${CMUX_TIMEOUT / 1000} seconds`);
  const e = error as Error & { cmd?: string; code?: unknown };
  const said = e.cmd ? e.message.replace(`Command failed: ${e.cmd}`, "").trim() || "cmux gave no reason" : e.message;
  return Object.assign(new Error(said), { name: e.name, ...(typeof e.code === "string" ? { code: e.code } : {}) });
}

/**
 * A call that cmux did not answer although it runs, where the caller goes on as if there was nothing. It counts at the
 * third time: a busy machine is late now and then.
 */
function cmuxFailed(what: string, cause: unknown): void {
  const error = cmuxError(cause) as NodeJS.ErrnoException;
  if (!NOT_THERE.test(`${error.code ?? ""} ${error.message}`)) reportFault({ area: "cmux", what: `cmux: ${what}`, error, first: false });
}

function parseList(output: string): WorkspaceRef[] {
  let parsed: CmuxWorkspaceListJson;
  try {
    parsed = JSON.parse(output) as CmuxWorkspaceListJson;
  } catch (e) {
    cmuxFailed("the list of workspaces cannot be read", e);
    return [];
  }
  const refs: WorkspaceRef[] = [];
  for (const ws of parsed.workspaces ?? []) {
    if (!ws.ref) continue;
    refs.push({
      id: ws.ref,
      name: (ws.has_custom_title && ws.custom_title) ? ws.custom_title : (ws.current_directory ?? ws.ref),
      status: "running",
    });
  }
  return refs;
}

// cmux `send` treats \n, \r (and \t) as Enter/Tab keystrokes, so any newline in a
// multi-line message would submit it line-by-line. Collapse all newline/CR/tab
// (real bytes AND literal backslash-escapes) to single spaces so the whole message
// is delivered as one line, then the explicit send-key Enter submits it once.
export function sanitizeForCmuxSend(text: string): string {
  return text
    .replace(/\\[nrt]/g, " ")
    .replace(/[\n\r\t]+/g, " ")
    .replace(/ {2,}/g, " ")
    .trim();
}

// A Claude Code input-box rule: a run of ─, optionally ending in the session-name label Claude
// Code draws on the top rule of a named session ("───── squadrant-crew-x ─"). Without the label
// branch a named crew's box is never found and every send defers as no-box (#1051 follow-up).
const HR_RE = /^\s*─{10,}(?:\s+\S.*?\s+─+)?\s*$/;

/**
 * Extract the in-progress draft from a cmux read-screen capture (#258 / #268).
 * Scans from the bottom of the screen so history lines that contain `> ` are
 * ignored; only the actual input area (the last matching line) is returned.
 * Handles both `>` (synthetic/test) and `❯` (U+276F, the real Claude Code
 * prompt character) as the input caret. The real prompt is followed by a
 * non-breaking space (U+00A0); JS `\s` covers it, so `\s+` matches either.
 * Also handles box-drawing `│ ❯ text │` variants.
 *
 * Three-state return (#268):
 *   "draft text" — input box found with content  → caller must DEFER
 *   ""           — input box positively confirmed empty → caller may DELIVER
 *   null         — HR boundaries not found (overlay/menu/scrolled) → caller must DEFER
 */
export function parseDraftFromScreen(screen: string): string | null {
  // Empty screen means the input box is definitely not visible — defer (#268).
  if (!screen) return null;
  const lines = screen.split(/\r?\n/);

  // Locate the last two HR lines (runs of U+2500 ─) — they are the bottom and top
  // boundaries of the live input box. Everything above the top HR is transcript
  // content and is never scanned, preventing sent user messages with a ❯/> prefix
  // from being mistaken for the live draft (#258).
  let bottomHR = -1;
  let topHR = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (HR_RE.test(lines[i])) {
      if (bottomHR === -1) {
        bottomHR = i;
      } else {
        topHR = i;
        break;
      }
    }
  }

  // Can't locate both boundaries — input box not visible (overlay/menu/scrolled
  // transcript). Defer so keystrokes never land in an unknown UI state (#268).
  if (topHR === -1) return null;

  // Extract content lines strictly between the two HRs (the live input box only).
  const inputLines = lines.slice(topHR + 1, bottomHR);

  for (const line of inputLines) {
    let extracted: string | undefined;
    // Box-drawing input line: │ [>❯] text │
    const boxMatch = line.match(/│\s*[>❯]\s+(.*?)\s*│/);
    if (boxMatch) {
      extracted = boxMatch[1].trim();
    } else {
      // Plain input line — allow empty content after the prompt glyph
      const plainMatch = line.match(/^\s*[>❯]\s*(.*)$/);
      if (plainMatch) extracted = plainMatch[1].trim();
    }
    if (extracted !== undefined) {
      // Heuristic #1 — Leading cursor glyph (▌/█) at position 0.
      // CC renders its input cursor via native ANSI terminal positioning, NOT as a ▌ cell
      // character: a live cmux read-screen of an idle CC session with cursor at position 0
      // yields ❯\xa0 with no ▌ (confirmed by 258-parse-bug-fixture.txt L24 and a fresh
      // crew session capture). Therefore ▌ at the start cannot arise from the user moving
      // the cursor to the beginning of real typed text — it only appears when CC itself
      // renders a UI placeholder at that position (#294). Safe to treat as empty. (#297)
      if (/^[▌█▔▎▏▌█]/.test(extracted)) continue;

      // Strip terminal cursor glyphs (▌, █, etc.) that trail the caret position
      const draft = extracted.replace(/\s*[▌█▔▎▏▌█]+\s*$/, "").trim();

      // Claude Code UI placeholder: appears in Working state when input is locked
      // (user cannot type). "Press [key] to [action]" strings are UI instructions
      // shown as ghost suggestions — never real user-typed content (#294).
      if (/^Press\s+(?:up|down|left|right|enter|escape|esc|tab|any\s+key|ctrl|shift|alt)\s+to\s+/i.test(draft)) continue;

      if (draft) return draft;
    }
  }

  return "";
}

/**
 * True when the screen contains a real Claude Code input box — two HR boundaries
 * AND at least one line between them with the CC prompt glyph (❯ or >). This
 * distinguishes the CC input box from the claude-mem startup banner, which can
 * produce HR-bounded regions WITHOUT a prompt glyph and stabilise before CC
 * renders its own TUI. parseDraftFromScreen returns "" for both cases (two HRs
 * found, no ❯ inside), so !==null does not distinguish them (#466-single fix).
 */
export function hasCCInputBox(screen: string): boolean {
  if (!screen) return false;
  const lines = screen.split(/\r?\n/);
  let bottomHR = -1;
  let topHR = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (HR_RE.test(lines[i])) {
      if (bottomHR === -1) bottomHR = i;
      else { topHR = i; break; }
    }
  }
  if (topHR === -1) return false;
  return lines.slice(topHR + 1, bottomHR).some((l) => /[>❯]/.test(l));
}

/**
 * #1098: true when the screen shows ANY recognised agent input box: the claude
 * shape (HR-bounded, ❯ prompt) or the opencode shape (┃ sides over a ╹▀▀▀ rule).
 * A bare shell, a closed pane or an unfamiliar composer is false, so the pane
 * writers refuse instead of typing a message into something that is not an agent.
 */
export function hasAgentInputBox(screen: string): boolean {
  if (hasCCInputBox(screen)) return true;
  const lines = screen.split(/\r?\n/);
  const bottom = lines.map((l) => OC_BOX_BOTTOM_RE.test(l)).lastIndexOf(true);
  return bottom > 0 && OC_BOX_SIDE_RE.test(lines[bottom - 1]);
}

/**
 * True when the HR-bounded region is an AskUserQuestion / permission-approval
 * SELECTION MODAL rather than the genuine CC input box (#484). Both draw their
 * own pair of ── borders and highlight the selected option with the same ❯
 * glyph as a real draft, so neither parseDraftFromScreen nor hasCCInputBox can
 * tell them apart — a live-captured frame confirms parseDraftFromScreen
 * returns the highlighted option's own label ("1. Red"), not "" or null (see
 * docs/reports/484-askuserquestion-fixture.txt). CC renders every selectable
 * option (AskUserQuestion AND the Bash-approval picker) as a "N. Label" line,
 * which a real typed draft or ghost/hint placeholder never does — that's the
 * positive signal used here.
 */
export function hasModalOptionList(screen: string): boolean {
  if (!screen) return false;
  const lines = screen.split(/\r?\n/);
  let bottomHR = -1;
  let topHR = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (HR_RE.test(lines[i])) {
      if (bottomHR === -1) bottomHR = i;
      else { topHR = i; break; }
    }
  }
  if (topHR === -1) return false;
  return lines.slice(topHR + 1, bottomHR).some((l) => /^\s*\d+\.\s/.test(l));
}

/**
 * Parse an open AskUserQuestion/permission SELECTION MODAL's rendered option
 * list into structured rows (#592 `crew answer`). Reuses hasModalOptionList's
 * detection (same HR-boundary scan) — returns null when no modal option list
 * is visible, so callers get the same "can't tell, refuse" behavior #484
 * already established for this screen shape (e.g. a single-HR permission
 * frame — see 484-permission-fixture.txt — is NOT parsed; it was never
 * detected as a modal to begin with).
 *
 * Each "N. Label" row becomes one entry; description/continuation lines with
 * no leading number (e.g. AskUserQuestion's indented option-body line) are
 * skipped. `highlighted` marks the row prefixed with the ❯ prompt glyph — the
 * option cmux would confirm on a bare Enter.
 */
export function parseModalOptions(screen: string): ModalOption[] | null {
  if (!hasModalOptionList(screen)) return null;
  const lines = screen.split(/\r?\n/);
  let bottomHR = -1;
  let topHR = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (HR_RE.test(lines[i])) {
      if (bottomHR === -1) bottomHR = i;
      else { topHR = i; break; }
    }
  }
  if (topHR === -1) return null;
  const OPTION_RE = /^\s*(❯)?\s*(\d+)\.\s*(.*?)\s*$/;
  const parseRegion = (from: number, to: number): ModalOption[] => {
    const out: ModalOption[] = [];
    for (const line of lines.slice(from + 1, to)) {
      const m = line.match(OPTION_RE);
      if (m) out.push({ index: Number(m[2]), label: m[3], highlighted: m[1] === "❯" });
    }
    return out;
  };
  const options = parseRegion(topHR, bottomHR);
  // #1223: Claude Code 2.1.337 also draws a rule between "N. Type something." and
  // "N+1. Chat about this", and its session-named input-box rule under the footer,
  // so the last two rules bound only the trailing row. Take the region above too
  // when its numbering runs straight into this one (a transcript list never does).
  if (options.length > 0) {
    let aboveHR = -1;
    for (let i = topHR - 1; i >= 0; i--) {
      if (HR_RE.test(lines[i])) { aboveHR = i; break; }
    }
    const above = aboveHR === -1 ? [] : parseRegion(aboveHR, topHR);
    if (above.length > 0 && above[0].index === 1 && above[above.length - 1].index === options[0].index - 1) {
      options.unshift(...above);
    }
  }
  return options.length > 0 ? options : null;
}

/**
 * #856: parse an opencode permission dialog. It is a different shape from
 * claude's numbered ❯ list — a left-bordered panel headed with
 * `△ Permission required` and a single footer row of space-separated option
 * labels followed by a `⇆ select  enter confirm` (and optional `… fullscreen`)
 * hint bar:
 *
 *   ┃  △ Permission required
 *   ┃    ← Access external directory ~/.config/auto-gate
 *   ┃  Patterns
 *   ┃  - /Users/…/.config/auto-gate/*
 *   ┃   Allow once   Allow always   Reject   ctrl+f fullscreen  ⇆ select  enter confirm
 *
 * cmux read-screen captures plain text (no ANSI), so opencode's background-
 * colour highlight on the selected option is invisible; opencode always starts
 * on the first option (keys[0]), which is returned as `highlighted`. Returns
 * null when the shape isn't present (e.g. claude's modal, the "Always allow"
 * confirm sub-prompt, or a genuine input box), so callers fall through safely.
 */
export function parseOpencodePermissionOptions(screen: string): ModalOption[] | null {
  if (!screen) return null;
  // Require the permission header: it keeps the "Always allow" confirm
  // sub-prompt (which shares the ⇆ footer but is headed `△ Always allow`) and
  // any other ⇆-footer surface from being mistaken for the permission chooser.
  if (!/△\s*Permission required/.test(screen)) return null;
  const lines = screen.split(/\r?\n/);
  // The option row is the one carrying opencode's ⇆ / enter footer.
  const bar = lines.find((l) => /⇆\s*select/.test(l));
  if (!bar) return null;
  // Everything before the footer glyph is the option row (plus a trailing
  // `… fullscreen` hint). Drop the hint, then the leading box border/padding.
  let region = bar.split("⇆")[0];
  const fullscreenIdx = region.toLowerCase().lastIndexOf("fullscreen");
  if (fullscreenIdx !== -1) {
    region = region.slice(0, fullscreenIdx).replace(/\s+\S+\s*$/, "");
  }
  region = region.replace(/^[\s┃│╭╮╰╯|]+/, "").trim();
  if (!region) return null;
  const labels = region.split(/\s{2,}/).map((s) => s.trim()).filter(Boolean);
  if (labels.length === 0) return null;
  return labels.map((label, i) => ({ index: i + 1, label, highlighted: i === 0 }));
}

/**
 * #856: read a dialog's option list plus the arrow axis that moves its
 * selection. claude's AskUserQuestion/permission list highlights with ❯ and
 * navigates vertically (Up/Down); opencode's permission bar navigates
 * horizontally (Left/Right, per its ⇆ select hint). `crew answer` uses the
 * axis to pick the right keys. Returns null when no option list is visible.
 */
export function parseModal(
  screen: string,
): { options: ModalOption[]; axis: "vertical" | "horizontal" } | null {
  const claude = parseModalOptions(screen);
  if (claude) return { options: claude, axis: "vertical" };
  const opencode = parseOpencodePermissionOptions(screen);
  if (opencode) return { options: opencode, axis: "horizontal" };
  return null;
}

/**
 * Extract the RAW input-box content for the #302 buffer-liveness probe — all
 * content lines between the last two HRs, joined, with the prompt glyph and any
 * trailing cursor glyph stripped (but NOT the #294 ghost heuristics: the probe
 * needs the literal rendered text to diff before/after a backspace). Returns
 * null if the box boundaries aren't visible (overlay/scroll). Unlike
 * parseDraftFromScreen this captures EVERY content line, so a multi-line draft's
 * change on its last line is not missed.
 */
export function readInputBoxRaw(
  screen: string,
  opts?: { trim?: boolean },
): string | null {
  if (!screen) return null;
  const lines = screen.split(/\r?\n/);
  let bottomHR = -1;
  let topHR = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (HR_RE.test(lines[i])) {
      if (bottomHR === -1) bottomHR = i;
      else { topHR = i; break; }
    }
  }
  if (topHR === -1) return null;
  const parts: string[] = [];
  for (const line of lines.slice(topHR + 1, bottomHR)) {
    let s = line.replace(/│/g, " ");        // drop box-drawing borders
    s = s.replace(/^\s*[>❯]\s?/, "");        // drop the leading prompt glyph + one space
    s = s.replace(/\s*[▌█▔▎▏]+\s*$/, "");    // drop a trailing cursor glyph
    parts.push(s);
  }
  const joined = parts.join("");
  // Default: trim trailing whitespace. Pass { trim: false } to preserve it —
  // used by the probe branch to detect whether a backspace was a no-op (#258).
  return opts?.trim === false ? joined : joined.replace(/\s+$/, "");
}

// #292: Claude Code renders a persistent bottom status block once its TUI is past
// the cold-init splash — the auto-mode indicator (⏵⏵), the context meter
// ("Ctx Used"), the shortcuts hint, or the accept-edits toggle. Absence of all of
// these means we're still on the loading/splash screen, where keystrokes are
// silently dropped (#235). Grounded in docs/reports/258-parse-bug-fixture.txt.
const CC_INITIALIZED_RE = /⏵⏵|Ctx Used|for shortcuts|accept edits/i;

// A live turn shows a working spinner. The whimsical verb ("Working…",
// "Cerebrating…", "Crunched…") varies across versions, so we key on stable
// markers instead. CRUCIAL: a turn is NOT always streaming tokens — during a
// tool wait (e.g. the shell commands the captain startup checklist runs first)
// the spinner reads "✻ Crunched for 27s · 1 shell still running", which carries
// NO token-down-counter and no "esc to interrupt". Keying only on those two
// (the original #292 mistake) misread a shell-waiting captain as "idle", so the
// startup-prompt loop re-sent on every poll → 3 duplicate startup runs. We now
// also match the shell-running hint and the in-parens elapsed timer ("(4s",
// "(1m 4s") — both confined to the live spinner line, never on an idle,
// input-ready screen. Grounded in docs/reports/258-parse-bug-fixture.txt
// (line 4: shell-wait, no counter; line 22: token-stream).

/**
 * Classify a captain surface's read-screen into the three states #292's
 * deterministic startup delivery needs:
 *   "loading" — splash / cold-init; keystrokes would be dropped, do not send yet.
 *   "idle"    — TUI up and accepting input; safe to deliver the startup prompt.
 *   "working" — a turn is in flight; sending would queue a DUPLICATE startup run.
 * "working" is checked first so an active spinner above an (empty) input box wins.
 */
export function classifyStartupSurface(screen: string): "loading" | "idle" | "working" {
  if (CC_WORKING_RE.test(screen)) return "working";
  if (CC_INITIALIZED_RE.test(screen)) return "idle";
  return "loading";
}

/**
 * #786/#789: startup readiness for an opencode TUI. The claude classifier above
 * reads a live opencode pane as "loading" forever (no ⏵⏵/Ctx Used chrome), so
 * deliverStartupPrompt would send blind after its 30s timeout and never confirm.
 * opencode has no reliable "working" marker, so this reports only loading/idle;
 * deliverStartupPrompt's phase 3 then confirms the turn by screen change.
 *
 * #789 correction: readiness is POSITIVE — the marker's presence means the input
 * box is up, not that the TUI is still cold. "Ask anything…" is the persistent
 * EMPTY-SESSION input placeholder (it is drawn whenever the box is idle and
 * empty, and never disappears on its own), so keying "loading" on its presence
 * inverted the signal and left a cold captain at "loading" forever. Verified live
 * 2026-09-17 (opencode 1.18.31): a prompt typed at the instant the marker rendered
 * was accepted and created a session. The footer ("ctrl+p commands") renders at
 * the same moment and is the only positive idle signal on a warm resume, where a
 * transcript is on screen and the placeholder is not drawn. Neither marker on
 * screen (boot logo only) means keystrokes would still be dropped → "loading".
 * Matching mirrors the crew path (#499/#656): case/whitespace/ellipsis-insensitive.
 */
const OC_IDLE_MARKERS = ["Ask anything", "ctrl+p commands"];

export function classifyOpencodeStartupSurface(screen: string): "loading" | "idle" {
  if (!screen) return "loading";
  return OC_IDLE_MARKERS.some((m) => screenHasSplashMarker(screen, m)) ? "idle" : "loading";
}

// #786: agent-appropriate DELIVERY gate for an opencode TUI pane. opencode draws
// its input box with a ┃ left border and a ╹▀▀… bottom rule — NOT the ─ HR
// boundaries parseDraftFromScreen (claude-tuned) requires — so that parser
// returns null for every opencode pane, which the delivery loop reports as
// reason=no-box and defers forever (the #786 bug). This gate positively CONFIRMS
// the box is empty and returns "" only then; EVERY other state — a typed draft,
// a turn in flight, a modal/picker, or no box rendered — returns null so the
// caller DEFERS. It never extracts or probes draft content, so no keystroke (not
// even the #302 backspace) is ever injected into an opencode pane.
//
// Positive-empty evidence (live, opencode 1.18.31, 2026-09-21, cmux read-screen):
//   cold empty : content lines blank + "Ask anything…" placeholder + status footer
//   warm empty : same, but WITHOUT the placeholder (a transcript is on screen)
//   draft      : the typed text is a non-chrome content line
//   mid-turn   : a structurally-empty box BUT an "esc interrupt" hint is on screen
// So the placeholder alone is insufficient (it is absent on a warm box — #789),
// and the mid-turn hint is mandatory (pasting into a busy pane is worse than a
// defer). Unrecognised chrome degrades to a defer, never a false delivery.
const OC_BOX_BOTTOM_RE = /^\s*╹[▀]{6,}\s*$/;
const OC_BOX_SIDE_RE = /^\s*┃/;
// The persistent model/status footer drawn INSIDE the box on every frame
// (e.g. "Build · DeepSeek V4.1 Flash OpenCode Go · high"). A renamed mode simply
// fails to match → treated as content → defer (safe).
const OC_BOX_STATUS_RE = /^Build\s*·/i;
// opencode's in-flight turn hint; present only while a turn runs (verified live).
const OC_BUSY_RE = /esc\s+interrupt/i;

/**
 * Agent-appropriate opencode delivery gate (#786). Three-state, mirroring
 * parseDraftFromScreen's contract so sendToSurface can treat both uniformly:
 *   ""   — the input box is POSITIVELY confirmed empty → caller may DELIVER.
 *   null — anything else (draft, mid-turn, modal, box not rendered) → DEFER.
 * Never returns a non-empty draft: the #302 probe must never fire on opencode.
 */
export function parseOpencodeDraftFromScreen(screen: string): string | null {
  if (!screen) return null;
  // A turn in flight renders an interrupt hint — never keystroke into a busy pane.
  if (OC_BUSY_RE.test(screen)) return null;
  const lines = screen.split(/\r?\n/);
  // The LAST bottom rule is the live input box (a transcript may hold older ones).
  let bottom = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (OC_BOX_BOTTOM_RE.test(lines[i])) { bottom = i; break; }
  }
  if (bottom === -1) return null; // box not rendered → cannot confirm empty
  // Walk up the ┃-bordered content lines immediately above the bottom rule,
  // peeling both vertical borders so a blank framed line reads as "".
  const content: string[] = [];
  for (let i = bottom - 1; i >= 0 && OC_BOX_SIDE_RE.test(lines[i]); i--) {
    content.push(lines[i].replace(/^\s*┃\s*/, "").replace(/[\s┃│]+$/, ""));
  }
  if (content.length === 0) return null; // no bordered region → not confirmed
  const hasDraft = content.some(
    (l) => l !== "" && !OC_BOX_STATUS_RE.test(l) && !screenHasSplashMarker(l, "Ask anything"),
  );
  return hasDraft ? null : "";
}

// #339 paste-then-submit constants for the claude/codex paths (first turn, crew send,
// and — #1087 — every sendToSurface delivery).
// SETTLE polls the input box after the paste until its content stops changing —
// i.e. Claude Code's paste-accumulation window has closed — so the submit CR is a
// separate keystroke that lands AFTER the [Pasted text] placeholder is final and
// is therefore treated as a submit, not a literal newline inside the paste.
const SETTLE_POLL_MS = 400;
const SETTLE_MAX_POLLS = 8;        // up to 3.2s for a very large paste to render
export const SUBMIT_RETRY_LIMIT = 4;      // Enter-only re-issues if the box stays stranded

/** Poll the pane until its input box stops changing across two consecutive reads
 *  (paste fully rendered / accumulation window closed), or the cap is hit.
 *  Returns true if the box was observed with content at any point — the caller
 *  uses this to distinguish "paste rendered then submitted" from "paste never
 *  rendered, empty box is NOT a confirmation of submit" (#455). */
export async function settleInputBox(
  runtime: Pick<RuntimeDriver, "readPaneScreen">,
  pane: PaneRef,
): Promise<boolean> {
  let prev = (await runtime.readPaneScreen(pane)) ?? "";
  let sawContent = parseDraftFromScreen(prev) !== "" && parseDraftFromScreen(prev) !== null;
  for (let i = 0; i < SETTLE_MAX_POLLS; i++) {
    await new Promise((r) => setTimeout(r, SETTLE_POLL_MS));
    const cur = (await runtime.readPaneScreen(pane)) ?? "";
    const draft = parseDraftFromScreen(cur);
    if (draft !== "" && draft !== null) sawContent = true;
    if (cur === prev) return sawContent;
    prev = cur;
  }
  return sawContent;
}

export const POST_SEND_CHECK_MS = 750;

/**
 * The paste-settle-Enter-confirm submit (#447/#448), lifted to where every pane
 * write can reach it (#1087). The caller has already guarded the pane (no dialog,
 * no draft) and passes the screen it read before sending:
 *   1. paste only (no bundled CR)
 *   2. settle until the input box content stops changing (accumulation closed)
 *   3. separate Enter keystroke
 *   4. confirm box empty; re-issue ONLY Enter if stranded (re-paste only when the
 *      paste never rendered on a frozen pane — never once the draft was seen)
 * `{ delivered: false }` = retries exhausted without a positive submit confirmation.
 */
export async function submitAndConfirm(
  runtime: Pick<RuntimeDriver, "readPaneScreen" | "pasteToPane" | "sendKeyToPane">,
  pane: PaneRef,
  message: string,
  preSendScreen: string,
): Promise<{ delivered: boolean }> {
  await runtime.pasteToPane(pane, message);
  // #455: track whether the paste ever rendered so we don't treat an empty box
  // that was NEVER populated as a successful submit (race: paste still in flight
  // when settle fires, stable-empty → Enter into nothing → false "submitted").
  let sawDraft = await settleInputBox(runtime, pane);
  await runtime.sendKeyToPane(pane, "Enter");

  let repasted = false;
  let screenMoved = false;
  // #1087/#745: a short message can be pasted AND submitted before settle ever sees the draft.
  // The transcript ABOVE the input box changing (not the clock/status line below it) proves the
  // keystrokes landed; with the box then confirmed empty, that is a delivery. (A hidden box without a seen
  // draft stays unconfirmed: #466-single defect 3.)
  // Reporting it unconfirmed would make callers re-send (duplicate mailbox message / second /compact).
  const preTranscript = transcriptAboveBox(preSendScreen);
  let landed = false;
  const confirmed = (afterScreen: string): boolean => {
    // #745: latch whether the pane has moved at all since the pre-send snapshot.
    if (afterScreen !== preSendScreen) screenMoved = true;
    if (transcriptAboveBox(afterScreen) !== preTranscript) landed = true;
    const draft = parseDraftFromScreen(afterScreen);
    if (draft !== "" && draft !== null) sawDraft = true;
    // Box confirmed empty AND we observed the paste rendered first → submitted.
    if (draft === "" && sawDraft) return true;
    if (draft === null && afterScreen !== preSendScreen && sawDraft) return true;
    return draft === "" && landed;
  };
  for (let attempt = 0; attempt < SUBMIT_RETRY_LIMIT; attempt++) {
    await new Promise((r) => setTimeout(r, POST_SEND_CHECK_MS));
    if (confirmed((await runtime.readPaneScreen(pane)) ?? "")) return { delivered: true };
    const settled = await settleInputBox(runtime, pane);
    if (settled) sawDraft = true;
    // #455: paste never rendered — re-paste once rather than issuing Enter into emptiness.
    // #745: …but ONLY while the pane still looks exactly as it did pre-send. Under a
    // cold CC boot the paste can be accepted AND submitted before settleInputBox ever
    // observes the draft, leaving sawDraft=false over a legitimately empty box — and
    // re-pasting there submits the whole turn a SECOND time (live: every claude crew
    // spawned on 0.19.3 got its first turn twice). A moved screen is proof the
    // keystrokes landed; only a pane frozen at the pre-send image is evidence of a
    // lost paste. Failing closed here just yields delivered:false, which the hook
    // confirmation (crew-spawn) or the daemon's undelivered self-heal resolves safely.
    if (!sawDraft && !repasted && !screenMoved) {
      repasted = true;
      await runtime.pasteToPane(pane, message);
    }
    await runtime.sendKeyToPane(pane, "Enter");
  }
  // The last Enter is verified too: it may be the one that finally submitted.
  await new Promise((r) => setTimeout(r, POST_SEND_CHECK_MS));
  return { delivered: confirmed((await runtime.readPaneScreen(pane)) ?? "") };
}

/** The screen above the input box's top rule (the transcript); the whole screen when no box is visible. */
function transcriptAboveBox(screen: string): string {
  const lines = screen.split("\n");
  const rules: number[] = [];
  for (let i = 0; i < lines.length; i++) if (HR_RE.test(lines[i])) rules.push(i);
  return rules.length >= 2 ? lines.slice(0, rules[rules.length - 2]).join("\n") : screen;
}

// #339 instrumentation gate. The DONE→captain submit is a text burst then a
// SEPARATE send-key Enter (two distinct socket writes); intermittently the Enter
// lands as a newline instead of a submit, stranding the payload in the input box.
// Root-causing needs ONE real frame in the wild. Gated behind SQUADRANT_DEBUG_SEND
// so it is a strict no-op — zero extra reads, zero latency — when unset.
export function sendDebugEnabled(): boolean {
  return !!process.env.SQUADRANT_DEBUG_SEND;
}

// Classify a post-send input-box read into a submit verdict for #339:
//   "submitted" — box empty after Enter (the payload left the input box)
//   "stuck"     — box still holds the payload (Enter inserted a newline, no submit)
//   "box-gone"  — box not visible post-send (overlay/scroll — inconclusive)
//   "unknown"   — box has unrelated content (a fresh draft / next turn rendered)
export function classifySendOutcome(payload: string, postBox: string | null): string {
  if (postBox === null) return "box-gone";
  if (postBox === "") return "submitted";
  if (postBox === payload || postBox.includes(payload)) return "stuck";
  return "unknown";
}

export type DraftLiveness = "real-draft" | "no-draft" | "inconclusive";

/**
 * Pure probe-liveness decision (#258 fix).
 * Given `before` / `after` raw box readings (from readInputBoxRaw) around a
 * single backspace, classify whether a real user draft was present.
 *
 * Three-way result — caller mapping:
 *   "real-draft"   → restore last grapheme, throw DeferDelivery
 *   "no-draft"     → deliver (ghost positively confirmed dismissed to empty)
 *   "inconclusive" → throw DeferDelivery (bias: protect human, delay bot)
 *
 * "Inconclusive" covers: after===before (ghost-invariant OR trailing-space
 * trim makes them equal — indistinguishable), null after-read (timing/overlay),
 * and any other mismatch not explained by grapheme removal. The old code treated
 * all of these as "no-draft" (fall-through to deliver), which is the #258 clobber.
 */
export function classifyDraftLiveness(
  before: string | null,
  after: string | null,
): DraftLiveness {
  if (before === null || after === null) return "inconclusive";

  // Ghost dismissed to empty → positively confirmed no real draft remains.
  if (after === "") return "no-draft";

  // Grapheme-aware last-grapheme-removal check (Node 16+ / Intl.Segmenter).
  // Removes the last grapheme cluster from `before`, trims trailing whitespace
  // (matching what readInputBoxRaw does on the re-rendered screen), then
  // compares to `after`. Handles emoji, wide chars, and combining sequences
  // that slice(0,-1) gets wrong by removing only one UTF-16 code unit.
  if (before.length > 0) {
    const segs = [...new Intl.Segmenter().segment(before)];
    const expected = segs
      .slice(0, -1)
      .map((s) => s.segment)
      .join("")
      .replace(/\s+$/, "");
    if (after === expected) return "real-draft";
  }

  // Everything else — after===before (ghost-invariant or trailing-space trim),
  // arbitrary mismatch, or other ambiguity — is inconclusive. Defer to protect
  // the human; a correctly empty box always produces after==="" (caught above).
  return "inconclusive";
}

export function createCmuxDriver(): RuntimeDriver {
  return {
    name: "cmux",

    async probe(): Promise<RuntimeProbeResult> {
      try {
        const version = await cmux(["--version"]);
        const warn = checkToolCompat("cmux", version, compatManifest.tools.cmux);
        if (warn) process.stderr.write(`[squadrant] ${warn}\n`);
        return { installed: true, version };
      } catch {
        // harmless: not installed is an answer of the probe
        return { installed: false, version: "" };
      }
    },

    async list(): Promise<WorkspaceRef[]> {
      try {
        // --json: structured output (B2); --id-format refs: ids as
        // workspace:N refs, not numeric (from #325). Both are required.
        return parseList(await cmux(["workspace", "list", "--json", "--id-format", "refs"]));
      } catch (e) {
        cmuxFailed("the workspaces were not listed", e);
        return [];
      }
    },

    async status(nameOrId: string | readonly string[]): Promise<WorkspaceRef | null> {
      const refs = await this.list();
      return findTitled(refs, nameOrId, (r) => r.name) ?? findTitled(refs, nameOrId, (r) => r.id) ?? null;
    },

    async spawn(opts: RuntimeSpawnOptions): Promise<WorkspaceRef> {
      // --focus false: squadrant never changes the operator's cmux focus.
      const newWorkspaceArgs = ["workspace", "create", "--focus", "false", "--command", opts.command];
      if (opts.workdir) newWorkspaceArgs.push("--cwd", opts.workdir);
      const output = await cmux(newWorkspaceArgs);
      const id = output.match(/workspace:\d+/)?.[0] || output.split(/\s+/).pop() || "";
      if (!id) {
        throw new Error(`cmux spawn did not return a workspace id: ${output}`);
      }
      await cmux(["workspace", "rename", id, "--title", opts.name]);
      // Name the initial tab (its own title, else the workspace's) so send() can route to it
      let initialSurface: string | undefined;
      try {
        const tree = await cmux(["tree", "--workspace", id, "--id-format", "refs"]);
        const m = tree.match(/surface\s+(surface:\d+)\s+\[\w+\]\s+"([^"]*)"/);
        if (m) {
          initialSurface = m[1];
          await cmux(["rename-tab", "--workspace", id, "--surface", m[1], opts.tabTitle ?? opts.name]);
        }
      } catch { /* harmless: only the name of a tab */ }
      if (opts.pinToTop) {
        try {
          await cmux(["workspace-action", "--workspace", id, "--action", "pin"]);
        } catch { /* harmless: it is not pinned, and the workspace is open all the same */ }
        if (initialSurface) {
          try {
            await cmux(["tab-action", "--workspace", id, "--surface", initialSurface, "--action", "pin"]);
          } catch { /* harmless: it is not pinned, and the tab is open all the same */ }
        }
      }
      return { id, name: opts.name, status: "running" };
    },

    async send(ref: string, message: string): Promise<void> {
      // Route to the slot's tab ("⚓ <project>:captain|commander", or a tab named after the
      // workspace) so messages don't land on a focused crew tab by mistake. Only a workspace
      // with no other tab to hit falls back to a workspace-level send.
      const allRefs = await this.list();
      const ws = allRefs.find((r) => r.id === ref);
      if (ws) {
        const surfaces = await this.listSurfaces(ws.id);
        const target = surfaces.find((s) => isSlotTabTitle(s.title ?? "")) ?? surfaces.find((s) => s.title === ws.name);
        if (target) {
          await cmux(["send", "--workspace", ws.id, "--surface", target.surfaceId, sanitizeForCmuxSend(message)]);
          await cmux(["send-key", "--workspace", ws.id, "--surface", target.surfaceId, "Enter"]);
          return;
        }
        if (surfaces.length > 1) throw new Error(`no captain or commander tab in workspace '${ws.name}' — nothing sent`);
      }
      await cmux(["send", "--workspace", ref, sanitizeForCmuxSend(message)]);
      await cmux(["send-key", "--workspace", ref, "Enter"]);
    },

    async sendKey(ref: string, key: string): Promise<void> {
      await cmux(["send-key", "--workspace", ref, key]);
    },

    async readScreen(ref: string): Promise<string> {
      try {
        return await cmux(["read-screen", "--workspace", ref]);
      } catch {
        // harmless: a workspace that is gone has no screen
        return "";
      }
    },

    async stop(ref: string): Promise<void> {
      // cmux 0.64.16+ (verified 0.65.0) refuses to close a pinned workspace. Unpin first so that
      // squadrant launch --fresh works even when the captain workspace is pinned.
      try {
        await cmux(["workspace-action", "--workspace", ref, "--action", "unpin"]);
      } catch { /* harmless: workspace may not be pinned — proceed to close regardless */ }
      // cmux 0.65 also refuses to close a workspace with a live process unless --force
      // (B3, cmux 0.65 compat study). An already-gone workspace is success; any other
      // error propagates so callers can warn instead of leaving the workspace open silently.
      try {
        await cmux(["workspace", "close", ref, "--force"]);
      } catch (e) {
        if (/not found|no such|does not exist/i.test((e as Error).message)) return;
        throw e;
      }
    },

    async renameWorkspace(ref: string, title: string): Promise<void> {
      await cmux(["workspace", "rename", ref, "--title", title]);
    },

    async renamePane(pane: PaneRef, title: string): Promise<void> {
      await cmux(["rename-tab", "--workspace", pane.workspaceId, "--surface", pane.surfaceId, "--title", title]);
    },

    async newPane(opts: RuntimePaneOptions): Promise<PaneRef> {
      // #295 / audit A1+B3: a crew tab must never steal focus from the captain.
      // cmux 0.64.16+ (verified 0.65.0)'s new-surface and new-pane both DEFAULT to --focus false,
      // so we pass it explicitly (intent + resilience if the default changes)
      // and create the surface focus-neutrally. This REPLACES the old
      // snapshot-then-move-surface refocus dance, which depended on the fragile
      // "tree order == array index" invariant that the 0.64 freeform canvas +
      // staggered restore broke — risking a focus-steal regression.
      const cmd = opts.direction === "tab"
        ? ["new-surface", "--type", "terminal", "--workspace", opts.workspaceId, "--focus", "false"]
        : ["new-pane", "--type", "terminal", "--direction", opts.direction, "--workspace", opts.workspaceId, "--focus", "false"];
      const output = await cmux(cmd);
      const surfaceId = output.match(/surface:\d+/)?.[0];
      if (!surfaceId) {
        const verb = opts.direction === "tab" ? "new-surface" : "new-pane";
        throw new Error(`cmux ${verb} did not return a surface id: ${output}`);
      }
      if (opts.title) {
        try {
          await cmux(["rename-tab", "--workspace", opts.workspaceId, "--surface", surfaceId, "--title", opts.title]);
        } catch { /* harmless: only the name of a tab */ }
      }
      return { workspaceId: opts.workspaceId, surfaceId };
    },

    async closePane(pane: PaneRef): Promise<void> {
      // cmux >= 0.65 refuses to close a surface with a live process unless
      // --force is given (#895). An already-gone surface is success; any other
      // error propagates so callers can warn instead of leaving a tab open silently.
      try {
        await cmux(["close-surface", "--workspace", pane.workspaceId, "--surface", pane.surfaceId, "--force"]);
      } catch (e) {
        if (/not found|no such|does not exist/i.test((e as Error).message)) return;
        throw e;
      }
    },

    // Shell command lines (crew/side launch, attach) stay typed: a shell's paste hooks
    // (zsh bracketed-paste-magic / url-quote-magic) can rewrite pasted text (#1124).
    async sendToPane(pane: PaneRef, message: string): Promise<void> {
      await cmux(["send", "--workspace", pane.workspaceId, "--surface", pane.surfaceId, sanitizeForCmuxSend(message)]);
      await this.sendKeyToPane(pane, "Enter");
    },

    // cmux >= 0.65 refuses send/send-key into an open agent dialog or over a
    // draft unless a leading --force is given (B2). Only `crew answer` forces,
    // and only where cmux understands the flag (0.64 would type it as text).
    // #1124: on cmux >= 0.65 this is a real bracketed paste, text unchanged (newlines kept). Typed as
    // keystrokes, a long message reached Claude Code as an unbracketed burst it split into guessed
    // paste chunks mid-word — and an idle crew once got it with the middle chunk gone. 0.64 has no
    // `paste` verb, so it keeps the flattened keystroke send.
    async pasteToPane(pane: PaneRef, text: string, opts?: PaneInputOptions): Promise<void> {
      const v065 = await cmuxHasInputGuards();
      const force = opts?.force && v065 ? ["--force"] : [];
      const target = ["--workspace", pane.workspaceId, "--surface", pane.surfaceId];
      if (v065) await cmux(["paste", ...force, ...target, "--", text]);
      else await cmux(["send", ...force, ...target, sanitizeForCmuxSend(text)]);
    },

    async sendKeyToPane(pane: PaneRef, key: string, opts?: PaneInputOptions): Promise<void> {
      const force = opts?.force && (await cmuxHasInputGuards()) ? ["--force"] : [];
      await cmux(["send-key", ...force, "--workspace", pane.workspaceId, "--surface", pane.surfaceId, key]);
    },

    async readPaneScreen(pane: PaneRef): Promise<string> {
      try {
        return await cmux(["read-screen", "--workspace", pane.workspaceId, "--surface", pane.surfaceId]);
      } catch {
        // harmless: a tab that is gone has no screen
        return "";
      }
    },

    async spawnInjector(opts: {
      captainWorkspace: WorkspaceRef;
      command: string;
      title?: string;
      placement: "background" | "visible";
    }): Promise<PaneRef> {
      // Both placements use a background tab (new-surface) in the captain's
      // existing pane — full-height, NO split. A split-pane is wrong here:
      // cmux 0.62.2 has no resize/hide verb, so a `new-pane` split can never be
      // shrunk and stays an ugly full-height 50/50 split forever (#117). The
      // relay still runs as a cmux descendant in the same workspace, preserving
      // the in-cmux delivery requirement (#112).
      //
      // cmux 0.64.16+ (verified 0.65.0)'s new-surface DEFAULTS to --focus false, so "background"
      // passes --focus false and the relay tab is created without ever stealing
      // focus from the captain — no snapshot-then-move-surface refocus dance
      // (audit A1+B3; the 0.64 freeform canvas broke the old tree-order==index
      // assumption it relied on). "visible" is focus-neutral too: cmux
      // --focus true on a tab in another workspace switches the visible workspace.
      const wsId = opts.captainWorkspace.id;
      const output = await cmux(["new-surface", "--type", "terminal", "--workspace", wsId, "--focus", "false"]);
      const surfaceId = output.match(/surface:\d+/)?.[0];
      if (!surfaceId) {
        throw new Error(`cmux spawnInjector did not return a surface id: ${output}`);
      }
      if (opts.title) {
        try {
          await cmux(["rename-tab", "--workspace", wsId, "--surface", surfaceId, "--title", opts.title]);
        } catch { /* harmless: only the name of a tab */ }
      }
      await cmux(["send", "--workspace", wsId, "--surface", surfaceId, opts.command]);
      await cmux(["send-key", "--workspace", wsId, "--surface", surfaceId, "Enter"]);
      return { workspaceId: wsId, surfaceId, title: opts.title };
    },

    // #916: cmux >= 0.65 `surface.input_state` reads the render grid (incl. faint
    // spans) without touching the pane. The RPC needs a surface UUID, and an
    // unknown ref would silently fall back to the focused surface, so resolve the
    // ref through the tree first. Anything unexpected → undefined (old path).
    async inputState(pane: PaneRef): Promise<PaneInputState | undefined> {
      try {
        if (!(await cmuxHasInputGuards())) return undefined;
        const tree = JSON.parse(await cmux(["tree", "--workspace", pane.workspaceId, "--json", "--id-format", "both"])) as {
          windows?: Array<{ workspaces?: Array<{ panes?: Array<{ surfaces?: Array<{ ref?: string; id?: string }> }> }> }>;
        };
        const id = tree.windows
          ?.flatMap((w) => w.workspaces ?? [])
          .flatMap((w) => w.panes ?? [])
          .flatMap((p) => p.surfaces ?? [])
          .find((s) => s.ref === pane.surfaceId || s.id === pane.surfaceId)?.id;
        if (!id) return undefined;
        const r = JSON.parse(await cmux(["rpc", "surface.input_state", JSON.stringify({ surface_id: id })])) as {
          state?: string; agent?: boolean;
        };
        // agent:false = the session's hooks haven't reported in (e.g. trust panel up).
        if (r.agent !== true) return "unknown";
        return r.state === "empty" || r.state === "draft" || r.state === "dialog" ? r.state : "unknown";
      } catch {
        // harmless: undefined says that the input box is not known
        return undefined;
      }
    },

    // #1179: the pane's ids as cmux itself sets them in a new terminal's env
    // (workspace UUID for CMUX_WORKSPACE_ID/CMUX_TAB_ID, surface UUID for
    // CMUX_SURFACE_ID/CMUX_PANEL_ID), resolved from refs through the live tree.
    async paneEnv(pane: PaneRef): Promise<Record<string, string> | undefined> {
      try {
        const tree = JSON.parse(await cmux(["tree", "--workspace", pane.workspaceId, "--json", "--id-format", "both"])) as {
          windows?: Array<{ workspaces?: Array<{ ref?: string; id?: string; panes?: Array<{ surfaces?: Array<{ ref?: string; id?: string }> }> }> }>;
        };
        for (const ws of tree.windows?.flatMap((w) => w.workspaces ?? []) ?? []) {
          if (ws.ref !== pane.workspaceId || !ws.id) continue;
          const sf = (ws.panes ?? []).flatMap((p) => p.surfaces ?? []).find((s) => s.ref === pane.surfaceId);
          if (!sf?.id) return undefined;
          return { CMUX_WORKSPACE_ID: ws.id, CMUX_TAB_ID: ws.id, CMUX_SURFACE_ID: sf.id, CMUX_PANEL_ID: sf.id };
        }
        return undefined;
      } catch {
        // harmless: undefined says that the environment is not known
        return undefined;
      }
    },

    async sendToSurface(surface: PaneRef, text: string, opts?: { probe?: boolean; agent?: string }): Promise<void> {
      const ws = surface.workspaceId;
      const sf = surface.surfaceId;
      const deliver = async (knownScreen?: string) => {
        // #339 debug-gated instrumentation. When OFF this is the exact two-write
        // submit it always was (no extra reads, no latency). When ON we capture
        // one real frame: the input box BEFORE the send, the payload, and the box
        // AFTER the Enter — so a stranded submit can be told apart from a clean one.
        const dbg = sendDebugEnabled();
        let preBox: string | null = null;
        if (dbg) {
          try {
            preBox = readInputBoxRaw(await cmux(["read-screen", "--workspace", ws, "--surface", sf]));
          } catch { /* harmless: unreadable — leave preBox null, logged as such */ }
        }
        const payload = sanitizeForCmuxSend(text);
        if (opts?.agent === "opencode") {
          // #786 gate: opencode keeps the plain two-write submit.
          await cmux(["send", "--workspace", ws, "--surface", sf, payload]);
          await cmux(["send-key", "--workspace", ws, "--surface", sf, "Enter"]);
        } else {
          // #1087: claude/codex confirm the submit at the chokepoint (#339/#447) —
          // every daemon pane write (compact, mailbox, ping) gets it, not just `crew send`.
          const preSendScreen = knownScreen ?? (await this.readPaneScreen(surface));
          // #1098: a native "empty" verdict can still be a bare shell; never paste there.
          if (!hasAgentInputBox(preSendScreen)) throw new DeferDelivery(null, "no-box");
          const r = await submitAndConfirm(this, surface, text, preSendScreen);
          if (!r.delivered) throw new SubmitUnconfirmed();
        }
        // Post-send read-back is READ-ONLY — never a re-send — so it can NEVER
        // double-submit (the #339 constraint). It only observes whether the box
        // still holds the payload (Enter mis-landed) or is empty (submit took).
        if (dbg) {
          let postBox: string | null = null;
          try {
            postBox = readInputBoxRaw(await cmux(["read-screen", "--workspace", ws, "--surface", sf]));
          } catch { /* harmless: unreadable — leave postBox null, classified box-gone */ }
          const verdict = classifySendOutcome(payload, postBox);
          process.stderr.write(`[squadrant] send-debug ${JSON.stringify({ surface: sf, verdict, payload, preBox, postBox })}\n`);
        }
      };

      // #916: prefer the runtime's own input state over screen-scraping. Only a
      // definite verdict short-circuits; unknown/undefined/opencode (#786 gate) fall
      // through to the unchanged path below, so the #302 probe survives only as that
      // fallback. Draft content is unknown here, so DeferDelivery carries null and
      // the relay's stability-based probe escalation never triggers.
      if (opts?.agent !== "opencode") {
        const state = await this.inputState?.(surface);
        if (state === "draft") throw new DeferDelivery(null, "draft");
        if (state === "dialog") throw new DeferDelivery(null, "modal");
        if (state === "empty") { await deliver(); return; }
      }

      // #258/#268 Approach B: deliver only when the captain's input is positively
      // confirmed empty. null = box not visible (overlay/menu/scroll) → always defer.
      let screen = "";
      try {
        screen = await cmux(["read-screen", "--workspace", ws, "--surface", sf]);
      } catch (e) {
        // #714: the probe invocation itself failed (dead surface, cmux down,
        // bad ref). Never conflate that with no-box — log the error text and
        // classify it as its own reason so callers can re-resolve (#713).
        // The #268 rule stands: we never keystroke into an unconfirmed box.
        process.stderr.write(`[squadrant] read-screen failed for ${ws}/${sf}: ${(e as Error).message}\n`);
        throw new DeferDelivery(null, "probe-failed");
      }
      // #786: pick the input-box grammar by the target's agent. The claude path
      // is byte-for-byte unchanged — only an explicitly-opencode target uses the
      // opencode gate. parseOpencodeDraftFromScreen never returns a draft, so an
      // opencode defer can never reach the #302 backspace probe below.
      const draft = opts?.agent === "opencode"
        ? parseOpencodeDraftFromScreen(screen)
        : parseDraftFromScreen(screen);

      // null = box not confirmed visible → never keystroke into an overlay (#268).
      if (draft === null) throw new DeferDelivery(null, "no-box");

      // #484: an AskUserQuestion / permission-approval SELECTION MODAL — never
      // deliver into it, regardless of what parseDraftFromScreen returned or
      // whether this call is probe-escalated. Checked before the probe branch
      // below because the probe's backspace-no-op check can't tell "ghost
      // placeholder" apart from "selection list" (backspace is a no-op
      // against both) and would otherwise call deliver(), typing the message
      // and pressing Enter into the picker — auto-confirming whichever option
      // is highlighted.
      if (hasModalOptionList(screen)) throw new DeferDelivery(null, "modal");

      // Empty input — nothing to protect, deliver directly.
      if (draft === "") { await deliver(screen); return; }

      // A draft is present. On the hot path (no probe) we NEVER keystroke — we
      // defer and carry the content so the relay can track stability (#302).
      if (!opts?.probe) throw new DeferDelivery(draft);

      // #302 buffer-liveness probe. classifyDraftLiveness decides from the
      // before/after box readings whether a real draft is present (#258 fix).
      // Capture both trimmed (for classification) and untrimmed (for no-op
      // detection in the inconclusive branch) before sending the backspace.
      const before = readInputBoxRaw(screen);
      const rawBefore = readInputBoxRaw(screen, { trim: false });
      await cmux(["send-key", "--workspace", ws, "--surface", sf, "backspace"]);
      // 50ms settle: give the TUI time to re-render before reading back the
      // result. Without this, a too-fast read may still show the pre-backspace
      // content, producing a false after===before (timing-race #258).
      await new Promise<void>((r) => setTimeout(r, 50));
      let afterScreen = "";
      try {
        afterScreen = await cmux(["read-screen", "--workspace", ws, "--surface", sf]);
      } catch { /* harmless: unreadable — after stays "", readInputBoxRaw → null → inconclusive → defer */ }
      const after = readInputBoxRaw(afterScreen);
      const rawAfter = readInputBoxRaw(afterScreen, { trim: false });

      // B1 (cmux 0.65.0 compat study): the restore types into a prompt that still
      // holds the rest of the draft, which cmux >= 0.65.0 refuses unless `--force`
      // leads the text. 0.64.x would type `--force` literally, hence the gate.
      const restoreGrapheme = async (grapheme: string) => {
        const force = (await cmuxHasInputGuards()) ? ["--force"] : [];
        await cmux(["send", "--workspace", ws, "--surface", sf, ...force, grapheme]);
      };

      const liveness = classifyDraftLiveness(before, after);
      if (liveness === "real-draft") {
        // Confirmed real draft. Restore the last grapheme our probe removed
        // (grapheme-aware — not slice(-1) which breaks emoji, #258), then defer.
        const segs = before ? [...new Intl.Segmenter().segment(before)] : [];
        const lastGrapheme =
          segs.length > 0 ? segs[segs.length - 1].segment : before!.slice(-1);
        await restoreGrapheme(lastGrapheme);
        throw new DeferDelivery(draft);
      }
      if (liveness === "no-draft") {
        // Ghost positively dismissed to empty — safe to deliver.
        await deliver(); return;
      }
      // 'inconclusive': could be ghost-invariant (true no-op) or trailing-space
      // draft (backspace removed the space but trim masked it). Distinguish by
      // comparing the UNTRIMMED raw content.
      if (rawBefore !== null && rawAfter !== null) {
        if (rawBefore !== rawAfter) {
          // Raw changed: real trailing-space (or similar) draft — backspace consumed
          // a real character. Restore the removed grapheme then defer (#258).
          const segs = [...new Intl.Segmenter().segment(rawBefore)];
          const lastGrapheme =
            segs.length > 0 ? segs[segs.length - 1].segment : rawBefore.slice(-1);
          await restoreGrapheme(lastGrapheme);
          throw new DeferDelivery(draft);
        }
        // rawBefore === rawAfter: backspace was a true no-op — the box holds ghost/hint
        // text (non-editable). A real draft ALWAYS changes under backspace. Deliver.
        await deliver(); return;
      }
      // Null raw reads: can't distinguish ghost from draft → defer (bias: protect human).
      throw new DeferDelivery(draft);
    },

    async showDiff(opts: {
      workspaceId: string;
      cwd: string;
      base: string;
      title?: string;
      layout?: "split" | "unified";
      focus?: boolean;
      lastTurn?: boolean;
      source?: "branch" | "staged" | "unstaged";
    }): Promise<void> {
      const source = opts.source ?? "branch";
      const args = ["diff"];
      if (source === "staged") {
        args.push("--staged");
      } else if (source === "unstaged") {
        args.push("--unstaged");
      } else {
        args.push("--branch", "--base", opts.base);
        // --last-turn refines the branch-vs-base surface (#596); it has no
        // meaning against the staged/unstaged working-tree sources.
        if (opts.lastTurn) args.push("--last-turn");
      }
      args.push("--cwd", opts.cwd, "--workspace", opts.workspaceId, "--layout", opts.layout ?? "split");
      if (opts.title) args.push("--title", opts.title);
      // cmux's diff subcommand defines --focus <true|false> (value required);
      // only --no-focus is bare. Focus is opt-in: cmux --focus true switches the
      // visible WORKSPACE to opts.workspaceId (live-proven), and the captain runs
      // this while the operator is in another project.
      if (opts.focus) args.push("--focus", "true");
      else args.push("--no-focus");
      await cmux(args);
    },

    // Feed-backed structured answer (#918). cmux >= 0.65 only; any miss
    // (old cmux, no matching item, unsupported shape) is undefined so the
    // caller keeps the keystroke path.
    async findDialog(match: DialogMatch): Promise<PendingDialog | undefined> {
      if (!(await cmuxHasInputGuards())) return undefined;
      let items: FeedItem[];
      try {
        items = ((await feedRpc("feed.list", { pending_only: true })) as { items?: FeedItem[] }).items ?? [];
      } catch (e) {
        cmuxFailed("the open questions were not listed", e);
        return undefined;
      }
      const mine = items.filter((i) =>
        match.agentSessionId ? feedSessionOf(i) === match.agentSessionId : !!match.cwd && i.cwd === match.cwd,
      );
      // Ambiguous (several open dialogs for one crew) is not safe to guess at.
      if (mine.length !== 1 || !mine[0].request_id) return undefined;
      const item = mine[0];
      // Only questions: Feed carries their real option list, matching the screen.
      // Permission/plan prompts have no option list in Feed (the screen's varies),
      // so they keep the keystroke path.
      if (item.kind !== "question" || item.questions?.length !== 1) return undefined;
      const labels = (item.questions[0].options ?? []).map((o) => o.label ?? "");
      if (labels.length === 0) return undefined;
      return {
        id: item.request_id!,
        options: labels.map((label, i) => ({ index: i + 1, label })),
      };
    },

    async answerDialog(dialog: PendingDialog, answer: { label?: string; text?: string }): Promise<boolean> {
      const reply = answer.text ?? answer.label;
      if (!reply) return false;
      const res = (await feedRpc("feed.question.reply", { request_id: dialog.id, selections: [reply] })) as { delivered?: boolean };
      return res.delivered === true;
    },

    async showPatch(opts: {
      workspaceId: string;
      patch: string;
      title?: string;
      layout?: "split" | "unified";
      focus?: boolean;
    }): Promise<void> {
      const args = ["diff", "-", "--workspace", opts.workspaceId, "--layout", opts.layout ?? "split"];
      if (opts.title) args.push("--title", opts.title);
      // Same opt-in --focus <true|false> contract as showDiff (#603): only --no-focus is bare.
      if (opts.focus) args.push("--focus", "true");
      else args.push("--no-focus");
      await cmuxStdin(args, opts.patch);
    },

    async paneProgram(pane: PaneRef): Promise<string | null | undefined> {
      try {
        // The tty, not `cmux top`: that lists no process at all for a tab whose agent has exited.
        const tty = surfaceTty(await cmux(["tree", "--workspace", pane.workspaceId, "--json", "--id-format", "refs"]), pane.surfaceId);
        return tty ? foregroundProgram(await ps(tty)) : undefined;
      } catch {
        // harmless: undefined says that the program is not known
        return undefined;
      }
    },

    async listSurfaces(workspaceId: string): Promise<PaneRef[]> {
      let output: string;
      try {
        // --json: structured output (B2); --id-format refs: surface ids as
        // surface:N refs, not numeric (from #325). Both are required.
        output = await cmux(["tree", "--workspace", workspaceId, "--json", "--id-format", "refs"]);
      } catch (e) {
        cmuxFailed("the tabs of a workspace were not listed", e);
        return [];
      }
      let parsed: CmuxTreeJson;
      try {
        parsed = JSON.parse(output) as CmuxTreeJson;
      } catch (e) {
        cmuxFailed("the list of tabs cannot be read", e);
        return [];
      }
      // Navigate windows[].workspaces[].panes[].surfaces[], collecting every
      // surface that belongs to the requested workspace. Replaces the old regex
      // over `cmux tree` text (audit B2). Surface refs are globally unique, so
      // filtering by the parent workspace ref is sufficient.
      const surfaces: PaneRef[] = [];
      for (const win of parsed.windows ?? []) {
        for (const ws of win.workspaces ?? []) {
          if (ws.ref !== workspaceId) continue;
          for (const pane of ws.panes ?? []) {
            for (const sf of pane.surfaces ?? []) {
              const ref = sf.ref ?? sf.surface_ref;
              if (ref) surfaces.push({ workspaceId, surfaceId: ref, title: sf.title ?? "" });
            }
          }
        }
      }
      return surfaces;
    },
  };
}
