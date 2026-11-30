import { open } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import yauzl, { type Entry, type ZipFile } from "yauzl";
import { validateFileRenameName } from "./file-rename";
import { parseUploadFolderPath } from "./upload-path";

export const ZIP_ARCHIVE_LIMITS = {
  compressedBytes: 100 * 1024 * 1024,
  entries: 200,
  fileBytes: 128 * 1024 * 1024,
  totalUncompressedBytes: 512 * 1024 * 1024,
  compressionRatio: 100,
} as const;

export class ZipArchiveError extends Error {
  constructor(message: string, readonly status = 422) {
    super(message);
    this.name = "ZipArchiveError";
  }
}

export type SafeZipEntry = {
  /** Ruta lógica validada; nunca se usa como ruta del sistema de archivos. */
  name: string;
  /** Ruta relativa del directorio dentro del ZIP, vacía para archivos en raíz. */
  folderPath: string;
  fileName: string;
  isDirectory: boolean;
  size: number;
  compressedSize: number;
  crc32: number;
  sourceName: string;
  archiveEntry: Entry;
};

export type OpenSafeZipArchive = {
  entries: SafeZipEntry[];
  files: SafeZipEntry[];
  totalUncompressedBytes: number;
  zipfile: ZipFile;
  close(): void;
};

const EOCD_SIGNATURE = 0x06054b50;
const ZIP64_SENTINEL_16 = 0xffff;
const ZIP64_SENTINEL_32 = 0xffffffff;
const MAX_ZIP_COMMENT_BYTES = 65_535;
const MAX_ZIP_NAME_BYTES = 4_096;
const MAX_FOLDER_DEPTH = 32;
const ENCRYPTION_FLAGS = 0x0001 | 0x0040 | 0x2000;
const UNIX_FILE_TYPE_MASK = 0o170000;
const UNIX_REGULAR_FILE = 0o100000;
const UNIX_DIRECTORY = 0o040000;
const UNIX_SYMLINK = 0o120000;

type ZipEnd = { entryCount: number; centralDirectoryOffset: number; centralDirectorySize: number; absoluteOffset: number };

async function readZipEndRecord(filePath: string, fileSize: number): Promise<ZipEnd> {
  if (!Number.isSafeInteger(fileSize) || fileSize < 22) throw new ZipArchiveError("El archivo no contiene una estructura ZIP completa.");
  const tailLength = Math.min(fileSize, 22 + MAX_ZIP_COMMENT_BYTES);
  const tail = Buffer.alloc(tailLength);
  const handle = await open(filePath, "r");
  try {
    const { bytesRead } = await handle.read(tail, 0, tailLength, fileSize - tailLength);
    if (bytesRead !== tailLength) throw new ZipArchiveError("No se pudo leer el directorio del ZIP.");
  } finally {
    await handle.close();
  }

  let recordIndex = -1;
  for (let index = tail.length - 22; index >= 0; index--) {
    if (tail.readUInt32LE(index) !== EOCD_SIGNATURE) continue;
    const commentLength = tail.readUInt16LE(index + 20);
    if (index + 22 + commentLength === tail.length) {
      recordIndex = index;
      break;
    }
  }
  if (recordIndex < 0) throw new ZipArchiveError("El ZIP está incompleto o tiene un comentario final inválido.");

  const diskNumber = tail.readUInt16LE(recordIndex + 4);
  const centralDirectoryDisk = tail.readUInt16LE(recordIndex + 6);
  const entriesOnDisk = tail.readUInt16LE(recordIndex + 8);
  const entryCount = tail.readUInt16LE(recordIndex + 10);
  const centralDirectorySize = tail.readUInt32LE(recordIndex + 12);
  const centralDirectoryOffset = tail.readUInt32LE(recordIndex + 16);
  if (diskNumber !== 0 || centralDirectoryDisk !== 0 || entriesOnDisk !== entryCount) {
    throw new ZipArchiveError("No se admiten ZIP divididos en varios volúmenes.");
  }
  if (
    entriesOnDisk === ZIP64_SENTINEL_16 || entryCount === ZIP64_SENTINEL_16 ||
    centralDirectorySize === ZIP64_SENTINEL_32 || centralDirectoryOffset === ZIP64_SENTINEL_32
  ) {
    throw new ZipArchiveError("Este visor seguro no admite estructuras ZIP64.", 415);
  }
  if (entryCount > ZIP_ARCHIVE_LIMITS.entries) {
    throw new ZipArchiveError(`El ZIP supera el límite de ${ZIP_ARCHIVE_LIMITS.entries} entradas.`, 413);
  }

  const absoluteOffset = fileSize - tailLength + recordIndex;
  if (centralDirectoryOffset + centralDirectorySize > absoluteOffset) {
    throw new ZipArchiveError("El directorio central del ZIP está fuera de sus límites.");
  }
  return { entryCount, centralDirectoryOffset, centralDirectorySize, absoluteOffset };
}

