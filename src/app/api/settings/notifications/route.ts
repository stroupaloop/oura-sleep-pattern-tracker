import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { notificationSettings } from "@/lib/db/schema";
import { eq, sql } from "drizzle-orm";
import {
  forbiddenResponse,
  requireApiUser,
  unauthorizedResponse,
} from "@/lib/api-auth";
import { canManageReminders } from "@/lib/access";
import {
  isReminderHour,
  parseReminderDestination,
} from "@/lib/reminder-destination";

export async function GET() {
  const user = await requireApiUser();
  if (!user) return unauthorizedResponse();
  if (!canManageReminders(user.email)) return forbiddenResponse();

  try {
    const rows = await db.select().from(notificationSettings);
    return NextResponse.json(rows);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Unknown error" },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  const user = await requireApiUser();
  if (!user) return unauthorizedResponse();
  if (!canManageReminders(user.email)) return forbiddenResponse();

  try {
    const body = await req.json();
    const { type, destination, reminderHour } = body;

    if (!type || !destination) {
      return NextResponse.json({ error: "type and destination are required" }, { status: 400 });
    }
    if (type !== "email" && type !== "sms") {
      return NextResponse.json({ error: "type must be email or sms" }, { status: 400 });
    }

    const parsed = parseReminderDestination(type, destination);
    if (!parsed) {
      return NextResponse.json(
        {
          error:
            type === "email"
              ? "Enter a valid email address"
              : "Enter a phone number with its country code, like +12125550123",
        },
        { status: 400 }
      );
    }
    const hour = reminderHour ?? 22;
    if (!isReminderHour(hour)) {
      return NextResponse.json({ error: "reminderHour must be 0 to 23" }, { status: 400 });
    }

    const now = Math.floor(Date.now() / 1000);
    await db.run(
      sql`INSERT INTO notification_settings (type, destination, enabled, reminder_hour, created_at) VALUES (${type}, ${parsed}, 1, ${hour}, ${now})`
    );

    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Unknown error" },
      { status: 500 }
    );
  }
}

export async function PUT(req: NextRequest) {
  const user = await requireApiUser();
  if (!user) return unauthorizedResponse();
  if (!canManageReminders(user.email)) return forbiddenResponse();

  try {
    const body = await req.json();
    const { id, enabled, reminderHour } = body;

    if (!id) {
      return NextResponse.json({ error: "id is required" }, { status: 400 });
    }

    const updates: Record<string, number> = {};
    if (enabled !== undefined) updates.enabled = enabled ? 1 : 0;
    if (reminderHour !== undefined) {
      if (!isReminderHour(reminderHour)) {
        return NextResponse.json({ error: "reminderHour must be 0 to 23" }, { status: 400 });
      }
      updates.reminderHour = reminderHour;
    }

    if (Object.keys(updates).length === 0) {
      return NextResponse.json({ error: "No fields to update" }, { status: 400 });
    }

    await db
      .update(notificationSettings)
      .set(updates)
      .where(eq(notificationSettings.id, id));

    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Unknown error" },
      { status: 500 }
    );
  }
}

export async function DELETE(req: NextRequest) {
  const user = await requireApiUser();
  if (!user) return unauthorizedResponse();
  if (!canManageReminders(user.email)) return forbiddenResponse();

  try {
    const { searchParams } = new URL(req.url);
    const id = searchParams.get("id");

    if (!id) {
      return NextResponse.json({ error: "id is required" }, { status: 400 });
    }

    await db.delete(notificationSettings).where(eq(notificationSettings.id, Number(id)));
    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Unknown error" },
      { status: 500 }
    );
  }
}
