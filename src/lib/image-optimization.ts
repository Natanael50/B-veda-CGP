export type ImageOptimizationChoice = "original" | "optimized";
export type ImageOptimizationReason = "unsupported" | "no-savings" | "failed";

export type ImageOptimizationResult = {
  status: "optimized" | "unchanged";
  originalFile: File;
  optimizedFile: File | null;
  originalBytes: number;
  encodedBytes: number | null;
  savedBytes: number;
  savingsPercent: number;
  reason?: ImageOptimizationReason;
};

export type ImageEncoder = (
  file: File,
  preferredMimeType: "image/webp",
  fallbackMimeType: "image/jpeg" | "image/png",
  quality: number,
) => Promise<Blob>;

const SOURCE_MIME_TYPES = new Set(["image/jpeg", "image/png"]);
const QUALITY = 0.88;

export function isLocallyOptimizableImage(file: Pick<File, "type">): boolean {
  return SOURCE_MIME_TYPES.has(file.type.toLowerCase());
}

function unchanged(
  originalFile: File,
  reason: ImageOptimizationReason,
  encodedBytes: number | null = null,
): ImageOptimizationResult {
  return {
    status: "unchanged",
    originalFile,
    optimizedFile: null,
    originalBytes: originalFile.size,
    encodedBytes,
    savedBytes: 0,
    savingsPercent: 0,
    reason,
  };
}

function optimizedName(originalName: string, outputMimeType: string): string {
  if (outputMimeType !== "image/webp") return originalName;
  const withoutExtension = originalName.replace(/\.[^./\\]+$/, "");
  return `${withoutExtension || originalName}.webp`;
}

export function compareEncodedImage(originalFile: File, encoded: Blob): ImageOptimizationResult {
  const allowedOutputs = originalFile.type.toLowerCase() === "image/png"
    ? new Set(["image/png", "image/webp"])
    : new Set(["image/jpeg", "image/webp"]);
  if (!allowedOutputs.has(encoded.type.toLowerCase()) || encoded.size <= 0) {
    return unchanged(originalFile, "failed", encoded.size || null);
  }
  if (encoded.size >= originalFile.size) {
    return unchanged(originalFile, "no-savings", encoded.size);
  }

  const optimizedFile = new File([encoded], optimizedName(originalFile.name, encoded.type), {
    type: encoded.type,
    lastModified: originalFile.lastModified,
  });
  const savedBytes = originalFile.size - optimizedFile.size;
  return {
    status: "optimized",
    originalFile,
    optimizedFile,
    originalBytes: originalFile.size,
    encodedBytes: optimizedFile.size,
    savedBytes,
    savingsPercent: originalFile.size > 0 ? (savedBytes / originalFile.size) * 100 : 0,
  };
}

export async function optimizeImageLocally(
  originalFile: File,
  encode: ImageEncoder = encodeImageInBrowser,
): Promise<ImageOptimizationResult> {
  if (!isLocallyOptimizableImage(originalFile)) return unchanged(originalFile, "unsupported");
  try {
    const fallbackMimeType = originalFile.type.toLowerCase() as "image/jpeg" | "image/png";
    const encoded = await encode(originalFile, "image/webp", fallbackMimeType, QUALITY);
    return compareEncodedImage(originalFile, encoded);
  } catch {
    return unchanged(originalFile, "failed");
  }
}

export function chooseImageUploadFile(
  originalFile: File,
  optimizedFile: File | null,
  choice: ImageOptimizationChoice,
): File {
  return choice === "optimized" && optimizedFile ? optimizedFile : originalFile;
}

async function encodeImageInBrowser(
  file: File,
  preferredMimeType: "image/webp",
  fallbackMimeType: "image/jpeg" | "image/png",
  quality: number,
): Promise<Blob> {
  if (typeof createImageBitmap !== "function" || typeof document === "undefined") {
    throw new Error("La optimización local no está disponible en este navegador.");
  }

  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("No se pudo crear el lienzo de imagen.");
    // El lienzo parte transparente; PNG y WebP mantienen el canal alfa.
    context.drawImage(bitmap, 0, 0);

    const preferred = await canvasToBlob(canvas, preferredMimeType, quality);
    if (preferred.type.toLowerCase() === preferredMimeType) return preferred;
    if (preferred.type.toLowerCase() === fallbackMimeType) return preferred;

    // Algunos navegadores ignoran image/webp en toBlob y devuelven PNG. Reintentar
    // con el formato de origen evita cambiar una imagen opaca por una con alfa.
    const fallback = await canvasToBlob(canvas, fallbackMimeType, quality);
    if (fallback.type.toLowerCase() !== fallbackMimeType) {
      throw new Error("El navegador no pudo codificar la imagen en un formato compatible.");
    }
    return fallback;
  } finally {
    bitmap.close();
  }
}

function canvasToBlob(canvas: HTMLCanvasElement, mimeType: string, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error("El navegador no pudo codificar la imagen."));
        return;
      }
      resolve(blob);
    }, mimeType, quality);
  });
}
