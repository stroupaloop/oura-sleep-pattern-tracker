import { beforeEach, describe, expect, it, vi } from "vitest";

const { auth } = vi.hoisted(() => ({ auth: vi.fn() }));
vi.mock("@/lib/auth", () => ({ auth }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
}));

import { requireUser } from "./require-user";

describe("requireUser", () => {
  beforeEach(() => auth.mockReset());

  it("sends a signed-out request to the login page", async () => {
    auth.mockResolvedValue(null);
    await expect(requireUser()).rejects.toThrow("redirect:/login");
  });

  it("returns the signed-in user", async () => {
    auth.mockResolvedValue({ user: { email: "viewer@example.test" } });
    await expect(requireUser()).resolves.toEqual({
      email: "viewer@example.test",
    });
  });
});
