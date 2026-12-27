import { describe, expect, it } from "vitest";
import {
  parseBackfillDays,
  parseConfigRequest,
  parseDayRange,
} from "./request-input";

describe("request input", () => {
  it("accepts whole backfill days from 1 to 365 and defaults to 90", () => {
    expect(parseBackfillDays(null)).toBe(90);
    expect(parseBackfillDays({})).toBe(90);
    expect(parseBackfillDays({ days: 365 })).toBe(365);
    for (const days of [0, -5, 1.5, 366, "90", null, Infinity]) {
      expect(parseBackfillDays({ days })).toBeNull();
    }
  });

  it("accepts real calendar days and leaves missing ends open", () => {
    expect(parseDayRange(null)).toEqual({});
    expect(parseDayRange({ startDate: "2026-02-28", endDate: null })).toEqual({
      startDate: "2026-02-28",
    });
    for (const startDate of ["2026-02-30", "today", "", 20260228, {}]) {
      expect(parseDayRange({ startDate })).toBeNull();
    }
  });

  it("accepts only known presets and ignores other fields", () => {
    expect(
      parseConfigRequest({ preset: "low", notes: "n", concernThreshold: -1 })
    ).toEqual({ preset: "low", notes: "n" });
    for (const preset of ["constructor", "toString", "extreme", 1, undefined]) {
      expect(parseConfigRequest({ preset })).toBeNull();
    }
    expect(
      parseConfigRequest({ preset: "high", notes: "x".repeat(900) })?.notes
    ).toHaveLength(500);
  });
});
