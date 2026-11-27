// The cash bonus, year by year.
//
// The contract states a target, as a percentage of salary. What the annual
// review pays is that target times a few multipliers: how the company did, how
// you did, and — in the first year — the share of the year you were there. A
// 10% target paid as 10% × 0.7 × 1.5 × 0.74 is 7.77%, and a single percentage
// for every year cannot say that. Each year starts at the target; the years
// whose multipliers are known say so.
//
// A bonus counts in the year it is paid, like every other line of the total
// reward: that is the year whose brackets tax it.

/** The multipliers a review applies to the target. */
export type BonusFactor = "company" | "personal" | "proRata";

export const BONUS_FACTORS: readonly BonusFactor[] = ["company", "personal", "proRata"];

/**
 * One year's multipliers, only the ones that are not 1: a year with none of
 * them is a year at target and is not stored at all.
 */
export interface BonusYear {
  year: number;
  company?: number;
  personal?: number;
  proRata?: number;
}

/** The product of a year's multipliers: 1 when the year is at target. */
export function bonusFactor(row: BonusYear | undefined): number {
  if (!row) return 1;
  return BONUS_FACTORS.reduce((f, k) => f * (row[k] ?? 1), 1);
}

/** The bonus of a year as a percentage of salary: the target, times that year's multipliers. */
export function bonusPctFor(targetPct: number, years: readonly BonusYear[], year: number): number {
  return targetPct * bonusFactor(years.find((y) => y.year === year));
}

const isFactor = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;

/**
 * Builds a row key by key, in a fixed order, dropping the multipliers equal to
 * 1. The "unsaved changes" check compares JSON, so an `undefined` key or a
 * different order would read as a change nobody made.
 */
function cleanRow(year: number, src: Partial<Record<BonusFactor, unknown>>): BonusYear | null {
  const row: BonusYear = { year };
  for (const k of BONUS_FACTORS) {
    const v = src[k];
    if (isFactor(v) && v !== 1) row[k] = v;
  }
  return BONUS_FACTORS.some((k) => row[k] !== undefined) ? row : null;
}

/** Sets one multiplier of one year; 1, or anything that is not a multiplier, clears it. */
export function setBonusFactor(
  years: readonly BonusYear[],
  year: number,
  factor: BonusFactor,
  value: number
): BonusYear[] {
  const current = years.find((y) => y.year === year) ?? { year };
  const row = cleanRow(year, { ...current, [factor]: isFactor(value) ? value : 1 });
  const rest = years.filter((y) => y.year !== year);
  return (row ? [...rest, row] : rest).sort((a, b) => a.year - b.year);
}

/**
 * Whatever a save holds, made safe: a save from before the field existed has
 * nothing there, and a broken one must not take the page down with it. A year
 * listed twice keeps the later entry.
 */
export function normaliseBonusYears(raw: unknown): BonusYear[] {
  if (!Array.isArray(raw)) return [];
  const byYear = new Map<number, BonusYear>();
  for (const e of raw) {
    if (!e || typeof e !== "object") continue;
    const year = (e as { year?: unknown }).year;
    if (!Number.isInteger(year) || (year as number) < 2000 || (year as number) > 2100) continue;
    const row = cleanRow(year as number, e as Partial<Record<BonusFactor, unknown>>);
    if (row) byYear.set(row.year, row);
    else byYear.delete(year as number);
  }
  return [...byYear.values()].sort((a, b) => a.year - b.year);
}
