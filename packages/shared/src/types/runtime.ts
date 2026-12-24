export interface WorkspaceRef {
  id: string;       // runtime-native ref (cmux: "workspace:42")
  name: string;     // human name ("⚓ brove-workspace")
  status: "running" | "stopped" | "unknown";
}

export interface PaneRef {
  workspaceId: string; // parent workspace ref ("workspace:42")
  surfaceId: string;   // runtime-native surface ref (cmux: "surface:7")
  title?: string;      // tab title — populated by listSurfaces, optional on spawn
}

export interface PaneInputOptions {
  force?: boolean; // bypass the runtime's open-dialog/draft input guard
}

export interface RuntimeSpawnOptions {
  name: string;
  workdir: string;
  command: string;  // the full agent CLI invocation
  icon?: string;
  pinToTop?: boolean;
  tabTitle?: string; // title of the first tab (default: name)
}

// "tab" creates a new top-level surface (cmux: new-surface) inside the
// workspace; the cardinal directions split the current surface into a pane
// (cmux: new-pane). Both produce a PaneRef with a fresh surfaceId.
export type PanePlacement = "tab" | "right" | "left" | "up" | "down";

export interface RuntimePaneOptions {
  workspaceId: string;
  direction: PanePlacement;
  title?: string;
}

export interface RuntimeProbeResult {
  installed: boolean;
  version: string;
}

// One row of an open AskUserQuestion/permission SELECTION MODAL (#484), parsed
// from the rendered "N. Label" lines between a modal's HR borders. `highlighted`
// marks the row currently prefixed with the ❯ prompt glyph — #592's `crew answer`
// needs it to compute how many Down/Up presses move the selection to a target row.
export interface ModalOption {
  index: number;
  label: string;
  highlighted: boolean;
}

// A pending agent dialog (question / permission / plan-approval) the runtime
// can answer structurally, without driving the TUI by keystrokes. `id` is
// opaque to callers — only the runtime that produced it can resolve it.
export interface PendingDialog {
  id: string;
  options: { index: number; label: string }[];
}

// How to find a crew's pending dialog. Runtimes match on whichever they can.
export interface DialogMatch {
  agentSessionId?: string; // the agent's own session id (claude)
  cwd?: string;            // the crew's working directory / worktree
}

// Runtime-reported state of an agent's prompt (#916). "unknown" = the runtime
// can't tell (unrecognised agent, session not yet reporting, ...) — callers must
// treat it exactly like a missing capability and fall back to screen inspection.
export type PaneInputState = "empty" | "draft" | "dialog" | "unknown";

export interface RuntimeDriver {
  name: string;                                        // "cmux", "tmux", ...

  probe(): Promise<RuntimeProbeResult>;
  list(): Promise<WorkspaceRef[]>;
  // Several names = every title the workspace may be open under; the first that matches wins.
  status(nameOrId: string | readonly string[]): Promise<WorkspaceRef | null>;
  spawn(opts: RuntimeSpawnOptions): Promise<WorkspaceRef>;
  send(ref: string, message: string): Promise<void>;   // delivers AND commits (Enter)
  sendKey(ref: string, key: string): Promise<void>;    // literal key press
  readScreen(ref: string): Promise<string>;
  stop(ref: string): Promise<void>;
  // New titles for an open workspace / tab, in place. Optional: without them the old titles stay (lookups know both).
  renameWorkspace?(ref: string, title: string): Promise<void>;
  renamePane?(pane: PaneRef, title: string): Promise<void>;

  // Pane operations — used for crew split-pane spawn (#41)
  newPane(opts: RuntimePaneOptions): Promise<PaneRef>;
  closePane(pane: PaneRef): Promise<void>;
  sendToPane(pane: PaneRef, message: string): Promise<void>; // sends text + Enter
  // Paste text into a pane WITHOUT committing it (no Enter). Pairs with
  // sendKeyToPane to submit as a separate, settled keystroke — required for the
  // #339 first-turn fix, where bundling the CR with a large paste lets Claude
  // Code absorb it as a newline inside the [Pasted text] placeholder.
  // `force` bypasses the runtime's open-dialog/draft guard (cmux >= 0.65). Only
  // `crew answer` may set it — it types into a dialog on purpose; every other
  // caller must keep the guard.
  pasteToPane(pane: PaneRef, text: string, opts?: PaneInputOptions): Promise<void>;
  // Send a single literal key press to a pane (e.g. "Enter").
  sendKeyToPane(pane: PaneRef, key: string, opts?: PaneInputOptions): Promise<void>;
  readPaneScreen(pane: PaneRef): Promise<string>;
  // List all surfaces (tabs/panes) inside a workspace, with their titles.
  // Used to find named crews by tab title (#56).
  listSurfaces(workspaceId: string): Promise<PaneRef[]>;
  /**
   * What runs in the foreground of a tab: the program's name, null when only its shell is there, undefined when
   * the runtime cannot tell. Optional: without it a dead tab is never closed to reopen its session.
   */
  paneProgram?(pane: PaneRef): Promise<string | null | undefined>;

