import { NextRequest } from "next/server";
import { migrate } from "drizzle-orm/libsql/migrator";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { dailyMood } from "@/lib/db/schema";
import { queueDailyLogAlert } from "@/lib/notifications/daily-log-notify";
import { POST } from "./route";

vi.mock("@/lib/db", async () => {
  const { createClient } = await import("@libsql/client");
  const { drizzle } = await import("drizzle-orm/libsql");
  const schema = await import("@/lib/db/schema");
  return { db: drizzle(createClient({ url: ":memory:" }), { schema }) };
});
vi.mock("@/lib/api-auth", () => ({
  requireApiUser: async () => ({ email: "someone@example.com" }),
  unauthorizedResponse: vi.fn(),
}));
vi.mock("@/lib/notifications/daily-log-notify", () => ({
  queueDailyLogAlert: vi.fn(),
}));

const DAY = "2026-07-30";

function save(body: Record<string, unknown>) {
  return POST(
    new NextRequest("http://localhost/api/mood", {
      method: "POST",
      body: JSON.stringify({ day: DAY, ...body }),
    })
  );
}

describe("POST /api/mood", () => {
  beforeAll(async () => {
    await migrate(db, { migrationsFolder: "drizzle" });
  });

  beforeEach(async () => {
    await db.delete(dailyMood);
    vi.mocked(queueDailyLogAlert).mockClear();
  });

  it("starts a day with only a note, leaving the mood unrated", async () => {
    const response = await save({ notes: "long day" });
    expect(response.status).toBe(200);
    const rows = await db.select().from(dailyMood);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      day: DAY,
      notes: "long day",
      moodScore: null,
    });
    expect(queueDailyLogAlert).toHaveBeenCalledOnce();
  });

  it("keeps the note when a mood is added later, and the other way round", async () => {
    await save({ notes: "long day" });
    await save({ moodScore: 0 });
    await save({ tags: ["travel"] });
    const rows = await db.select().from(dailyMood);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      notes: "long day",
      moodScore: 0,
      tags: '["travel"]',
    });
  });

  it("keeps both when a note and a mood are saved at the same moment", async () => {
    const responses = await Promise.all([
      save({ notes: "long day" }),
      save({ moodScore: -1 }),
    ]);
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    const rows = await db.select().from(dailyMood);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ notes: "long day", moodScore: -1 });
  });

  it("does not start an entry or send an alert when there is nothing to save", async () => {
    const response = await save({ notes: "", tags: [], episodeState: null });
    expect(response.status).toBe(200);
    expect(await db.select().from(dailyMood)).toHaveLength(0);
    expect(queueDailyLogAlert).not.toHaveBeenCalled();
  });

  it("clears a note on an entry that exists", async () => {
    await save({ notes: "long day" });
    await save({ notes: "" });
    const [row] = await db.select().from(dailyMood);
    expect(row.notes).toBeNull();
  });
});
