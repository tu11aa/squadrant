export interface SourceEvent {
  id: string;
  topic: string;
  kind: string;
  summary: string;
  subject?: string;
  url?: string;
  occurredAt?: string;
}

export interface PoolEvent extends SourceEvent {
  seq: number;
  source: string;
  /** ISO time, stamped on append. */
  at: string;
}

export interface SourceError {
  topic?: string;
  message: string;
  kind?: "rate_limit";
  retryAfter?: string;
}

export interface ReactorSource {
  id: string;
  /** Human label, e.g. "GitHub". */
  label: string;
  poll(input: {
    topics: string[];
    live: string[];
    state: unknown;
  }): Promise<{ events: SourceEvent[]; state: unknown; errors?: SourceError[] }>;
}

export interface ProjectCursor {
  acked: Record<string, number>;
  /** Key is "<source>:<topic>". */
  since: Record<string, number>;
  pending?: { mailboxSeq: number; upTo: Record<string, number> };
}
