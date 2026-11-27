import { test } from "node:test";
import assert from "node:assert/strict";
import { bonusFactor, bonusPctFor, normaliseBonusYears, setBonusFactor, type BonusYear } from "../src/lib/bonus.ts";

// The cash bonus, year by year: the target times the review's multipliers.
// The real case: a 10% target, paid at company 0.7, personal 1.5, pro rata
// 0.74 for the part of the first year.

const near = (a: number, b: number, eps = 1e-9) =>
  assert.ok(Math.abs(a - b) < eps, `${a} != ${b} (tolerance ${eps})`);

test("bonus per anno: 10% × 0,7 × 1,5 × 0,74 fa 7,77% della RAL", () => {
  let years: BonusYear[] = [];
  years = setBonusFactor(years, 2026, "company", 0.7);
  years = setBonusFactor(years, 2026, "personal", 1.5);
  years = setBonusFactor(years, 2026, "proRata", 0.74);
  assert.deepEqual(years, [{ year: 2026, company: 0.7, personal: 1.5, proRata: 0.74 }]);
  near(bonusPctFor(10, years, 2026), 7.77);
  near((60000 * bonusPctFor(10, years, 2026)) / 100, 4662);
  // The other years stay at the target.
  assert.equal(bonusPctFor(10, years, 2027), 10);
  assert.equal(bonusFactor(undefined), 1);
});

test("bonus per anno: un moltiplicatore a 1 non si salva, e un anno tutto a 1 sparisce", () => {
  let years = setBonusFactor([], 2027, "company", 1.2);
  years = setBonusFactor(years, 2026, "personal", 0.9);
  assert.deepEqual(years.map((y) => y.year), [2026, 2027], "sorted by year");
  years = setBonusFactor(years, 2027, "company", 1);
  assert.deepEqual(years, [{ year: 2026, personal: 0.9 }]);
  // Below zero or not a number is not a multiplier: it goes back to 1.
  assert.deepEqual(setBonusFactor(years, 2026, "personal", -1), []);
  assert.deepEqual(setBonusFactor(years, 2026, "personal", Number.NaN), []);
  // Zero is a real outcome: no bonus that year.
  assert.equal(bonusPctFor(10, setBonusFactor([], 2026, "company", 0), 2026), 0);
});

test("bonus per anno: un salvataggio vecchio o rotto non rompe niente", () => {
  assert.deepEqual(normaliseBonusYears(undefined), []);
  assert.deepEqual(normaliseBonusYears({ year: 2026, company: 0.7 }), []);
  assert.deepEqual(
    normaliseBonusYears([
      null,
      7,
      { year: "2026", company: 0.7 },
      { year: 2026, company: "0.7", personal: 1.5 },
      { year: 2027, company: 1, personal: 1 },
      { year: 2028, proRata: -0.5 },
      { year: 2026, company: 0.7, personal: 1.5, proRata: 0.74, bonus: 9 },
    ]),
    [{ year: 2026, company: 0.7, personal: 1.5, proRata: 0.74 }]
  );
  // What comes out goes back in unchanged, keys in the same order.
  const typed = setBonusFactor(setBonusFactor([], 2026, "proRata", 0.74), 2026, "company", 0.7);
  assert.equal(JSON.stringify(normaliseBonusYears(JSON.parse(JSON.stringify(typed)))), JSON.stringify(typed));
});
