import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ESPP_PLAN,
  esppDiscountForYear,
  expectedContribution,
  normaliseChanges,
  pctFor,
  setStartPct,
  simulateEspp,
  windowContributions,
  windowMonths,
  type EsppChange,
} from "../src/lib/espp.ts";
import { buildCalendar } from "../src/lib/calendar.ts";
import { DEFAULT_REGIME, regimeForYear } from "../src/lib/tax.ts";
import { VESTING_CALENDAR, project } from "../src/lib/rsu.ts";

// A percentage that changes in the middle of a window. The real case: in the
// window that buys on 1 April 2027, 15% on the October payslip and 11% on the
// six after it — November, December and its thirteenth, January, February,
// March.

const near = (a: number, b: number, eps = 1e-9) =>
  assert.ok(Math.abs(a - b) < eps, `${a} != ${b} (tolerance ${eps})`);

const RAL = 60000;
const NOVEMBER: EsppChange[] = [{ from: "2026-11", pct: 11 }];

test("cambi ESPP: la percentuale di un mese è l'ultimo cambio prima di lui", () => {
  assert.equal(pctFor(15, [], "2026-10"), 15);
  assert.equal(pctFor(15, NOVEMBER, "2026-10"), 15);
  assert.equal(pctFor(15, NOVEMBER, "2026-11"), 11, "from the month of the change");
  assert.equal(pctFor(15, NOVEMBER, "2028-06"), 11, "and on, across windows");
  // Out of order, as a list edited by hand can be.
  const unsorted = [
    { from: "2027-04", pct: 13 },
    { from: "2026-11", pct: 11 },
  ];
  assert.equal(pctFor(15, unsorted, "2027-01"), 11);
  assert.equal(pctFor(15, unsorted, "2027-04"), 13);
  assert.equal(pctFor(15, undefined, "2027-04"), 15);
});

test("cambi ESPP: la finestra di aprile sono i sei mesi prima, aprile escluso", () => {
  assert.deepEqual(windowMonths("2027-04-01", 6), ["2026-10", "2026-11", "2026-12", "2027-01", "2027-02", "2027-03"]);
  assert.deepEqual(windowMonths("2026-10-01", 6), ["2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09"]);
});

test("cambi ESPP: 15% a ottobre e 11% sulle sei buste dopo fa RAL/14 × (0,15 + 6 × 0,11)", () => {
  const w = windowContributions({
    salary: RAL,
    pct: 15,
    changes: NOVEMBER,
    purchase: "2027-04-01",
    months: ESPP_PLAN.months,
    payPeriods: 14,
  });
  near(w.total, (RAL / 14) * (0.15 + 6 * 0.11));
  near(w.total, 3471.428571428571, 1e-6);

  const at = (ym: string) => w.months.find((m) => m.ym === ym)!;
  near(at("2026-10").amount, (RAL / 14) * 0.15, 1e-9);
  near(at("2026-11").amount, (RAL / 14) * 0.11, 1e-9);
  near(at("2026-12").amount, (RAL / 14) * 0.11 * 2, 1e-9, "December carries the thirteenth too");
  assert.equal(at("2026-12").payslips, 2);
  assert.deepEqual(
    w.months.map((m) => m.pct),
    [15, 11, 11, 11, 11, 11]
  );
  // The month amounts are the total, with nothing lost in between.
  near(
    w.months.reduce((s, m) => s + m.amount, 0),
    w.total
  );
});

