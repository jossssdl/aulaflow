import type { ImportSession } from "@/lib/imports/import-types";

const drafts = new Map<string, ImportSession>();

export function saveImportDraft(session: ImportSession) {
  drafts.set(session.id, session);
}

export function getImportDraft(id: string) {
  return drafts.get(id) ?? null;
}
