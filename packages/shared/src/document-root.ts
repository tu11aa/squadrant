// #1336: a folder of documents a module owns. A module exports a DocumentRootsExport; the CLI host lists them
// beside the workspace panel and the workspace catalog reads them next to the roots of kinds.yaml. The catalog
// only reads there: nothing in such a folder is moved or deleted.
export interface DocumentRoot {
  path: string;
  project: string;
  /** The badge the Documents page shows. */
  from: string;
  /** Which file is which kind; match is a pattern from `path` on, the first match wins. Other files are left out. */
  files: { match: string; kind: string }[];
}

export type DocumentRootsExport = (projects: string[]) => DocumentRoot[];
