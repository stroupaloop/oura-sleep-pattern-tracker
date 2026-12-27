import { afterEach, describe, expect, it, vi } from "vitest";
import { Auth, type AuthConfig } from "@auth/core";
import { OuraRequestError } from "@/lib/oura/contracts";
import {
  GENERIC_ERROR,
  logAuthError,
  logServerError,
  serverErrorResponse,
} from "./server-error";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("serverErrorResponse", () => {
  it("keeps query values out of the reply and the log", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const error = new Error(
      "Failed query: insert into daily_mood values (?)\nparams: private note"
    );
    const response = serverErrorResponse("POST /api/mood failed", error);

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: GENERIC_ERROR });
    const logged = log.mock.calls.flat().join("\n");
    expect(logged).toContain("POST /api/mood failed: Error: Failed query");
    expect(logged).toContain("server-error.test.ts");
    expect(logged).not.toContain("private note");
  });

  it("still tells the owner when Oura needs reconnecting", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const error of [
      new OuraRequestError(400, "token_refresh", "invalid_grant"),
      new Error("Oura did not grant the daily scope; reconnect Oura"),
    ]) {
      const response = serverErrorResponse("Sync", error, { success: false });
      expect(await response.json()).toEqual({
        success: false,
        error: error.message,
      });
    }
  });
});

describe("sign-in errors", () => {
  async function loggedByFailingLookup(logger?: AuthConfig["logger"]) {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const unused = async () => null;
    const adapter = {
      createUser: unused,
      getUser: unused,
      getUserByEmail: unused,
      getUserByAccount: unused,
      updateUser: unused,
      linkAccount: unused,
      createSession: unused,
      updateSession: unused,
      deleteSession: unused,
      getSessionAndUser: async () => {
        throw new Error(
          "Failed query: select * from user where email = ?\nparams: person@example.com,hashed-token"
        );
      },
    };
    await Auth(
      new Request("http://localhost/api/auth/session", {
        headers: { cookie: "authjs.session-token=synthetic" },
      }),
      {
        secret: "synthetic",
        trustHost: true,
        basePath: "/api/auth",
        providers: [],
        session: { strategy: "database" },
        adapter: adapter as unknown as AuthConfig["adapter"],
        logger,
      }
    );
    return log.mock.calls.flat().join("\n");
  }

  it("keeps query values out of the log when a session lookup fails", async () => {
    expect(await loggedByFailingLookup()).toContain("hashed-token");
    vi.restoreAllMocks();

    const logged = await loggedByFailingLookup({ error: logAuthError });
    expect(logged).toContain("Failed query: select * from user");
    expect(logged).not.toContain("hashed-token");
    expect(logged).not.toContain("person@example.com");
  });

  it("masks addresses and phone numbers in provider errors", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    logServerError(
      "Send",
      new Error('Resend error 422: {"to":"person@example.com","sms":"+12125550123"}')
    );
    const logged = log.mock.calls.flat().join("\n");
    expect(logged).toContain("Resend error 422");
    expect(logged).toContain('"to":"[email]","sms":"[phone]"');
  });
});
