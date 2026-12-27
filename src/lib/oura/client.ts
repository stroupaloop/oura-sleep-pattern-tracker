import { db } from "@/lib/db";
import { oauthTokens } from "@/lib/db/schema";
import { and, eq } from "drizzle-orm";
import { refreshAccessToken, resolveOuraScope } from "./oauth";
import {
  OuraRequestError,
  describeOuraError,
  parseGrantedOuraScopes,
  parseOuraCollectionResponse,
} from "./contracts";
import {
  assertOuraTokenKey,
  decryptOuraToken,
  encryptOuraToken,
  isEncryptedOuraToken,
} from "./token-crypto";

const BASE_URL = "https://api.ouraring.com";
const REFRESH_RECOVERY_DELAYS_MS = [0, 100, 250, 500, 1000, 1500];
const PERSIST_RETRY_DELAYS_MS = [0, 100, 250, 500, 1000];
const EXPIRY_MARGIN_SECONDS = 300;
const RENEW_WITHIN_SECONDS = 7 * 24 * 60 * 60;

type OuraTokenRow = typeof oauthTokens.$inferSelect;
/** Tokens in the clear, plus the row's stored refresh token for safe updates. */
type StoredOuraToken = OuraTokenRow & { storedRefreshToken: string };
type RefreshedOuraToken = Awaited<ReturnType<typeof refreshAccessToken>>;

export interface OuraFetchOptions {
  refreshUnauthorized?: boolean;
}

const refreshFlights = new Map<string, Promise<string>>();

async function loadToken(): Promise<StoredOuraToken> {
  const tokens = await db.select().from(oauthTokens).limit(1);
  if (tokens.length === 0) throw new Error("No Oura tokens found");
  const row = tokens[0];
  return {
    ...row,
    accessToken: decryptOuraToken("access_token", row.accessToken),
    refreshToken: decryptOuraToken("refresh_token", row.refreshToken),
    storedRefreshToken: row.refreshToken,
  };
}

/**
 * Encrypts a row stored before encryption was added. The update applies only
 * if the row is unchanged, so it can't overwrite a refresh. Never throws.
 */
async function encryptStoredTokenIfPlain(token: StoredOuraToken) {
  if (isEncryptedOuraToken(token.storedRefreshToken)) return;
  try {
    await db
      .update(oauthTokens)
      .set({
        accessToken: encryptOuraToken("access_token", token.accessToken),
        refreshToken: encryptOuraToken("refresh_token", token.refreshToken),
      })
      .where(
        and(
          eq(oauthTokens.id, token.id),
          eq(oauthTokens.refreshToken, token.storedRefreshToken)
        )
      )
      .returning({ id: oauthTokens.id });
  } catch (error) {
    console.error(`Oura token encryption failed: ${describeOuraError(error)}`);
  }
}

/** The scopes the stored connection was granted, or null when unrecorded. */
export async function loadOuraGrant(): Promise<Set<string> | null> {
  const token = await loadToken();
  return parseGrantedOuraScopes(token.scope);
}

