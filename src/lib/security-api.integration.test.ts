import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { deflateRawSync } from "node:zlib";
import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { createSession, digestSessionToken, generateTotpSecret, hashPassword, hashPin, randomToken, totpCode } from "@/lib/auth";
import { consumeMfaRecoveryCode, MFA_RECOVERY_CODE_COUNT } from "@/lib/mfa-recovery-codes";
import { GET as authGet, POST as authPost } from "@/app/api/auth/route";
import { GET as notesGet, POST as notesPost, PATCH as notesPatch, DELETE as notesDelete } from "@/app/api/notes/route";
import { GET as noteVersionsGet } from "@/app/api/notes/[id]/versions/route";
import { POST as noteVersionRestore } from "@/app/api/notes/[id]/versions/[versionId]/restore/route";
import { GET as credentialsGet, POST as credentialsPost } from "@/app/api/credentials/route";
import { POST as noteUnlock } from "@/app/api/notes/[id]/unlock/route";
import { GET as filesGet, POST as filesPost, DELETE as filesDelete } from "@/app/api/files/route";
import { POST as batchRenamePost } from "@/app/api/files/batch-rename/route";
import { GET as fileContentGet } from "@/app/api/files/[id]/content/route";
import { GET as fileIntegrityGet } from "@/app/api/files/[id]/integrity/route";
import { GET as duplicateReviewGet } from "@/app/api/files/duplicate-review/route";
import { GET as archiveGet, POST as archivePost } from "@/app/api/files/[id]/archive/route";
import { GET as savedSearchesGet, POST as savedSearchesPost, DELETE as savedSearchesDelete } from "@/app/api/saved-searches/route";
import { POST as credentialImportPost } from "@/app/api/credentials/import/route";
import { GET as foldersGet } from "@/app/api/folders/route";
import { POST as invitesPost } from "@/app/api/invites/route";
import { GET as notificationsGet } from "@/app/api/notifications/route";
import { GET as activityGet } from "@/app/api/activity/route";
import { POST as trashPost } from "@/app/api/trash/route";
import { GET as vaultsGet, PATCH as vaultsPatch } from "@/app/api/vaults/route";
import { DELETE as settingsDelete, GET as settingsGet, PATCH as settingsPatch } from "@/app/api/settings/route";
import { GET as uploadPolicyGet, POST as uploadCreate } from "@/app/api/uploads/route";
import { DELETE as uploadDelete, HEAD as uploadHead, PATCH as uploadPatch } from "@/app/api/uploads/[id]/route";
import { cleanupExpiredUploadSessions } from "@/lib/upload-sessions";
import { RESUMABLE_UPLOAD_MAX_BYTES, UPLOAD_CHUNK_MAX_BYTES } from "@/lib/upload-policy";
import { LOCAL_SEARCH_MAX_FILE_BYTES } from "@/lib/local-content-search";
import { getUploadStagingPath, resolveUploadPath } from "@/lib/file-storage";
import { csrfFailureResponse, isTrustedApiMutation } from "@/lib/csrf";
import { getUploadRequestInboxPath } from "@/lib/file-storage";
import { POST as uploadRequestsPost, GET as uploadRequestsGet } from "@/app/api/upload-requests/route";
import { DELETE as uploadRequestDelete } from "@/app/api/upload-requests/[id]/route";
import { POST as publicRequestStart } from "@/app/api/upload-requests/receive/route";
import { HEAD as publicRequestHead, PATCH as publicRequestPatch } from "@/app/api/upload-requests/receive/[id]/route";
import { POST as ownerRequestItemPost } from "@/app/api/upload-requests/items/[id]/route";
import { GET as ownerRequestItemContentGet } from "@/app/api/upload-requests/items/[id]/content/route";
import { cleanupIncompleteUploadRequests, hashUploadRequestToken } from "@/lib/upload-requests";

