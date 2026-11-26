import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_REGIME,
  INCOME_TAX_2026,
  INCOME_TAX_2027,
  grossToNet,
  regimeForYear,
  type TaxRegime,
} from "../src/lib/tax.ts";
import { buildCalendar } from "../src/lib/calendar.ts";
import { ESPP_PLAN, simulateEspp } from "../src/lib/espp.ts";
import { VESTING_CALENDAR, project, type Grant } from "../src/lib/rsu.ts";

// Income is taxed with the brackets of the year it lands in. The 2027 budget
// bill widens the 33% bracket to 55,000 for 2027 only, so a projection that
// crosses years has to read 2026, 2027 and 2028 with three lookups, not one.

const near = (a: number, b: number, eps = 0.01) =>
  assert.ok(Math.abs(a - b) < eps, `${a} != ${b} (tolerance ${eps})`);

test("anni: il 2027 ha i suoi scaglioni, il 2026 e il 2028 quelli ordinari", () => {
  assert.deepEqual(regimeForYear(DEFAULT_REGIME, 2027).brackets, INCOME_TAX_2027);
  assert.deepEqual(regimeForYear(DEFAULT_REGIME, 2026).brackets, INCOME_TAX_2026);
  // Written for 2027 only: without an extension 2028 goes back to 50,000.
  assert.deepEqual(regimeForYear(DEFAULT_REGIME, 2028).brackets, INCOME_TAX_2026);
  // No regime at all means the default one, as everywhere else in tax.ts.
  assert.deepEqual(regimeForYear(undefined, 2027).brackets, INCOME_TAX_2027);
});

test("anni: un regime senza tabelle per anno resta quello che è", () => {
  // A regime saved before the field existed has none: the store fills it from
  // the default on reading, but the function must not fall over without it.
  const { yearBrackets: _, ...old } = DEFAULT_REGIME;
  const r = regimeForYear(old as TaxRegime, 2027);
  assert.deepEqual(r.brackets, INCOME_TAX_2026);
});

test("anni: sopra i 55.000 imponibili il 2027 vale esattamente 500 euro", () => {
  // 80,000 gross is about 72,000 taxable: the whole 50,000–55,000 slice moves
  // from 43% to 33%, and the credits are already zero up there, so the
  // difference is the slice and nothing else.
  const y26 = grossToNet({ salary: 80000 }, regimeForYear(DEFAULT_REGIME, 2026));
  const y27 = grossToNet({ salary: 80000 }, regimeForYear(DEFAULT_REGIME, 2027));
  near(y26.taxableIncome, y27.taxableIncome, 1e-9);
  near(y26.incomeTax - y27.incomeTax, 500);
  near(y27.net - y26.net, 500);
});

test("anni: fra 50.000 e 55.000 il risparmio è il 10% della parte sopra 50.000", () => {
  const y26 = grossToNet({ salary: 58000 }, regimeForYear(DEFAULT_REGIME, 2026));
  const y27 = grossToNet({ salary: 58000 }, regimeForYear(DEFAULT_REGIME, 2027));
  assert.ok(y26.taxableIncome > 50000 && y26.taxableIncome < 55000, `${y26.taxableIncome}`);
  near(y26.incomeTax - y27.incomeTax, (y26.taxableIncome - 50000) * 0.1);
});

test("anni: una vestizione del 2027 si tassa con gli scaglioni del 2027", () => {
  // 45,000 gross is about 40,600 taxable; a year of vests at about 13,000 euro
  // pushes the top of it to roughly 53,000, inside the slice that changes. Two
  // identical years, one in each regime: 2027 must keep more.
  const g: Grant = {
    id: "a", label: "A", date: "2025-11-20", valueUsd: 45000, priceAtGrant: 100,
    schedule: "quarterly", years: 3, usePlanDates: true,
  };
  const p = project({
    grants: [g], price: 100, fxRate: 1.16, salary: 45000, today: "2026-01-01",
    horizonYears: 2, calendar: VESTING_CALENDAR,
  });
  const at = (y: number) => p.years.find((x) => x.year === y)!;
  near(at(2026).grossEur, at(2027).grossEur, 1);
  assert.ok(at(2027).taxRate < at(2026).taxRate, `${at(2027).taxRate} vs ${at(2026).taxRate}`);
  // And 2028 is back to the 2026 rate, the grant's last year being the same size.
  near(at(2028).taxRate, at(2026).taxRate, 1e-9);
});

test("anni: nel calendario la busta di gennaio 2027 è più pesante di quella di dicembre 2026", () => {
  const projection = project({
    grants: [], price: 100, fxRate: 1.16, salary: 80000, today: "2026-11-26", horizonYears: 2,
  });
  const cal = buildCalendar({
    salary: 80000, today: "2026-11-26", months: 3, espp: null, projection, price: 100, fxRate: 1.16,
  });
  const at = (key: string) => cal.months.find((m) => m.ym === key)!;
  // 500 euro a year over fourteen payslips.
  near(at("2027-01").baseNet - at("2026-11").baseNet, 500 / 14);
  // The ordinary payslip the others are read against is the first month's.
  near(cal.ordinaryNet, at("2026-11").baseNet, 1e-9);
});

test("anni: l'acquisto ESPP di aprile 2027 paga lo sconto con gli scaglioni del 2027", () => {
  // At 47,000 gross (about 42,400 taxable) the discount on a window at 15%
  // lands inside the 50,000–55,000 slice only if the bracket is the 2026 one.
  const input = {
    salary: 47000, contributed: 3500, priceAtStart: 100, priceAtPurchase: 300, fxRate: 1.16, plan: ESPP_PLAN,
  };
  const r26 = simulateEspp(input, regimeForYear(DEFAULT_REGIME, 2026));
  const r27 = simulateEspp(input, regimeForYear(DEFAULT_REGIME, 2027));
  near(r26.discountValue, r27.discountValue, 1e-9);
  assert.ok(r27.taxRate < r26.taxRate, `${r27.taxRate} vs ${r26.taxRate}`);
});
