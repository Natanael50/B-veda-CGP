import { z } from "zod";
import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { getAuth, unauthorized } from "@/lib/auth";

const MAX_SAVED_SEARCHES = 50;

function isCanonicalBase64(value: string): boolean {
  return /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value);
}

const encryptedPayloadSchema = z.string().min(45).max(1024).superRefine((value, ctx) => {
  const parts = value.split(":");
  if (parts.length !== 2 || !isCanonicalBase64(parts[0]) || !isCanonicalBase64(parts[1])) {
    ctx.addIssue({ code: "custom", message: "Formato cifrado inválido" });
    return;
  }
  const iv = Buffer.from(parts[0], "base64");
  const ciphertext = Buffer.from(parts[1], "base64");
  if (iv.length !== 12 || ciphertext.length < 16 || ciphertext.length > 600) {
    ctx.addIssue({ code: "custom", message: "Tamaño de búsqueda cifrada inválido" });
  }
});

const createSchema = z.object({ encryptedPayload: encryptedPayloadSchema }).strict();
const deleteSchema = z.object({ id: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/) }).strict();

/* Devuelve solo el payload cifrado; el servidor no recibe el término de búsqueda en claro. */
export async function GET(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();

  const savedSearches = await db.savedSearch.findMany({
    where: { userId: auth.user.id },
    orderBy: { createdAt: "desc" },
    take: MAX_SAVED_SEARCHES,
    select: { id: true, encryptedPayload: true, createdAt: true },
  });
  return Response.json({ savedSearches, limit: MAX_SAVED_SEARCHES }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const body = await req.json().catch(() => null);
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) return Response.json({ error: "La búsqueda cifrada no es válida" }, { status: 400 });

  const savedSearch = await db.$transaction(async (tx) => {
    const count = await tx.savedSearch.count({ where: { userId: auth.user.id } });
    if (count >= MAX_SAVED_SEARCHES) return null;
    return tx.savedSearch.create({ data: { userId: auth.user.id, encryptedPayload: parsed.data.encryptedPayload } });
  });
  if (!savedSearch) return Response.json({ error: `Puedes guardar hasta ${MAX_SAVED_SEARCHES} búsquedas` }, { status: 409 });
  return Response.json({ savedSearch }, { status: 201, headers: { "Cache-Control": "private, no-store" } });
}

export async function DELETE(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const body = await req.json().catch(() => null);
  const parsed = deleteSchema.safeParse(body);
  if (!parsed.success) return Response.json({ error: "La búsqueda indicada no es válida" }, { status: 400 });

  const deleted = await db.savedSearch.deleteMany({ where: { id: parsed.data.id, userId: auth.user.id } });
  if (!deleted.count) return Response.json({ error: "Búsqueda guardada no encontrada" }, { status: 404 });
  return Response.json({ ok: true });
}
