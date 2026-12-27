import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { notificationSettings } from "@/lib/db/schema";
import { eq, and } from "drizzle-orm";
import { loadDailyLog } from "@/lib/daily-log-data";
import { summarizeDoses } from "@/lib/dose-summary";
import { buildReminder, dueSlotsAt } from "@/lib/reminder-content";
import { sendEmail } from "@/lib/notifications/email";
import { sendSms } from "@/lib/notifications/sms";
import { getTodayET } from "@/lib/date-utils";
import { isCronRequest } from "@/lib/cron-auth";
import { serverErrorResponse } from "@/lib/server-error";

/** Provider replies can repeat the address or number, so keep only the status. */
function describeSendFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  return (
    /^(Resend|Twilio) error \d+/.exec(message)?.[0] ??
    (message.startsWith("Missing ") ? message : "send failed")
  );
}

export async function GET(request: NextRequest) {
  if (!isCronRequest(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const today = getTodayET();

  const currentEtHour = parseInt(
    new Date().toLocaleString("en-US", {
      timeZone: "America/New_York",
      hour: "numeric",
      hourCycle: "h23",
    }),
    10
  );

  try {
    const log = await loadDailyLog(today);
    const { notTaken } = summarizeDoses(
      log.medications,
      log.medLogs,
      today,
      dueSlotsAt(currentEtHour)
    );
    const appUrl = process.env.NEXTAUTH_URL ?? "https://your-app.vercel.app";
    const checkinUrl = `${appUrl}/dashboard/checkin`;
    const reminder = buildReminder(
      notTaken,
      log.mood?.moodScore != null,
      checkinUrl
    );

    if (!reminder) {
      return NextResponse.json({ skipped: true, reason: "Meds and check-in already logged" });
    }

    const recipients = await db
      .select()
      .from(notificationSettings)
      .where(
        and(
          eq(notificationSettings.enabled, 1),
          eq(notificationSettings.reminderHour, currentEtHour)
        )
      );

    if (recipients.length === 0) {
      return NextResponse.json({ skipped: true, reason: "No enabled recipients for current hour", currentEtHour });
    }

    const results: { type: string; destination: string; success: boolean; error?: string }[] = [];

    for (const recipient of recipients) {
      try {
        if (recipient.type === "email") {
          await sendEmail(recipient.destination, reminder.subject, reminder.html, {
            text: reminder.text,
          });
          results.push({ type: "email", destination: recipient.destination, success: true });
        } else if (recipient.type === "sms") {
          await sendSms(recipient.destination, reminder.sms);
          results.push({ type: "sms", destination: recipient.destination, success: true });
        }
      } catch (error) {
        results.push({
          type: recipient.type,
          destination: recipient.destination,
          success: false,
          error: describeSendFailure(error),
        });
      }
    }

    const failed = results.filter((r) => !r.success);
    if (failed.length > 0) {
      console.error(
        `Remind cron send failures: ${failed
          .map((result) => `${result.type} (${result.error})`)
          .join(", ")}`
      );
    }
    console.log(
      `Remind cron: hour=${currentEtHour} missing=${notTaken.length} sent=${results.length - failed.length} failed=${failed.length}`
    );
    return NextResponse.json(
      { success: failed.length === 0, results },
      { status: failed.length === 0 ? 200 : 502 }
    );
  } catch (error) {
    return serverErrorResponse("Remind cron error", error, { success: false });
  }
}
