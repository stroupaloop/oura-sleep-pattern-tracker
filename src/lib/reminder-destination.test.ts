import { describe, expect, it } from "vitest";
import { isReminderHour, parseReminderDestination } from "./reminder-destination";

describe("parseReminderDestination", () => {
  it("accepts an email address and trims it", () => {
    expect(parseReminderDestination("email", " a@example.test ")).toBe("a@example.test");
  });

  it.each(["nope", "a@b", "a@example.test,b@example.test", "A <a@example.test>", 5, null])(
    "rejects %s as an email",
    (value) => expect(parseReminderDestination("email", value)).toBeNull()
  );

  it("normalizes a formatted phone number", () => {
    expect(parseReminderDestination("sms", "+1 (212) 555-0123")).toBe("+12125550123");
  });

  it.each(["2125550123", "+0123456789", "+1", "+1212555abcd"])(
    "rejects %s as a phone number",
    (value) => expect(parseReminderDestination("sms", value)).toBeNull()
  );
});

describe("isReminderHour", () => {
  it("only accepts whole hours of the day", () => {
    expect([0, 22, 23].every(isReminderHour)).toBe(true);
    expect([-1, 24, 1.5, "8", null].some(isReminderHour)).toBe(false);
  });
});
