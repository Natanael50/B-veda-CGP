import { NextRequest } from "next/server";
import {
  acquireUploadRequestItemLease,
  cancelPublicUploadRequestItem,
  commitUploadRequestChunk,
  getTokenUploadRequestItem,
  isUploadRequestChunkFault,
  publicUploadRequestError,
  releaseUploadRequestItemLease,
  toUploadRequestChunkOffset,
  uploadRequestSessionDto,
  uploadRequestTokenFromHeader,
  writeUploadRequestChunk,
} from "@/lib/upload-requests";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

function offsetConflict(offset: bigint) {
  return Response.json({ error: "El offset no coincide con el estado de la carga", offset: Number(offset) }, {
    status: 409,
    headers: { "Upload-Offset": offset.toString(), "Cache-Control": "no-store" },
  });
}

export async function HEAD(req: NextRequest, context: RouteContext) {
  const token = uploadRequestTokenFromHeader(req);
  if (!token) return Response.json({ error: "Carga no disponible" }, { status: 404 });
  const { id } = await context.params;
  try {
    const { item } = await getTokenUploadRequestItem(token, id);
    if (!["UPLOADING", "PENDING"].includes(item.status)) return Response.json({ error: "La carga ya no está disponible" }, { status: 410 });
    return new Response(null, {
      headers: {
        "Upload-Offset": item.offset.toString(),
        "Upload-Length": item.expectedSize.toString(),
        "Upload-Status": item.status === "PENDING" ? "complete" : "uploading",
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return publicUploadRequestError(error);
  }
}

export async function PATCH(req: NextRequest, context: RouteContext) {
  const token = uploadRequestTokenFromHeader(req);
  if (!token) return Response.json({ error: "Carga no disponible" }, { status: 404, headers: { "Cache-Control": "no-store" } });
  const { id } = await context.params;
  let loaded;
  try {
    loaded = await getTokenUploadRequestItem(token, id);
  } catch (error) {
    return publicUploadRequestError(error);
  }
  const { item } = loaded;
  if (item.status !== "UPLOADING") return Response.json({ error: "La carga ya fue completada o cancelada" }, { status: 409, headers: { "Cache-Control": "no-store" } });
  const offset = toUploadRequestChunkOffset(req);
  if (offset === null) return Response.json({ error: "Se requiere un Upload-Offset entero no negativo" }, { status: 400 });
  if (offset !== item.offset) return offsetConflict(item.offset);

  const lease = await acquireUploadRequestItemLease(item);
  if (!lease) return Response.json({ error: "Ya se está escribiendo un fragmento para esta carga" }, { status: 423 });
  let byteCount: number;
  try {
    byteCount = await writeUploadRequestChunk(req, lease.item, offset);
  } catch (error) {
    await releaseUploadRequestItemLease(id, lease.leaseToken);
    if (isUploadRequestChunkFault(error)) return Response.json({ error: error.message }, { status: error.status });
    return publicUploadRequestError(error);
  }

  let committed;
  try {
    committed = await commitUploadRequestChunk(lease.item, offset, byteCount, lease.leaseToken);
  } catch (error) {
    await releaseUploadRequestItemLease(id, lease.leaseToken);
    return publicUploadRequestError(error);
  }
  if (!committed) {
    await releaseUploadRequestItemLease(id, lease.leaseToken);
    try {
      const latest = await getTokenUploadRequestItem(token, id);
      return offsetConflict(latest.item.offset);
    } catch (error) {
      return publicUploadRequestError(error);
    }
  }

  if (committed.status === "PENDING") {
    return Response.json({ received: true, upload: uploadRequestSessionDto(committed) }, { status: 201, headers: { "Cache-Control": "no-store" } });
  }
  return new Response(null, { status: 204, headers: { "Upload-Offset": committed.offset.toString(), "Cache-Control": "no-store" } });
}

export async function DELETE(req: NextRequest, context: RouteContext) {
  const token = uploadRequestTokenFromHeader(req);
  if (!token) return Response.json({ error: "Carga no disponible" }, { status: 404 });
  const { id } = await context.params;
  try {
    const result = await cancelPublicUploadRequestItem(token, id);
    if (result.result === "missing") return Response.json({ error: "La carga no se puede cancelar" }, { status: 404 });
    if (result.result === "busy") return Response.json({ error: "Espera a que termine el fragmento actual" }, { status: 423 });
    return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return publicUploadRequestError(error);
  }
}
