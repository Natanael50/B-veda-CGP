import type { Prisma } from "@prisma/client";

export const MAX_NOTE_VERSIONS = 50;

export type NoteVersionSource = {
  id: string;
  userId: string;
  title: string;
  content: string;
  tags: string;
};

export type NoteVersionablePatch = Partial<Pick<NoteVersionSource, "title" | "content" | "tags">>;

/** Only user-visible note text creates history; favorite, vault and PIN changes do not. */
export function hasVersionableNoteChange(note: NoteVersionSource, patch: NoteVersionablePatch): boolean {
  return (
    (patch.title !== undefined && patch.title !== note.title) ||
    (patch.content !== undefined && patch.content !== note.content) ||
    (patch.tags !== undefined && patch.tags !== note.tags)
  );
}

export function toNoteVersionData(note: NoteVersionSource) {
  return {
    noteId: note.id,
    userId: note.userId,
    title: note.title,
    content: note.content,
    tags: note.tags,
  };
}

export function nextNoteVersionNumber(current: number | null | undefined): number {
  if (current === undefined || current === null || !Number.isSafeInteger(current) || current < 0) return 1;
  if (current >= 2_147_483_647) throw new Error("note_version_sequence_limit");
  return current + 1;
}

/** Call inside the same transaction as the note mutation or restoration. */
export async function createNoteVersion(tx: Prisma.TransactionClient, note: NoteVersionSource) {
  const latest = await tx.noteVersion.findFirst({
    where: { noteId: note.id, userId: note.userId },
    orderBy: { versionNumber: "desc" },
    select: { versionNumber: true },
  });
  return tx.noteVersion.create({
    data: { ...toNoteVersionData(note), versionNumber: nextNoteVersionNumber(latest?.versionNumber) },
  });
}

/** The unique per-note sequence keeps retention deterministic; only rows beyond the cap are loaded. */
export async function pruneNoteVersions(tx: Prisma.TransactionClient, noteId: string, userId: string): Promise<void> {
  const excess = await tx.noteVersion.findMany({
    where: { noteId, userId },
    orderBy: { versionNumber: "desc" },
    skip: MAX_NOTE_VERSIONS,
    select: { id: true },
  });
  if (excess.length) {
    await tx.noteVersion.deleteMany({ where: { id: { in: excess.map((version) => version.id) }, noteId, userId } });
  }
}
