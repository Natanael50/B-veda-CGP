export const UPLOAD_FOLDER_PATH_MAX_LENGTH = 4096;
export const UPLOAD_FOLDER_PATH_MAX_DEPTH = 32;
export const UPLOAD_FOLDER_NAME_MAX_LENGTH = 120;

/**
 * Valida rutas de directorio como segmentos de nombre, nunca como rutas del sistema.
 * Devuelve los segmentos normalizados o null si la entrada podría escapar de su destino.
 */
export function parseUploadFolderPath(value: unknown): string[] | null {
  if (typeof value !== "string" || value.length === 0 || value.length > UPLOAD_FOLDER_PATH_MAX_LENGTH) return null;
  if (value.startsWith("/") || value.startsWith("\\") || /^[a-z]:/i.test(value)) return null;
  if (value.includes("\\") || /%(?:2f|5c)/i.test(value)) return null;

  const segments = value.split("/");
  if (segments.length > UPLOAD_FOLDER_PATH_MAX_DEPTH || segments.some((segment) => segment.length === 0)) return null;

  const normalized: string[] = [];
  for (const segment of segments) {
    let decoded = segment;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      // Los signos de porcentaje literales son nombres válidos; las formas ambiguas se rechazan abajo.
    }
    if (decoded === "." || decoded === ".." || decoded.includes("/") || decoded.includes("\\")) return null;
    if (/[\u0000-\u001f\u007f]/.test(decoded)) return null;
    const name = segment.trim();
    if (!name || Array.from(name).length > UPLOAD_FOLDER_NAME_MAX_LENGTH) return null;
    normalized.push(name);
  }
  return normalized;
}

export function isValidUploadFolderPath(value: string): boolean {
  return parseUploadFolderPath(value) !== null;
}

export type DirectoryUploadPathResult =
  | { ok: true; folderPath: string | null }
  | { ok: false; error: string };

/** Obtiene y valida el directorio de destino desde File.webkitRelativePath. */
export function getDirectoryUploadFolderPath(file: { name: string; webkitRelativePath?: string }): DirectoryUploadPathResult {
  const relativePath = file.webkitRelativePath ?? "";
  if (!relativePath) return { ok: true, folderPath: null };

  if (relativePath.length > UPLOAD_FOLDER_PATH_MAX_LENGTH || relativePath.startsWith("/") || relativePath.startsWith("\\") || /^[a-z]:/i.test(relativePath)) {
    return { ok: false, error: "La ruta relativa de un archivo no es válida." };
  }
  if (relativePath.includes("\\") || /%(?:2f|5c)/i.test(relativePath)) {
    return { ok: false, error: "La ruta contiene separadores no permitidos." };
  }
  const segments = relativePath.split("/");
  if (segments.length < 2 || segments.some((segment) => !segment)) {
    return { ok: false, error: "No se pudo identificar la carpeta de origen." };
  }

  const fileName = segments.pop();
  if (fileName !== file.name || !parseUploadFolderPath(segments.join("/"))) {
    return { ok: false, error: "La ruta de la carpeta contiene un nombre o segmento no válido." };
  }
  return { ok: true, folderPath: segments.map((segment) => segment.trim()).join("/") };
}
