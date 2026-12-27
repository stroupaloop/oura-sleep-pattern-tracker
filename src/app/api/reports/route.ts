import { NextRequest, NextResponse } from "next/server";
import { generateReport } from "@/lib/reports/generate";
import { format, subDays } from "date-fns";
import { requireApiUser, unauthorizedResponse } from "@/lib/api-auth";
import { getTodayET } from "@/lib/date-utils";
import { serverErrorResponse } from "@/lib/server-error";
import { parseDayRange } from "@/lib/request-input";

export async function GET(req: NextRequest) {
  const user = await requireApiUser();
  if (!user) return unauthorizedResponse();

  try {
    const { searchParams } = new URL(req.url);
    const range = parseDayRange({
      startDate: searchParams.get("start"),
      endDate: searchParams.get("end"),
    });
    if (!range) {
      return NextResponse.json(
        { error: "start and end must be valid YYYY-MM-DD dates" },
        { status: 400 }
      );
    }
    const endDate = range.endDate ?? getTodayET();
    const startDate =
      range.startDate ??
      format(subDays(new Date(`${endDate}T12:00:00`), 29), "yyyy-MM-dd");

    const report = await generateReport(startDate, endDate);
    return NextResponse.json(report);
  } catch (error) {
    return serverErrorResponse("GET /api/reports failed", error);
  }
}
