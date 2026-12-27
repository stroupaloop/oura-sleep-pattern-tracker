import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  assertOuraTokenKey,
  decryptOuraToken,
  encryptOuraToken,
  isEncryptedOuraToken,
} from "./token-crypto";

const key = (byte: number, length = 32) =>
  Buffer.alloc(length, byte).toString("base64");

beforeEach(() => {
  vi.stubEnv("OURA_TOKEN_KEY", key(1));
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Oura token encryption", () => {
  it("round-trips a token and never stores it in the clear", () => {
    const stored = encryptOuraToken("access_token", "synthetic-token");
    expect(isEncryptedOuraToken(stored)).toBe(true);
    expect(stored).not.toContain("synthetic-token");
    expect(decryptOuraToken("access_token", stored)).toBe("synthetic-token");
  });

  it("produces a different value each time", () => {
    expect(encryptOuraToken("access_token", "same")).not.toBe(
      encryptOuraToken("access_token", "same")
    );
  });

  it("returns a value stored before encryption unchanged, without a key", () => {
    vi.stubEnv("OURA_TOKEN_KEY", "");
    expect(decryptOuraToken("access_token", "plain")).toBe("plain");
  });

  it("rejects a value moved to the other column", () => {
    const stored = encryptOuraToken("access_token", "synthetic-token");
    expect(() => decryptOuraToken("refresh_token", stored)).toThrow(
      "could not be decrypted"
    );
  });

  it("rejects altered, truncated and wrong-key values", () => {
    const stored = encryptOuraToken("access_token", "synthetic-token");
    const bytes = Buffer.from(stored.slice("enc:v1:".length), "base64url");
    bytes[14] ^= 1;
    const altered = `enc:v1:${bytes.toString("base64url")}`;
    for (const bad of [altered, "enc:v1:", stored.slice(0, 30)]) {
      expect(() => decryptOuraToken("access_token", bad)).toThrow(
        "could not be decrypted"
      );
    }
    vi.stubEnv("OURA_TOKEN_KEY", key(2));
    expect(() => decryptOuraToken("access_token", stored)).toThrow(
      "could not be decrypted"
    );
  });

  it("requires a 32-byte key", () => {
    vi.stubEnv("OURA_TOKEN_KEY", key(1, 16));
    expect(assertOuraTokenKey).toThrow("32 bytes");
    vi.stubEnv("OURA_TOKEN_KEY", "");
    expect(assertOuraTokenKey).toThrow("not set");
  });
});