  // Spawn a long-running process INSIDE the captain workspace's process tree,
  // so any IPC/socket constraints of the runtime (e.g. cmux's parent-lineage
  // check) are satisfied. Returns a PaneRef the caller can inspect/clean up.
  //
  // placement: "background" produces a non-distracting background tab that does
  // not steal focus from the captain (runtime decides how). "visible" no longer
  // focuses either: focusing a tab in another workspace switches the operator's workspace.
  spawnInjector(opts: {
    captainWorkspace: WorkspaceRef;
    command: string;
    title?: string;
    placement: "background" | "visible";
  }): Promise<PaneRef>;

  // Send text to a specific surface. Unlike `send` (workspace-level) this
  // targets one surface directly. Used by the notify-relay injector to
  // deliver messages to the captain's primary surface. Throws if the surface
  // no longer exists.
  // opts.probe=true runs the #302 buffer-liveness probe: deliver only if no real
  // draft is present (protects a real draft, never materializes a ghost). Without
  // it, any draft defers (#258/#268 deliver-when-empty).
  // opts.agent selects the input-box grammar (#786): "opencode" uses the
  // opencode gate (deliver only on a positively-confirmed empty box), every
  // other value — including absent — keeps the claude parser unchanged.
  sendToSurface(surface: PaneRef, text: string, opts?: { probe?: boolean; agent?: string }): Promise<void>;

  // Ask the runtime — without mutating the pane — what state the agent's prompt
  // is in (#916). Optional: runtimes that can't tell simply omit it, and callers
  // MUST treat `undefined`, "unknown", a throw, or a missing method identically:
  // fall back to the screen-scrape path (parse + #302 probe) unchanged. "empty"
  // means safe to deliver with no probe; "draft"/"dialog" mean defer.
  inputState?(pane: PaneRef): Promise<PaneInputState | undefined>;

  // #1179: the env a process started in this pane should carry to name it
  // (cmux: CMUX_WORKSPACE_ID/CMUX_TAB_ID/CMUX_SURFACE_ID/CMUX_PANEL_ID), read
  // fresh from the live tree — a shell's own copies go stale after a workspace
  // drag. Optional; undefined when the pane can't be resolved.
  paneEnv?(pane: PaneRef): Promise<Record<string, string> | undefined>;

  // Render a review diff of a branch/worktree in the runtime's native diff
  // surface (#596). cmux: `cmux diff --branch --base <base> --cwd <cwd>
  // --workspace <id> [--layout ...]` — renders in a browser split, no
  // terminal command needed. Optional: runtimes without a native diff viewer
  // simply omit it; the CLI falls back to a `git diff | less` pane (Phase 3).
  showDiff?(opts: {
    workspaceId: string;
    cwd: string;          // repo or worktree to diff
    base: string;         // base ref for the merge-base diff
    title?: string;
    layout?: "split" | "unified";
    focus?: boolean;
    lastTurn?: boolean;   // maps to cmux --last-turn
    // #599: which diff source to render. 'branch' (default) is the existing
    // branch-vs-base review surface; 'staged'/'unstaged' peek at a crew's
    // uncommitted working tree (VSCode's "Staged Changes"/"Changes" panels)
    // mid-task, before it has committed anything to review.
    source?: "branch" | "staged" | "unstaged";
  }): Promise<void>;

  // Render a patch string (not a git source) in the runtime's native diff
  // surface (#604). Used for `squadrant diff --pr <N>` (gh pr diff output) and
  // `--base/--head` (merge-base diff output) — both produce a self-contained
  // patch with no associated cwd/base ref, unlike showDiff's git-source review.
  // cmux: pipes the patch to `cmux diff -` via stdin. Optional: runtimes
  // without a native diff viewer simply omit it.
  showPatch?(opts: {
    workspaceId: string;
    patch: string;      // unified diff / patch text (e.g. `gh pr diff` or `git diff` output)
    title?: string;
    layout?: "split" | "unified";
    focus?: boolean;
  }): Promise<void>;

  // Structured answer path for an open agent dialog (#918). Optional: a runtime
  // without one (or one that cannot see the dialog) omits it / returns
  // undefined, and callers fall back to the keystroke path unchanged.
  // findDialog resolves to undefined when no dialog is pending for the match.
  findDialog?(match: DialogMatch): Promise<PendingDialog | undefined>;
  // Answers `dialog` by option `label` (one of dialog.options), or free `text`.
  // Resolves true when the runtime accepted the answer.
  answerDialog?(dialog: PendingDialog, answer: { label?: string; text?: string }): Promise<boolean>;
}
