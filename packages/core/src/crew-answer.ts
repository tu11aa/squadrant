// #592: deliberately answer a crew's own open AskUserQuestion/permission
// SELECTION MODAL. `crew send` correctly refuses to touch a pane while a
// modal is open (#484/#516) — a bare keystroke would confirm whatever option
// happens to be highlighted. This is the escape hatch: it reads the rendered
// option list back, requires an EXPLICIT index or text match (never an
// implicit default), and only then drives the selection.

import type { RuntimeDriver, PaneRef, ModalOption, DialogMatch } from "@squadrant/shared";
import { findCrewPane } from "./crew-spawn.js";

// cmux >= 0.65 refuses keys/text into an open agent dialog unless forced (B2).
// crew answer is the one caller that types into a dialog on purpose.
const FORCE = { force: true } as const;

// claude's AskUserQuestion free-text row ("Type something.").
const FREE_TEXT_ROW = /^type something/i;

/** The agent redraws a moment after Enter: until then the answered dialog is still on the screen. */
const REDRAW_MS = 2000;
const REDRAW_STEP_MS = 200;

export interface CrewAnswerDeps {
  /** Read the crew pane's screen and parse its open modal (null = none visible).
   *  `axis` is the arrow direction that moves the selection: "vertical" for
   *  claude's ❯ list (Up/Down), "horizontal" for opencode's ⇆ permission bar
   *  (Left/Right, #856). */
  readModalOptions(pane: PaneRef): Promise<{ options: ModalOption[]; axis: "vertical" | "horizontal" } | null>;
  /** How to find this crew's dialog in a runtime's structured answer path (#918).
   *  Return undefined for agents without one (only claude has it today) — the
   *  keystroke path below is then used unchanged. */
  dialogMatch?(): Promise<DialogMatch | undefined>;
  log?(msg: string): void;
  /** Asked right before anything reaches the dialog; throws when it is no longer the one the answer was meant for. */
  confirm?(): Promise<void>;
  sleep?(ms: number): Promise<void>;
}

export interface CrewAnswerOpts {
  /** Refuse unless the resolved option's label contains this text (case-insensitive). */
  expect?: string;
  /** Free-text answer. On the "Type something." row it is typed into that field and submitted;
   *  on any other row it is sent as the next message after the row is selected. */
  text?: string;
}

export interface CrewAnswerResult {
  selected: ModalOption;
  /** Whether the modal was confirmed gone on a re-read after driving the selection. */
  closed: boolean;
}

function describeOptions(options: ModalOption[]): string {
  return options.map((o) => `  ${o.highlighted ? "❯" : " "} ${o.index}. ${o.label}`).join("\n");
}

function resolveOption(options: ModalOption[], selector: string): ModalOption {
  const trimmed = selector.trim();
  if (/^\d+$/.test(trimmed)) {
    const byIndex = options.find((o) => o.index === Number(trimmed));
    if (!byIndex) {
      throw new Error(`No option ${trimmed} in the visible prompt. Visible options:\n${describeOptions(options)}`);
    }
    return byIndex;
  }
  const lower = trimmed.toLowerCase();
  const exact = options.filter((o) => o.label.toLowerCase() === lower);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) {
    throw new Error(`Option text "${selector}" matches multiple options ambiguously:\n${describeOptions(exact)}`);
  }
  const prefix = options.filter((o) => o.label.toLowerCase().startsWith(lower));
  if (prefix.length === 1) return prefix[0];
  if (prefix.length > 1) {
    throw new Error(`Option text "${selector}" matches multiple options ambiguously:\n${describeOptions(prefix)}`);
  }
  throw new Error(`No option matches "${selector}". Visible options:\n${describeOptions(options)}`);
}

