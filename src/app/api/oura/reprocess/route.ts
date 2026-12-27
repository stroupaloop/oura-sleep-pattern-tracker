import { NextResponse } from "next/server";
import { auth, isSensitiveUser } from "@/lib/auth";
import { loadActiveConfig, loadBipolarType } from "@/lib/analysis/config";
import { reprocessAll } from "@/lib/analysis/reprocess";
import { isCronRequest } from "@/lib/cron-auth";
import { serverErrorResponse } from "@/lib/server-error";
import { parseDayRange } from "@/lib/request-input";

export async function POST(request: Request) {
  const isCron = isCronRequest(request);
  if (!isCron) {
    const session = await auth();
    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (!isSensitiveUser(session.user.email)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
  }

  try {
    const range = parseDayRange(await request.json().catch(() => null));
    if (!range) {
      return NextResponse.json(
        { error: "startDate and endDate must be valid YYYY-MM-DD dates" },
        { status: 400 }
      );
    }
    const { startDate, endDate } = range;

    const config = await loadActiveConfig();
    const bipolarType = await loadBipolarType();
    const result = await reprocessAll(config, startDate, endDate, bipolarType);

    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    return serverErrorResponse("Reprocess error", error);
  }
}