function validateSegment(segment: string, isFileName: boolean): string {
  if (!segment || segment === "." || segment === ".." || /[\u0000-\u001f\u007f-\u009f]/u.test(segment)) {
    throw new ZipArchiveError("El ZIP contiene un nombre de archivo o carpeta no permitido.");
  }
  if (segment.includes("/") || segment.includes("\\") || /%(?:2f|5c)/i.test(segment)) {
    throw new ZipArchiveError("El ZIP contiene separadores ambiguos en un nombre.");
  }
  let decoded = segment;
  try { decoded = decodeURIComponent(segment); } catch { /* Los porcentajes literales son nombres válidos. */ }
  if (decoded === "." || decoded === ".." || decoded.includes("/") || decoded.includes("\\") || /[\u0000-\u001f\u007f-\u009f]/u.test(decoded)) {
    throw new ZipArchiveError("El ZIP contiene una ruta codificada no permitida.");
  }

  if (isFileName) {
    const result = validateFileRenameName(segment);
    if (!result.ok) throw new ZipArchiveError("El ZIP contiene un nombre de archivo que no se puede guardar de forma segura.");
    return result.value;
  }

  const parsed = parseUploadFolderPath(segment);
  if (!parsed || parsed.length !== 1) throw new ZipArchiveError("El ZIP contiene un nombre de carpeta no válido.");
  return parsed[0];
}

function validateEntryPath(entry: Entry): { name: string; folderPath: string; fileName: string; isDirectory: boolean } {
  const original = entry.fileName;
  const nameBytes = Buffer.byteLength(original, "utf8");
  if (!original || nameBytes > MAX_ZIP_NAME_BYTES || original.startsWith("/") || /^[a-z]:/i.test(original)) {
    throw new ZipArchiveError("El ZIP contiene una ruta absoluta o demasiado larga.");
  }
  if (original.includes("\\") || /%(?:2f|5c)/i.test(original) || /[\u0000-\u001f\u007f-\u009f]/u.test(original)) {
    throw new ZipArchiveError("El ZIP contiene separadores o caracteres de control no permitidos.");
  }

  const hostSystem = (entry.versionMadeBy >>> 8) & 0xff;
  const unixMode = (entry.externalFileAttributes >>> 16) & 0xffff;
  const unixType = hostSystem === 3 || hostSystem === 19 ? unixMode & UNIX_FILE_TYPE_MASK : 0;
  if (unixType === UNIX_SYMLINK) throw new ZipArchiveError("El ZIP contiene un enlace simbólico; se rechazó por seguridad.", 415);
  if (unixType && unixType !== UNIX_REGULAR_FILE && unixType !== UNIX_DIRECTORY) {
    throw new ZipArchiveError("El ZIP contiene un tipo de archivo especial no admitido.", 415);
  }

  const trailingSlash = original.endsWith("/");
  const dosDirectory = (entry.externalFileAttributes & 0x10) !== 0;
  const isDirectory = trailingSlash || dosDirectory || unixType === UNIX_DIRECTORY;
  if (unixType === UNIX_REGULAR_FILE && isDirectory) {
    throw new ZipArchiveError("La estructura del ZIP tiene metadatos de directorio contradictorios.");
  }
  const rawPath = trailingSlash ? original.slice(0, -1) : original;
  if (!rawPath || rawPath.endsWith("/")) throw new ZipArchiveError("El ZIP contiene una ruta de carpeta vacía o ambigua.");
  const rawSegments = rawPath.split("/");
  if (rawSegments.length > MAX_FOLDER_DEPTH + 1 || rawSegments.some((segment) => !segment)) {
    throw new ZipArchiveError("El ZIP contiene una ruta vacía o demasiado profunda.", 413);
  }

  const directorySegments = isDirectory ? rawSegments : rawSegments.slice(0, -1);
  const validatedDirectories: string[] = [];
  for (const segment of directorySegments) validatedDirectories.push(validateSegment(segment, false));
  const fileName = isDirectory ? validateSegment(rawSegments[rawSegments.length - 1], false) : validateSegment(rawSegments[rawSegments.length - 1], true);
  const folderPath = validatedDirectories.join("/");
  const name = [...validatedDirectories, fileName].join("/");
  return { name: isDirectory ? `${name}/` : name, folderPath, fileName, isDirectory };
}

