// src/control/interfaces.ts
// Driver-seam interfaces: the contracts that squadrantd's driver-agnostic core depends on.
// Concrete implementations (CodexInteractiveDriver, OpencodeSseBridge, CmuxEventsBridge,
// DaemonCmux) live in the root package host and implement these structurally.
import type { PaneRef } from "@squadrant/shared";

/** Interactive agent runtime driver (codex/claude/opencode thread ops). */
export interface AgentDriver {
  dispatch: (rec: any) => Promise<void>;
  reattach: (rec: any) => Promise<void>;
  /** Resolves when the whole turn is over; `onTaken` runs when the agent accepted the text. */
  say: (taskId: string, text: string, onTaken?: () => void) => Promise<void>;
  steer: (taskId: string, text: string) => Promise<void>;
  interrupt: (taskId: string) => Promise<void>;
  /** `requestId`: the request this answers; refused when it is no longer the open one. */
  answer: (taskId: string, payload: unknown, requestId?: number) => Promise<void>;
  /** The agent waits for an answer (an approval, a question): until then it reads nothing that is said to it. */
  asks: (taskId: string) => boolean;
  close: (taskId: string) => Promise<void>;
  /** Tear down any long-lived child process (e.g. codex app-server) on daemon stop. */
  stop?: () => void;
}

/** Opencode SSE bridge seam (start/stop per-crew subscription + approve/deny). */
export interface OpencodeBridge {
  start: (o: { taskId: string; port: number }) => void;
  stop: (taskId: string) => void;
  /** CP3: POST the captain's approve/deny decision to the crew's server. */
  answer: (taskId: string, decision: "approve" | "deny") => Promise<boolean>;
}

/** cmux native-events subscription seam (single global start/stop). */
export interface CmuxEventsBridge {
  start: () => void;
  stop: () => void;
}

/** DaemonCmux read-only subset used by direct crew-pane probes. */
export interface DirectCmuxReader {
  findWorkspaceId(name: string | readonly string[]): Promise<string | null>;
  listSurfaces(wsId: string): Promise<PaneRef[]>;
  readPaneScreen(pane: PaneRef): Promise<string | null>;
}

/** Full DaemonCmux seam: send (delivery loop) + read (pane probes). DaemonCmux in root implements this. */
export interface DaemonSurfaceDriver extends DirectCmuxReader {
  findWorkspaceId(name: string | readonly string[]): Promise<string | null>;
  listSurfaces(wsId: string): Promise<PaneRef[]>;
  /** opts.agent selects the input-box grammar at the workspaces layer (#786);
   *  "opencode" uses the agent-appropriate gate, anything else the claude path. */
  send: (surface: PaneRef, text: string, opts?: { probe?: boolean; agent?: string }) => Promise<void>;
  readPaneScreen(pane: PaneRef): Promise<string | null>;
}
