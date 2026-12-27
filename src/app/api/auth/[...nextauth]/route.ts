import { handlers } from "@/lib/auth";
import { logServerError } from "@/lib/server-error";

export const dynamic = "force-dynamic";

function authErrorResponse(method: "GET" | "POST", error: unknown) {
  logServerError(`Auth ${method} request failed`, error);

  return new Response(
    JSON.stringify({ error: "Authentication request failed" }),
    {
      status: 500,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      },
    }
  );
}

export async function GET(...args: Parameters<typeof handlers.GET>) {
  try {
    return await handlers.GET(...args);
  } catch (error) {
    return authErrorResponse("GET", error);
  }
}

export async function POST(...args: Parameters<typeof handlers.POST>) {
  try {
    return await handlers.POST(...args);
  } catch (error) {
    return authErrorResponse("POST", error);
  }
}
