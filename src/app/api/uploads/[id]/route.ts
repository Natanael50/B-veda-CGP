import { NextRequest } from "next/server";
import { forbidden, getAuth, unauthorized } from "@/lib/auth";
import {
  acquireUploadLease,
  cancelUploadSession,
  commitRequestChunk,
  finalizeUpload,
  getOwnedUploadSession,
  isChunkBodyError,
  releaseUploadLease,
  sessionExpiryStatus,
  validateUploadDestination,
  writeRequestChunk,
} from "@/lib/upload-sessions";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

function offsetError(currentOffset: bigint) {
  return Response.json({ error: "El offset no coincide con el estado de la carga", offset: Number(currentOffset) }, {
    status: 409,
    headers: { "Upload-Offset": currentOffset.toString(), "Cache-Control": "no-store" },
  });
}

function parseOffset(req: NextRequest): bigint | null {
  const value = req.headers.get("upload-offset");
  if (value === null || !/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) return null;
  return BigInt(parsed);
}

async function bodyIsEmpty(req: NextRequest): Promise<boolean> {
  if (!req.body) return true;
  const reader = req.body.getReader();
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) return true;
      if (item.value.byteLength) {
        await reader.cancel();
        return false;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

async function loadAuthorizedSession(req: NextRequest, id: string) {
  const auth = await getAuth(req);
  if (!auth) return { response: unauthorized() } as const;
  if (auth.session.kind !== "AUTH") return { response: forbidden("Los invitados no pueden usar cargas reanudables") } as const;
  const session = await getOwnedUploadSession(auth.user.id, id);
  if (!session) return { response: Response.json({ error: "Sesión de carga no encontrada" }, { status: 404 }) } as const;
  if (session.status === "CLEANING") return { response: Response.json({ error: "La sesión está cancelada o vencida" }, { status: 410 }) } as const;
  const destination = await validateUploadDestination(auth, session.folderId, session.vaultId);
  if ("response" in destination) return { response: destination.response } as const;
  if (destination.destination.folderId !== session.folderId || destination.destination.vaultId !== session.vaultId) {
    return { response: Response.json({ error: "El destino cambió; cancela la carga y vuelve a iniciarla" }, { status: 409 }) } as const;
  }
  return { auth, session } as const;
}

export async function HEAD(req: NextRequest, context: RouteContext) {
  const { id } = await context.params;
  const loaded = await loadAuthorizedSession(req, id);
  if ("response" in loaded) return loaded.response;
  if (sessionExpiryStatus(loaded.session)) {
    const cleaned = await cancelUploadSession(loaded.auth.user.id, id, true);
    if (cleaned.result === "busy") return Response.json({ error: "La sesión está terminando un fragmento; vuelve a consultar" }, { status: 423 });
    return Response.json({ error: "La sesión de carga venció" }, { status: 410 });
  }
  return new Response(null, {
    status: 200,
    headers: {
      "Upload-Offset": loaded.session.offset.toString(),
      "Upload-Length": loaded.session.expectedSize.toString(),
      "Upload-Status": loaded.session.status.toLowerCase(),
      "Upload-Expires": loaded.session.expiresAt.toISOString(),
      "Cache-Control": "private, no-store",
    },
  });
}

export async function PATCH(req: NextRequest, context: RouteContext) {
  const { id } = await context.params;
  const loaded = await loadAuthorizedSession(req, id);
  if ("response" in loaded) return loaded.response;
  const { auth, session } = loaded;

  if (sessionExpiryStatus(session)) {
    const cleaned = await cancelUploadSession(auth.user.id, id, true);
    if (cleaned.result === "busy") return Response.json({ error: "La sesión está terminando un fragmento; vuelve a intentarlo" }, { status: 423 });
    return Response.json({ error: "La sesión de carga venció" }, { status: 410 });
  }

  const requestedOffset = parseOffset(req);
  if (requestedOffset === null) return Response.json({ error: "Se requiere un Upload-Offset entero no negativo" }, { status: 400 });
  if (requestedOffset !== session.offset) return offsetError(session.offset);

  if (session.status === "FINALIZING") {
    if (requestedOffset !== session.expectedSize || !await bodyIsEmpty(req)) {
      return Response.json({ error: "La sesión ya recibió el tamaño completo; reintenta la finalización con un cuerpo vacío" }, { status: 409 });
    }
    const lease = await acquireUploadLease(auth.user.id, id, session.expectedSize, "FINALIZING");
    if (!lease) return Response.json({ error: "La sesión está siendo finalizada por otra petición" }, { status: 423 });
    try {
      return await finalizeUpload(auth, id, lease.leaseToken);
    } catch {
      await releaseUploadLease(auth.user.id, id, lease.leaseToken);
      return Response.json({ error: "No se pudo finalizar; consulta el offset y vuelve a intentarlo" }, { status: 503 });
    }
  }

  if (session.status !== "OPEN") return Response.json({ error: "Estado de carga no válido" }, { status: 409 });
  const lease = await acquireUploadLease(auth.user.id, id, session.offset, "OPEN");
  if (!lease) {
    const latest = await getOwnedUploadSession(auth.user.id, id);
    if (latest && latest.offset !== session.offset) return offsetError(latest.offset);
    return Response.json({ error: "Ya se está escribiendo un fragmento para esta carga" }, { status: 423 });
  }

  let byteCount: number;
  try {
    byteCount = await writeRequestChunk(req, lease.session, session.offset);
  } catch (error) {
    await releaseUploadLease(auth.user.id, id, lease.leaseToken);
    if (isChunkBodyError(error)) return Response.json({ error: error.message }, { status: error.status });
    return Response.json({ error: "No se pudo guardar el fragmento; consulta el offset y reintenta" }, { status: 500 });
  }

  let committed;
  try {
    committed = await commitRequestChunk(auth.user.id, id, session.offset, byteCount, lease.leaseToken);
  } catch {
    await releaseUploadLease(auth.user.id, id, lease.leaseToken);
    return Response.json({ error: "No se pudo confirmar el fragmento; consulta el offset antes de reintentar" }, { status: 503 });
  }
  if (!committed) {
    await releaseUploadLease(auth.user.id, id, lease.leaseToken);
    const latest = await getOwnedUploadSession(auth.user.id, id);
    if (latest && latest.offset !== session.offset) return offsetError(latest.offset);
    return Response.json({ error: "No se pudo confirmar el fragmento" }, { status: 409 });
  }

  if (committed.status === "FINALIZING") {
    try {
      return await finalizeUpload(auth, id, lease.leaseToken);
    } catch {
      await releaseUploadLease(auth.user.id, id, lease.leaseToken);
      return Response.json({ error: "El fragmento se guardó; vuelve a consultar el offset para finalizar" }, { status: 503 });
    }
  }

  return new Response(null, {
    status: 204,
    headers: { "Upload-Offset": committed.offset.toString(), "Cache-Control": "private, no-store" },
  });
}

export async function DELETE(req: NextRequest, context: RouteContext) {
  const { id } = await context.params;
  const auth = await getAuth(req);
  if (!auth) return unauthorized();
  if (auth.session.kind !== "AUTH") return forbidden("Los invitados no pueden cancelar cargas");

  const result = await cancelUploadSession(auth.user.id, id);
  if (result.result === "missing") return Response.json({ error: "Sesión de carga no encontrada" }, { status: 404 });
  if (result.result === "busy") return Response.json({ error: "No se puede cancelar mientras se escribe o finaliza un fragmento" }, { status: 423 });
  return Response.json({ ok: true }, { headers: { "Cache-Control": "private, no-store" } });
}
