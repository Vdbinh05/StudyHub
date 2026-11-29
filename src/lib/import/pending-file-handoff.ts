/**
 * Client-side in-memory handoff for one or more `File` objects picked on `/import` (`ImportHubView`)
 * so `/sets/[id]/import` (`ImportWizard`) can auto-parse them on mount without forcing
 * the student to pick the same files twice (`V32-038` / `RU-13` / V3.3 batch handoff).
 */

interface PendingImportFilesEntry {
  studySetId: string;
  files: File[];
  createdAt: number;
}

const PENDING_FILE_TTL_MS = 5 * 60 * 1000;

let pendingEntry: PendingImportFilesEntry | null = null;

/**
 * Stores one or more pending import files for `studySetId` with a 5-minute TTL.
 */
export function setPendingImportFiles(studySetId: string, files: File[]): void {
  if (!studySetId) return;
  if (files.length === 0) {
    if (pendingEntry?.studySetId === studySetId) {
      pendingEntry = null;
    }
    return;
  }
  pendingEntry = {
    studySetId,
    files: [...files],
    createdAt: Date.now(),
  };
}

export function setPendingImportFile(studySetId: string, file: File): void {
  setPendingImportFiles(studySetId, [file]);
}

/**
 * Consumes and clears the pending files for `studySetId` if they exist and have not expired.
 */
export function consumePendingImportFiles(studySetId: string): File[] {
  if (!pendingEntry) return [];
  if (Date.now() - pendingEntry.createdAt > PENDING_FILE_TTL_MS) {
    pendingEntry = null;
    return [];
  }
  if (pendingEntry.studySetId !== studySetId) {
    return [];
  }
  const { files } = pendingEntry;
  pendingEntry = null;
  return files;
}

/**
 * Consumes and clears the pending file for `studySetId` if it exists and has not expired.
 */
export function consumePendingImportFile(studySetId: string): File | null {
  const files = consumePendingImportFiles(studySetId);
  return files[0] ?? null;
}

export function clearPendingImportFile(): void {
  pendingEntry = null;
}