function request(path: string, method = "GET", token?: string, body?: unknown, extraHeaders: Record<string, string> = {}) {
  const headers = new Headers({ origin: "http://localhost", host: "localhost" });
  if (token) headers.set("cookie", `aegis_session=${token}`);
  if (body !== undefined) headers.set("content-type", "application/json");
  for (const [name, value] of Object.entries(extraHeaders)) headers.set(name, value);
  return new NextRequest(`http://localhost${path}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

function bearerRequest(path: string, method: string, token: string, body?: unknown) {
  const headers = new Headers({ origin: "http://localhost", host: "localhost", authorization: `Bearer ${token}` });
  if (body !== undefined) headers.set("content-type", "application/json");
  return new NextRequest(`http://localhost${path}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

function rawBearerChunk(path: string, token: string, offset: number, bytes: Uint8Array) {
  const headers = new Headers({
    origin: "http://localhost",
    host: "localhost",
    authorization: `Bearer ${token}`,
    "upload-offset": String(offset),
    "content-type": "application/offset+octet-stream",
    "content-length": String(bytes.byteLength),
  });
  const body = Uint8Array.from(bytes).buffer as ArrayBuffer;
  return new NextRequest(`http://localhost${path}`, { method: "PATCH", headers, body });
}

function rawUploadRequest(path: string, token: string, offset: number, bytes?: Uint8Array, contentLength?: number) {
  const headers = new Headers({ origin: "http://localhost", host: "localhost", "upload-offset": String(offset), "content-type": "application/offset+octet-stream" });
  headers.set("cookie", `aegis_session=${token}`);
  if (contentLength !== undefined) headers.set("content-length", String(contentLength));
  const body = bytes ? Uint8Array.from(bytes).buffer as ArrayBuffer : undefined;
  return new NextRequest(`http://localhost${path}`, { method: "PATCH", headers, ...(body ? { body } : {}) });
}

function requireResponse(response: Response | undefined): Response {
  if (!response) throw new Error("La ruta no devolvió una respuesta HTTP");
  return response;
}

function encryptedSearchFixture(seed = 1): string {
  return `${Buffer.alloc(12, seed).toString("base64")}:${Buffer.alloc(24, seed + 1).toString("base64")}`;
}

async function freshOwner() {
  await db.user.deleteMany();
  const user = await db.user.create({ data: { email: "owner@test.local", name: "Owner", passwordHash: "unused" } });
  const session = await createSession(user.id, "integration-test");
  return { user, token: session.token, sessionId: session.id };
}

async function freshMfaOwner(email = "mfa-owner@test.local", password = "StrongPass123!") {
  const secret = generateTotpSecret();
  const user = await db.user.create({
    data: { email, name: "MFA Owner", passwordHash: hashPassword(password), twoFactorEnabled: true, twoFactorSecret: secret },
  });
  const session = await createSession(user.id, "mfa-integration-test");
  return { user, token: session.token, secret, password };
}

async function generateRecoveryCodes(token: string, password: string, secret: string) {
  return authPost(request("/api/auth", "POST", token, {
    action: "generate-mfa-recovery-codes",
    password,
    totp: totpCode(secret),
  }));
}

async function makeFile(userId: string, vaultId: string | null = null, name = "record.txt") {
  return db.fileItem.create({
    data: { userId, vaultId, name, mimeType: "text/plain", category: "texto", size: 12, storagePath: "test/nonexistent", sha256: randomToken(8) },
  });
}

function renameEntry(file: { id: string; name: string; updatedAt: Date; folderId: string | null; vaultId: string | null }, name: string) {
  return {
    id: file.id,
    name,
    expectedName: file.name,
    expectedUpdatedAt: file.updatedAt.toISOString(),
    expectedFolderId: file.folderId,
    expectedVaultId: file.vaultId,
  };
}

type ZipFixtureEntry = {
  name: string;
  data?: Buffer | string;
  directory?: boolean;
  encrypted?: boolean;
  symlink?: boolean;
  declaredSize?: number;
};

function fixtureCrc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc & 1) ? (0xedb88320 ^ (crc >>> 1)) : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makeZip(entries: ZipFixtureEntry[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let localOffset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const isDirectory = entry.directory === true || entry.name.endsWith("/");
    const data = isDirectory ? Buffer.alloc(0) : Buffer.from(entry.data ?? "");
    const compressed = isDirectory ? data : deflateRawSync(data);
    const flags = entry.encrypted ? 0x0001 : 0;
    const crc = fixtureCrc32(data);
    const declaredSize = entry.declaredSize ?? data.length;
    const local = Buffer.alloc(30 + name.length + compressed.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(isDirectory ? 0 : 8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(declaredSize, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    name.copy(local, 30);
    compressed.copy(local, 30 + name.length);
    localParts.push(local);

    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(isDirectory ? 0 : 8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(declaredSize, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    const unixMode = entry.symlink ? 0o120777 : isDirectory ? 0o040755 : 0o100644;
    central.writeUInt32LE((((unixMode << 16) >>> 0) | (isDirectory ? 0x10 : 0)) >>> 0, 38);
    central.writeUInt32LE(localOffset, 42);
    name.copy(central, 46);
    centralParts.push(central);
    localOffset += local.length;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(localOffset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, centralDirectory, end]);
}

async function installZipFile(userId: string, name: string, bytes: Buffer) {
  const file = await db.fileItem.create({
    data: { userId, name, mimeType: "application/zip", category: "comprimido", size: bytes.length, storagePath: "test/nonexistent", sha256: createHash("sha256").update(bytes).digest("hex") },
  });
  const storagePath = `${userId}/${file.id}`;
  const target = resolveUploadPath(storagePath)!;
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, bytes);
  return db.fileItem.update({ where: { id: file.id }, data: { storagePath } });
}

async function installContentFile(
  userId: string,
  name: string,
  mimeType: string,
  category: string,
  content: string,
  location: { folderId?: string | null; vaultId?: string | null } = {},
) {
  const bytes = Buffer.from(content);
  const file = await db.fileItem.create({
    data: { userId, folderId: location.folderId ?? null, vaultId: location.vaultId ?? null, name, mimeType, category, size: bytes.length, storagePath: "test/nonexistent", sha256: createHash("sha256").update(bytes).digest("hex") },
  });
  const storagePath = `${userId}/${file.id}`;
  const target = resolveUploadPath(storagePath)!;
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, bytes);
  return db.fileItem.update({ where: { id: file.id }, data: { storagePath } });
}

describe("API real de seguridad (SQLite temporal)", () => {
  beforeEach(async () => {
    await db.user.deleteMany();
  });

  afterAll(async () => {
    await db.user.deleteMany();
    await db.$disconnect();
  });

  test("búsquedas guardadas validan el cifrado y solo son visibles o borrables por su propietario", async () => {
    const { user, token } = await freshOwner();
    expect((await savedSearchesGet(request("/api/saved-searches"))).status).toBe(401);
    expect((await savedSearchesPost(request("/api/saved-searches", "POST", token, { encryptedPayload: "not-ciphertext" }))).status).toBe(400);
    expect((await savedSearchesPost(request("/api/saved-searches", "POST", token, { encryptedPayload: encryptedSearchFixture(), query: "plaintext" }))).status).toBe(400);

    const invite = await db.inviteCode.create({
      data: { userId: user.id, code: "AEGIS-SAVED-SEARCH", targetType: "FILE", targetId: "shared-file", targetName: "shared-file", permission: "READ", expiresAt: new Date(Date.now() + 60_000) },
    });
    const guest = await createSession(user.id, "saved-search-guest", "INVITE", invite.id);
    expect((await savedSearchesGet(request("/api/saved-searches", "GET", guest.token))).status).toBe(401);
    expect((await savedSearchesPost(request("/api/saved-searches", "POST", guest.token, { encryptedPayload: encryptedSearchFixture() }))).status).toBe(401);

    const encryptedPayload = encryptedSearchFixture(3);
    const created = await savedSearchesPost(request("/api/saved-searches", "POST", token, { encryptedPayload }));
    expect(created.status).toBe(201);
    const createdSearch = (await created.json()).savedSearch;
    expect(createdSearch.encryptedPayload).toBe(encryptedPayload);
    const ownList = await savedSearchesGet(request("/api/saved-searches", "GET", token));
    expect((await ownList.json()).savedSearches.map((search: { id: string }) => search.id)).toEqual([createdSearch.id]);

    const other = await db.user.create({ data: { email: "other-search@test.local", name: "Other", passwordHash: "unused" } });
    const otherSession = await createSession(other.id, "saved-search-other-user");
    expect((await (await savedSearchesGet(request("/api/saved-searches", "GET", otherSession.token))).json()).savedSearches).toHaveLength(0);
    expect((await savedSearchesDelete(request("/api/saved-searches", "DELETE", otherSession.token, { id: createdSearch.id }))).status).toBe(404);
    expect((await savedSearchesDelete(request("/api/saved-searches", "DELETE", token, { id: createdSearch.id }))).status).toBe(200);
    expect((await (await savedSearchesGet(request("/api/saved-searches", "GET", token))).json()).savedSearches).toHaveLength(0);
  });

  test("la importación de credenciales requiere autorización, ciphertext válido y omite duplicados sin sobrescribir", async () => {
    const { user, token } = await freshOwner();
    const encrypted = `${Buffer.alloc(12, 4).toString("base64")}:${Buffer.alloc(17, 5).toString("base64")}`;
    expect((await credentialImportPost(request("/api/credentials/import", "POST", undefined, { credentials: [] }))).status).toBe(401);

    const invite = await db.inviteCode.create({
      data: { userId: user.id, code: "AEGIS-CREDENTIAL-IMPORT", targetType: "FILE", targetId: "shared-file", targetName: "shared-file", permission: "READ", expiresAt: new Date(Date.now() + 60_000) },
    });
    const guest = await createSession(user.id, "credential-import-guest", "INVITE", invite.id);
    expect((await credentialImportPost(request("/api/credentials/import", "POST", guest.token, { credentials: [{ serviceName: "Guest", passwordEnc: encrypted }] }))).status).toBe(403);
    expect((await credentialImportPost(request("/api/credentials/import", "POST", token, { credentials: [{ serviceName: "Plaintext", password: "never-send-this" }] }))).status).toBe(400);
    expect((await credentialImportPost(request("/api/credentials/import", "POST", token, { credentials: [{ serviceName: "Bad cipher", passwordEnc: "not-encrypted" }] }))).status).toBe(400);

    const existing = await db.credential.create({ data: { userId: user.id, serviceName: "Existing", username: "ana", passwordEnc: encrypted } });
    const created = await credentialImportPost(request("/api/credentials/import", "POST", token, { credentials: [
      { serviceName: "New Account", username: "ana", passwordEnc: encrypted, notes: "private note" },
      { serviceName: "Existing", username: "ana", passwordEnc: encrypted },
      { serviceName: "Second Account", username: "other", passwordEnc: encrypted },
      { serviceName: " new account ", username: "ANA", passwordEnc: encrypted },
    ] }));

    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({ imported: 2, duplicates: 2, duplicateIndexes: [1, 3] });
    const rows = await db.credential.findMany({ where: { userId: user.id }, orderBy: { serviceName: "asc" } });
    expect(rows).toHaveLength(3);
    expect(rows.find((row) => row.id === existing.id)?.passwordEnc).toBe(encrypted);
    expect(rows.find((row) => row.serviceName === "New Account")?.passwordEnc).toBe(encrypted);
    expect(rows.find((row) => row.serviceName === "New Account")?.notes).toBe("private note");
  });

  test("la API de credenciales exige sesión, devuelve solo ciphertext y rechaza texto claro", async () => {
    const { user, token } = await freshOwner();
    const other = await db.user.create({ data: { email: "other-credential-audit@test.local", name: "Other", passwordHash: "unused" } });
    const ciphertext = encryptedSearchFixture(9);
    const secret = "SyntheticCleartextNeverReturned";
    const own = await db.credential.create({
      data: { userId: user.id, serviceName: "Correo de prueba", username: "ana", passwordEnc: ciphertext },
    });
    await db.credential.create({
      data: { userId: other.id, serviceName: "Privada ajena", username: "otro", passwordEnc: encryptedSearchFixture(10) },
    });

    expect((await credentialsGet(request("/api/credentials"))).status).toBe(401);
    const listing = await credentialsGet(request("/api/credentials", "GET", token));
    expect(listing.status).toBe(200);
    expect(listing.headers.get("cache-control")).toContain("no-store");
    const payload = await listing.json();
    expect(payload.credentials.map((credential: { id: string }) => credential.id)).toEqual([own.id]);
    expect(payload.credentials[0].passwordEnc).toBe(ciphertext);
    expect("password" in payload.credentials[0]).toBe(false);
    expect(JSON.stringify(payload)).not.toContain(secret);

    const rejected = await credentialsPost(request("/api/credentials", "POST", token, {
      serviceName: "Debe rechazarse",
      password: secret,
    }));
    expect(rejected.status).toBe(400);
    expect(JSON.stringify(await rejected.json())).not.toContain(secret);
    expect(await db.credential.findFirst({ where: { userId: user.id, serviceName: "Debe rechazarse" } })).toBeNull();
  });

  test("la verificación SHA-256 distingue coincidencia, cambio, ausencia de referencia y respeta permisos", async () => {
    const { user, token } = await freshOwner();
    const bytes = Buffer.from("trusted file content");
    const file = await makeFile(user.id, null, "integrity.txt");
    const filePath = resolveUploadPath(`${user.id}/${file.id}`)!;
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, bytes);
    await db.fileItem.update({ where: { id: file.id }, data: { storagePath: `${user.id}/${file.id}`, sha256: createHash("sha256").update(bytes).digest("hex") } });

    const verified = await fileIntegrityGet(request(`/api/files/${file.id}/integrity`, "GET", token), { params: Promise.resolve({ id: file.id }) });
    expect(verified.status).toBe(200);
    expect((await verified.json()).status).toBe("verified");
    const fileListing = await filesGet(request("/api/files", "GET", token));
    const listedFile = (await fileListing.json()).files.find((item: { id: string }) => item.id === file.id);
    expect(listedFile).toBeTruthy();
    expect("sha256" in listedFile).toBe(false);

    await writeFile(filePath, Buffer.from("modified file content"));
    const mismatch = await fileIntegrityGet(request(`/api/files/${file.id}/integrity`, "GET", token), { params: Promise.resolve({ id: file.id }) });
    expect((await mismatch.json()).status).toBe("mismatch");

    const legacy = await makeFile(user.id, null, "legacy-integrity.txt");
    const legacyPath = resolveUploadPath(`${user.id}/${legacy.id}`)!;
    await mkdir(dirname(legacyPath), { recursive: true });
    await writeFile(legacyPath, Buffer.from("legacy bytes"));
    await db.fileItem.update({ where: { id: legacy.id }, data: { storagePath: `${user.id}/${legacy.id}`, sha256: "" } });
    const unverified = await fileIntegrityGet(request(`/api/files/${legacy.id}/integrity`, "GET", token), { params: Promise.resolve({ id: legacy.id }) });
    const unverifiedPayload = await unverified.json();
    expect(unverifiedPayload.status).toBe("unverified");
    expect(unverifiedPayload.referenceSha256).toBeNull();
    expect(unverifiedPayload.currentSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(unverifiedPayload.message.toLowerCase()).toContain("no existe una huella de referencia confiable");

    const missing = await makeFile(user.id, null, "missing-integrity.txt");
    const missingResponse = await fileIntegrityGet(request(`/api/files/${missing.id}/integrity`, "GET", token), { params: Promise.resolve({ id: missing.id }) });
    expect(missingResponse.status).toBe(404);
    expect((await missingResponse.json()).status).toBe("missing");

    const other = await db.user.create({ data: { email: "other-integrity@test.local", name: "Other", passwordHash: "unused" } });
    const otherSession = await createSession(other.id, "integrity-other-user");
    expect((await fileIntegrityGet(request(`/api/files/${file.id}/integrity`, "GET", otherSession.token), { params: Promise.resolve({ id: file.id }) })).status).toBe(404);

    const invite = await db.inviteCode.create({
      data: { userId: user.id, code: "AEGIS-INTEGRITY-GUEST", targetType: "FILE", targetId: file.id, targetName: file.name, permission: "READ", expiresAt: new Date(Date.now() + 60_000) },
    });
    const guest = await createSession(user.id, "integrity-guest", "INVITE", invite.id);
    expect((await fileIntegrityGet(request(`/api/files/${file.id}/integrity`, "GET", guest.token), { params: Promise.resolve({ id: file.id }) })).status).toBe(403);

    const vault = await db.vault.create({ data: { userId: user.id, name: "Locked integrity vault", pinHash: hashPin("2468") } });
    const lockedFile = await makeFile(user.id, vault.id, "locked.txt");
    expect((await fileIntegrityGet(request(`/api/files/${lockedFile.id}/integrity`, "GET", token), { params: Promise.resolve({ id: lockedFile.id }) })).status).toBe(423);
  });

  test("el centro de duplicados verifica el contenido actual, aísla usuarios y bóvedas y nunca expone hashes", async () => {
    const { user, token, sessionId } = await freshOwner();
    const primaryContent = "verified duplicate content";
    const primaryDigest = createHash("sha256").update(primaryContent).digest("hex");
    const referenceFolder = await db.folder.create({ data: { userId: user.id, name: "Referencias", color: "#315EFB" } });
    const personalCopy = await installContentFile(user.id, "personal-copy.txt", "text/plain", "texto", primaryContent);
    const folderCopy = await installContentFile(user.id, "folder-copy.txt", "text/plain", "texto", primaryContent, { folderId: referenceFolder.id });

    const otherUser = await db.user.create({ data: { email: "other-duplicates@test.local", name: "Other", passwordHash: "unused" } });
    await installContentFile(otherUser.id, "foreign-copy.txt", "text/plain", "texto", primaryContent);

    const expiredActive = await installContentFile(user.id, "expired-active.txt", "text/plain", "texto", "expired duplicate fixture");
    const expiredCopy = await installContentFile(user.id, "expired-copy.txt", "text/plain", "texto", "expired duplicate fixture");
    await db.fileItem.update({ where: { id: expiredCopy.id }, data: { expiresAt: new Date(Date.now() - 60_000) } });

    const deletedActive = await installContentFile(user.id, "deleted-active.txt", "text/plain", "texto", "deleted duplicate fixture");
    const deletedCopy = await installContentFile(user.id, "deleted-copy.txt", "text/plain", "texto", "deleted duplicate fixture");
    await db.fileItem.update({ where: { id: deletedCopy.id }, data: { deletedAt: new Date() } });

    const changedLeft = await installContentFile(user.id, "changed-left.txt", "text/plain", "texto", "changed duplicate fixture");
    const changedRight = await installContentFile(user.id, "changed-right.txt", "text/plain", "texto", "changed duplicate fixture");
    await writeFile(resolveUploadPath(changedRight.storagePath)!, Buffer.from("content changed after upload"));

    const untrustedLeft = await installContentFile(user.id, "untrusted-left.txt", "text/plain", "texto", "legacy duplicate fixture");
    const untrustedRight = await installContentFile(user.id, "untrusted-right.txt", "text/plain", "texto", "legacy duplicate fixture");
    await db.fileItem.updateMany({ where: { id: { in: [untrustedLeft.id, untrustedRight.id] } }, data: { sha256: "" } });

    const lockedVault = await db.vault.create({ data: { userId: user.id, name: "Private duplicate vault", pinHash: hashPin("2468") } });
    const lockedContent = "locked vault duplicate fixture";
    const lockedDigest = createHash("sha256").update(lockedContent).digest("hex");
    await installContentFile(user.id, "vault-copy-a.txt", "text/plain", "texto", lockedContent, { vaultId: lockedVault.id });
    await installContentFile(user.id, "vault-copy-b.txt", "text/plain", "texto", lockedContent, { vaultId: lockedVault.id });
    const lockedFolder = await db.folder.create({ data: { userId: user.id, name: "Hidden vault folder", vaultId: lockedVault.id } });
    await installContentFile(user.id, "inherited-vault-copy-a.txt", "text/plain", "texto", lockedContent, { folderId: lockedFolder.id });
    await installContentFile(user.id, "inherited-vault-copy-b.txt", "text/plain", "texto", lockedContent, { folderId: lockedFolder.id });

    expect((await duplicateReviewGet(request("/api/files/duplicate-review"))).status).toBe(401);
    const invite = await db.inviteCode.create({
      data: { userId: user.id, code: "AEGIS-DUPLICATE-GUEST", targetType: "FILE", targetId: personalCopy.id, targetName: personalCopy.name, permission: "READ", expiresAt: new Date(Date.now() + 60_000) },
    });
    const guest = await createSession(user.id, "duplicate-review-guest", "INVITE", invite.id);
    expect((await duplicateReviewGet(request("/api/files/duplicate-review", "GET", guest.token))).status).toBe(403);

    const response = await duplicateReviewGet(request("/api/files/duplicate-review", "GET", token));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    const payload = await response.json();
    const primaryGroup = payload.groups.find((group: { files: { name: string }[] }) => group.files.some((file) => file.name === "personal-copy.txt"));
    expect(primaryGroup.files.map((file: { name: string }) => file.name).sort()).toEqual(["folder-copy.txt", "personal-copy.txt"]);
    expect(primaryGroup.files.find((file: { name: string }) => file.name === "folder-copy.txt").folderPath).toBe("Referencias");
    expect(JSON.stringify(payload)).not.toContain(primaryDigest);
    expect(JSON.stringify(payload)).not.toContain(lockedDigest);
    expect(payload.groups.flatMap((group: { files: Record<string, unknown>[] }) => group.files).every((file: Record<string, unknown>) => !("sha256" in file))).toBe(true);
    const visibleNames = payload.groups.flatMap((group: { files: { name: string }[] }) => group.files.map((file) => file.name));
    for (const excluded of [
      "foreign-copy.txt", "expired-active.txt", "expired-copy.txt", "deleted-active.txt", "deleted-copy.txt",
      "changed-left.txt", "changed-right.txt", "untrusted-left.txt", "untrusted-right.txt", "vault-copy-a.txt", "vault-copy-b.txt",
      "inherited-vault-copy-a.txt", "inherited-vault-copy-b.txt",
    ]) expect(visibleNames).not.toContain(excluded);
    expect(JSON.stringify(payload)).not.toContain("Private duplicate vault");
    expect(expiredActive.id).not.toBe(expiredCopy.id);
    expect(deletedActive.id).not.toBe(deletedCopy.id);
    expect(changedLeft.id).not.toBe(changedRight.id);

    await db.vaultAccessGrant.create({ data: { vaultId: lockedVault.id, sessionId, expiresAt: new Date(Date.now() + 10 * 60_000) } });
    const unlockedResponse = await duplicateReviewGet(request("/api/files/duplicate-review", "GET", token));
    const unlockedPayload = await unlockedResponse.json();
    const unlockedNames = unlockedPayload.groups.flatMap((group: { files: { name: string }[] }) => group.files.map((file) => file.name));
    expect(unlockedNames).toContain("vault-copy-a.txt");
    expect(unlockedNames).toContain("vault-copy-b.txt");
    expect(unlockedNames).toContain("inherited-vault-copy-a.txt");
    expect(unlockedNames).toContain("inherited-vault-copy-b.txt");
    expect(JSON.stringify(unlockedPayload)).not.toContain(primaryDigest);
    expect(JSON.stringify(unlockedPayload)).not.toContain(lockedDigest);
  });

  test("el preview ZIP no extrae por sí solo; la extracción explícita respeta el destino y descarga HTML/SVG como adjuntos", async () => {
    const { user, token } = await freshOwner();
    const target = await db.folder.create({ data: { userId: user.id, name: "Destino ZIP" } });
    const destinationListing = requireResponse(await foldersGet(request("/api/folders?all=1", "GET", token)));
    expect((await destinationListing.json()).folders.map((folder: { id: string }) => folder.id)).toContain(target.id);
    const archiveFile = await installZipFile(user.id, "bundle.zip", makeZip([
      { name: "nested/hello.txt", data: "hello from zip" },
      { name: "page.html", data: "<script>must not execute</script>" },
      { name: "vector.svg", data: "<svg><script>must not execute</script></svg>" },
    ]));

    const preview = requireResponse(await archiveGet(request(`/api/files/${archiveFile.id}/archive`, "GET", token), { params: Promise.resolve({ id: archiveFile.id }) }));
    expect(preview.status).toBe(200);
    const previewBody = await preview.json();
    expect(preview.headers.get("cache-control")).toContain("no-store");
    expect(previewBody.archive.fileCount).toBe(3);
    expect(previewBody.archive.entries.map((entry: { name: string }) => entry.name)).toContain("nested/hello.txt");
    expect(await db.fileItem.count({ where: { userId: user.id } })).toBe(1);
    expect(await db.uploadSession.count({ where: { userId: user.id } })).toBe(0);

    const other = await db.user.create({ data: { email: "other-zip@test.local", name: "Other", passwordHash: "unused" } });
    const otherSession = await createSession(other.id, "other-zip-test");
    const foreignFolder = await db.folder.create({ data: { userId: other.id, name: "Foreign destination" } });
    expect(requireResponse(await archiveGet(request(`/api/files/${archiveFile.id}/archive`, "GET", otherSession.token), { params: Promise.resolve({ id: archiveFile.id }) })).status).toBe(404);
    expect(requireResponse(await archivePost(request(`/api/files/${archiveFile.id}/archive`, "POST", otherSession.token, { folderId: target.id }), { params: Promise.resolve({ id: archiveFile.id }) })).status).toBe(404);
    expect(requireResponse(await archivePost(request(`/api/files/${archiveFile.id}/archive`, "POST", token, { folderId: foreignFolder.id }), { params: Promise.resolve({ id: archiveFile.id }) })).status).toBe(404);

    const extractedResponse = requireResponse(await archivePost(request(`/api/files/${archiveFile.id}/archive`, "POST", token, { folderId: target.id }), { params: Promise.resolve({ id: archiveFile.id }) }));
    expect(extractedResponse.status).toBe(201);
    expect(await extractedResponse.json()).toEqual({ extracted: 3 });
    const extractActivity = await db.activity.findMany({ where: { userId: user.id, type: "file_upload" } });
    expect(extractActivity).toHaveLength(1);
    expect(extractActivity[0].detail).toContain("Extrajiste 3 archivo(s)");
    const extracted = await db.fileItem.findMany({ where: { userId: user.id, id: { not: archiveFile.id } } });
    expect(extracted).toHaveLength(3);
    const html = extracted.find((file) => file.name === "page.html")!;
    const svg = extracted.find((file) => file.name === "vector.svg")!;
    expect(html.folderId).toBe(target.id);
    expect(svg.folderId).toBe(target.id);
    expect(html.mimeType).toBe("application/octet-stream");
    expect(svg.mimeType).toBe("application/octet-stream");
    const htmlResponse = await fileContentGet(request(`/api/files/${html.id}/content`, "GET", token), { params: Promise.resolve({ id: html.id }) });
    const svgResponse = await fileContentGet(request(`/api/files/${svg.id}/content`, "GET", token), { params: Promise.resolve({ id: svg.id }) });
    for (const response of [htmlResponse, svgResponse]) {
      expect(response.headers.get("content-type")).toBe("application/octet-stream");
      expect(response.headers.get("content-disposition")).toContain("attachment");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("content-security-policy")).toContain("sandbox");
    }
    expect(await readFile(resolveUploadPath(extracted.find((file) => file.name === "hello.txt")!.storagePath)!)).toEqual(Buffer.from("hello from zip"));
  });

  test("HTML, SVG y scripts se descargan como adjuntos binarios sin ejecutar y conservan los controles de acceso", async () => {
    const { user, token } = await freshOwner();
    const cases = [
      {
        name: "payload.html", mimeType: "text/html", category: "texto",
        content: "<!doctype html><script>globalThis.__aegisPwned=true</script><img src=x onerror=alert(1)>",
      },
      {
        name: "payload.svg", mimeType: "image/svg+xml", category: "imagen",
        content: "<svg xmlns=\"http://www.w3.org/2000/svg\" onload=\"alert(1)\"><script>globalThis.__aegisPwned=true</script></svg>",
      },
      {
        name: "module.mjs", mimeType: "text/javascript", category: "texto",
        content: "globalThis.__aegisPwned=true;",
      },
      {
        name: "spoofed.html", mimeType: "text/plain", category: "texto",
        content: "<script>globalThis.__aegisPwned=true</script>",
      },
    ];
    const installed: Array<{ id: string; name: string; mimeType: string; category: string; content: string }> = [];
    for (const item of cases) {
      const file = await installContentFile(user.id, item.name, item.mimeType, item.category, item.content);
      installed.push({ id: file.id, name: file.name, mimeType: file.mimeType, category: file.category, content: item.content });
    }

    const firstFile = installed[0];
    expect((await fileContentGet(request(`/api/files/${firstFile.id}/content`), { params: Promise.resolve({ id: firstFile.id }) })).status).toBe(401);

    for (const item of installed) {
      const response = requireResponse(await fileContentGet(request(`/api/files/${item.id}/content`, "GET", token), { params: Promise.resolve({ id: item.id }) }));
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("application/octet-stream");
      expect(response.headers.get("content-disposition")).toContain("attachment");
      expect(response.headers.get("content-disposition")).toContain(encodeURIComponent(item.name));
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(response.headers.get("content-security-policy")).toContain("sandbox");
      expect(response.headers.get("content-security-policy")).toContain("script-src 'none'");
      expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
      expect(response.headers.get("x-frame-options")).toBe("DENY");
      expect(response.headers.get("referrer-policy")).toBe("no-referrer");
      expect(response.headers.get("cross-origin-resource-policy")).toBe("same-origin");
      expect(response.headers.get("access-control-allow-origin")).toBeNull();
      expect(Buffer.from(await response.arrayBuffer())).toEqual(Buffer.from(item.content));

      const forcedDownload = requireResponse(await fileContentGet(request(`/api/files/${item.id}/content?download=1`, "GET", token), { params: Promise.resolve({ id: item.id }) }));
      expect(forcedDownload.headers.get("content-type")).toBe("application/octet-stream");
      expect(forcedDownload.headers.get("content-disposition")).toContain("attachment");
    }

    const other = await db.user.create({ data: { email: "other-active-content@test.local", name: "Other", passwordHash: "unused" } });
    const otherSession = await createSession(other.id, "other-active-content");
    expect((await fileContentGet(request(`/api/files/${firstFile.id}/content`, "GET", otherSession.token), { params: Promise.resolve({ id: firstFile.id }) })).status).toBe(404);

    const invite = await db.inviteCode.create({
      data: { userId: user.id, code: "AEGIS-ACTIVE-DOWNLOAD", targetType: "FILE", targetId: firstFile.id, targetName: firstFile.name, permission: "READ", expiresAt: new Date(Date.now() + 60_000) },
    });
    const guest = await createSession(user.id, "active-content-guest", "INVITE", invite.id);
    const guestResponse = requireResponse(await fileContentGet(request(`/api/files/${firstFile.id}/content`, "GET", guest.token), { params: Promise.resolve({ id: firstFile.id }) }));
    expect(guestResponse.status).toBe(200);
    expect(guestResponse.headers.get("content-disposition")).toContain("attachment");
    expect((await fileContentGet(request(`/api/files/${installed[1].id}/content`, "GET", guest.token), { params: Promise.resolve({ id: installed[1].id }) })).status).toBe(403);

    const lockedVault = await db.vault.create({ data: { userId: user.id, name: "Active content locked", pinHash: hashPin("2468") } });
    const lockedFile = await makeFile(user.id, lockedVault.id, "locked.html");
    expect((await fileContentGet(request(`/api/files/${lockedFile.id}/content`, "GET", token), { params: Promise.resolve({ id: lockedFile.id }) })).status).toBe(423);
  });

  test("la lectura de búsqueda local respeta propietario, bóvedas desbloqueadas y límite de bytes sin afectar descargas", async () => {
    const { user, token } = await freshOwner();
    const ownFile = await installContentFile(user.id, "local-note.txt", "text/plain", "texto", "frase solo en el navegador");
    const lockedVault = await db.vault.create({ data: { userId: user.id, name: "Bóveda de búsqueda protegida", pinHash: hashPin("2468") } });
    const lockedFile = await installContentFile(user.id, "private-note.txt", "text/plain", "texto", "contenido de bóveda cerrada", { vaultId: lockedVault.id });

    const other = await db.user.create({ data: { email: "other-local-search@test.local", name: "Other", passwordHash: "unused" } });
    const otherSession = await createSession(other.id, "other-local-search");
    const foreignFile = await installContentFile(other.id, "foreign-note.txt", "text/plain", "texto", "contenido de otra cuenta");

    const listing = await filesGet(request("/api/files?documents=1&sort=name", "GET", token));
    expect(listing.status).toBe(200);
    expect(listing.headers.get("cache-control")).toContain("no-store");
    const listedIds = (await listing.json()).files.map((item: { id: string }) => item.id);
    expect(listedIds).toContain(ownFile.id);
    expect(listedIds).not.toContain(lockedFile.id);
    expect(listedIds).not.toContain(foreignFile.id);

    const ownRead = await fileContentGet(request(`/api/files/${ownFile.id}/content?localSearch=1`, "GET", token), { params: Promise.resolve({ id: ownFile.id }) });
    expect(ownRead.status).toBe(200);
    expect(ownRead.headers.get("cache-control")).toContain("no-store");
    expect(ownRead.headers.get("content-length")).toBe(String(Buffer.byteLength("frase solo en el navegador")));
    expect(await ownRead.text()).toBe("frase solo en el navegador");
    expect((await fileContentGet(request(`/api/files/${foreignFile.id}/content?localSearch=1`, "GET", token), { params: Promise.resolve({ id: foreignFile.id }) })).status).toBe(404);
    expect((await fileContentGet(request(`/api/files/${lockedFile.id}/content?localSearch=1`, "GET", token), { params: Promise.resolve({ id: lockedFile.id }) })).status).toBe(423);
    expect((await fileContentGet(request(`/api/files/${ownFile.id}/content?localSearch=1`, "GET", otherSession.token), { params: Promise.resolve({ id: ownFile.id }) })).status).toBe(404);

    const oversized = await installContentFile(user.id, "too-large.txt", "text/plain", "texto", "x".repeat(LOCAL_SEARCH_MAX_FILE_BYTES + 1));
    await db.fileItem.update({ where: { id: oversized.id }, data: { size: 10 } });
    const boundedRead = await fileContentGet(request(`/api/files/${oversized.id}/content?localSearch=1`, "GET", token), { params: Promise.resolve({ id: oversized.id }) });
    expect(boundedRead.status).toBe(413);
    expect(boundedRead.headers.get("cache-control")).toContain("no-store");

    const regularDownload = await fileContentGet(request(`/api/files/${oversized.id}/content`, "GET", token), { params: Promise.resolve({ id: oversized.id }) });
    expect(regularDownload.status).toBe(200);
    expect((await regularDownload.arrayBuffer()).byteLength).toBe(LOCAL_SEARCH_MAX_FILE_BYTES + 1);
  });

  test("imagen raster y PDF conservan sus previews inline habituales", async () => {
    const { user, token } = await freshOwner();
    const image = await installContentFile(user.id, "pixel.png", "image/png", "imagen", "raster fixture");
    const pdf = await installContentFile(user.id, "document.pdf", "application/pdf", "pdf", "%PDF-1.7 fixture");
    for (const file of [image, pdf]) {
      const response = requireResponse(await fileContentGet(request(`/api/files/${file.id}/content`, "GET", token), { params: Promise.resolve({ id: file.id }) }));
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe(file.mimeType);
      expect(response.headers.get("content-disposition")).toContain("inline");
    }
  });

  test("el preview rechaza ZIP Slip, rutas absolutas, entradas cifradas, symlinks, tamaños excesivos y ratios abusivos", async () => {
    const { user, token } = await freshOwner();
    const cases: { name: string; entry: ZipFixtureEntry; status: number }[] = [
      { name: "slip.zip", entry: { name: "../outside.txt", data: "x" }, status: 422 },
      { name: "absolute.zip", entry: { name: "/etc/passwd", data: "x" }, status: 422 },
      { name: "encrypted.zip", entry: { name: "secret.txt", data: "x", encrypted: true }, status: 415 },
      { name: "symlink.zip", entry: { name: "link", data: "target", symlink: true }, status: 415 },
      { name: "oversized.zip", entry: { name: "large.bin", data: "x", declaredSize: 128 * 1024 * 1024 + 1 }, status: 413 },
      { name: "bomb.zip", entry: { name: "bomb.bin", data: Buffer.alloc(100_000, 0x41) }, status: 413 },
    ];
    for (const item of cases) {
      const archiveFile = await installZipFile(user.id, item.name, makeZip([item.entry]));
      const response = requireResponse(await archiveGet(request(`/api/files/${archiveFile.id}/archive`, "GET", token), { params: Promise.resolve({ id: archiveFile.id }) }));
      expect(response.status).toBe(item.status);
    }
    expect(await db.uploadSession.count({ where: { userId: user.id } })).toBe(0);
  });

  test("la extracción ZIP comprueba cuota antes de crear carpetas, sesiones o archivos parciales", async () => {
    const { user, token } = await freshOwner();
    const archiveFile = await installZipFile(user.id, "quota.zip", makeZip([{ name: "nested/file.txt", data: "not enough quota" }]));
    await db.user.update({ where: { id: user.id }, data: { storageLimitMb: 1, storageReservedBytes: BigInt(1024 * 1024) } });
    const response = requireResponse(await archivePost(request(`/api/files/${archiveFile.id}/archive`, "POST", token, {}), { params: Promise.resolve({ id: archiveFile.id }) }));
    expect(response.status).toBe(507);
    expect(await db.uploadSession.count({ where: { userId: user.id } })).toBe(0);
    expect(await db.fileItem.count({ where: { userId: user.id } })).toBe(1);
    expect(await db.folder.count({ where: { userId: user.id } })).toBe(0);
    expect((await db.user.findUniqueOrThrow({ where: { id: user.id } })).storageReservedBytes).toBe(BigInt(1024 * 1024));
  });

  test("la extracción comprueba CRC-32 y revierte los temporales cuando el contenido está corrupto", async () => {
    const { user, token } = await freshOwner();
    const corruptBytes = makeZip([{ name: "nested/corrupt.txt", data: "content whose CRC will be changed" }]);
    const centralOffset = corruptBytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    expect(centralOffset).toBeGreaterThanOrEqual(0);
    corruptBytes.writeUInt32LE((corruptBytes.readUInt32LE(centralOffset + 16) ^ 1) >>> 0, centralOffset + 16);
    const archiveFile = await installZipFile(user.id, "corrupt.zip", corruptBytes);

    expect(requireResponse(await archiveGet(request(`/api/files/${archiveFile.id}/archive`, "GET", token), { params: Promise.resolve({ id: archiveFile.id }) })).status).toBe(200);
    const response = requireResponse(await archivePost(request(`/api/files/${archiveFile.id}/archive`, "POST", token, {}), { params: Promise.resolve({ id: archiveFile.id }) }));
    expect(response.status).toBe(422);
    expect(await db.fileItem.count({ where: { userId: user.id } })).toBe(1);
    expect(await db.uploadSession.count({ where: { userId: user.id } })).toBe(0);
    expect(await db.folder.count({ where: { userId: user.id } })).toBe(0);
    expect((await db.user.findUniqueOrThrow({ where: { id: user.id } })).storageReservedBytes).toBe(BigInt(0));
  });

  test("la sesión nueva guarda un digest y getAuth admite y migra una sesión antigua", async () => {
    const { user, token, sessionId } = await freshOwner();
    const stored = await db.session.findUnique({ where: { id: sessionId } });
    expect(stored?.token).toBe(digestSessionToken(token));
    expect(stored?.token).not.toBe(token);
    expect((await (await authGet(request("/api/auth", "GET", token))).json()).authenticated).toBe(true);

    const legacyToken = randomToken();
    const legacy = await db.session.create({ data: { token: legacyToken, userId: user.id, expiresAt: new Date(Date.now() + 60_000) } });
    expect((await (await authGet(request("/api/auth", "GET", legacyToken))).json()).authenticated).toBe(true);
    expect((await db.session.findUnique({ where: { id: legacy.id } }))?.token).toBe(digestSessionToken(legacyToken));
  });

  test("la sesión expirada se rechaza y logout revoca una sesión cuyo token está en digest", async () => {
    const { token, sessionId } = await freshOwner();
    await db.session.update({ where: { id: sessionId }, data: { expiresAt: new Date(Date.now() - 1_000) } });
    expect((await (await authGet(request("/api/auth", "GET", token))).json()).authenticated).toBe(false);

    const owner = await db.user.findUniqueOrThrow({ where: { email: "owner@test.local" } });
    const active = await createSession(owner.id, "logout-test");
    const logout = await authPost(request("/api/auth", "POST", active.token, { action: "logout" }));
    expect(logout.status).toBe(200);
    const revoked = await db.session.findUnique({ where: { id: active.id } });
    expect(revoked?.revoked).toBe(true);
    expect((await (await authGet(request("/api/auth", "GET", active.token))).json()).authenticated).toBe(false);
  });

  test("los códigos MFA requieren reautenticación, guardan solo hashes y solo aparecen en una respuesta no-cache", async () => {
    const owner = await freshMfaOwner();
    const missingTotp = await authPost(request("/api/auth", "POST", owner.token, {
      action: "generate-mfa-recovery-codes", password: owner.password,
    }));
    expect(missingTotp.status).toBe(400);

    const wrongPassword = await authPost(request("/api/auth", "POST", owner.token, {
      action: "generate-mfa-recovery-codes", password: "WrongPass123!", totp: totpCode(owner.secret),
    }));
    expect(wrongPassword.status).toBe(403);
    const correctTotp = totpCode(owner.secret);
    const wrongTotp = String((Number(correctTotp) + 12_345) % 1_000_000).padStart(6, "0");
    const invalidTotp = await authPost(request("/api/auth", "POST", owner.token, {
      action: "generate-mfa-recovery-codes", password: owner.password, totp: wrongTotp,
    }));
    expect(invalidTotp.status).toBe(403);
    expect(await db.mfaRecoveryCode.count({ where: { userId: owner.user.id } })).toBe(0);

    const generated = await generateRecoveryCodes(owner.token, owner.password, owner.secret);
    expect(generated.status).toBe(200);
    expect(generated.headers.get("cache-control")).toContain("no-store");
    const payload = await generated.json();
    expect(payload.codes).toHaveLength(MFA_RECOVERY_CODE_COUNT);
    expect(new Set(payload.codes).size).toBe(MFA_RECOVERY_CODE_COUNT);
    expect(payload.codes[0]).toMatch(/^[A-F0-9]{8}(-[A-F0-9]{8}){3}$/);

    const stored = await db.mfaRecoveryCode.findMany({ where: { userId: owner.user.id } });
    expect(stored).toHaveLength(MFA_RECOVERY_CODE_COUNT);
    expect(stored.every((row) => /^[a-f0-9]{32}$/.test(row.salt) && /^[a-f0-9]{64}$/.test(row.codeHash))).toBe(true);
    expect(JSON.stringify(stored)).not.toContain(payload.codes[0]);

    const settings = await settingsGet(request("/api/settings", "GET", owner.token));
    const settingsJson = await settings.json();
    expect(settingsJson.user.mfaRecoveryCodesRemaining).toBe(MFA_RECOVERY_CODE_COUNT);
    expect(JSON.stringify(settingsJson)).not.toContain(payload.codes[0]);
    const authJson = await (await authGet(request("/api/auth", "GET", owner.token))).json();
    expect(JSON.stringify(authJson)).not.toContain(payload.codes[0]);
    const activities = await db.activity.findMany({ where: { userId: owner.user.id } });
    expect(JSON.stringify(activities)).not.toContain(payload.codes[0]);
    expect(settings.status).toBe(200);
  });

  test("cada código MFA es de un solo uso y no puede utilizarse desde otra cuenta", async () => {
    const owner = await freshMfaOwner("mfa-first@test.local");
    const other = await freshMfaOwner("mfa-other@test.local");
    const generated = await generateRecoveryCodes(owner.token, owner.password, owner.secret);
    const [code, ...remainingCodes] = (await generated.json()).codes as string[];
    expect(remainingCodes).toHaveLength(MFA_RECOVERY_CODE_COUNT - 1);

    const crossAccountAttempt = await authPost(request("/api/auth", "POST", undefined, {
      action: "login", email: other.user.email, password: other.password, recoveryCode: code,
    }));
    expect(crossAccountAttempt.status).toBe(401);
    expect(await db.mfaRecoveryCode.count({ where: { userId: owner.user.id, consumedAt: null } })).toBe(MFA_RECOVERY_CODE_COUNT);

    const accepted = await authPost(request("/api/auth", "POST", undefined, {
      action: "login", email: owner.user.email, password: owner.password, recoveryCode: code,
    }));
    expect(accepted.status).toBe(200);
    const replay = await authPost(request("/api/auth", "POST", undefined, {
      action: "login", email: owner.user.email, password: owner.password, recoveryCode: code,
    }));
    expect(replay.status).toBe(401);
    expect(await db.mfaRecoveryCode.count({ where: { userId: owner.user.id, consumedAt: null } })).toBe(MFA_RECOVERY_CODE_COUNT - 1);
    expect(await db.mfaRecoveryCode.count({ where: { userId: other.user.id } })).toBe(0);
  });

  test("dos intentos concurrentes solo consumen una vez el mismo código", async () => {
    const owner = await freshMfaOwner();
    const generated = await generateRecoveryCodes(owner.token, owner.password, owner.secret);
    const [code] = (await generated.json()).codes as string[];

    const results = await Promise.all([
      consumeMfaRecoveryCode(owner.user.id, code),
      consumeMfaRecoveryCode(owner.user.id, code),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await db.mfaRecoveryCode.count({ where: { userId: owner.user.id, consumedAt: { not: null } } })).toBe(1);
  });

  test("desactivar 2FA elimina sus códigos y no permite generar en una cuenta sin 2FA", async () => {
    const owner = await freshMfaOwner();
    const generated = await generateRecoveryCodes(owner.token, owner.password, owner.secret);
    expect(generated.status).toBe(200);
    const disabled = await authPost(request("/api/auth", "POST", owner.token, { action: "2fa-disable", password: owner.password }));
    expect(disabled.status).toBe(200);
    expect(await db.mfaRecoveryCode.count({ where: { userId: owner.user.id } })).toBe(0);

    const rejected = await authPost(request("/api/auth", "POST", owner.token, {
      action: "generate-mfa-recovery-codes", password: owner.password, totp: totpCode(owner.secret),
    }));
    expect(rejected.status).toBe(409);
  });

  test("la invitación permite solo su archivo explícito y su expiración o revocación invalida la sesión invitada", async () => {
    const { user } = await freshOwner();
    const file = await makeFile(user.id);
    const other = await makeFile(user.id, null, "private.txt");
    const invite = await db.inviteCode.create({
      data: { userId: user.id, code: "AEGIS-TEST-0001", targetType: "FILE", targetId: file.id, targetName: file.name, permission: "READ", expiresAt: new Date(Date.now() + 60_000) },
    });
    const invitedSession = await createSession(user.id, "guest-test", "INVITE", invite.id);
    const guestResponse = await filesGet(request("/api/files", "GET", invitedSession.token));
    expect(guestResponse.status).toBe(200);
    expect((await guestResponse.json()).files.map((item: { id: string }) => item.id)).toEqual([file.id]);
    expect(other.id).not.toBe(file.id);

    await db.inviteCode.update({ where: { id: invite.id }, data: { revoked: true } });
    expect((await filesGet(request("/api/files", "GET", invitedSession.token))).status).toBe(401);

    const expiring = await db.inviteCode.create({
      data: { userId: user.id, code: "AEGIS-TEST-0002", targetType: "FILE", targetId: file.id, targetName: file.name, expiresAt: new Date(Date.now() + 60_000) },
    });
    const expiringSession = await createSession(user.id, "guest-test", "INVITE", expiring.id);
    await db.inviteCode.update({ where: { id: expiring.id }, data: { expiresAt: new Date(Date.now() - 1_000) } });
    expect((await (await authGet(request("/api/auth", "GET", expiringSession.token))).json()).authenticated).toBe(false);
  });

  test("PIN de nota valida formato, limita intentos persistentemente y desbloquea contenido solo con PIN correcto", async () => {
    const { user, token } = await freshOwner();
    const malformed = await notesPost(request("/api/notes", "POST", token, { title: "Invalid", content: "x", pin: "12a4" }));
    expect(malformed.status).toBe(400);
    const short = await notesPost(request("/api/notes", "POST", token, { title: "Short", content: "x", pin: "123" }));
    expect(short.status).toBe(400);

    const created = await notesPost(request("/api/notes", "POST", token, { title: "Private", content: "note-secret", pin: "4826" }));
    expect(created.status).toBe(200);
    const dto = (await created.json()).note;
    expect(dto.content).toBe("");
    expect("pinHash" in dto).toBe(false);
    const id = dto.id as string;
    const listing = await notesGet(request("/api/notes", "GET", token));
    expect((await listing.json()).notes.find((item: { id: string }) => item.id === id).content).toBe("");

    for (let attempt = 1; attempt <= 4; attempt++) {
      const response = await noteUnlock(request(`/api/notes/${id}/unlock`, "POST", token, { pin: "0000" }), { params: Promise.resolve({ id }) });
      expect(response.status).toBe(423);
      expect((await response.json()).error).toBe("pin_incorrect");
      expect((await db.note.findUnique({ where: { id } }))?.pinFailedAttempts).toBe(attempt);
    }
    const fifth = await noteUnlock(request(`/api/notes/${id}/unlock`, "POST", token, { pin: "0000" }), { params: Promise.resolve({ id }) });
    expect((await fifth.json()).error).toBe("pin_locked");
    const locked = await db.note.findUnique({ where: { id } });
    expect(locked?.pinFailedAttempts).toBe(5);
    expect(locked?.pinLockedUntil?.getTime()).toBeGreaterThan(Date.now());

    await db.note.update({ where: { id }, data: { pinLockedUntil: new Date(Date.now() - 1_000) } });
    const unlocked = await noteUnlock(request(`/api/notes/${id}/unlock`, "POST", token, { pin: "4826" }), { params: Promise.resolve({ id }) });
    expect(unlocked.status).toBe(200);
    expect((await unlocked.json()).note.content).toBe("note-secret");
    expect((await db.note.findUnique({ where: { id } }))?.pinFailedAttempts).toBe(0);

    const edited = await notesPatch(request("/api/notes", "PATCH", token, { id, unlockPin: "4826", title: "Updated" }));
    expect(edited.status).toBe(200);
    expect((await edited.json()).note.content).toBe("");
    expect(await db.noteVersion.count({ where: { noteId: id } })).toBe(1);
    const trashed = await notesDelete(request("/api/notes", "DELETE", token, { id, pin: "4826" }));
    expect(trashed.status).toBe(200);
    expect((await db.note.findUnique({ where: { id } }))?.deletedAt).not.toBeNull();
    expect((await notesDelete(request("/api/notes", "DELETE", token, { id, pin: "4826", permanent: true }))).status).toBe(200);
    expect(await db.note.findUnique({ where: { id } })).toBeNull();
    expect(await db.noteVersion.count({ where: { noteId: id } })).toBe(0);
    expect(user.id).toBeTruthy();
  });

  test("el historial conserva snapshots privados y restaura solo versiones de la nota del propietario", async () => {
    const { user, token } = await freshOwner();
    const created = await notesPost(request("/api/notes", "POST", token, { title: "Plan inicial", content: "Primera idea", tags: ["proyecto"] }));
    expect(created.status).toBe(200);
    const id = (await created.json()).note.id as string;

    expect((await notesPatch(request("/api/notes", "PATCH", token, { id, isFavorite: true }))).status).toBe(200);
    expect(await db.noteVersion.count({ where: { noteId: id, userId: user.id } })).toBe(0);

    const changed = await notesPatch(request("/api/notes", "PATCH", token, { id, title: "Plan actualizado", content: "Idea revisada", tags: ["nuevo"] }));
    expect(changed.status).toBe(200);
    const unauthenticated = await noteVersionsGet(request(`/api/notes/${id}/versions`), { params: Promise.resolve({ id }) });
    expect(unauthenticated.status).toBe(401);
    const list = await noteVersionsGet(request(`/api/notes/${id}/versions`, "GET", token), { params: Promise.resolve({ id }) });
    expect(list.status).toBe(200);
    const versions = (await list.json()).versions as Array<{ id: string; title: string; createdAt: string }>;
    expect(versions).toHaveLength(1);
    expect(versions[0].title).toBe("Plan inicial");
    expect("content" in versions[0]).toBe(false);

    const preview = await noteVersionsGet(
      request(`/api/notes/${id}/versions?versionId=${versions[0].id}`, "GET", token),
      { params: Promise.resolve({ id }) },
    );
    expect(preview.status).toBe(200);
    const previewBody = await preview.json();
    expect(previewBody.version.content).toBe("Primera idea");
    expect(previewBody.version.tags).toBe(JSON.stringify(["proyecto"]));
    expect(preview.headers.get("cache-control")).toBe("private, no-store");

    const otherUser = await db.user.create({ data: { email: "other-note-owner@test.local", name: "Other", passwordHash: "unused" } });
    const otherSession = await createSession(otherUser.id, "other-owner-test");
    const foreignPreview = await noteVersionsGet(
      request(`/api/notes/${id}/versions?versionId=${versions[0].id}`, "GET", otherSession.token),
      { params: Promise.resolve({ id }) },
    );
    expect(foreignPreview.status).toBe(404);

    const restored = await noteVersionRestore(
      request(`/api/notes/${id}/versions/${versions[0].id}/restore`, "POST", token, {}),
      { params: Promise.resolve({ id, versionId: versions[0].id }) },
    );
    expect(restored.status).toBe(200);
    const restoredBody = await restored.json();
    expect(restoredBody.restored).toBe(true);
    expect(restoredBody.note.title).toBe("Plan inicial");
    expect(restoredBody.note.content).toBe("Primera idea");
    expect(JSON.parse(restoredBody.note.tags)).toEqual(["proyecto"]);
    expect(await db.noteVersion.count({ where: { noteId: id, userId: user.id } })).toBe(2);

    const repeatedRestore = await noteVersionRestore(
      request(`/api/notes/${id}/versions/${versions[0].id}/restore`, "POST", token, {}),
      { params: Promise.resolve({ id, versionId: versions[0].id }) },
    );
    expect((await repeatedRestore.json()).restored).toBe(false);
    expect(await db.noteVersion.count({ where: { noteId: id, userId: user.id } })).toBe(2);
  });

  test("limita la respuesta y la retención efectiva a las 50 versiones más recientes", async () => {
    const { user, token } = await freshOwner();
    const created = await notesPost(request("/api/notes", "POST", token, { title: "Límite", content: "Actual" }));
    const id = (await created.json()).note.id as string;
    const firstTimestamp = Date.now() - 100_000;
    for (let index = 0; index < 52; index++) {
      await db.noteVersion.create({
        data: { noteId: id, userId: user.id, versionNumber: index + 1, title: `Anterior ${index}`, content: `Contenido ${index}`, tags: "[]", createdAt: new Date(firstTimestamp + index * 1_000) },
      });
    }
    const oldest = await db.noteVersion.findFirst({ where: { noteId: id, userId: user.id }, orderBy: { versionNumber: "asc" }, select: { id: true } });
    const list = await noteVersionsGet(request(`/api/notes/${id}/versions`, "GET", token), { params: Promise.resolve({ id }) });
    expect((await list.json()).versions).toHaveLength(50);

    const changed = await notesPatch(request("/api/notes", "PATCH", token, { id, content: "Actualizada" }));
    expect(changed.status).toBe(200);
    expect(await db.noteVersion.count({ where: { noteId: id, userId: user.id } })).toBe(50);
    expect(oldest && await db.noteVersion.findUnique({ where: { id: oldest.id } })).toBeNull();
  });

  test("historial exige el PIN actual y respeta el bloqueo de bóvedas", async () => {
    const { user, token } = await freshOwner();
    const protectedCreate = await notesPost(request("/api/notes", "POST", token, { title: "Protegida", content: "Secreto v1", pin: "4826" }));
    const protectedId = (await protectedCreate.json()).note.id as string;
    expect((await notesPatch(request("/api/notes", "PATCH", token, { id: protectedId, unlockPin: "4826", content: "Secreto v2" }))).status).toBe(200);

    const missingPin = await noteVersionsGet(request(`/api/notes/${protectedId}/versions`, "GET", token), { params: Promise.resolve({ id: protectedId }) });
    expect(missingPin.status).toBe(400);
    const wrongPin = await noteVersionsGet(
      request(`/api/notes/${protectedId}/versions`, "GET", token, undefined, { "x-note-pin": "0000" }),
      { params: Promise.resolve({ id: protectedId }) },
    );
    expect(wrongPin.status).toBe(423);
    const correctPin = await noteVersionsGet(
      request(`/api/notes/${protectedId}/versions`, "GET", token, undefined, { "x-note-pin": "4826" }),
      { params: Promise.resolve({ id: protectedId }) },
    );
    expect(correctPin.status).toBe(200);
    const protectedVersions = (await correctPin.json()).versions as Array<{ id: string }>;
    const protectedPreview = await noteVersionsGet(
      request(`/api/notes/${protectedId}/versions?versionId=${protectedVersions[0].id}`, "GET", token, undefined, { "x-note-pin": "4826" }),
      { params: Promise.resolve({ id: protectedId }) },
    );
    expect((await protectedPreview.json()).version.content).toBe("Secreto v1");

    const protectedRestoreMissingPin = await noteVersionRestore(
      request(`/api/notes/${protectedId}/versions/${protectedVersions[0].id}/restore`, "POST", token, {}),
      { params: Promise.resolve({ id: protectedId, versionId: protectedVersions[0].id }) },
    );
    expect(protectedRestoreMissingPin.status).toBe(400);
    const protectedRestore = await noteVersionRestore(
      request(`/api/notes/${protectedId}/versions/${protectedVersions[0].id}/restore`, "POST", token, { unlockPin: "4826" }),
      { params: Promise.resolve({ id: protectedId, versionId: protectedVersions[0].id }) },
    );
    expect(protectedRestore.status).toBe(200);
    expect((await protectedRestore.json()).note.content).toBe("");
    expect((await db.note.findUnique({ where: { id: protectedId } }))?.content).toBe("Secreto v1");

    const vault = await db.vault.create({ data: { userId: user.id, name: "Historial privado", pinHash: hashPin("1357") } });
    const vaultNote = await db.note.create({ data: { userId: user.id, vaultId: vault.id, title: "Bóveda", content: "Ahora", tags: "[]" } });
    await db.noteVersion.create({ data: { noteId: vaultNote.id, userId: user.id, versionNumber: 1, title: "Bóveda antes", content: "Antes", tags: "[]" } });
    const lockedHistory = await noteVersionsGet(request(`/api/notes/${vaultNote.id}/versions`, "GET", token), { params: Promise.resolve({ id: vaultNote.id }) });
    expect(lockedHistory.status).toBe(423);

    const vaultUnlock = await vaultsPatch(request("/api/vaults", "PATCH", token, { id: vault.id, action: "unlock", pin: "1357" }));
    expect(vaultUnlock.status).toBe(200);
    const accessibleHistory = await noteVersionsGet(request(`/api/notes/${vaultNote.id}/versions`, "GET", token), { params: Promise.resolve({ id: vaultNote.id }) });
    expect(accessibleHistory.status).toBe(200);
  });

  test("PIN de bóveda concede acceso real por sesión, con lockout y expiración", async () => {
    const { user, token } = await freshOwner();
    const vault = await db.vault.create({ data: { userId: user.id, name: "Protected", pinHash: hashPin("2468") } });
    const file = await makeFile(user.id, vault.id, "vault-secret.txt");
    const before = await filesGet(request(`/api/files?vaultId=${vault.id}`, "GET", token));
    expect(before.status).toBe(423);
    const listedBefore = await filesGet(request("/api/files", "GET", token));
    expect((await listedBefore.json()).files.some((item: { id: string }) => item.id === file.id)).toBe(false);

    const wrong = await vaultsPatch(request("/api/vaults", "PATCH", token, { id: vault.id, action: "unlock", pin: "0000" }));
    expect(wrong.status).toBe(423);
    expect((await db.vault.findUnique({ where: { id: vault.id } }))?.pinFailedAttempts).toBe(1);
    const unlocked = await vaultsPatch(request("/api/vaults", "PATCH", token, { id: vault.id, action: "unlock", pin: "2468" }));
    expect(unlocked.status).toBe(200);
    const expiresAt = new Date((await unlocked.json()).expiresAt as string);
    expect(expiresAt.getTime()).toBeGreaterThan(Date.now());
    expect((await filesGet(request(`/api/files?vaultId=${vault.id}`, "GET", token))).status).toBe(200);

    const { token: otherToken } = await createSession(user.id, "different-session");
    expect((await filesGet(request(`/api/files?vaultId=${vault.id}`, "GET", otherToken))).status).toBe(423);
    await db.vaultAccessGrant.update({ where: { vaultId_sessionId: { vaultId: vault.id, sessionId: (await db.session.findFirst({ where: { token: digestSessionToken(token) } }))!.id } }, data: { expiresAt: new Date(Date.now() - 1_000) } });
    expect((await filesGet(request(`/api/files?vaultId=${vault.id}`, "GET", token))).status).toBe(423);
    const vaultList = await vaultsGet(request("/api/vaults", "GET", token));
    expect((await vaultList.json()).vaults.find((item: { id: string }) => item.id === vault.id).locked).toBe(true);
  });

  test("el acceso de bóveda cerrada se hereda a carpetas y archivos antiguos sin vaultId directo", async () => {
    const { user, token } = await freshOwner();
    const vault = await db.vault.create({ data: { userId: user.id, name: "Legacy protected", pinHash: hashPin("1357") } });
    const root = await db.folder.create({ data: { userId: user.id, name: "Protected root", vaultId: vault.id } });
    const child = await db.folder.create({ data: { userId: user.id, name: "Legacy child", parentId: root.id, vaultId: null } });
    const file = await makeFile(user.id, null, "legacy-secret.txt");
    await db.fileItem.update({ where: { id: file.id }, data: { folderId: child.id } });
    const openVault = await db.vault.create({ data: { userId: user.id, name: "Open vault" } });
    const inconsistentFolder = await db.folder.create({ data: { userId: user.id, name: "Mismatched child", parentId: root.id, vaultId: openVault.id } });
    const inconsistentFile = await makeFile(user.id, openVault.id, "mismatched-secret.txt");
    await db.fileItem.update({ where: { id: inconsistentFile.id }, data: { folderId: inconsistentFolder.id } });

    const listing = await filesGet(request("/api/files", "GET", token));
    expect((await listing.json()).files.some((item: { id: string }) => item.id === file.id)).toBe(false);
    const inconsistentListing = await filesGet(request("/api/files", "GET", token));
    expect((await inconsistentListing.json()).files.some((item: { id: string }) => item.id === inconsistentFile.id)).toBe(false);
    const rootFolders = await foldersGet(request("/api/folders?parentId=root", "GET", token));
    expect((await rootFolders.json()).folders.some((item: { id: string }) => item.id === root.id)).toBe(false);
    expect((await foldersGet(request(`/api/folders?parentId=${child.id}`, "GET", token))).status).toBe(423);
    expect((await fileContentGet(request(`/api/files/${file.id}/content`, "GET", token), { params: Promise.resolve({ id: file.id }) })).status).toBe(423);
    expect((await fileContentGet(request(`/api/files/${inconsistentFile.id}/content`, "GET", token), { params: Promise.resolve({ id: inconsistentFile.id }) })).status).toBe(423);
    expect((await invitesPost(request("/api/invites", "POST", token, { targetType: "FOLDER", targetId: child.id }))).status).toBe(423);
    await db.inviteCode.create({ data: { userId: user.id, code: "AEGIS-ABCD-2345", targetType: "FOLDER", targetId: child.id, targetName: child.name, permission: "READ", expiresAt: new Date(Date.now() + 60_000) } });
    await db.notification.create({ data: { userId: user.id, type: "invite", title: "Código creado", body: `Comparte AEGIS-ABCD-2345 para "${child.name}".` } });
    const notifications = await notificationsGet(request("/api/notifications", "GET", token));
    const inviteNotification = (await notifications.json()).notifications.find((item: { type: string }) => item.type === "invite");
    expect(inviteNotification.body).not.toContain("AEGIS-ABCD-2345");
    expect(inviteNotification.body).not.toContain(child.name);
    await db.activity.create({ data: { userId: user.id, type: "invite_create", detail: `Creaste una invitación para ${child.name}`, meta: "{}" } });
    const activities = await activityGet(request("/api/activity", "GET", token));
    expect((await activities.json()).activities.some((item: { type: string }) => item.type === "invite_create")).toBe(false);

    expect((await vaultsPatch(request("/api/vaults", "PATCH", token, { id: vault.id, action: "unlock", pin: "1357" }))).status).toBe(200);
    const visibleAfterUnlock = await filesGet(request("/api/files", "GET", token));
    expect((await visibleAfterUnlock.json()).files.some((item: { id: string }) => item.id === file.id)).toBe(true);
    const session = await db.session.findFirst({ where: { token: digestSessionToken(token) } });
    await db.vaultAccessGrant.update({ where: { vaultId_sessionId: { vaultId: vault.id, sessionId: session!.id } }, data: { expiresAt: new Date(Date.now() - 1_000) } });

    const deletedAt = new Date();
    await db.folder.updateMany({ where: { id: { in: [root.id, child.id, inconsistentFolder.id] } }, data: { deletedAt } });
    await db.fileItem.updateMany({ where: { id: { in: [file.id, inconsistentFile.id] } }, data: { deletedAt } });
    const empty = await trashPost(request("/api/trash", "POST", token, { action: "empty" }));
    expect(empty.status).toBe(423);
    expect(await db.fileItem.findUnique({ where: { id: file.id } })).not.toBeNull();

  });

  test("borrado de archivo se realiza por la API y deja el registro en papelera", async () => {
    const { user, token } = await freshOwner();
    const file = await makeFile(user.id);
    const response = await filesDelete(request("/api/files", "DELETE", token, { id: file.id }));
    expect(response.status).toBe(200);
    expect((await db.fileItem.findUnique({ where: { id: file.id } }))?.deletedAt).not.toBeNull();
  });

  test("GET settings nunca devuelve recoveryPhrase y conserva el valor en base de datos", async () => {
    const { user, token } = await freshOwner();
    await db.user.update({ where: { id: user.id }, data: { recoveryPhrase: "acero bahia secreto" } });
    const response = await settingsGet(request("/api/settings", "GET", token));
    const payload = await response.json();
    expect(payload.user.hasRecoveryPhrase).toBe(true);
    expect("recoveryPhrase" in payload.user).toBe(false);
    expect((await db.user.findUnique({ where: { id: user.id } }))?.recoveryPhrase).toBe("acero bahia secreto");
  });

  test("los umbrales de almacenamiento requieren sesión, validan porcentajes y quedan aislados por usuario", async () => {
    const { user, token } = await freshOwner();
    expect((await settingsGet(request("/api/settings"))).status).toBe(401);
    expect((await settingsPatch(request("/api/settings", "PATCH", undefined, { storageAlertThresholds: [90] }))).status).toBe(401);

    const invite = await db.inviteCode.create({
      data: { userId: user.id, code: "AEGIS-SETTINGS-GUEST", targetType: "FILE", targetId: "shared-file", targetName: "shared-file", permission: "READ", expiresAt: new Date(Date.now() + 60_000) },
    });
    const guest = await createSession(user.id, "settings-guest", "INVITE", invite.id);
    expect((await settingsGet(request("/api/settings", "GET", guest.token))).status).toBe(401);
    expect((await settingsPatch(request("/api/settings", "PATCH", guest.token, { storageAlertThresholds: [90] }))).status).toBe(401);

    const initial = await settingsGet(request("/api/settings", "GET", token));
    expect((await initial.json()).user.storageAlertThresholds).toEqual([85, 95]);

    const other = await db.user.create({ data: { email: "other-settings@test.local", name: "Other", passwordHash: "unused" } });
    const otherSession = await createSession(other.id, "other-settings-test");
    const updated = await settingsPatch(request("/api/settings", "PATCH", token, { userId: other.id, storageAlertThresholds: [90, 75] }));
    expect(updated.status).toBe(200);
    expect((await updated.json()).user.storageAlertThresholds).toEqual([75, 90]);
    expect((await db.user.findUniqueOrThrow({ where: { id: user.id } })).storageAlertThresholds).toBe("[75,90]");
    expect((await db.user.findUniqueOrThrow({ where: { id: other.id } })).storageAlertThresholds).toBe("[85,95]");
    expect((await (await settingsGet(request("/api/settings", "GET", otherSession.token))).json()).user.storageAlertThresholds).toEqual([85, 95]);

    for (const invalid of [[100], [74], [85, 85], [90.5], "90", null]) {
      const rejected = await settingsPatch(request("/api/settings", "PATCH", token, { storageAlertThresholds: invalid }));
      expect(rejected.status).toBe(400);
    }
    expect((await db.user.findUniqueOrThrow({ where: { id: user.id } })).storageAlertThresholds).toBe("[75,90]");
    const disabled = await settingsPatch(request("/api/settings", "PATCH", token, { storageAlertThresholds: [] }));
    expect(disabled.status).toBe(200);
    expect((await disabled.json()).user.storageAlertThresholds).toEqual([]);
  });

  test("métodos mutables exigen Origin propio y rechazan Origin ajeno o ausente", () => {
    const own = new NextRequest("http://localhost/api/notes", { method: "PATCH", headers: { origin: "http://localhost" } });
    const foreign = new NextRequest("http://localhost/api/notes", { method: "PATCH", headers: { origin: "https://attacker.invalid" } });
    const absent = new NextRequest("http://localhost/api/notes", { method: "PATCH" });
    expect(isTrustedApiMutation(own)).toBe(true);
    expect(isTrustedApiMutation(foreign)).toBe(false);
    expect(isTrustedApiMutation(absent)).toBe(false);
    expect(csrfFailureResponse().status).toBe(403);
  });

  test("la política anuncia 512 MiB reanudables y el flujo multipart conserva 100 MiB", async () => {
    const anonymous = await uploadPolicyGet(request("/api/uploads"));
    expect(anonymous.status).toBe(401);
    const { token } = await freshOwner();
    const response = await uploadPolicyGet(request("/api/uploads", "GET", token));
    const policy = await response.json();
    expect(response.status).toBe(200);
    expect(policy.normalMaxFileBytes).toBe(100 * 1024 * 1024);
    expect(policy.resumableMaxFileBytes).toBe(RESUMABLE_UPLOAD_MAX_BYTES);
    expect(policy.chunkMaxBytes).toBe(UPLOAD_CHUNK_MAX_BYTES);
    expect(policy.protocol).toBe("aegis-offset-v1");
  });

  test("la carga reanudable valida propiedad, reanuda por offset y confirma el archivo íntegro", async () => {
    const { user, token } = await freshOwner();
    const bytes = Buffer.from("chunked file contents");
    const digest = createHash("sha256").update(bytes).digest("hex");
    const init = await uploadCreate(request("/api/uploads", "POST", token, {
      name: "chunked.txt", size: bytes.length, mimeType: "text/plain", sha256: digest,
    }));
    expect(init.status).toBe(201);
    const upload = (await init.json()).upload;
    expect(upload.offset).toBe(0);
    expect(upload.size).toBe(bytes.length);
    expect((await db.user.findUniqueOrThrow({ where: { id: user.id } })).storageReservedBytes).toBe(BigInt(bytes.length));

    const otherUser = await db.user.create({ data: { email: "other-upload@test.local", name: "Other", passwordHash: "unused" } });
    const otherSession = await createSession(otherUser.id, "other-upload-test");
    const otherHead = requireResponse(await uploadHead(request(`/api/uploads/${upload.id}`, "HEAD", otherSession.token), { params: Promise.resolve({ id: upload.id }) }));
    expect(otherHead.status).toBe(404);

    const first = requireResponse(await uploadPatch(rawUploadRequest(`/api/uploads/${upload.id}`, token, 0, bytes.subarray(0, 7), 7), { params: Promise.resolve({ id: upload.id }) }));
    expect(first.status).toBe(204);
    expect(first.headers.get("upload-offset")).toBe("7");
    const staleOffset = requireResponse(await uploadPatch(rawUploadRequest(`/api/uploads/${upload.id}`, token, 0, new Uint8Array([1]), 1), { params: Promise.resolve({ id: upload.id }) }));
    expect(staleOffset.status).toBe(409);
    expect(staleOffset.headers.get("upload-offset")).toBe("7");

    await db.uploadSession.update({ where: { id: upload.id }, data: { leaseToken: "stale-worker", leaseExpiresAt: new Date(Date.now() - 1_000) } });
    const last = requireResponse(await uploadPatch(rawUploadRequest(`/api/uploads/${upload.id}`, token, 7, bytes.subarray(7), bytes.length - 7), { params: Promise.resolve({ id: upload.id }) }));
    expect(last.status).toBe(201);
    const payload = await last.json();
    const stored = await db.fileItem.findUniqueOrThrow({ where: { id: upload.id } });
    expect(payload.file.id).toBe(upload.id);
    expect(stored.sha256).toBe(digest);
    const storedPath = resolveUploadPath(stored.storagePath);
    expect(storedPath).not.toBeNull();
    expect(await readFile(storedPath!)).toEqual(bytes);
    expect((await db.user.findUniqueOrThrow({ where: { id: user.id } })).storageReservedBytes).toBe(BigInt(0));
    expect(await db.uploadSession.findUnique({ where: { id: upload.id } })).toBeNull();
  });

  test("el límite de cuota incluye reservas pendientes y no acepta dos reservas concurrentes que lo exceden", async () => {
    const { user, token } = await freshOwner();
    await db.user.update({ where: { id: user.id }, data: { storageLimitMb: 1 } });
    const existing = await makeFile(user.id);
    await db.fileItem.update({ where: { id: existing.id }, data: { size: 800_000 } });
    const overQuota = await uploadCreate(request("/api/uploads", "POST", token, { name: "too-big.bin", size: 300_000 }));
    expect(overQuota.status).toBe(507);
    expect((await db.user.findUniqueOrThrow({ where: { id: user.id } })).storageReservedBytes).toBe(BigInt(0));

    await db.fileItem.delete({ where: { id: existing.id } });
    const concurrent = await Promise.all([
      uploadCreate(request("/api/uploads", "POST", token, { name: "first.bin", size: 700_000 })),
      uploadCreate(request("/api/uploads", "POST", token, { name: "second.bin", size: 700_000 })),
    ]);
    const statuses = concurrent.map((response) => response.status).sort();
    expect(statuses.filter((status) => status === 201)).toHaveLength(1);
    expect(statuses.every((status) => status === 201 || status === 507 || status === 503)).toBe(true);
    const refreshed = await db.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(refreshed.storageReservedBytes).toBeLessThanOrEqual(BigInt(700_000));
    expect(await db.uploadSession.count({ where: { userId: user.id, status: "OPEN" } })).toBe(1);
  });

  test("la carga multipart existente sigue funcionando dentro del límite normal y libera su reserva", async () => {
    const { user, token } = await freshOwner();
    const bytes = Buffer.from("legacy upload compatibility");
    const form = new FormData();
    form.append("file", new Blob([bytes], { type: "text/plain" }), "normal.txt");
    const headers = new Headers({ origin: "http://localhost", host: "localhost", cookie: `aegis_session=${token}` });
    const response = await filesPost(new NextRequest("http://localhost/api/files", { method: "POST", headers, body: form }));
    expect(response.status).toBe(200);
    const payload = await response.json();
    const stored = await db.fileItem.findUniqueOrThrow({ where: { id: payload.file.id as string } });
    expect(stored.size).toBe(bytes.length);
    expect(await readFile(resolveUploadPath(stored.storagePath)!)).toEqual(bytes);
    expect((await db.user.findUniqueOrThrow({ where: { id: user.id } })).storageReservedBytes).toBe(BigInt(0));
    expect(await db.uploadSession.count({ where: { userId: user.id } })).toBe(0);
  });

  test("una carga reanudable conserva carpetas anidadas dentro del destino y de su bóveda", async () => {
    const { user, token } = await freshOwner();
    const vault = await db.vault.create({ data: { userId: user.id, name: "Folder upload vault" } });
    const base = await db.folder.create({ data: { userId: user.id, name: "Importaciones", vaultId: vault.id } });
    const bytes = Buffer.from("nested folder upload");
    const init = await uploadCreate(request("/api/uploads", "POST", token, {
      name: "spec.txt", size: bytes.length, folderId: base.id, vaultId: vault.id, folderPath: "Proyecto/Especificaciones",
    }));
    expect(init.status).toBe(201);
    const upload = (await init.json()).upload;
    const session = await db.uploadSession.findUniqueOrThrow({ where: { id: upload.id } });
    const project = await db.folder.findFirst({ where: { userId: user.id, parentId: base.id, name: "Proyecto", vaultId: vault.id, deletedAt: null } });
    expect(project).toBeTruthy();
    const specifications = await db.folder.findFirst({ where: { userId: user.id, parentId: project!.id, name: "Especificaciones", vaultId: vault.id, deletedAt: null } });
    expect(specifications).toBeTruthy();
    expect(session.folderId).toBe(specifications!.id);
    expect(session.vaultId).toBe(vault.id);

    const completed = requireResponse(await uploadPatch(rawUploadRequest(`/api/uploads/${upload.id}`, token, 0, bytes, bytes.length), { params: Promise.resolve({ id: upload.id }) }));
    expect(completed.status).toBe(201);
    const file = await db.fileItem.findUniqueOrThrow({ where: { id: upload.id } });
    expect(file.folderId).toBe(specifications!.id);
    expect(file.vaultId).toBe(vault.id);
    expect(await readFile(resolveUploadPath(file.storagePath)!)).toEqual(bytes);

    const repeated = await uploadCreate(request("/api/uploads", "POST", token, {
      name: "notes.txt", size: 5, folderId: base.id, vaultId: vault.id, folderPath: "Proyecto/Especificaciones",
    }));
    expect(repeated.status).toBe(201);
    expect(await db.folder.count({ where: { userId: user.id, parentId: base.id, name: "Proyecto", vaultId: vault.id, deletedAt: null } })).toBe(1);
    const repeatedId = (await repeated.json()).upload.id as string;
    await uploadDelete(request(`/api/uploads/${repeatedId}`, "DELETE", token), { params: Promise.resolve({ id: repeatedId }) });
  });

  test("las cargas de carpeta rechazan traversal, rutas absolutas y separadores maliciosos antes de crear datos", async () => {
    const { user, token } = await freshOwner();
    const unsafePaths = ["../fuera", "proyecto/../../fuera", "/etc/passwd", "C:/Windows", "proyecto\\..\\fuera", "proyecto//hijo", "%2e%2e/fuera"];
    for (const folderPath of unsafePaths) {
      const response = await uploadCreate(request("/api/uploads", "POST", token, { name: "evil.txt", size: 4, folderPath }));
      expect(response.status).toBe(400);
    }
    expect(await db.folder.count({ where: { userId: user.id } })).toBe(0);
    expect(await db.uploadSession.count({ where: { userId: user.id } })).toBe(0);
    expect((await db.user.findUniqueOrThrow({ where: { id: user.id } })).storageReservedBytes).toBe(BigInt(0));
  });

  test("la carga de carpeta respeta propiedad y acceso a bóvedas, y no deja carpetas sin autorizar", async () => {
    const { user, token } = await freshOwner();
    const other = await db.user.create({ data: { email: "other-folder-upload@test.local", name: "Other", passwordHash: "unused" } });
    const foreignFolder = await db.folder.create({ data: { userId: other.id, name: "Foreign" } });
    const foreignVault = await db.vault.create({ data: { userId: other.id, name: "Foreign vault" } });
    const ownVault = await db.vault.create({ data: { userId: user.id, name: "Owner vault" } });
    const otherOwnVault = await db.vault.create({ data: { userId: user.id, name: "Another owner vault" } });
    const ownVaultFolder = await db.folder.create({ data: { userId: user.id, name: "Owned", vaultId: ownVault.id } });
    const lockedVault = await db.vault.create({ data: { userId: user.id, name: "Locked vault", pinHash: hashPin("2468") } });

    expect((await uploadCreate(request("/api/uploads", "POST", token, { name: "a.txt", size: 1, folderId: foreignFolder.id, folderPath: "New" }))).status).toBe(404);
    expect((await uploadCreate(request("/api/uploads", "POST", token, { name: "b.txt", size: 1, vaultId: foreignVault.id, folderPath: "New" }))).status).toBe(404);
    expect((await uploadCreate(request("/api/uploads", "POST", token, { name: "c.txt", size: 1, folderId: ownVaultFolder.id, vaultId: otherOwnVault.id, folderPath: "New" }))).status).toBe(400);
    expect((await uploadCreate(request("/api/uploads", "POST", token, { name: "d.txt", size: 1, vaultId: lockedVault.id, folderPath: "Private/Nested" }))).status).toBe(423);

    expect(await db.folder.findFirst({ where: { userId: other.id, parentId: foreignFolder.id, name: "New" } })).toBeNull();
    expect(await db.folder.findFirst({ where: { userId: user.id, parentId: ownVaultFolder.id, name: "New" } })).toBeNull();
    expect(await db.folder.findFirst({ where: { userId: user.id, name: "Private" } })).toBeNull();
    expect(await db.uploadSession.count({ where: { userId: user.id } })).toBe(0);
  });

  test("un exceso de cuota no crea carpetas ni deja reservas parciales", async () => {
    const { user, token } = await freshOwner();
    await db.user.update({ where: { id: user.id }, data: { storageLimitMb: 1 } });
    const existing = await makeFile(user.id);
    await db.fileItem.update({ where: { id: existing.id }, data: { size: 800_000 } });

    const response = await uploadCreate(request("/api/uploads", "POST", token, {
      name: "too-large.txt", size: 300_000, folderPath: "WillNotExist/Nested",
    }));
    expect(response.status).toBe(507);
    expect(await db.folder.count({ where: { userId: user.id } })).toBe(0);
    expect(await db.uploadSession.count({ where: { userId: user.id } })).toBe(0);
    expect((await db.user.findUniqueOrThrow({ where: { id: user.id } })).storageReservedBytes).toBe(BigInt(0));
  });

  test("rechaza fragmentos mayores a 8 MiB, cancela liberando reserva y limpia sesiones vencidas", async () => {
    const { user, token } = await freshOwner();
    const oversized = await uploadCreate(request("/api/uploads", "POST", token, {
      name: "large.bin", size: UPLOAD_CHUNK_MAX_BYTES + 1,
    }));
    expect(oversized.status).toBe(201);
    const upload = (await oversized.json()).upload;
    const tooLarge = requireResponse(await uploadPatch(rawUploadRequest(`/api/uploads/${upload.id}`, token, 0, new Uint8Array([1]), UPLOAD_CHUNK_MAX_BYTES + 1), { params: Promise.resolve({ id: upload.id }) }));
    expect(tooLarge.status).toBe(413);
    const unchanged = requireResponse(await uploadHead(request(`/api/uploads/${upload.id}`, "HEAD", token), { params: Promise.resolve({ id: upload.id }) }));
    expect(unchanged.headers.get("upload-offset")).toBe("0");

    const partial = requireResponse(await uploadPatch(rawUploadRequest(`/api/uploads/${upload.id}`, token, 0, new Uint8Array([1, 2, 3]), 3), { params: Promise.resolve({ id: upload.id }) }));
    expect(partial.status).toBe(204);
    expect(await stat(getUploadStagingPath(upload.id))).toBeTruthy();
    const cancelled = requireResponse(await uploadDelete(request(`/api/uploads/${upload.id}`, "DELETE", token), { params: Promise.resolve({ id: upload.id }) }));
    expect(cancelled.status).toBe(200);
    expect(await db.uploadSession.findUnique({ where: { id: upload.id } })).toBeNull();
    expect((await db.user.findUniqueOrThrow({ where: { id: user.id } })).storageReservedBytes).toBe(BigInt(0));
    expect(await stat(getUploadStagingPath(upload.id)).catch(() => null)).toBeNull();

    const stale = await uploadCreate(request("/api/uploads", "POST", token, { name: "stale.bin", size: 9 }));
    const staleId = (await stale.json()).upload.id as string;
    await db.uploadSession.update({ where: { id: staleId }, data: { expiresAt: new Date(Date.now() - 1_000) } });
    expect(await cleanupExpiredUploadSessions()).toBeGreaterThanOrEqual(1);
    expect(await db.uploadSession.findUnique({ where: { id: staleId } })).toBeNull();
    expect((await db.user.findUniqueOrThrow({ where: { id: user.id } })).storageReservedBytes).toBe(BigInt(0));
    expect(await cleanupExpiredUploadSessions()).toBe(0);
  });

  test("rechaza duplicados por hash y libera su archivo temporal y reserva", async () => {
    const { user, token } = await freshOwner();
    const bytes = Buffer.from("same content");
    const digest = createHash("sha256").update(bytes).digest("hex");
    await db.fileItem.create({
      data: { userId: user.id, name: "existing.txt", mimeType: "text/plain", category: "texto", size: bytes.length, storagePath: "test/existing.txt", sha256: digest },
    });
    const created = await uploadCreate(request("/api/uploads", "POST", token, { name: "copy.txt", size: bytes.length }));
    expect(created.status).toBe(201);
    const upload = (await created.json()).upload;
    const response = requireResponse(await uploadPatch(rawUploadRequest(`/api/uploads/${upload.id}`, token, 0, bytes, bytes.length), { params: Promise.resolve({ id: upload.id }) }));
    expect(response.status).toBe(409);
    expect((await response.json()).duplicate).toBe(true);
    expect(await db.uploadSession.findUnique({ where: { id: upload.id } })).toBeNull();
    expect((await db.user.findUniqueOrThrow({ where: { id: user.id } })).storageReservedBytes).toBe(BigInt(0));
    expect(await stat(getUploadStagingPath(upload.id)).catch(() => null)).toBeNull();
  });

  test("el hash incorrecto y un código de invitación no pueden finalizar cargas", async () => {
    const { user, token } = await freshOwner();
    const guestInvite = await db.inviteCode.create({
      data: { userId: user.id, code: "AEGIS-UPLOAD-GUEST", targetType: "FILE", targetId: "missing", targetName: "", permission: "READ", expiresAt: new Date(Date.now() + 60_000) },
    });
    const guest = await createSession(user.id, "upload-guest", "INVITE", guestInvite.id);
    const guestCreate = await uploadCreate(request("/api/uploads", "POST", guest.token, { name: "guest.bin", size: 1 }));
    expect(guestCreate.status).toBe(403);
    const tooLarge = await uploadCreate(request("/api/uploads", "POST", token, { name: "over-limit.bin", size: RESUMABLE_UPLOAD_MAX_BYTES + 1 }));
    expect(tooLarge.status).toBe(400);

    const init = await uploadCreate(request("/api/uploads", "POST", token, { name: "bad-hash.bin", size: 4, sha256: "0".repeat(64) }));
    const upload = (await init.json()).upload;
    const rejected = requireResponse(await uploadPatch(rawUploadRequest(`/api/uploads/${upload.id}`, token, 0, Buffer.from("data"), 4), { params: Promise.resolve({ id: upload.id }) }));
    expect(rejected.status).toBe(422);
    expect(await db.uploadSession.findUnique({ where: { id: upload.id } })).toBeNull();
    expect((await db.user.findUniqueOrThrow({ where: { id: user.id } })).storageReservedBytes).toBe(BigInt(0));
  });

  test("el borrado de cuenta limpia cargas temporales antes del borrado en cascada", async () => {
    const password = "test-password-42";
    const user = await db.user.create({ data: { email: "delete-upload@test.local", name: "Delete Upload", passwordHash: hashPassword(password) } });
    const session = await createSession(user.id, "delete-upload-test");
    const created = await uploadCreate(request("/api/uploads", "POST", session.token, { name: "pending.bin", size: 8 }));
    expect(created.status).toBe(201);
    const upload = (await created.json()).upload;
    const written = requireResponse(await uploadPatch(rawUploadRequest(`/api/uploads/${upload.id}`, session.token, 0, new Uint8Array([1, 2, 3]), 3), { params: Promise.resolve({ id: upload.id }) }));
    expect(written.status).toBe(204);
    const stagingPath = getUploadStagingPath(upload.id);
    expect(await stat(stagingPath)).toBeTruthy();

    const deleted = await settingsDelete(request("/api/settings", "DELETE", session.token, { password }));
    expect(deleted.status).toBe(200);
    expect(await db.user.findUnique({ where: { id: user.id } })).toBeNull();
    expect(await stat(stagingPath).catch(() => null)).toBeNull();
  });

  test("el renombrado por lotes exige propiedad, sesión autorizada y acceso a la bóveda", async () => {
    const { user, token } = await freshOwner();
    const file = await makeFile(user.id, null, "private.txt");
    expect((await batchRenamePost(request("/api/files/batch-rename", "POST", undefined, { action: "rename", files: [renameEntry(file, "new.txt")] }))).status).toBe(401);

    const invite = await db.inviteCode.create({
      data: { userId: user.id, code: "AEGIS-BATCH-GUEST", targetType: "FILE", targetId: file.id, targetName: file.name, permission: "EDIT", expiresAt: new Date(Date.now() + 60_000) },
    });
    const guest = await createSession(user.id, "batch-rename-guest", "INVITE", invite.id);
    expect((await batchRenamePost(request("/api/files/batch-rename", "POST", guest.token, { action: "rename", files: [renameEntry(file, "new.txt")] }))).status).toBe(403);

    const other = await db.user.create({ data: { email: "other-batch@test.local", name: "Other", passwordHash: "unused" } });
    const otherSession = await createSession(other.id, "other-batch-rename");
    expect((await batchRenamePost(request("/api/files/batch-rename", "POST", otherSession.token, { action: "rename", files: [renameEntry(file, "new.txt")] }))).status).toBe(404);

    const lockedVault = await db.vault.create({ data: { userId: user.id, name: "Locked batch vault", pinHash: hashPin("2468") } });
    const lockedFile = await makeFile(user.id, lockedVault.id, "locked.txt");
    const locked = await batchRenamePost(request("/api/files/batch-rename", "POST", token, { action: "rename", files: [renameEntry(lockedFile, "opened.txt")] }));
    expect(locked.status).toBe(423);
    expect((await db.fileItem.findUniqueOrThrow({ where: { id: file.id } })).name).toBe("private.txt");
    expect((await db.fileItem.findUniqueOrThrow({ where: { id: lockedFile.id } })).name).toBe("locked.txt");
  });

  test("nombres inválidos, conflictos y revisiones obsoletas rechazan el lote completo", async () => {
    const { user, token } = await freshOwner();
    const first = await makeFile(user.id, null, "first.txt");
    const second = await makeFile(user.id, null, "second.txt");
    const occupied = await makeFile(user.id, null, "already-used.txt");

    const conflict = await batchRenamePost(request("/api/files/batch-rename", "POST", token, {
      action: "rename",
      files: [renameEntry(first, "first-new.txt"), renameEntry(second, occupied.name)],
    }));
    expect(conflict.status).toBe(409);
    expect((await db.fileItem.findUniqueOrThrow({ where: { id: first.id } })).name).toBe("first.txt");
    expect((await db.fileItem.findUniqueOrThrow({ where: { id: second.id } })).name).toBe("second.txt");

    const duplicateTargets = await batchRenamePost(request("/api/files/batch-rename", "POST", token, {
      action: "rename",
      files: [renameEntry(first, "same-name.txt"), renameEntry(second, "same-name.txt")],
    }));
    expect(duplicateTargets.status).toBe(409);
    for (const invalidName of ["", "../outside.txt", "bad/name.txt", "CON.txt", "ends-in-dot.", "bad\u0000name", "x".repeat(181)]) {
      const response = await batchRenamePost(request("/api/files/batch-rename", "POST", token, {
        action: "rename",
        files: [renameEntry(first, invalidName)],
      }));
      expect(response.status).toBe(400);
    }
    expect((await db.fileItem.findUniqueOrThrow({ where: { id: first.id } })).name).toBe("first.txt");

    await db.fileItem.update({ where: { id: first.id }, data: { name: "changed-elsewhere.txt" } });
    const stalePreview = await batchRenamePost(request("/api/files/batch-rename", "POST", token, {
      action: "rename",
      files: [renameEntry(first, "stale-new.txt"), renameEntry(second, "second-new.txt")],
    }));
    expect(stalePreview.status).toBe(409);
    expect((await db.fileItem.findUniqueOrThrow({ where: { id: first.id } })).name).toBe("changed-elsewhere.txt");
    expect((await db.fileItem.findUniqueOrThrow({ where: { id: second.id } })).name).toBe("second.txt");
  });

  test("el lote exitoso solo cambia metadatos y permite deshacerlo de forma atómica", async () => {
    const { user, token } = await freshOwner();
    let first = await makeFile(user.id, null, "first.txt");
    const second = await makeFile(user.id, null, "second.txt");
    const bytes = Buffer.from("contenido intacto del archivo");
    const contentPath = resolveUploadPath(`${user.id}/${first.id}`)!;
    await mkdir(dirname(contentPath), { recursive: true });
    await writeFile(contentPath, bytes);
    await db.fileItem.update({
      where: { id: first.id },
      data: { storagePath: `${user.id}/${first.id}`, size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") },
    });
    first = await db.fileItem.findUniqueOrThrow({ where: { id: first.id } });

    const renamed = await batchRenamePost(request("/api/files/batch-rename", "POST", token, {
      action: "rename",
      files: [renameEntry(first, "first-final.txt"), renameEntry(second, "second-final.txt")],
    }));
    expect(renamed.status).toBe(200);
    const payload = await renamed.json();
    expect(payload.renamed).toBe(2);
    expect(payload.undo.files).toHaveLength(2);
    const stored = await db.fileItem.findUniqueOrThrow({ where: { id: first.id } });
    expect(stored.name).toBe("first-final.txt");
    expect(stored.storagePath).toBe(`${user.id}/${first.id}`);
    expect(await readFile(contentPath)).toEqual(bytes);
    expect((await db.fileItem.findUniqueOrThrow({ where: { id: second.id } })).name).toBe("second-final.txt");

    const undone = await batchRenamePost(request("/api/files/batch-rename", "POST", token, { action: "undo", files: payload.undo.files }));
    expect(undone.status).toBe(200);
    expect((await db.fileItem.findUniqueOrThrow({ where: { id: first.id } })).name).toBe("first.txt");
    expect((await db.fileItem.findUniqueOrThrow({ where: { id: second.id } })).name).toBe("second.txt");
    expect(await readFile(contentPath)).toEqual(bytes);
  });

  test("deshacer no revierte parcialmente si un archivo cambió después del lote", async () => {
    const { user, token } = await freshOwner();
    const first = await makeFile(user.id, null, "first.txt");
    const second = await makeFile(user.id, null, "second.txt");
    const renamed = await batchRenamePost(request("/api/files/batch-rename", "POST", token, {
      action: "rename",
      files: [renameEntry(first, "first-final.txt"), renameEntry(second, "second-final.txt")],
    }));
    expect(renamed.status).toBe(200);
    const payload = await renamed.json();

    await db.fileItem.update({ where: { id: first.id }, data: { name: "changed-concurrently.txt" } });
    const undo = await batchRenamePost(request("/api/files/batch-rename", "POST", token, { action: "undo", files: payload.undo.files }));
    expect(undo.status).toBe(409);
    expect((await db.fileItem.findUniqueOrThrow({ where: { id: first.id } })).name).toBe("changed-concurrently.txt");
    expect((await db.fileItem.findUniqueOrThrow({ where: { id: second.id } })).name).toBe("second-final.txt");
  });

  test("dos lotes concurrentes no pueden confirmar el mismo nombre en la misma carpeta", async () => {
    const { user, token } = await freshOwner();
    const first = await makeFile(user.id, null, "first.txt");
    const second = await makeFile(user.id, null, "second.txt");
    const responses = await Promise.all([
      batchRenamePost(request("/api/files/batch-rename", "POST", token, { action: "rename", files: [renameEntry(first, "shared-target.txt")] })),
      batchRenamePost(request("/api/files/batch-rename", "POST", token, { action: "rename", files: [renameEntry(second, "shared-target.txt")] })),
    ]);
    const statuses = responses.map((response) => response.status);
    expect(statuses.filter((status) => status === 200)).toHaveLength(1);
    expect(statuses.every((status) => status === 200 || status === 409 || status === 503)).toBe(true);
    const matchingFiles = await db.fileItem.findMany({ where: { userId: user.id, deletedAt: null, name: "shared-target.txt" }, select: { id: true } });
    expect(matchingFiles).toHaveLength(1);
  });

  test("las solicitudes temporales aíslan el token, aplican límites y requieren revisión manual del propietario", async () => {
    const { user, token: ownerToken } = await freshOwner();
    const created = await uploadRequestsPost(request("/api/upload-requests", "POST", ownerToken, {
      label: "Entrega de prueba", maxFiles: 2, maxBytes: 1024, ttlHours: 24,
    }));
    expect(created.status).toBe(201);
    const createdPayload = await created.json();
    const requestId = createdPayload.request.id as string;
    const shareToken = createdPayload.token as string;
    const storedRequest = await db.uploadRequest.findUniqueOrThrow({ where: { id: requestId } });
    expect(storedRequest.tokenHash).toBe(hashUploadRequestToken(shareToken));
    expect(storedRequest.tokenHash).not.toBe(shareToken);
    expect(JSON.stringify(createdPayload.request)).not.toContain(shareToken);

    const ownerListing = await uploadRequestsGet(request("/api/upload-requests", "GET", ownerToken));
    expect(ownerListing.status).toBe(200);
    expect(JSON.stringify(await ownerListing.json())).not.toContain(shareToken);
    expect((await publicRequestStart(bearerRequest("/api/upload-requests/receive", "POST", "x".repeat(40), { name: "bad.txt", size: 1 }))).status).toBe(404);
    expect((await uploadRequestsGet(bearerRequest("/api/upload-requests", "GET", shareToken))).status).toBe(401);

    const oversized = await publicRequestStart(bearerRequest("/api/upload-requests/receive", "POST", shareToken, { name: "too-large.bin", size: 1025 }));
    expect(oversized.status).toBe(413);

    const firstStart = await publicRequestStart(bearerRequest("/api/upload-requests/receive", "POST", shareToken, { name: "first.txt", size: 3, mimeType: "text/plain" }));
    expect(firstStart.status).toBe(201);
    const firstId = (await firstStart.json()).upload.id as string;
    const firstBytes = Uint8Array.from([65, 66, 67]);
    const firstPatch = await publicRequestPatch(rawBearerChunk(`/api/upload-requests/receive/${firstId}`, shareToken, 0, firstBytes), { params: Promise.resolve({ id: firstId }) });
    expect(firstPatch.status).toBe(201);
    const firstHead = await publicRequestHead(bearerRequest(`/api/upload-requests/receive/${firstId}`, "HEAD", shareToken), { params: Promise.resolve({ id: firstId }) });
    expect(firstHead.status).toBe(200);
    expect(firstHead.headers.get("upload-status")).toBe("complete");
    expect(firstHead.headers.get("upload-offset")).toBe("3");

    const secondStart = await publicRequestStart(bearerRequest("/api/upload-requests/receive", "POST", shareToken, { name: "second.txt", size: 2, mimeType: "text/plain" }));
    expect(secondStart.status).toBe(201);
    const secondId = (await secondStart.json()).upload.id as string;
    const secondBytes = Uint8Array.from([68, 69]);
    const secondPatch = await publicRequestPatch(rawBearerChunk(`/api/upload-requests/receive/${secondId}`, shareToken, 0, secondBytes), { params: Promise.resolve({ id: secondId }) });
    expect(secondPatch.status).toBe(201);
    const countLimit = await publicRequestStart(bearerRequest("/api/upload-requests/receive", "POST", shareToken, { name: "third.txt", size: 1 }));
    expect(countLimit.status).toBe(413);
    expect(await db.fileItem.count({ where: { userId: user.id } })).toBe(0);

    const pendingListing = await uploadRequestsGet(request("/api/upload-requests", "GET", ownerToken));
    const requestDto = (await pendingListing.json()).requests[0];
    expect(requestDto.items).toHaveLength(2);
    expect(JSON.stringify(requestDto)).not.toContain("inboxPath");
    expect(JSON.stringify(requestDto)).not.toContain("sha256");

    const firstContentPath = `/api/upload-requests/items/${firstId}/content`;
    expect((await ownerRequestItemContentGet(bearerRequest(firstContentPath, "GET", shareToken), { params: Promise.resolve({ id: firstId }) })).status).toBe(401);
    const other = await db.user.create({ data: { email: "other-upload-request@test.local", name: "Other", passwordHash: "unused" } });
    const otherSession = await createSession(other.id, "other-upload-request");
    expect((await ownerRequestItemContentGet(request(firstContentPath, "GET", otherSession.token), { params: Promise.resolve({ id: firstId }) })).status).toBe(404);
    expect(requireResponse(await ownerRequestItemPost(request(`/api/upload-requests/items/${firstId}`, "POST", otherSession.token, { action: "accept" }), { params: Promise.resolve({ id: firstId }) })).status).toBe(404);
    const lockedVault = await db.vault.create({ data: { userId: user.id, name: "Locked receiving vault", pinHash: hashPin("2468") } });
    const lockedFolder = await db.folder.create({ data: { userId: user.id, name: "Locked destination", vaultId: lockedVault.id } });
    const lockedDestination = requireResponse(await ownerRequestItemPost(request(`/api/upload-requests/items/${firstId}`, "POST", ownerToken, { action: "accept", folderId: lockedFolder.id }), { params: Promise.resolve({ id: firstId }) }));
    expect(lockedDestination.status).toBe(423);
    expect((await db.uploadRequestItem.findUniqueOrThrow({ where: { id: firstId } })).status).toBe("PENDING");

    const preview = await ownerRequestItemContentGet(request(firstContentPath, "GET", ownerToken), { params: Promise.resolve({ id: firstId }) });
    expect(preview.status).toBe(200);
    expect(Buffer.from(await preview.arrayBuffer())).toEqual(Buffer.from(firstBytes));
    const accepted = requireResponse(await ownerRequestItemPost(request(`/api/upload-requests/items/${firstId}`, "POST", ownerToken, { action: "accept", folderId: null }), { params: Promise.resolve({ id: firstId }) }));
    expect(accepted.status).toBe(201);
    const acceptedFile = (await accepted.json()).file;
    expect(acceptedFile.name).toBe("first.txt");
    expect(acceptedFile.storagePath).toBeUndefined();
    expect(acceptedFile.vaultId).toBeNull();
    const savedFile = await db.fileItem.findUniqueOrThrow({ where: { id: acceptedFile.id } });
    expect(savedFile.storagePath).toContain(".request-inbox/");
    expect(await readFile(getUploadRequestInboxPath(requestId, firstId))).toEqual(Buffer.from(firstBytes));

    const declined = requireResponse(await ownerRequestItemPost(request(`/api/upload-requests/items/${secondId}`, "POST", ownerToken, { action: "decline" }), { params: Promise.resolve({ id: secondId }) }));
    expect(declined.status).toBe(200);
    expect(await db.fileItem.count({ where: { userId: user.id } })).toBe(1);
    expect((await db.user.findUniqueOrThrow({ where: { id: user.id } })).storageReservedBytes).toBe(BigInt(0));

    const revoked = await uploadRequestDelete(request(`/api/upload-requests/${requestId}`, "DELETE", ownerToken), { params: Promise.resolve({ id: requestId }) });
    expect(revoked.status).toBe(200);
    const revokedUpload = await publicRequestStart(bearerRequest("/api/upload-requests/receive", "POST", shareToken, { name: "revoked.txt", size: 1 }));
    expect(revokedUpload.status).toBe(410);
  });

  test("rechaza solicitudes expiradas y limpia cargas incompletas liberando las reservas", async () => {
    const { user, token: ownerToken } = await freshOwner();
    const expiredCreated = await uploadRequestsPost(request("/api/upload-requests", "POST", ownerToken, { label: "Vencida", maxFiles: 1, maxBytes: 1024, ttlHours: 1 }));
    expect(expiredCreated.status).toBe(201);
    const expiredPayload = await expiredCreated.json();
    const expiredRequestId = expiredPayload.request.id as string;
    const expiredToken = expiredPayload.token as string;
    await db.uploadRequest.update({ where: { id: expiredRequestId }, data: { expiresAt: new Date(Date.now() - 60_000) } });
    const expiredUpload = await publicRequestStart(bearerRequest("/api/upload-requests/receive", "POST", expiredToken, { name: "expired.txt", size: 1 }));
    expect(expiredUpload.status).toBe(410);

    const activeCreated = await uploadRequestsPost(request("/api/upload-requests", "POST", ownerToken, { label: "Parcial", maxFiles: 1, maxBytes: 1024, ttlHours: 24 }));
    expect(activeCreated.status).toBe(201);
    const activePayload = await activeCreated.json();
    const activeRequestId = activePayload.request.id as string;
    const activeToken = activePayload.token as string;
    const started = await publicRequestStart(bearerRequest("/api/upload-requests/receive", "POST", activeToken, { name: "partial.bin", size: 4 }));
    expect(started.status).toBe(201);
    const itemId = (await started.json()).upload.id as string;
    const partial = await publicRequestPatch(rawBearerChunk(`/api/upload-requests/receive/${itemId}`, activeToken, 0, Uint8Array.from([1, 2])), { params: Promise.resolve({ id: itemId }) });
    expect(partial.status).toBe(204);
    expect(partial.headers.get("upload-offset")).toBe("2");
    const partialPath = getUploadRequestInboxPath(activeRequestId, itemId);
    expect((await stat(partialPath)).size).toBe(2);
    await db.uploadRequestItem.update({ where: { id: itemId }, data: { updatedAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000) } });

    expect(await cleanupIncompleteUploadRequests()).toBe(1);
    expect(await db.uploadRequestItem.findUnique({ where: { id: itemId } })).toBeNull();
    expect((await db.uploadRequest.findUniqueOrThrow({ where: { id: activeRequestId } })).reservedBytes).toBe(BigInt(0));
    expect((await db.user.findUniqueOrThrow({ where: { id: user.id } })).storageReservedBytes).toBe(BigInt(0));
    await expect(stat(partialPath)).rejects.toThrow();
  });
});