export async function runCrewAnswer(
  project: string,
  name: string,
  option: string,
  runtime: RuntimeDriver,
  workspaceId: string,
  deps: CrewAnswerDeps,
  opts?: CrewAnswerOpts,
): Promise<CrewAnswerResult> {
  const crew = await findCrewPane(runtime, workspaceId, project, name);
  if (!crew) {
    throw new Error(`Crew '${name}' not found for ${project}. Run 'squadrant crew list ${project}'.`);
  }

  // #918: prefer the runtime's structured answer (no keystrokes); any miss —
  // no capability, no match, no pending dialog, a refused reply — falls through.
  const match = runtime.findDialog && runtime.answerDialog ? await deps.dialogMatch?.() : undefined;
  if (match) {
    const dialog = await runtime.findDialog!(match).catch(() => /* harmless: without a dialog from the runtime the keys are used */ undefined);
    if (dialog) {
      const log = deps.log ?? (() => {});
      const options: ModalOption[] = dialog.options.map((o) => ({ ...o, highlighted: false }));
      // A selector/--expect miss here falls through: the keystroke path re-checks
      // against what the screen actually shows.
      let target: ModalOption | undefined;
      try {
        target = resolveOption(options, option);
        if (opts?.expect && !target.label.toLowerCase().includes(opts.expect.toLowerCase())) target = undefined;
      } catch {
        // harmless: no such option there; the keys look at the screen again
        target = undefined;
      }
      if (target) {
        await deps.confirm?.();
        log(`→ answering ${target.index}. "${target.label}" via the runtime (no keystrokes)`);
        const ok = await runtime.answerDialog!(dialog, opts?.text ? { text: opts.text } : { label: target.label }).catch(() => /* harmless: the line below says it was not applied, and the keys are used */ false);
        if (ok) return { selected: target, closed: true };
      }
      log("runtime answer not applied — falling back to keystrokes");
    }
  }

  const modal = await deps.readModalOptions(crew);
  if (!modal || modal.options.length === 0) {
    throw new Error(
      `Crew '${name}' has no interactive option prompt visible right now — nothing to answer. ` +
        `Read its screen with 'squadrant crew read ${project} ${name}' to check its state.`,
    );
  }
  const options = modal.options;

  const target = resolveOption(options, option);
  if (opts?.expect && !target.label.toLowerCase().includes(opts.expect.toLowerCase())) {
    throw new Error(
      `Refusing: option ${target.index} is "${target.label}", which does not contain expected text "${opts.expect}". ` +
        `Option order is model-generated and can shift between renders — re-check with 'squadrant crew read ${project} ${name}'.\n` +
        `Visible options:\n${describeOptions(options)}`,
    );
  }

  await deps.confirm?.();
  const log = deps.log ?? (() => {});
  log(`→ selecting ${target.index}. "${target.label}"`);

  // Drive from wherever ❯ currently sits, not from row 1 — the highlighted
  // default is whatever the model rendered, not necessarily option 1.
  // #856: the axis comes from the detected dialog shape — claude's ❯ list moves
  // Up/Down, opencode's ⇆ permission bar moves Left/Right. Both confirm on Enter.
  const current = options.find((o) => o.highlighted) ?? options[0];
  const steps = target.index - current.index;
  const forwardKey = modal.axis === "horizontal" ? "Right" : "Down";
  const backwardKey = modal.axis === "horizontal" ? "Left" : "Up";
  const key = steps >= 0 ? forwardKey : backwardKey;
  for (let i = 0; i < Math.abs(steps); i++) {
    await runtime.sendKeyToPane(crew, key, FORCE);
  }

  if (opts?.text && FREE_TEXT_ROW.test(target.label)) {
    // #1223: claude's "Type something." row is an inline field once highlighted.
    // Enter on it while empty submits an empty answer ("Declined to answer"), and
    // the text then lands as a new prompt. Type the text first; Enter submits it.
    await runtime.pasteToPane(crew, opts.text, FORCE);
    await runtime.sendKeyToPane(crew, "Enter", FORCE);
  } else {
    await runtime.sendKeyToPane(crew, "Enter", FORCE);
    // Any other row (e.g. a permission "No, and tell Claude what to do differently"):
    // select it, then the text goes in as the next message.
    if (opts?.text) {
      await runtime.pasteToPane(crew, opts.text, FORCE);
      await runtime.sendKeyToPane(crew, "Enter", FORCE);
    }
  }

  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let after = await deps.readModalOptions(crew);
  for (let waited = 0; after !== null && waited < REDRAW_MS; waited += REDRAW_STEP_MS) {
    await sleep(REDRAW_STEP_MS);
    after = await deps.readModalOptions(crew);
  }
  return { selected: target, closed: after === null };
}
