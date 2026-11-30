export const MAX_WATERMARK_EXPORT_BYTES = 20 * 1024 * 1024;
const MAX_WATERMARK_EXPORT_PIXELS = 40_000_000;
const MAX_WATERMARK_TEXT_LENGTH = 64;

const WATERMARK_FORMATS = {
  "image/jpeg": { extension: "jpg", quality: 0.92 },
  "image/png": { extension: "png", quality: undefined },
  "image/webp": { extension: "webp", quality: 0.92 },
} as const;

export type WatermarkMimeType = keyof typeof WATERMARK_FORMATS;
export type WatermarkExportCopy = { blob: Blob; fileName: string; mimeType: WatermarkMimeType };
export type WatermarkRenderer = (
  source: Blob,
  mimeType: WatermarkMimeType,
  text: string,
  signal?: AbortSignal,
) => Promise<Blob>;

export function normalizeWatermarkMimeType(mimeType: string): string {
  return mimeType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
}

export function isSupportedWatermarkMimeType(mimeType: string): mimeType is WatermarkMimeType {
  return Object.hasOwn(WATERMARK_FORMATS, normalizeWatermarkMimeType(mimeType));
}

export function validateWatermarkExportInput(
  fileName: string,
  mimeType: string,
  size: number,
): WatermarkMimeType {
  const normalizedMimeType = normalizeWatermarkMimeType(mimeType);
  const extension = fileName.trim().toLowerCase().match(/\.([^.\\/]+)$/)?.[1] ?? "";

  if (["svg", "html", "htm", "pdf"].includes(extension)) {
    throw new Error("No se exportan SVG, HTML ni PDF como imágenes con marca de agua.");
  }
  if (!isSupportedWatermarkMimeType(normalizedMimeType)) {
    throw new Error("Solo se admiten imágenes raster JPEG, PNG o WebP. SVG, GIF y otros formatos no están admitidos.");
  }
  if (!Number.isSafeInteger(size) || size <= 0) {
    throw new Error("El archivo está vacío o su tamaño no es válido.");
  }
  if (size > MAX_WATERMARK_EXPORT_BYTES) {
    throw new Error(`La copia con marca de agua admite imágenes de hasta ${formatByteLimit(MAX_WATERMARK_EXPORT_BYTES)}.`);
  }
  return normalizedMimeType;
}

export function makeWatermarkExportFileName(fileName: string, mimeType: WatermarkMimeType): string {
  const safeSourceName = fileName.replace(/\\/g, "/").split("/").pop() || "imagen";
  const baseName = safeSourceName.replace(/\.[^.]+$/, "")
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "-")
    .trim()
    .slice(0, 140) || "imagen";
  const extension = WATERMARK_FORMATS[mimeType].extension;
  return `${baseName}-con-marca-de-agua.${extension}`;
}

export async function createWatermarkedImageCopy(
  source: Blob,
  fileName: string,
  mimeType: string,
  watermarkText: string,
  options: { signal?: AbortSignal; render?: WatermarkRenderer } = {},
): Promise<WatermarkExportCopy> {
  const validatedMimeType = validateWatermarkExportInput(fileName, mimeType, source.size);
  const normalizedText = watermarkText.trim();
  if (!normalizedText) throw new Error("Escribe el texto que llevará la marca de agua.");
  if (normalizedText.length > MAX_WATERMARK_TEXT_LENGTH) {
    throw new Error(`La marca de agua admite hasta ${MAX_WATERMARK_TEXT_LENGTH} caracteres.`);
  }

  throwIfAborted(options.signal);
  if (!await hasExpectedRasterSignature(source, validatedMimeType)) {
    throw new Error("El contenido no coincide con el tipo de imagen declarado; no se generó ninguna copia.");
  }
  throwIfAborted(options.signal);

  const render = options.render ?? renderWatermarkInBrowser;
  const output = await render(source, validatedMimeType, normalizedText, options.signal);
  throwIfAborted(options.signal);
  if (output.size <= 0 || normalizeWatermarkMimeType(output.type) !== validatedMimeType) {
    throw new Error("El navegador no pudo crear una copia válida en el formato original.");
  }

  return {
    blob: output,
    fileName: makeWatermarkExportFileName(fileName, validatedMimeType),
    mimeType: validatedMimeType,
  };
}

