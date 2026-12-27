import { afterEach, describe, expect, it, vi } from "vitest";
import { OuraRequestError } from "@/lib/oura/contracts";
import { GENERIC_ERROR, serverErrorResponse } from "./server-error";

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
