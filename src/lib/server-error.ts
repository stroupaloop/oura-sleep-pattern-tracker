import { NextResponse } from "next/server";
import { describeOuraError } from "@/lib/oura/contracts";

export const GENERIC_ERROR = "Something went wrong. Please try again.";

function redactContacts(text: string): string {
  return text
    .replace(/[^\s"'<>(),:=]+@[^\s"'<>(),]+/g, "[email]")
    .replace(/\+\d{8,15}\b/g, "[phone]");
}

/**
 * Failed database queries carry their values (notes, moods, addresses) after
 * the first line of the message, so only that line and the call sites are
 * logged, never the error object.
 */
export function logServerError(label: string, error: unknown): void {
  const frames =
    error instanceof Error
      ? (error.stack ?? "")
          .split("\n")
          .filter((line) => /^\s+at .+:\d+:\d+\)?$/.test(line))
          .slice(0, 6)
      : [];
  console.error(
    [`${label}: ${redactContacts(describeOuraError(error))}`, ...frames].join("\n")
  );
}

/**
 * Auth.js wraps the original failure in `cause.err`, and its own logger prints
 * that in full, including the values of a failed query.
 */
export function logAuthError(error: Error): void {
  const cause: unknown = error.cause;
  const original =
    cause !== null && typeof cause === "object" && "err" in cause
      ? cause.err
      : null;
  logServerError(
    `Auth error (${error.name})`,
    original instanceof Error ? original : error
  );
}

/** Oura errors are written to be shown; anything else could expose internals. */
export function publicErrorMessage(error: unknown): string {
  if (!(error instanceof Error)) return GENERIC_ERROR;
  return error.name === "OuraRequestError" ||
    error.name === "OuraContractError" ||
    /^(No Oura tokens found|Oura )/.test(error.message)
    ? error.message
    : GENERIC_ERROR;
}

export function serverErrorResponse(
  label: string,
  error: unknown,
  extra: Record<string, unknown> = {}
) {
  logServerError(label, error);
  return NextResponse.json(
    { ...extra, error: publicErrorMessage(error) },
    { status: 500 }
  );
}
