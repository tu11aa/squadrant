// t73: a session the operator opened keeps its model and thinking level when squadrant restarts it as a captain, and is
// never weaker than Opus then. Read from its conversation at every start, so nothing is stored that could get old.
import { isThinkingLevel, modelWord, reportFault, tooWeakForCaptain, type ThinkingLevel } from "@squadrant/shared";
import { findTranscript, sessionModel } from "@squadrant/agents";

/** Without `thinking`: the captain's configured one. */
export interface RunsOn { model: string; thinking?: ThinkingLevel }

function found(sessionId: string, cwd: string): ReturnType<typeof sessionModel> {
  const file = findTranscript(sessionId, cwd);
  const on = file ? sessionModel(file) : null;
  if (file && !on) reportFault({ area: "captains", what: "the conversation file of a session does not say which model it runs on", once: "session-model" });
  return on;
}

/** What the session comes back on; undefined when its conversation does not say, and the configured model counts. */
export function captainRunsOn(sessionId: string | undefined, cwd: string): RunsOn | undefined {
  const on = sessionId ? found(sessionId, cwd) : null;
  if (!on) return undefined;
  // Its thinking level was chosen for the smaller model.
  if (tooWeakForCaptain(on.model)) return { model: "opus" };
  return { model: on.model, ...(on.effort && isThinkingLevel(on.effort) ? { thinking: on.effort } : {}) };
}

/** What the operator is told before the restart, when the model changes with it. */
export function captainChange(sessionId: string, cwd: string): string | undefined {
  const on = found(sessionId, cwd);
  return on && tooWeakForCaptain(on.model) ? `This session runs on ${modelWord(on.model)}; as a captain it comes back on Opus.` : undefined;
}
