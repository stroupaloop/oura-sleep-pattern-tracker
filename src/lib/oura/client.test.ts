import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OuraRequestError } from "./contracts";
import { decryptOuraToken, encryptOuraToken } from "./token-crypto";

type TokenRow = {
  id: number;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  scope: string;
  updatedAt: number;
};

const mocks = vi.hoisted(() => ({
  token: {
    id: 1,
    accessToken: "old-access",
    refreshToken: "old-refresh",
    expiresAt: Number.MAX_SAFE_INTEGER,
    scope: "daily",
    updatedAt: 1,
  } as TokenRow,
  select: vi.fn(),
  update: vi.fn(),
  refreshAccessToken: vi.fn(),
  fetch: vi.fn(),
  casWinner: null as TokenRow | null,
  updateFailuresRemaining: 0,
}));

const drizzleMocks = vi.hoisted(() => ({
  eq: vi.fn((column: unknown, value: unknown) => ({
    kind: "eq",
    column,
    value,
  })),
  and: vi.fn(
    (...conditions: Array<{ kind: string; column: unknown; value: unknown }>) => ({
      kind: "and",
      conditions,
    })
  ),
}));

vi.mock("drizzle-orm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("drizzle-orm")>();
  return {
    ...actual,
    eq: drizzleMocks.eq,
    and: drizzleMocks.and,
  };
});

vi.mock("@/lib/db", () => ({
  db: {
    select: mocks.select.mockImplementation(() => ({
      from: () => ({
        limit: async () => [mocks.token],
      }),
    })),
    update: mocks.update.mockImplementation(() => ({
      set: (values: Partial<TokenRow>) => ({
        where: (predicate: {
          conditions?: Array<{ value: unknown }>;
        }) => ({
          returning: async () => {
            if (mocks.updateFailuresRemaining > 0) {
              mocks.updateFailuresRemaining -= 1;
              throw new Error("synthetic transient database failure");
            }
            if (mocks.casWinner) {
              mocks.token = mocks.casWinner;
              mocks.casWinner = null;
            }
            const valuesInPredicate =
              predicate.conditions?.map((condition) => condition.value) ?? [];
            if (
              !valuesInPredicate.includes(mocks.token.id) ||
              !valuesInPredicate.includes(mocks.token.refreshToken)
            ) {
              return [];
            }
            mocks.token = { ...mocks.token, ...values };
            return [{ accessToken: mocks.token.accessToken }];
          },
        }),
      }),
    })),
  },
}));

vi.mock("./oauth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./oauth")>();
  return {
    ...actual,
    refreshAccessToken: mocks.refreshAccessToken,
  };
});