async function hasExpectedRasterSignature(source: Blob, mimeType: WatermarkMimeType): Promise<boolean> {
  const bytes = new Uint8Array(await source.slice(0, 12).arrayBuffer());
  if (mimeType === "image/png") {
    return bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte);
  }
  if (mimeType === "image/jpeg") {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  return bytes.length >= 12 &&
    ascii(bytes, 0, 4) === "RIFF" &&
    ascii(bytes, 8, 4) === "WEBP";
}

function ascii(bytes: Uint8Array, start: number, length: number): string {
  return String.fromCharCode(...bytes.slice(start, start + length));
}

async function renderWatermarkInBrowser(
  source: Blob,
  mimeType: WatermarkMimeType,
  text: string,
  signal?: AbortSignal,
): Promise<Blob> {
  if (typeof createImageBitmap !== "function" || typeof document === "undefined") {
    throw new Error("La exportación con marca de agua no está disponible en este navegador.");
  }

  throwIfAborted(signal);
  const bitmap = await createImageBitmap(source);
  try {
    throwIfAborted(signal);
    if (bitmap.width < 1 || bitmap.height < 1 || bitmap.width * bitmap.height > MAX_WATERMARK_EXPORT_PIXELS) {
      throw new Error("La imagen tiene dimensiones demasiado grandes para procesarla con seguridad en el navegador.");
    }

    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("No se pudo preparar el lienzo de imagen.");

    context.drawImage(bitmap, 0, 0);
    drawWatermark(context, text, bitmap.width, bitmap.height);
    throwIfAborted(signal);

    const format = WATERMARK_FORMATS[mimeType];
    const output = await canvasToBlob(canvas, mimeType, format.quality);
    throwIfAborted(signal);
    return output;
  } finally {
    bitmap.close();
  }
}

function drawWatermark(context: CanvasRenderingContext2D, text: string, width: number, height: number): void {
  const margin = Math.max(12, Math.round(Math.min(width, height) * 0.035));
  const paddingX = Math.max(8, Math.round(Math.min(width, height) * 0.018));
  const paddingY = Math.max(6, Math.round(paddingX * 0.65));
  const maximumTextWidth = Math.max(1, width - margin * 2 - paddingX * 2);
  let fontSize = Math.max(10, Math.min(56, Math.round(Math.min(width, height) * 0.045)));

  context.save();
  context.textAlign = "right";
  context.textBaseline = "bottom";
  context.font = `600 ${fontSize}px system-ui, sans-serif`;
  while (context.measureText(text).width > maximumTextWidth && fontSize > 10) {
    fontSize -= 1;
    context.font = `600 ${fontSize}px system-ui, sans-serif`;
  }

  const measuredWidth = Math.min(context.measureText(text).width, maximumTextWidth);
  const boxWidth = measuredWidth + paddingX * 2;
  const boxHeight = fontSize + paddingY * 2;
  const boxX = Math.max(0, width - margin - boxWidth);
  const boxY = Math.max(0, height - margin - boxHeight);
  context.fillStyle = "rgba(0, 0, 0, 0.55)";
  context.fillRect(boxX, boxY, boxWidth, boxHeight);
  context.fillStyle = "#ffffff";
  context.font = `600 ${fontSize}px system-ui, sans-serif`;
  context.fillText(text, width - margin - paddingX, height - margin - paddingY, maximumTextWidth);
  context.restore();
}

function canvasToBlob(canvas: HTMLCanvasElement, mimeType: WatermarkMimeType, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error("El navegador no pudo codificar la copia de imagen."));
        return;
      }
      resolve(blob);
    }, mimeType, quality);
  });
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException("Exportación cancelada.", "AbortError");
}

function formatByteLimit(bytes: number): string {
  return `${Math.floor(bytes / (1024 * 1024))} MiB`;
}
