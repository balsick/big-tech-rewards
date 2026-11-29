import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ESPP_PLAN,
  esppDiscountForYear,
  esppSalaryFor,
  expectedContribution,
  normaliseSalaryLocks,
  setSalaryLock,
  simulateEspp,
  windowContributions,
  type EsppSalaryLock,
} from "../src/lib/espp.ts";
import { buildCalendar } from "../src/lib/calendar.ts";
import { DEFAULT_REGIME, regimeForYear } from "../src/lib/tax.ts";
import { VESTING_CALENDAR, project } from "../src/lib/rsu.ts";

// A raise in the middle of a window. The real case: the window that buys on
// 1 April 2027 opened in October 2026 on 60,000; the salary went to 66,000 in
// November. The plan keeps deducting on 60,000 until April, and the window
// that opens in April starts on 66,000. The tax on the discount is on 66,000
// all along, because that is the income it stacks on.

const near = (a: number, b: number, eps = 1e-9) =>
  assert.ok(Math.abs(a - b) < eps, `${a} != ${b} (tolerance ${eps})`);

const OLD = 60000;
const NEW = 66000;
const APRIL: EsppSalaryLock[] = [{ purchase: "2027-04-01", salary: OLD }];

test("RAL ESPP: una finestra bloccata usa la sua RAL, le altre quella di oggi", () => {
  assert.equal(esppSalaryFor(NEW, APRIL, "2027-04-01"), OLD);
  assert.equal(esppSalaryFor(NEW, APRIL, "2027-10-01"), NEW, "the next window opens on the new salary");
  assert.equal(esppSalaryFor(NEW, APRIL, "2026-10-01"), NEW);
  assert.equal(esppSalaryFor(NEW, [], "2027-04-01"), NEW);
  assert.equal(esppSalaryFor(NEW, undefined, "2027-04-01"), NEW);
});

test("RAL ESPP: il blocco si mette, si riscrive e si toglie per finestra", () => {
  const one = setSalaryLock([], "2027-04-01", OLD);
  assert.deepEqual(one, APRIL);
  const two = setSalaryLock(one, "2026-10-01", 58000);
  assert.deepEqual(two, [
    { purchase: "2026-10-01", salary: 58000 },
    { purchase: "2027-04-01", salary: OLD },
  ]);
  // Typing over it rewrites that window, it does not stack another lock.
  assert.deepEqual(setSalaryLock(two, "2027-04-01", 61000), [
    { purchase: "2026-10-01", salary: 58000 },
    { purchase: "2027-04-01", salary: 61000 },
  ]);
  // Removing it leaves the other windows alone.
  assert.deepEqual(setSalaryLock(two, "2027-04-01", null), [{ purchase: "2026-10-01", salary: 58000 }]);
});

test("RAL ESPP: la finestra deduce sulla RAL bloccata, la tassa resta sulla RAL di oggi", () => {
  const contributed = windowContributions({
    salary: esppSalaryFor(NEW, APRIL, "2027-04-01"),
    pct: 10,
    purchase: "2027-04-01",
    months: ESPP_PLAN.months,
    payPeriods: 14,
  }).total;
  assert.equal(contributed, expectedContribution(OLD, 10, 6));

  const common = { salary: NEW, pct: 10, plan: ESPP_PLAN, price: 200, fxRate: 1.25, payPeriods: 14 };
  const locked = esppDiscountForYear({ ...common, year: 2027, salaryLocks: APRIL }, DEFAULT_REGIME);
  // April on the old salary, October on the new one — each window taxed at
  // the margin of today's salary.
  const window = (base: number) =>
    simulateEspp(
      {
        salary: NEW,
        contributed: expectedContribution(base, 10, 6),
        priceAtStart: 200,
        priceAtPurchase: 200,
        fxRate: 1.25,
        plan: ESPP_PLAN,
      },
      DEFAULT_REGIME
    ).discountValue;
  near(locked, window(OLD) + window(NEW));
  // Without the lock both windows run on the new salary, and buy more.
  const free = esppDiscountForYear({ ...common, year: 2027 }, DEFAULT_REGIME);
  near(free, window(NEW) * 2);
  assert.ok(locked < free);
  // A lock on 2027's April does not reach 2028.
  assert.equal(
    esppDiscountForYear({ ...common, year: 2028, salaryLocks: APRIL }, DEFAULT_REGIME),
    esppDiscountForYear({ ...common, year: 2028 }, DEFAULT_REGIME)
  );
});

test("RAL ESPP: il calendario trattiene sulla RAL vecchia fino all'acquisto, poi sulla nuova", () => {
  const projection = project({
    grants: [], price: 200, fxRate: 1.25, salary: NEW,
    today: "2026-11-29", horizonYears: 3, calendar: VESTING_CALENDAR,
  });
  const input = { salary: NEW, today: "2026-11-29", months: 14, projection, price: 200, fxRate: 1.25 };
  const cal = buildCalendar({
    ...input,
    espp: { pct: 10, salaryLocks: APRIL, plan: ESPP_PLAN, priceAtStart: 180 },
  });
  const at = (ym: string) => cal.months.find((m) => m.ym === ym)!;

  // The window that buys in April: 10% of the OLD salary on every payslip.
  near(at("2026-11").esppContribution, (OLD / 14) * 0.1);
  near(at("2026-12").esppContribution, (OLD / 14) * 0.1 * 2);
  near(at("2027-03").esppContribution, (OLD / 14) * 0.1);
  // April opens the next window, on the new salary.
  near(at("2027-04").esppContribution, (NEW / 14) * 0.1);
  near(at("2027-06").esppContribution, (NEW / 14) * 0.1 * 2);

  // The April purchase buys with what the old salary set aside, and its tax
  // is worked out on the new one.
  const expected = simulateEspp(
    {
      salary: NEW,
      contributed: expectedContribution(OLD, 10, 6),
      priceAtStart: 180,
      priceAtPurchase: 200,
      fxRate: 1.25,
      plan: ESPP_PLAN,
    },
    regimeForYear(DEFAULT_REGIME, 2027)
  );
  assert.equal(at("2027-04").esppShares, expected.shares);
  near(at("2027-04").esppTax, expected.withheldOnPayslip);
  near(at("2027-04").esppRefund, expected.refunded);

  // Without locks the calendar is the one it always was.
  const before = buildCalendar({ ...input, espp: { pct: 10, plan: ESPP_PLAN, priceAtStart: 180 } });
  const empty = buildCalendar({ ...input, espp: { pct: 10, salaryLocks: [], plan: ESPP_PLAN, priceAtStart: 180 } });
  assert.deepEqual(empty.months, before.months);
});

test("RAL ESPP: un salvataggio vecchio o rotto non rompe niente", () => {
  assert.deepEqual(normaliseSalaryLocks(undefined), []);
  assert.deepEqual(normaliseSalaryLocks(null), []);
  assert.deepEqual(normaliseSalaryLocks({ purchase: "2027-04-01", salary: OLD }), []);
  assert.deepEqual(
    normaliseSalaryLocks([
      { purchase: "2027-10-01", salary: 70000 },
      null,
      7,
      { purchase: "2027-04", salary: OLD },
      { purchase: "2027-04-01", salary: "60000" },
      { purchase: "2027-04-01", salary: Number.NaN },
      { purchase: "2026-10-01", salary: -5 },
      { purchase: "2027-04-01", salary: OLD },
    ]),
    [
      { purchase: "2026-10-01", salary: 0 },
      { purchase: "2027-04-01", salary: OLD },
      { purchase: "2027-10-01", salary: 70000 },
    ]
  );
});