test("cambi ESPP: una finestra senza cambi resta identica a prima, fino all'ultima cifra", () => {
  for (const payPeriods of [12, 13, 14]) {
    for (const purchase of ["2026-10-01", "2027-04-01"]) {
      for (const pct of [1, 7, 11, 15]) {
        const none = windowContributions({ salary: RAL, pct, purchase, months: 6, payPeriods });
        assert.equal(none.total, expectedContribution(RAL, pct, 6), `${payPeriods} ${purchase} ${pct}%`);
        // A change that changes nothing is still no change.
        const same = windowContributions({
          salary: RAL,
          pct,
          changes: [{ from: "2026-12", pct }],
          purchase,
          months: 6,
          payPeriods,
        });
        assert.equal(same.total, none.total);
      }
    }
  }
  // A change after the window does not reach back into it.
  const later = windowContributions({
    salary: RAL,
    pct: 15,
    changes: [{ from: "2027-04", pct: 5 }],
    purchase: "2027-04-01",
    months: 6,
    payPeriods: 14,
  });
  assert.equal(later.total, expectedContribution(RAL, 15, 6));
});

test("cambi ESPP: il calendario accantona busta per busta e compra ad aprile col versato vero", () => {
  const projection = project({
    grants: [], price: 200, fxRate: 1.25, salary: RAL,
    today: "2026-11-26", horizonYears: 3, calendar: VESTING_CALENDAR,
  });
  const input = {
    salary: RAL, today: "2026-11-26", months: 14,
    projection, price: 200, fxRate: 1.25,
  };
  const cal = buildCalendar({
    ...input,
    espp: { pct: 15, changes: NOVEMBER, plan: ESPP_PLAN, priceAtStart: 180 },
  });
  const at = (ym: string) => cal.months.find((m) => m.ym === ym)!;
  const perPayslip = RAL / 14;

  // The months the calendar shows: 11% from November, December twice.
  near(at("2026-11").esppContribution, perPayslip * 0.11);
  near(at("2026-12").esppContribution, perPayslip * 0.11 * 2);
  near(at("2027-03").esppContribution, perPayslip * 0.11);
  // April carries the first payslip of the next window, at 11% too: a change
  // stays until you make another one.
  near(at("2027-04").esppContribution, perPayslip * 0.11);
  near(at("2027-06").esppContribution, perPayslip * 0.11 * 2);

  // The purchase buys with what the seven payslips really set aside —
  // October's 15% included, though October is before the calendar starts.
  const contributed = perPayslip * (0.15 + 6 * 0.11);
  const expected = simulateEspp(
    { salary: RAL, contributed, priceAtStart: 180, priceAtPurchase: 200, fxRate: 1.25, plan: ESPP_PLAN },
    regimeForYear(DEFAULT_REGIME, 2027)
  );
  assert.equal(at("2027-04").esppShares, expected.shares);
  near(at("2027-04").esppTax, expected.withheldOnPayslip);
  near(at("2027-04").esppRefund, expected.refunded);

  // And it is not the old answer: at a flat 15% April would buy more.
  const flat = buildCalendar({ ...input, espp: { pct: 15, plan: ESPP_PLAN, priceAtStart: 180 } });
  assert.ok(
    flat.months.find((m) => m.ym === "2027-04")!.esppShares > expected.shares,
    "15% throughout buys more than 15% then 11%"
  );
});

test("cambi ESPP: senza cambi il calendario è quello di prima", () => {
  const projection = project({
    grants: [], price: 188.71, fxRate: 1.148, salary: RAL,
    today: "2026-09-19", horizonYears: 3, calendar: VESTING_CALENDAR,
  });
  const base = {
    salary: RAL, today: "2026-09-19", months: 24,
    projection, price: 188.71, fxRate: 1.148,
  };
  const before = buildCalendar({ ...base, espp: { pct: 7, plan: ESPP_PLAN, priceAtStart: 127.28 } });
  const empty = buildCalendar({ ...base, espp: { pct: 7, changes: [], plan: ESPP_PLAN, priceAtStart: 127.28 } });
  assert.deepEqual(empty.months, before.months);
  // The figures the per-payslip test pins: 300 in an ordinary month, 600 in
  // December, and every window's total the ESPP tab's.
  near(before.months.find((m) => m.ym === "2026-11")!.esppContribution, 300);
  near(before.months.find((m) => m.ym === "2026-12")!.esppContribution, 600);
});

