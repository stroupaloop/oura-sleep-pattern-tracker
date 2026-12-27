import { NextRequest, NextResponse } from "next/server";
import { auth, isSensitiveUser } from "@/lib/auth";
import { format, subDays } from "date-fns";
import { getTodayET } from "@/lib/date-utils";
import { loadOuraGrant } from "@/lib/oura/client";
import { measureBackfillCoverage } from "@/lib/oura/backfill-coverage";
import { runOuraSyncPipeline } from "@/lib/oura/sync-pipeline";
import { isCronRequest } from "@/lib/cron-auth";
import { logServerError, serverErrorResponse } from "@/lib/server-error";
import { parseBackfillDays } from "@/lib/request-input";

// A 90-day backfill plus a full pattern-history recompute takes about a
// minute; heart-rate writes are batched to keep it well inside this.
export const maxDuration = 300;

export async function POST(request: NextRequest) {
  const isCron = isCronRequest(request);
  let userEmail: string | null | undefined = null;
  if (!isCron) {
    const session = await auth();
    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (!isSensitiveUser(session.user.email)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    userEmail = session.user.email;
  }

  const days = parseBackfillDays(await request.json().catch(() => null));
  if (days === null) {
    return NextResponse.json(
      { error: "days must be a whole number from 1 to 365" },
      { status: 400 }
    );
  }

  const endDate = getTodayET();
  const startDate = format(
    subDays(new Date(`${endDate}T12:00:00`), days - 1),
    "yyyy-MM-dd"
  );
  const includePrivate = Boolean(isCron || isSensitiveUser(userEmail));

  try {
    const result = await runOuraSyncPipeline({
      startDate,
      endDate,
      syncType: "backfill",
      includePrivate,
      // History follows the current algorithm, not just the backfilled days.
      recompute: "history",
    });
    const coverage = await loadOuraGrant()
      .then((granted) =>
        measureBackfillCoverage(startDate, endDate, granted, includePrivate)
      )
      .catch((error) => {
        logServerError("Backfill coverage error", error);
        return null;
      });

    return NextResponse.json({ ...result, coverage });
  } catch (error) {
    return serverErrorResponse("Backfill error", error, { startDate, endDate });
  }
}
