import { afterEach, describe, expect, it, vi } from "vitest";
import { canManageReminders, isAllowedEmail } from "./access";

afterEach(() => vi.unstubAllEnvs());

describe("isAllowedEmail", () => {
  it("matches the allowlist without regard to case", () => {
    vi.stubEnv("ALLOWED_EMAILS", "a@example.test, B@example.test");
    expect(isAllowedEmail("b@EXAMPLE.test")).toBe(true);
    expect(isAllowedEmail("c@example.test")).toBe(false);
    expect(isAllowedEmail(null)).toBe(false);
  });

  it("admits nobody when the allowlist is empty", () => {
    vi.stubEnv("ALLOWED_EMAILS", "");
    expect(isAllowedEmail("a@example.test")).toBe(false);
  });
});

describe("canManageReminders", () => {
  it("excludes people who can only view", () => {
    vi.stubEnv("ALLOWED_EMAILS", "author@example.test,owner@example.test,viewer@example.test");
    vi.stubEnv("SENSITIVE_EMAILS", "owner@example.test");
    vi.stubEnv("THOUGHTS_AUTHOR_EMAILS", "author@example.test");
    vi.stubEnv("ADMIN_EMAILS", "");
    expect(canManageReminders("owner@example.test")).toBe(true);
    expect(canManageReminders("author@example.test")).toBe(true);
    expect(canManageReminders("viewer@example.test")).toBe(false);
  });
});
