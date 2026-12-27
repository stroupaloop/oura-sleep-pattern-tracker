import { NextRequest, NextResponse } from "next/server";
import { format, subDays } from "date-fns";
import { getTodayET } from "@/lib/date-utils";
import { notifyOuraConnectionFailure } from "@/lib/notifications/oura-connection-notify";
import { runOuraSyncPipeline } from "@/lib/oura/sync-pipeline";
import { isCronRequest } from "@/lib/cron-auth";
import { serverErrorResponse } from "@/lib/server-error";

export async function GET(request: NextRequest) {
  if (!isCronRequest(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const endDate = getTodayET();
  const startDate = format(
    subDays(new Date(`${endDate}T12:00:00`), 6),
    "yyyy-MM-dd"
  );

  try {
    const result = await runOuraSyncPipeline({
      startDate,
      endDate,
      syncType: "cron",
      includePrivate: true,
      recompute: "window",
    });
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    const response = serverErrorResponse("Cron sync error", error, {
      success: false,
    });
    await notifyOuraConnectionFailure();
    return response;
  }
}
