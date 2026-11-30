export const MAX_BATCH_RENAME_NAME_CHARS = 180;
export const MAX_BATCH_RENAME_NAME_BYTES = 255;

export type FileRenameNameValidation =
  | { ok: true; value: string }
  | { ok: false; message: string };

const INVALID_FILENAME_CHARACTERS = /[\\/<>:"|?*\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;
const WINDOWS_RESERVED_FILENAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

/** Canonicalize a proposed file name and reject unsafe or platform-hostile values. */
export function validateFileRenameName(input: string): FileRenameNameValidation {
  const value = input.normalize("NFC").trim();
  if (!value) return { ok: false, message: "Escribe un nombre para el archivo." };
  if (value === "." || value === "..") return { ok: false, message: "Ese nombre no está permitido." };
  if (INVALID_FILENAME_CHARACTERS.test(value)) {
    return { ok: false, message: "El nombre contiene separadores o caracteres no permitidos." };
  }
  if (value.endsWith(".")) return { ok: false, message: "El nombre no puede terminar en punto." };
  if (WINDOWS_RESERVED_FILENAME.test(value)) return { ok: false, message: "Ese nombre está reservado por el sistema." };
  if ([...value].length > MAX_BATCH_RENAME_NAME_CHARS) {
    return { ok: false, message: `El nombre no puede superar ${MAX_BATCH_RENAME_NAME_CHARS} caracteres.` };
  }
  if (new TextEncoder().encode(value).length > MAX_BATCH_RENAME_NAME_BYTES) {
    return { ok: false, message: "El nombre es demasiado largo para guardarse de forma segura." };
  }
  return { ok: true, value };
}

/** Compare names consistently across common case-insensitive file systems. */
export function fileRenameNameKey(name: string): string {
  return name.normalize("NFC").trim().toLowerCase();
}

/** Files in a folder share a name space; root files are separated by vault. */
export function fileRenameScopeKey(file: { folderId: string | null; vaultId: string | null }): string {
  return file.folderId ? `folder:${file.folderId}` : `root:${file.vaultId ?? "personal"}`;
}