function validateEntryKindAndSizes(entry: Entry, isDirectory: boolean): void {
  if ((entry.generalPurposeBitFlag & ENCRYPTION_FLAGS) !== 0 || entry.isEncrypted()) {
    throw new ZipArchiveError("No se admiten archivos ZIP cifrados.", 415);
  }
  if (entry.compressionMethod !== 0 && entry.compressionMethod !== 8) {
    throw new ZipArchiveError("El ZIP usa un método de compresión no admitido.", 415);
  }
  if (!Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize < 0 || !Number.isSafeInteger(entry.compressedSize) || entry.compressedSize < 0) {
    throw new ZipArchiveError("El ZIP contiene tamaños inválidos.");
  }
  if (isDirectory) {
    if (entry.uncompressedSize !== 0 || entry.compressedSize !== 0) throw new ZipArchiveError("El ZIP contiene datos dentro de una entrada de carpeta.");
    return;
  }
  if (entry.uncompressedSize > ZIP_ARCHIVE_LIMITS.fileBytes) {
    throw new ZipArchiveError("Un archivo del ZIP supera el límite de 128 MiB.", 413);
  }
  if (entry.compressedSize === 0 && entry.uncompressedSize > 0) throw new ZipArchiveError("El ZIP declara un archivo expandido sin datos comprimidos.");
  if (entry.compressedSize > 0 && entry.uncompressedSize / entry.compressedSize > ZIP_ARCHIVE_LIMITS.compressionRatio) {
    throw new ZipArchiveError("El ZIP supera el ratio de compresión seguro de 100:1.", 413);
  }
}

function checkPathCollisions(entries: SafeZipEntry[], next: SafeZipEntry): void {
  const key = next.name.replace(/\/$/, "").toLocaleLowerCase("en-US");
  const paths = new Map(entries.map((entry) => [entry.name.replace(/\/$/, "").toLocaleLowerCase("en-US"), entry.isDirectory ? "directory" : "file"] as const));
  const segments = key.split("/");
  for (let index = 1; index < segments.length; index++) {
    const ancestor = segments.slice(0, index).join("/");
    if (paths.get(ancestor) === "file") throw new ZipArchiveError("El ZIP mezcla un archivo con una carpeta de la misma ruta.");
  }
  const existingKind = paths.get(key);
  const nextKind = next.isDirectory ? "directory" : "file";
  if (existingKind && existingKind !== nextKind) throw new ZipArchiveError("El ZIP mezcla un archivo con una carpeta de la misma ruta.");
  if (existingKind && nextKind === "file") throw new ZipArchiveError("El ZIP contiene nombres de archivo duplicados.");
  if (existingKind && nextKind === "directory") throw new ZipArchiveError("El ZIP contiene entradas de carpeta duplicadas.");
  for (const [existingPath, kind] of paths) {
    if (kind === "file" && existingPath.startsWith(`${key}/`)) throw new ZipArchiveError("El ZIP mezcla un archivo con una carpeta de la misma ruta.");
  }
}

