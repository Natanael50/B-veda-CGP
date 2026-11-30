export type UploadErrorCopy = {
  title: string;
  resolution: string;
};

export function nextUploadChunk(offset: number, size: number, chunkSize: number): { start: number; end: number } | null {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(size) || !Number.isSafeInteger(chunkSize)) return null;
  if (offset < 0 || size < 0 || chunkSize < 1 || offset >= size) return null;
  return { start: offset, end: Math.min(size, offset + chunkSize) };
}

export function uploadPercent(bytes: number, size: number): number {
  if (!Number.isFinite(bytes) || !Number.isFinite(size) || size <= 0) return 0;
  return Math.max(0, Math.min(100, Math.floor((bytes / size) * 100)));
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "—";
  const rounded = Math.ceil(seconds);
  if (rounded < 60) return `${rounded} s`;
  const minutes = Math.floor(rounded / 60);
  const remainingSeconds = rounded % 60;
  if (minutes < 60) return remainingSeconds ? `${minutes} min ${remainingSeconds} s` : `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  return remainingMinutes ? `${hours} h ${remainingMinutes} min` : `${hours} h`;
}

export function uploadErrorCopy(status: number, serverMessage = ""): UploadErrorCopy {
  if (status === 0) return { title: "Se perdió la conexión", resolution: "Comprueba tu conexión y reintenta; el Centro consultará el último fragmento confirmado." };
  if (status === 400 || status === 413) return { title: "El archivo o la solicitud no es válida", resolution: "Comprueba el nombre y que el archivo no supere el límite por archivo indicado por el servidor." };
  if (status === 403) return { title: "No tienes permiso para este destino", resolution: "Verifica la sesión y el acceso a la carpeta o bóveda seleccionada." };
  if (status === 404 || status === 410) return { title: "La sesión de carga ya no está disponible", resolution: "Reintenta para iniciar una sesión nueva. El servidor conserva las sesiones como máximo 24 horas." };
  if (status === 409) return { title: "El estado de la carga cambió", resolution: "El Centro volverá a consultar el offset confirmado antes de reintentar." };
  if (status === 423) return { title: "El destino está bloqueado o ocupado", resolution: "Desbloquea la bóveda si corresponde y vuelve a intentarlo cuando termine la operación en curso." };
  if (status === 507) return { title: "No hay cuota o espacio disponible", resolution: "Libera espacio en tu cuenta o espera a que el servidor tenga capacidad; el límite total de cuenta no cambia." };
  if (status === 503) return { title: "El servidor está ocupado", resolution: "Espera un momento y reintenta. La carga conserva su sesión mientras no expire." };
  if (status >= 500) return { title: "El servidor no pudo completar la carga", resolution: "Reintenta para consultar el estado de la sesión y continuar desde el último fragmento confirmado." };
  return { title: "No se pudo completar la carga", resolution: serverMessage || "Revisa el destino y vuelve a intentarlo." };
}
