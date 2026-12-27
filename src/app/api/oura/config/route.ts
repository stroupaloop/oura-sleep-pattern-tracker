import { NextResponse } from "next/server";
import { auth, isSensitiveUser } from "@/lib/auth";
import { loadActiveConfig, createConfig, SENSITIVITY_PRESETS } from "@/lib/analysis/config";
import { serverErrorResponse } from "@/lib/server-error";
import { parseConfigRequest } from "@/lib/request-input";

export async function GET() {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isSensitiveUser(session.user.email)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  try {
    const config = await loadActiveConfig();
    return NextResponse.json(config);
  } catch (error) {
    return serverErrorResponse("Config load error", error);
  }
}

export async function POST(request: Request) {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isSensitiveUser(session.user.email)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  try {
    const parsed = parseConfigRequest(await request.json().catch(() => null));
    if (!parsed) {
      return NextResponse.json(
        { error: "Choose low, medium or high sensitivity" },
        { status: 400 }
      );
    }

    const config = await createConfig({
      ...SENSITIVITY_PRESETS[parsed.preset],
      notes: parsed.notes,
    });
    return NextResponse.json({ success: true, config });
  } catch (error) {
    return serverErrorResponse("Config create error", error);
  }
}