test("cambi ESPP: il total reward prende ogni anno con le sue finestre", () => {
  const common = { salary: RAL, pct: 15, plan: ESPP_PLAN, price: 200, fxRate: 1.25, payPeriods: 14 };
  const flat = (year: number) => esppDiscountForYear({ ...common, year });
  const changed = (year: number) => esppDiscountForYear({ ...common, year, changes: NOVEMBER });

  // Without changes every year is two equal windows — what the tab computed
  // before, one window doubled.
  const one = simulateEspp(
    {
      salary: RAL,
      contributed: expectedContribution(RAL, 15, 6),
      priceAtStart: 200,
      priceAtPurchase: 200,
      fxRate: 1.25,
      plan: ESPP_PLAN,
    },
    DEFAULT_REGIME
  );
  for (const y of [2026, 2027, 2028]) assert.equal(flat(y), one.discountValue * 2);

  // 2026's purchases are before the change; 2027 has April half-changed and
  // October at 11%; 2028 is 11% throughout.
  assert.equal(changed(2026), flat(2026));
  assert.ok(changed(2027) < flat(2027));
  assert.ok(changed(2028) < changed(2027));
  const at11 = esppDiscountForYear({ ...common, pct: 11, year: 2028 });
  assert.equal(changed(2028), at11);
});

test("cambi ESPP: il cursore sposta l'inizio della finestra, non le finestre prima", () => {
  // No change before the window: the slider is the base.
  assert.deepEqual(setStartPct(15, NOVEMBER, "2026-10", 12), { pct: 12, changes: NOVEMBER });
  // A window that opens after "from November, 11%" starts at 11%; moving it
  // writes a change on its first month and leaves the base — and so the
  // window before — alone.
  const next = setStartPct(15, NOVEMBER, "2027-04", 13);
  assert.equal(next.pct, 15);
  assert.deepEqual(next.changes, [
    { from: "2026-11", pct: 11 },
    { from: "2027-04", pct: 13 },
  ]);
  assert.equal(pctFor(next.pct, next.changes, "2026-12"), 11);
  assert.equal(pctFor(next.pct, next.changes, "2027-04"), 13);
  // Moving it again rewrites that change rather than stacking another one.
  assert.deepEqual(setStartPct(next.pct, next.changes, "2027-04", 9).changes, [
    { from: "2026-11", pct: 11 },
    { from: "2027-04", pct: 9 },
  ]);
});

test("cambi ESPP: un salvataggio vecchio o rotto non rompe niente", () => {
  // Saved before the field existed: nothing there.
  assert.deepEqual(normaliseChanges(undefined), []);
  assert.deepEqual(normaliseChanges(null), []);
  assert.deepEqual(normaliseChanges("11%"), []);
  assert.deepEqual(normaliseChanges({ from: "2026-11", pct: 11 }), []);
  // Whatever is not a change is dropped; the rest is sorted, clamped, and a
  // month typed twice keeps the later one.
  assert.deepEqual(
    normaliseChanges([
      { from: "2027-02", pct: 9 },
      null,
      42,
      { from: "2026-11", pct: "11" },
      { from: "2026-13", pct: 10 },
      { from: "2026-11-01", pct: 10 },
      { from: "2026-12", pct: Number.NaN },
      { from: "2026-11", pct: 11 },
      { from: "2027-01", pct: 250 },
      { from: "2027-02", pct: 8 },
    ]),
    [
      { from: "2026-11", pct: 11 },
      { from: "2027-01", pct: 100 },
      { from: "2027-02", pct: 8 },
    ]
  );
  // And what comes out of it is usable by everything downstream.
  assert.doesNotThrow(() =>
    windowContributions({
      salary: RAL,
      pct: 15,
      changes: normaliseChanges([{ from: 3 }, "x"]),
      purchase: "2027-04-01",
      months: 6,
      payPeriods: 14,
    })
  );
});
