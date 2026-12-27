import { SENSITIVITY_PRESETS } from "@/lib/analysis/config";
import { shiftIsoDay } from "@/lib/date-utils";

const MAX_BACKFILL_DAYS = 365;
const DEFAULT_BACKFILL_DAYS = 90;
const MAX_NOTES_LENGTH = 500;

function asRecord(body: unknown): Record<string, unknown> {
  return body !== null && typeof body === "object"
    ? (body as Record<string, unknown>)
    : {};
}

export function parseBackfillDays(body: unknown): number | null {
  const { days } = asRecord(body);
  if (days === undefined) return DEFAULT_BACKFILL_DAYS;
  return Number.isInteger(days) &&
    (days as number) >= 1 &&
    (days as number) <= MAX_BACKFILL_DAYS
    ? (days as number)
    : null;
}

export interface DayRange {
  startDate?: string;
  endDate?: string;
}

/** Missing ends stay open; null when either is not a real calendar day. */
export function parseDayRange(body: unknown): DayRange | null {
  const range: DayRange = {};
  for (const key of ["startDate", "endDate"] as const) {
    const value = asRecord(body)[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== "string" || shiftIsoDay(value, 0) === null) return null;
    range[key] = value;
  }
  return range;
}

export type SensitivityPreset = keyof typeof SENSITIVITY_PRESETS;

export function parseConfigRequest(
  body: unknown
): { preset: SensitivityPreset; notes?: string } | null {
  const { preset, notes } = asRecord(body);
  if (typeof preset !== "string" || !Object.hasOwn(SENSITIVITY_PRESETS, preset)) {
    return null;
  }
  return {
    preset: preset as SensitivityPreset,
    notes:
      typeof notes === "string" ? notes.slice(0, MAX_NOTES_LENGTH) : undefined,
  };
}
