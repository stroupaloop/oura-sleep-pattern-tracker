import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const PREFIX = "enc:v1:";
const IV_BYTES = 12;
const TAG_BYTES = 16;

export type OuraTokenField = "access_token" | "refresh_token";

function loadKey(): Buffer {
  const encoded = process.env.OURA_TOKEN_KEY?.trim();
  if (!encoded) throw new Error("OURA_TOKEN_KEY is not set");
  const key = Buffer.from(encoded, "base64");
  if (key.length !== 32) {
    throw new Error("OURA_TOKEN_KEY must be 32 bytes, base64 encoded");
  }
  return key;
}

export function assertOuraTokenKey(): void {
  loadKey();
}

export function isEncryptedOuraToken(stored: string): boolean {
  return stored.startsWith(PREFIX);
}

/** AES-256-GCM. The field name is authenticated, so columns can't be swapped. */
export function encryptOuraToken(field: OuraTokenField, token: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", loadKey(), iv, {
    authTagLength: TAG_BYTES,
  });
  cipher.setAAD(Buffer.from(field));
  const sealed = Buffer.concat([
    iv,
    cipher.update(token, "utf8"),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return `${PREFIX}${sealed.toString("base64url")}`;
}

/** Values stored before encryption was added are returned as they are. */
export function decryptOuraToken(
  field: OuraTokenField,
  stored: string
): string {
  if (!isEncryptedOuraToken(stored)) return stored;
  const key = loadKey();
  const sealed = Buffer.from(stored.slice(PREFIX.length), "base64url");
  if (sealed.length <= IV_BYTES + TAG_BYTES) {
    throw new Error("Stored Oura token could not be decrypted");
  }
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key,
    sealed.subarray(0, IV_BYTES),
    { authTagLength: TAG_BYTES }
  );
  decipher.setAAD(Buffer.from(field));
  decipher.setAuthTag(sealed.subarray(-TAG_BYTES));
  try {
    return Buffer.concat([
      decipher.update(sealed.subarray(IV_BYTES, -TAG_BYTES)),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    throw new Error("Stored Oura token could not be decrypted");
  }
}
