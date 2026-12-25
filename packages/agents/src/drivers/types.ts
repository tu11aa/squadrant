import type { ThinkingLevel } from "@squadrant/shared";

export type AgentCapability =
  | "teams"
  | "json_output"
  | "sandbox"
  | "model_routing"
  | "skills"
  | "auto_approve"
  | "streaming"
  | "prompt_file"
  // #667: runtime control over the agent's own native API. Tiered, NOT reduced to
  // the intersection of the two agents — designing to the common denominator would
  // discard opencode's most valuable endpoints.
  | "control_send"      // T0 — deliver a message into a live session
  | "control_observe"   // T1 — read liveness / status
  | "control_interact"; // T2 — approvals, questions, interrupt (opencode only)

export type Role = "command" | "captain" | "crew" | "exploration" | "side";

export interface AgentProbeResult {
  installed: boolean;
  version: string;
  capabilities: AgentCapability[];
}

export interface SpawnOptions {
  prompt: string;
  workdir: string;
  role: Role;
  model?: string;
  // Per-role thinking level → claude's `--effort <level>`. Only the claude
  // driver reads this; no other agent CLI accepts the flag. Absent ⇒ flag
  // omitted ⇒ the agent's own default effort.
  thinking?: ThinkingLevel;
  autoApprove?: boolean;
  jsonOutput?: boolean;
  promptFile?: string;
  // Claude's --permission-mode value (e.g. "acceptEdits", "plan", "default").
  // "acceptEdits" auto-accepts file edits while still prompting for risky ops
  // (Bash, etc.) — the semi-automatic gate used for cheaper-model crews. If
  // autoApprove is also set, --dangerously-skip-permissions supersedes this.
  permissionMode?: string;
  // Interactive crew sessions: drivers should NOT bake the prompt into the
  // command (no `-p`). Caller will deliver the prompt via runtime.send after
  // the CLI is ready, so the session stays alive between turns.
  interactive?: boolean;
  // TCP port for an agent's embedded HTTP server. Opencode interactive crews
  // launch as `opencode --port <N>` so the daemon's SSE bridge can subscribe
  // to the crew's /event stream for reliable turn-end detection.
  port?: number;
  // opencode: an explicit session to resume (`--session <id>`). Absent ⇒ a fresh
  // session. `-c` is deliberately NOT used — inside one repo it resumes the newest
  // session project-wide, so a crew worktree session can win (spec §2 test 9).
  // claude: the pre-generated id for a fresh session (`--session-id <id>`).
  sessionId?: string;
  // claude: reopen this recorded session (`--resume <id>`) instead of starting one;
  // wins over sessionId (#1064 crew resume, #1065 side resume).
  resumeSessionId?: string;
  // claude, with resumeSessionId: take the role file given now. Without it Claude Code reuses the conversation's
  // first system prompt and the role is ignored until the next compact (#1298 spike).
  freshSystemPrompt?: boolean;
  // claude: file whose contents become the positional prompt at launch, expanded
  // by the pane's shell (`"$(cat <file>)"`) so the first turn is a real user turn
  // with no paste/quoting limits. Absent ⇒ no positional prompt (today's shape).
  initPromptFile?: string;
  // claude: extra dirs the session may read without a permission prompt (`--add-dir`).
  addDirs?: string[];
  // #667 slice 3: claude's UDS session inbox path. Naming it at spawn is what
  // lets the daemon address the session without reverse-engineering the
  // pid-derived default. Absent ⇒ flag omitted ⇒ no behaviour change.
  messagingSocketPath?: string;
  // #708: claude's `-n, --name` flag. Absent ⇒ flag omitted ⇒ Claude Code
  // falls back to its own cwd-derived default, same as today. Only the claude
  // driver reads this — other drivers ignore it, `-n` is claude-only.
  sessionName?: string;
  // Per-invocation settings file (Claude's --settings flag). The
  // daemon-supervised claude crew spawn writes a per-crew settings.json
  // containing the squadrant Stop hook and passes the path here so the hook
  // is scoped to this session only (no global ~/.claude/settings.json edit).
  settingsPath?: string;
}

export interface AgentResult {
  status: "success" | "error" | "timeout";
  output: string;
  filesChanged?: string[];
}

/**
 * #669: one live agent session, normalized across agents.
 *
 * The shape is the one squadrant already models in its task/liveness records —
 * not a speculative abstraction. `address` is the agent's native control
 * address (claude: UDS socket path; opencode: loopback HTTP origin).
 */
export interface AgentSession {
  /** Stable session id (claude `sessionId` / opencode `ses_…`). */
  id: string;
  pid?: number;
  cwd?: string;
  /** Agent-reported, reconciled: idle|busy|shell|waiting|unknown|stale|recorded. */
  status: string;
  /** claude: UDS socket path; opencode: http://127.0.0.1:<port>. */
  address?: string;
  /** Squadrant project, when the source can name one (opencode captain records). */
  project?: string;
}

export interface AgentDriver {
  name: string;
  templateSuffix: string;

  probe(): Promise<AgentProbeResult>;
  buildCommand(opts: SpawnOptions): string;
  parseOutput(raw: string): AgentResult;
  stop(pid: number): Promise<void>;

  /**
   * #669: read-only introspection of this agent's live sessions. Optional —
   * an agent that cannot enumerate its sessions omits it and is reported as
   * "unsupported". Pure read; never delivers or mutates state.
   */
  listSessions?(): Promise<AgentSession[]>;
}

export interface RoleRequirements {
  required: AgentCapability[];
  preferred: AgentCapability[];
}

export const ROLE_REQUIREMENTS: Record<Role, RoleRequirements> = {
  command:     { required: ["auto_approve"], preferred: ["teams", "json_output"] },
  captain:     { required: ["auto_approve"], preferred: ["teams", "model_routing", "skills"] },
  crew:        { required: ["auto_approve"], preferred: ["json_output", "sandbox"] },
  exploration: { required: ["auto_approve"], preferred: [] },
  side:        { required: ["auto_approve"], preferred: ["skills"] },
};
