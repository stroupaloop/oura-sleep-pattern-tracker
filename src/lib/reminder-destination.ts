const EMAIL = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/;
const E164 = /^\+[1-9]\d{7,14}$/;

/** The address to store, or null when it is not one a reminder can go to. */
export function parseReminderDestination(
  type: "email" | "sms",
  value: unknown
): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (type === "email") {
    return trimmed.length <= 254 && EMAIL.test(trimmed) ? trimmed : null;
  }
  const digits = trimmed.replace(/[\s().-]/g, "");
  return E164.test(digits) ? digits : null;
}

export function isReminderHour(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 23;
}
