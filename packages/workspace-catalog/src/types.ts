// Shapes shared by every module of the catalog. Times are ISO 8601 strings.
export type Status = "current" | "superseded" | "expired" | "deleted";
export type Mode = "managed" | "linked" | "url";
export type Unit = "file" | "folder" | "url";
export type EventType = "created" | "updated" | "moved" | "superseded" | "closed" | "snapshot"
  | "expired" | "missing" | "found" | "reclassified" | "deleted";

export interface Item {
  id: string;
  kind: string;
  project: string;
  title: string;
  /** An absolute path or a URL. */
  location: string;
  /** managed = under the workspace root, the only mode sweep may delete. */
  mode: Mode;
  unit: Unit;
  hash: string | null;
  size: number | null;
  status: Status;
  missing: boolean;
  /** True while nobody has classified it. */
  inbox: boolean;
  supersedes: string | null;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  meta: Record<string, string>;
}

export interface CatalogEvent {
  seq: number;
  item: string;
  type: EventType;
  at: string;
  by: string;
  detail: Record<string, unknown>;
}

export interface ItemFilter {
  kind?: string;
  project?: string;
  status?: Status[];
  inbox?: boolean;
  missing?: boolean;
}
