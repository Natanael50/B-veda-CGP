type NoteSecretFields = { content: string; pinHash: string };

export function toNoteListDto<T extends NoteSecretFields>(note: T): Omit<T, "pinHash" | "content"> & { content: string; hasPin: boolean } {
  const { content, pinHash, ...metadata } = note;
  return { ...metadata, content: pinHash ? "" : content, hasPin: Boolean(pinHash) };
}

export function toUnlockedNoteDto<T extends NoteSecretFields>(note: T): Omit<T, "pinHash"> & { hasPin: boolean } {
  const { pinHash, ...safeNote } = note;
  return { ...safeNote, hasPin: Boolean(pinHash) };
}
