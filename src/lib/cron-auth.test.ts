import { afterEach, describe, expect, it, vi } from "vitest";
import { isCronRequest } from "./cron-auth";

const request = (authorization?: string) =>
  new Request("http://localhost/api/cron/sync", {
    headers: authorization ? { authorization } : {},
  });

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("isCronRequest", () => {
  it("accepts only the exact secret", () => {
    vi.stubEnv("CRON_SECRET", "synthetic");
    expect(isCronRequest(request("Bearer synthetic"))).toBe(true);
    for (const header of [undefined, "Bearer", "synthetic", "Bearer synthetic2"]) {
      expect(isCronRequest(request(header))).toBe(false);
    }
  });

  it("rejects everything when no secret is set", () => {
    vi.stubEnv("CRON_SECRET", "");
    expect(isCronRequest(request("Bearer "))).toBe(false);
    expect(isCronRequest(request("Bearer undefined"))).toBe(false);
  });
});