function jsonResponse(
  body: unknown,
  status = 200
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function storedTokens() {
  const { accessToken, refreshToken } = mocks.token;
  expect(accessToken).toMatch(/^enc:v1:/);
  expect(refreshToken).toMatch(/^enc:v1:/);
  return {
    accessToken: decryptOuraToken("access_token", accessToken),
    refreshToken: decryptOuraToken("refresh_token", refreshToken),
  };
}

function encryptStoredRow() {
  mocks.token = {
    ...mocks.token,
    accessToken: encryptOuraToken("access_token", mocks.token.accessToken),
    refreshToken: encryptOuraToken("refresh_token", mocks.token.refreshToken),
  };
}

function authorization(init?: RequestInit): string | null {
  return new Headers(init?.headers).get("Authorization");
}

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("OURA_TOKEN_KEY", Buffer.alloc(32, 7).toString("base64"));
  mocks.token = {
    id: 1,
    accessToken: "old-access",
    refreshToken: "old-refresh",
    expiresAt: Number.MAX_SAFE_INTEGER,
    scope: "daily",
    updatedAt: 1,
  };
  mocks.casWinner = null;
  mocks.updateFailuresRemaining = 0;
  mocks.select.mockClear();
  mocks.update.mockClear();
  drizzleMocks.eq.mockClear();
  drizzleMocks.and.mockClear();
  mocks.refreshAccessToken.mockReset().mockResolvedValue({
    access_token: "new-access",
    refresh_token: "new-refresh",
    expires_in: 3600,
    token_type: "bearer",
  });
  mocks.fetch.mockReset();
  vi.stubGlobal("fetch", mocks.fetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("Oura authenticated client", () => {
  it("coalesces concurrent refreshes for an expired token", async () => {
    mocks.token.expiresAt = 0;
    let finishRefresh:
      | ((value: {
          access_token: string;
          refresh_token: string;
          expires_in: number;
          token_type: string;
        }) => void)
      | undefined;
    mocks.refreshAccessToken.mockReturnValue(
      new Promise((resolve) => {
        finishRefresh = resolve;
      })
    );
    mocks.fetch.mockImplementation(async () =>
      jsonResponse({ id: "synthetic" })
    );
    const { ouraFetchSingle } = await import("./client");

    const requests = [
      ouraFetchSingle("v2/usercollection/personal_info"),
      ouraFetchSingle("v2/usercollection/personal_info"),
      ouraFetchSingle("v2/usercollection/personal_info"),
    ];

    await vi.waitFor(() =>
      expect(mocks.refreshAccessToken).toHaveBeenCalledTimes(1)
    );
    finishRefresh?.({
      access_token: "new-access",
      refresh_token: "new-refresh",
      expires_in: 3600,
      token_type: "bearer",
    });
    await Promise.all(requests);

    const { oauthTokens } = await import("@/lib/db/schema");
    expect(mocks.update).toHaveBeenCalledTimes(1);
    expect(drizzleMocks.and).toHaveBeenCalledTimes(1);
    expect(drizzleMocks.eq).toHaveBeenNthCalledWith(1, oauthTokens.id, 1);
    expect(drizzleMocks.eq).toHaveBeenNthCalledWith(
      2,
      oauthTokens.refreshToken,
      "old-refresh"
    );
    expect(mocks.token.scope).toBe("daily");
    expect(mocks.fetch).toHaveBeenCalledTimes(3);
    for (const [, init] of mocks.fetch.mock.calls) {
      expect(authorization(init)).toBe("Bearer new-access");
    }
  });

  it("refreshes and retries once after an endpoint 401", async () => {
    mocks.fetch
      .mockResolvedValueOnce(jsonResponse({ error: "unauthorized" }, 401))
      .mockResolvedValueOnce(jsonResponse({ id: "synthetic" }));
    const { ouraFetchSingle } = await import("./client");

    await expect(
      ouraFetchSingle("v2/usercollection/personal_info")
    ).resolves.toEqual({ id: "synthetic" });

    expect(mocks.refreshAccessToken).toHaveBeenCalledTimes(1);
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
    expect(authorization(mocks.fetch.mock.calls[0][1])).toBe(
      "Bearer old-access"
    );
    expect(authorization(mocks.fetch.mock.calls[1][1])).toBe(
      "Bearer new-access"
    );
  });

  it("coalesces concurrent endpoint 401 refreshes", async () => {
    let finishRefresh:
      | ((value: {
          access_token: string;
          refresh_token: string;
          expires_in: number;
          token_type: string;
        }) => void)
      | undefined;
    mocks.refreshAccessToken.mockReturnValue(
      new Promise((resolve) => {
        finishRefresh = resolve;
      })
    );
    mocks.fetch.mockImplementation(async (_url, init) => {
      if (authorization(init) === "Bearer old-access") {
        return jsonResponse({ error: "unauthorized" }, 401);
      }
      return jsonResponse({ id: "synthetic" });
    });
    const { ouraFetchSingle } = await import("./client");

    const requests = [
      ouraFetchSingle("v2/usercollection/daily_resilience"),
      ouraFetchSingle("v2/usercollection/daily_resilience"),
      ouraFetchSingle("v2/usercollection/daily_resilience"),
    ];

    await vi.waitFor(() =>
      expect(mocks.refreshAccessToken).toHaveBeenCalledTimes(1)
    );
    finishRefresh?.({
      access_token: "new-access",
      refresh_token: "new-refresh",
      expires_in: 3600,
      token_type: "bearer",
    });
    await Promise.all(requests);

    expect(mocks.update).toHaveBeenCalledTimes(1);
    expect(mocks.fetch).toHaveBeenCalledTimes(6);
    const authorizations = mocks.fetch.mock.calls.map(([, init]) =>
      authorization(init)
    );
    expect(
      authorizations.filter((value) => value === "Bearer old-access")
    ).toHaveLength(3);
    expect(
      authorizations.filter((value) => value === "Bearer new-access")
    ).toHaveLength(3);
  });

  it("stops after a second endpoint 401", async () => {
    mocks.fetch.mockResolvedValue(
      jsonResponse({ error: "unauthorized" }, 401)
    );
    const { ouraFetchSingle } = await import("./client");

    await expect(
      ouraFetchSingle("v2/usercollection/daily_resilience")
    ).rejects.toMatchObject({
      name: "OuraRequestError",
      status: 401,
      operation: "v2/usercollection/daily_resilience",
    });
    expect(mocks.refreshAccessToken).toHaveBeenCalledTimes(1);
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
  });

  it("does not rotate a fresh token for an optional endpoint 401", async () => {
    mocks.fetch.mockResolvedValue(
      jsonResponse({ error: "unauthorized" }, 401)
    );
    const { ouraFetch } = await import("./client");

    await expect(
      ouraFetch(
        "v2/usercollection/daily_resilience",
        {},
        { refreshUnauthorized: false }
      )
    ).rejects.toMatchObject({
      name: "OuraRequestError",
      status: 401,
      operation: "v2/usercollection/daily_resilience",
    });
    expect(mocks.refreshAccessToken).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(authorization(mocks.fetch.mock.calls[0][1])).toBe(
      "Bearer old-access"
    );
  });

  it("still refreshes an expired token before an optional endpoint request", async () => {
    mocks.token.expiresAt = 0;
    mocks.fetch.mockResolvedValue(
      jsonResponse({ error: "unauthorized" }, 401)
    );
    const { ouraFetch } = await import("./client");

    await expect(
      ouraFetch(
        "v2/usercollection/daily_resilience",
        {},
        { refreshUnauthorized: false }
      )
    ).rejects.toMatchObject({
      name: "OuraRequestError",
      status: 401,
      operation: "v2/usercollection/daily_resilience",
    });
    expect(mocks.refreshAccessToken).toHaveBeenCalledTimes(1);
    expect(mocks.update).toHaveBeenCalledTimes(1);
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(authorization(mocks.fetch.mock.calls[0][1])).toBe(
      "Bearer new-access"
    );
  });

  it("uses a newer stored token without refreshing an optional endpoint 401", async () => {
    mocks.fetch
      .mockImplementationOnce(async () => {
        mocks.token = {
          ...mocks.token,
          accessToken: "winner-access",
          refreshToken: "winner-refresh",
        };
        return jsonResponse({ error: "unauthorized" }, 401);
      })
      .mockResolvedValueOnce(
        jsonResponse({ data: [{ id: "synthetic" }], next_token: null })
      );
    const { ouraFetch } = await import("./client");

    await expect(
      ouraFetch(
        "v2/usercollection/daily_resilience",
        {},
        { refreshUnauthorized: false }
      )
    ).resolves.toEqual([{ id: "synthetic" }]);
    expect(mocks.refreshAccessToken).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
    expect(
      mocks.fetch.mock.calls.map(([, init]) => authorization(init))
    ).toEqual(["Bearer old-access", "Bearer winner-access"]);
  });

  it("does not refresh or retry a 403", async () => {
    mocks.fetch.mockResolvedValue(jsonResponse({ error: "forbidden" }, 403));
    const { ouraFetchSingle } = await import("./client");

    await expect(
      ouraFetchSingle("v2/usercollection/personal_info")
    ).rejects.toMatchObject({
      name: "OuraRequestError",
      status: 403,
      operation: "v2/usercollection/personal_info",
    });
    expect(mocks.refreshAccessToken).not.toHaveBeenCalled();
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
  });

  it("recovers when another instance already rotated the token", async () => {
    mocks.token.expiresAt = 0;
    mocks.refreshAccessToken.mockImplementation(async () => {
      setTimeout(() => {
        mocks.token = {
          ...mocks.token,
          accessToken: "winner-access",
          refreshToken: "winner-refresh",
          expiresAt: Number.MAX_SAFE_INTEGER,
        };
      }, 25);
      throw new OuraRequestError(401, "token_refresh");
    });
    mocks.fetch.mockResolvedValue(jsonResponse({ id: "synthetic" }));
    const { ouraFetchSingle } = await import("./client");

    await expect(
      ouraFetchSingle("v2/usercollection/personal_info")
    ).resolves.toEqual({ id: "synthetic" });
    expect(authorization(mocks.fetch.mock.calls[0][1])).toBe(
      "Bearer winner-access"
    );
  });

  it("clears a rejected refresh flight before a later retry", async () => {
    mocks.token.expiresAt = 0;
    mocks.refreshAccessToken.mockRejectedValueOnce(
      new OuraRequestError(401, "token_refresh")
    );
    mocks.fetch.mockResolvedValue(jsonResponse({ id: "synthetic" }));
    const { ouraFetchSingle } = await import("./client");

    await expect(
      ouraFetchSingle("v2/usercollection/personal_info")
    ).rejects.toMatchObject({
      name: "OuraRequestError",
      status: 401,
      operation: "token_refresh",
    });
    await expect(
      ouraFetchSingle("v2/usercollection/personal_info")
    ).resolves.toEqual({ id: "synthetic" });

    expect(mocks.refreshAccessToken).toHaveBeenCalledTimes(2);
    expect(authorization(mocks.fetch.mock.calls[0][1])).toBe(
      "Bearer new-access"
    );
  });

  it("retries persistence after a successful token rotation", async () => {
    mocks.token.expiresAt = 0;
    mocks.updateFailuresRemaining = 1;
    mocks.fetch.mockResolvedValue(jsonResponse({ id: "synthetic" }));
    const { ouraFetchSingle } = await import("./client");

    await expect(
      ouraFetchSingle("v2/usercollection/personal_info")
    ).resolves.toEqual({ id: "synthetic" });

    expect(mocks.refreshAccessToken).toHaveBeenCalledTimes(1);
    expect(mocks.update).toHaveBeenCalledTimes(2);
    expect(storedTokens()).toEqual({
      accessToken: "new-access",
      refreshToken: "new-refresh",
    });
  });

  it("retries only the failed page during pagination", async () => {
    mocks.fetch
      .mockResolvedValueOnce(
        jsonResponse({
          data: [{ id: "page-one" }],
          next_token: "page-two",
        })
      )
      .mockResolvedValueOnce(jsonResponse({ error: "unauthorized" }, 401))
      .mockResolvedValueOnce(
        jsonResponse({
          data: [{ id: "page-two" }],
          next_token: null,
        })
      );
    const { ouraFetch } = await import("./client");

    await expect(
      ouraFetch<{ id: string }>("v2/usercollection/daily_resilience")
    ).resolves.toEqual([{ id: "page-one" }, { id: "page-two" }]);

    expect(mocks.fetch).toHaveBeenCalledTimes(3);
    expect(mocks.refreshAccessToken).toHaveBeenCalledTimes(1);
    const secondUrl = String(mocks.fetch.mock.calls[1][0]);
    const thirdUrl = String(mocks.fetch.mock.calls[2][0]);
    expect(secondUrl).toContain("next_token=page-two");
    expect(thirdUrl).toBe(secondUrl);
    expect(
      mocks.fetch.mock.calls.map(([, init]) => authorization(init))
    ).toEqual([
      "Bearer old-access",
      "Bearer old-access",
      "Bearer new-access",
    ]);
  });

  it("uses the database winner when compare-and-swap loses", async () => {
    mocks.token.expiresAt = 0;
    mocks.casWinner = {
      ...mocks.token,
      accessToken: "winner-access",
      refreshToken: "winner-refresh",
      expiresAt: Number.MAX_SAFE_INTEGER,
    };
    mocks.fetch.mockResolvedValue(jsonResponse({ id: "synthetic" }));
    const { ouraFetchSingle } = await import("./client");

    await expect(
      ouraFetchSingle("v2/usercollection/personal_info")
    ).resolves.toEqual({ id: "synthetic" });
    expect(authorization(mocks.fetch.mock.calls[0][1])).toBe(
      "Bearer winner-access"
    );
  });

  it("keeps refresh flights separate across token generations", async () => {
    mocks.token.expiresAt = 0;
    let finishOldRefresh:
      | ((value: {
          access_token: string;
          refresh_token: string;
          expires_in: number;
          token_type: string;
        }) => void)
      | undefined;
    mocks.refreshAccessToken.mockImplementation((refreshToken: string) => {
      if (refreshToken === "old-refresh") {
        return new Promise((resolve) => {
          finishOldRefresh = resolve;
        });
      }
      return Promise.resolve({
        access_token: "latest-access",
        refresh_token: "latest-refresh",
        expires_in: 3600,
        token_type: "bearer",
      });
    });
    mocks.fetch.mockImplementation(async (_url, init) => {
      if (authorization(init) === "Bearer middle-access") {
        return jsonResponse({ error: "unauthorized" }, 401);
      }
      return jsonResponse({ id: "synthetic" });
    });
    const { ouraFetchSingle } = await import("./client");

    const oldGenerationRequest = ouraFetchSingle(
      "v2/usercollection/personal_info"
    );
    await vi.waitFor(() =>
      expect(mocks.refreshAccessToken).toHaveBeenCalledWith("old-refresh")
    );
    mocks.token = {
      ...mocks.token,
      accessToken: "middle-access",
      refreshToken: "middle-refresh",
      expiresAt: Number.MAX_SAFE_INTEGER,
    };

    const middleGenerationRequest = ouraFetchSingle(
      "v2/usercollection/personal_info"
    );
    await expect(middleGenerationRequest).resolves.toEqual({
      id: "synthetic",
    });
    expect(mocks.refreshAccessToken).toHaveBeenCalledWith("middle-refresh");

    finishOldRefresh?.({
      access_token: "stale-access",
      refresh_token: "stale-refresh",
      expires_in: 3600,
      token_type: "bearer",
    });
    await expect(oldGenerationRequest).resolves.toEqual({ id: "synthetic" });
    expect(storedTokens()).toEqual({
      accessToken: "latest-access",
      refreshToken: "latest-refresh",
    });
  });
});

describe("renewOuraTokenIfDue", () => {
  const DAY = 24 * 60 * 60;
  const nowSeconds = () => Math.floor(Date.now() / 1000);

  it("leaves a token with more than a week left alone", async () => {
    mocks.token.expiresAt = nowSeconds() + 10 * DAY;
    const { renewOuraTokenIfDue } = await import("./client");

    await expect(renewOuraTokenIfDue()).resolves.toBe("not_due");
    expect(mocks.refreshAccessToken).not.toHaveBeenCalled();
  });

  it("renews a token in its last week and stores the new pair", async () => {
    mocks.token.expiresAt = nowSeconds() + 3 * DAY;
    const { renewOuraTokenIfDue } = await import("./client");

    await expect(renewOuraTokenIfDue()).resolves.toBe("renewed");
    expect(mocks.refreshAccessToken).toHaveBeenCalledWith("old-refresh");
    expect(storedTokens()).toEqual({
      accessToken: "new-access",
      refreshToken: "new-refresh",
    });
  });

  it("keeps syncing on the current token when renewal fails", async () => {
    mocks.token.expiresAt = nowSeconds() + 3 * DAY;
    mocks.refreshAccessToken.mockRejectedValue(
      new OuraRequestError(400, "token_refresh", "invalid_grant")
    );
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.fetch.mockResolvedValue(jsonResponse({ id: "synthetic" }));
    const { ouraFetchSingle, renewOuraTokenIfDue } = await import("./client");

    await expect(renewOuraTokenIfDue()).resolves.toBe("failed");
    await expect(
      ouraFetchSingle("v2/usercollection/personal_info")
    ).resolves.toEqual({ id: "synthetic" });

    expect(authorization(mocks.fetch.mock.calls[0][1])).toBe("Bearer old-access");
    expect(mocks.refreshAccessToken).toHaveBeenCalledTimes(1);
    expect(mocks.token.refreshToken).toBe("old-refresh");
    expect(String(errors.mock.calls[0][0])).toContain("invalid_grant");
    expect(String(errors.mock.calls[0][0])).not.toContain("old-refresh");
    errors.mockRestore();
  });

  it("leaves an expired token to the request that needs it", async () => {
    mocks.token.expiresAt = 0;
    const { renewOuraTokenIfDue } = await import("./client");

    await expect(renewOuraTokenIfDue()).resolves.toBe("expired");
    expect(mocks.refreshAccessToken).not.toHaveBeenCalled();
  });

  it("encrypts a plain stored pair without refreshing it", async () => {
    mocks.token.expiresAt = nowSeconds() + 10 * DAY;
    mocks.fetch.mockResolvedValue(jsonResponse({ id: "synthetic" }));
    const { ouraFetchSingle, renewOuraTokenIfDue } = await import("./client");

    await expect(renewOuraTokenIfDue()).resolves.toBe("not_due");
    expect(storedTokens()).toEqual({
      accessToken: "old-access",
      refreshToken: "old-refresh",
    });
    await expect(renewOuraTokenIfDue()).resolves.toBe("not_due");
    expect(mocks.update).toHaveBeenCalledTimes(1);
    expect(mocks.refreshAccessToken).not.toHaveBeenCalled();

    await ouraFetchSingle("v2/usercollection/personal_info");
    expect(authorization(mocks.fetch.mock.calls[0][1])).toBe("Bearer old-access");
  });

  it("does not overwrite a refresh that lands while encrypting", async () => {
    mocks.token.expiresAt = nowSeconds() + 10 * DAY;
    mocks.casWinner = {
      ...mocks.token,
      accessToken: "winner-access",
      refreshToken: "winner-refresh",
    };
    const { renewOuraTokenIfDue } = await import("./client");

    await expect(renewOuraTokenIfDue()).resolves.toBe("not_due");
    expect(mocks.token.refreshToken).toBe("winner-refresh");
  });

  it("renews from an encrypted pair", async () => {
    mocks.token.expiresAt = nowSeconds() + 3 * DAY;
    encryptStoredRow();
    const { renewOuraTokenIfDue } = await import("./client");

    await expect(renewOuraTokenIfDue()).resolves.toBe("renewed");
    expect(mocks.refreshAccessToken).toHaveBeenCalledWith("old-refresh");
    expect(storedTokens().refreshToken).toBe("new-refresh");
  });

  it("keeps the new pair when the row is encrypted mid-refresh", async () => {
    mocks.token.expiresAt = nowSeconds() + 3 * DAY;
    mocks.refreshAccessToken.mockImplementation(async () => {
      encryptStoredRow();
      return {
        access_token: "new-access",
        refresh_token: "new-refresh",
        expires_in: 3600,
        token_type: "bearer",
      };
    });
    const { renewOuraTokenIfDue } = await import("./client");

    await expect(renewOuraTokenIfDue()).resolves.toBe("renewed");
    expect(mocks.refreshAccessToken).toHaveBeenCalledTimes(1);
    expect(storedTokens()).toEqual({
      accessToken: "new-access",
      refreshToken: "new-refresh",
    });
  });

  it("does not spend the refresh token when the key is missing", async () => {
    vi.stubEnv("OURA_TOKEN_KEY", "");
    mocks.token.expiresAt = nowSeconds() + 3 * DAY;
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { renewOuraTokenIfDue } = await import("./client");

    await expect(renewOuraTokenIfDue()).resolves.toBe("failed");
    expect(mocks.refreshAccessToken).not.toHaveBeenCalled();
    expect(mocks.token.refreshToken).toBe("old-refresh");
    expect(String(errors.mock.calls[0][0])).toContain("OURA_TOKEN_KEY");
    errors.mockRestore();
  });
});
