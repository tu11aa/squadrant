// #1336: the modules that declare a document folder, listed beside the dashboard panels.
import { plannerDocumentRoots } from "@squadrant/core";
import type { DocumentRootsExport } from "@squadrant/shared";

const MODULES: DocumentRootsExport[] = [plannerDocumentRoots];

export const documentRoots: DocumentRootsExport = (projects) => MODULES.flatMap((m) => m(projects));