export async function openSafeZipArchive(filePath: string): Promise<OpenSafeZipArchive> {
  const fileStat = await import("node:fs/promises").then(({ stat }) => stat(filePath));
  if (fileStat.size > ZIP_ARCHIVE_LIMITS.compressedBytes) {
    throw new ZipArchiveError("El ZIP supera el límite comprimido de 100 MiB.", 413);
  }
  const zipEnd = await readZipEndRecord(filePath, fileStat.size);
  let zipfile: ZipFile;
  try {
    zipfile = await yauzl.openPromise(filePath, {
      autoClose: false,
      lazyEntries: true,
      decodeStrings: true,
      validateEntrySizes: true,
      strictFileNames: true,
    });
  } catch {
    throw new ZipArchiveError("El ZIP está dañado o su estructura no es compatible.");
  }

  try {
    if (zipfile.entryCount !== zipEnd.entryCount) throw new ZipArchiveError("El número de entradas del ZIP no coincide con su directorio.");
    const entries: SafeZipEntry[] = [];
    const files: SafeZipEntry[] = [];
    let totalUncompressedBytes = 0;
    for await (const archiveEntry of zipfile.eachEntry()) {
      if (entries.length >= ZIP_ARCHIVE_LIMITS.entries) throw new ZipArchiveError("El ZIP supera el límite de entradas.", 413);
      const safePath = validateEntryPath(archiveEntry);
      validateEntryKindAndSizes(archiveEntry, safePath.isDirectory);
      if (!safePath.isDirectory) {
        totalUncompressedBytes += archiveEntry.uncompressedSize;
        if (!Number.isSafeInteger(totalUncompressedBytes) || totalUncompressedBytes > ZIP_ARCHIVE_LIMITS.totalUncompressedBytes) {
          throw new ZipArchiveError("El ZIP supera el límite total expandido de 512 MiB.", 413);
        }
      }
      const safeEntry: SafeZipEntry = {
        ...safePath,
        size: archiveEntry.uncompressedSize,
        compressedSize: archiveEntry.compressedSize,
        crc32: archiveEntry.crc32 >>> 0,
        sourceName: archiveEntry.fileName,
        archiveEntry,
      };
      checkPathCollisions(entries, safeEntry);
      entries.push(safeEntry);
      if (!safeEntry.isDirectory) files.push(safeEntry);
    }
    if (entries.length !== zipEnd.entryCount) throw new ZipArchiveError("El ZIP está incompleto o su directorio central no es consistente.");
    return {
      entries,
      files,
      totalUncompressedBytes,
      zipfile,
      close: () => zipfile.close(),
    };
  } catch (error) {
    zipfile.close();
    if (error instanceof ZipArchiveError) throw error;
    throw new ZipArchiveError("El ZIP está dañado o no se pudo analizar de forma segura.");
  }
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < table.length; index++) {
    let value = index;
    for (let bit = 0; bit < 8; bit++) value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) : value >>> 1;
    table[index] = value >>> 0;
  }
  return table;
})();

export async function writeSafeZipEntry(zipfile: ZipFile, entry: SafeZipEntry, destination: string, totalCounter: { bytes: number }): Promise<void> {
  const destinationResolved = path.resolve(destination);
  const maxFileBytes = ZIP_ARCHIVE_LIMITS.fileBytes;
  let bytesWritten = 0;
  let crc = 0xffffffff;
  const meter = new Transform({
    transform(chunk: Buffer | string, _encoding, callback) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytesWritten += bytes.length;
      totalCounter.bytes += bytes.length;
      if (bytesWritten > entry.size || bytesWritten > maxFileBytes || totalCounter.bytes > ZIP_ARCHIVE_LIMITS.totalUncompressedBytes) {
        callback(new ZipArchiveError("La descompresión superó los límites de tamaño permitidos.", 413));
        return;
      }
      for (const byte of bytes) crc = CRC32_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
      callback(null, bytes);
    },
  });

  try {
    const readStream = await zipfile.openReadStreamPromise(entry.archiveEntry);
    const output = createWriteStream(destinationResolved, { flags: "wx", mode: 0o600 });
    await pipeline(readStream, meter, output);
    const syncHandle = await open(destinationResolved, "r+");
    try { await syncHandle.sync(); } finally { await syncHandle.close(); }
    if (bytesWritten !== entry.size) throw new ZipArchiveError("El tamaño descomprimido no coincide con los metadatos del ZIP.");
    if (((crc ^ 0xffffffff) >>> 0) !== entry.crc32) throw new ZipArchiveError("La verificación CRC-32 de una entrada ZIP falló.");
  } catch (error) {
    const { unlink } = await import("node:fs/promises");
    await unlink(destinationResolved).catch(() => {});
    if (error instanceof ZipArchiveError) throw error;
    throw new ZipArchiveError("No se pudo descomprimir una entrada ZIP de forma segura.");
  }
}