async function waitForRotatedAccessToken(
  snapshot: StoredOuraToken
): Promise<string | null> {
  for (const delay of REFRESH_RECOVERY_DELAYS_MS) {
    if (delay > 0) {
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
    try {
      const latest = await loadToken();
      if (
        latest.accessToken !== snapshot.accessToken ||
        latest.refreshToken !== snapshot.refreshToken
      ) {
        return latest.accessToken;
      }
    } catch {
      continue;
    }
  }
  return null;
}

async function persistRefreshedToken(
  snapshot: StoredOuraToken,
  refreshed: RefreshedOuraToken
): Promise<string | null> {
  let lastError: unknown = null;
  let storedRefreshToken = snapshot.storedRefreshToken;
  const accessToken = encryptOuraToken("access_token", refreshed.access_token);
  const refreshToken = encryptOuraToken(
    "refresh_token",
    refreshed.refresh_token
  );

  for (const delay of PERSIST_RETRY_DELAYS_MS) {
    if (delay > 0) {
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
    try {
      const now = Math.floor(Date.now() / 1000);
      const updated = await db
        .update(oauthTokens)
        .set({
          accessToken,
          refreshToken,
          expiresAt: now + refreshed.expires_in,
          scope: resolveOuraScope(refreshed.scope, snapshot.scope),
          updatedAt: now,
        })
        .where(
          and(
            eq(oauthTokens.id, snapshot.id),
            eq(oauthTokens.refreshToken, storedRefreshToken)
          )
        )
        .returning({ id: oauthTokens.id });
      if (updated.length > 0) return refreshed.access_token;

      const latest = await loadToken();
      if (latest.refreshToken !== snapshot.refreshToken) return null;
      storedRefreshToken = latest.storedRefreshToken;
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError ?? new Error("Oura token persistence failed");
}

async function refreshStoredAccessToken(
  snapshot: StoredOuraToken
): Promise<string> {
  assertOuraTokenKey();
  let refreshed: RefreshedOuraToken;
  try {
    refreshed = await refreshAccessToken(snapshot.refreshToken);
  } catch (error) {
    const rotatedAccessToken = await waitForRotatedAccessToken(snapshot);
    if (rotatedAccessToken) {
      return rotatedAccessToken;
    }
    throw error;
  }

  try {
    const persistedAccessToken = await persistRefreshedToken(
      snapshot,
      refreshed
    );
    if (persistedAccessToken) {
      return persistedAccessToken;
    }
  } catch (error) {
    const rotatedAccessToken = await waitForRotatedAccessToken(snapshot);
    if (rotatedAccessToken) {
      return rotatedAccessToken;
    }
    throw error;
  }

  const rotatedAccessToken = await waitForRotatedAccessToken(snapshot);
  if (rotatedAccessToken) {
    return rotatedAccessToken;
  }
  throw new Error("Oura token refresh conflict");
}

async function refreshAccessTokenOnce(
  snapshot: StoredOuraToken
): Promise<string> {
  const generation = snapshot.refreshToken;
  const existing = refreshFlights.get(generation);
  if (existing) {
    return existing;
  }

  const promise = (async () => {
    const latest = await loadToken();
    if (
      latest.accessToken !== snapshot.accessToken ||
      latest.refreshToken !== snapshot.refreshToken
    ) {
      return latest.accessToken;
    }
    return refreshStoredAccessToken(latest);
  })();
  refreshFlights.set(generation, promise);
  const clear = () => {
    if (refreshFlights.get(generation) === promise) {
      refreshFlights.delete(generation);
    }
  };
  void promise.then(clear, clear);
  return promise;
}

async function getAccessToken(): Promise<string> {
  const token = await loadToken();
  const now = Math.floor(Date.now() / 1000);

  if (token.expiresAt > now + EXPIRY_MARGIN_SECONDS) {
    return token.accessToken;
  }

  return refreshAccessTokenOnce(token);
}

export type OuraTokenRenewal = "not_due" | "expired" | "renewed" | "failed";

/**
 * Oura's access tokens last 30 days and its refresh tokens are single-use,
 * with no documented lifetime of their own. Renewing in the token's last
 * week means a refresh token never sits a full month unused, and a renewal
 * that fails still leaves days of a working token, so syncs carry on and
 * the next one tries again. An expired token is left to the request that
 * needs it, which reports a failure. Never throws.
 */
export async function renewOuraTokenIfDue(): Promise<OuraTokenRenewal> {
  try {
    const token = await loadToken();
    const now = Math.floor(Date.now() / 1000);
    if (token.expiresAt > now + RENEW_WITHIN_SECONDS) {
      await encryptStoredTokenIfPlain(token);
      return "not_due";
    }
    if (token.expiresAt <= now + EXPIRY_MARGIN_SECONDS) return "expired";
    await refreshAccessTokenOnce(token);
    return "renewed";
  } catch (error) {
    console.error(`Oura token renewal failed: ${describeOuraError(error)}`);
    return "failed";
  }
}

async function recoverAccessToken(rejectedAccessToken: string): Promise<string> {
  const latest = await loadToken();
  if (latest.accessToken !== rejectedAccessToken) {
    return latest.accessToken;
  }
  return refreshAccessTokenOnce(latest);
}

async function fetchWithAccessToken(
  url: string,
  accessToken: string
): Promise<Response> {
  return fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
}

async function authorizedFetch(
  url: string,
  options: OuraFetchOptions = {}
): Promise<Response> {
  let accessToken = await getAccessToken();
  let response = await fetchWithAccessToken(url, accessToken);
  if (response.status !== 401) {
    return response;
  }

  if (options.refreshUnauthorized === false) {
    const latest = await loadToken();
    if (latest.accessToken === accessToken) {
      return response;
    }
    return fetchWithAccessToken(url, latest.accessToken);
  }

  accessToken = await recoverAccessToken(accessToken);
  response = await fetchWithAccessToken(url, accessToken);
  return response;
}

export async function ouraFetchSingle<T>(
  endpoint: string,
  options: OuraFetchOptions = {}
): Promise<T> {
  const res = await authorizedFetch(`${BASE_URL}/${endpoint}`, options);
  if (!res.ok) {
    throw new OuraRequestError(res.status, endpoint);
  }
  return (await res.json()) as T;
}

export async function ouraFetch<T>(
  endpoint: string,
  params: Record<string, string> = {},
  options: OuraFetchOptions = {}
): Promise<T[]> {
  const allData: T[] = [];
  let nextToken: string | null = null;

  do {
    const url = new URL(`${BASE_URL}/${endpoint}`);
    for (const [key, value] of Object.entries(params)) {
      url.searchParams.set(key, value);
    }
    if (nextToken) url.searchParams.set("next_token", nextToken);

    const res = await authorizedFetch(url.toString(), options);

    if (!res.ok) {
      throw new OuraRequestError(res.status, endpoint);
    }

    const body = parseOuraCollectionResponse<T>(await res.json(), endpoint);
    allData.push(...body.data);
    nextToken = body.next_token;
  } while (nextToken);

  return allData;
}
