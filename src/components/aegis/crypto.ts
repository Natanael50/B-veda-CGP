"use client";

/* Cifrado del lado del cliente (WebCrypto AES-256-GCM).
   La clave se deriva con PBKDF2 de la contraseña del usuario y JAMAIS se envía al servidor.
   Se mantiene en memoria mientras la pestaña vive (nunca en localStorage). */

const SALT = "aegis-vault-kdf-v1";

let cachedKey: CryptoKey | null = null;
let cachedForUser: string | null = null;

async function deriveKey(password: string): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: enc.encode(SALT), iterations: 150_000, hash: "SHA-256" },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

export async function setVaultKey(userId: string, password: string) {
  cachedKey = await deriveKey(password);
  cachedForUser = userId;
}

export function hasVaultKey(userId: string): boolean {
  return cachedKey !== null && cachedForUser === userId;
}

export function clearVaultKey() {
  cachedKey = null;
  cachedForUser = null;
}

function b64(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let bin = "";
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return btoa(bin);
}

function unb64(str: string): Uint8Array {
  const bin = atob(str);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/* Devuelve "iv:ciphertext" en base64 */
export async function encryptSecret(plain: string): Promise<string> {
  if (!cachedKey) throw new Error("Clave de cifrado no disponible");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, cachedKey, new TextEncoder().encode(plain));
  return `${b64(iv)}:${b64(ct)}`;
}

export async function decryptSecret(payload: string): Promise<string> {
  if (!cachedKey) throw new Error("Clave de cifrado no disponible");
  const [ivB64, ctB64] = payload.split(":");
  if (!ivB64 || !ctB64) throw new Error("Formato cifrado inválido");
  try {
    const pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: unb64(ivB64) as unknown as BufferSource },
      cachedKey,
      unb64(ctB64) as unknown as BufferSource
    );
    return new TextDecoder().decode(pt);
  } catch {
    throw new Error("No se pudo descifrar: clave incorrecta o datos corruptos");
  }
}
