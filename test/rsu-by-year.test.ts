import { test } from "node:test";
import assert from "node:assert/strict";
import {
  annualValueFor,
  expandAnnual,
  grantUnits,
  initialAnnual,
  normaliseAnnual,
  project,
  setAnnualUnits,
  setAnnualYear,
  annualUnitsFor,
  VESTING_CALENDAR,
  type AnnualPlan,
  type Grant,
} from "../src/lib/rsu.ts";
import { fmvAt } from "../src/lib/prices.ts";

// The annual RSU award, year by year. The target comes with the level; what a
// review grants is a figure of its own. The real case: a 40,000 target, 65,000
// granted in 2026, and the target again for the years not known yet.

const TODAY = "2026-11-27";
const target = (): AnnualPlan => initialAnnual(TODAY, 40000);

test("RSU per anno: ogni anno parte dal target, e cambia solo quello che scrivi", () => {
  const plan = setAnnualYear(target(), 2026, 65000);
  assert.deepEqual(plan.byYear, [{ year: 2026, valueUsd: 65000 }]);
  assert.equal(annualValueFor(plan, 2026), 65000);
  assert.equal(annualValueFor(plan, 2027), 40000, "one year's award says nothing about the next");
  assert.deepEqual(
    expandAnnual(plan, 2029).map((g) => [g.date, g.valueUsd]),
    [
      ["2026-11-20", 65000],
      ["2027-11-20", 40000],
      ["2028-11-20", 40000],
      ["2029-11-20", 40000],
    ]
  );
});

test("RSU per anno: il target riscritto in una riga la rimette a seguire il target", () => {
  let plan = setAnnualYear(target(), 2026, 65000);
  plan = setAnnualYear(plan, 2028, 50000);
  plan = setAnnualYear(plan, 2027, 45000);
  assert.deepEqual(
    plan.byYear.map((y) => y.year),
    [2026, 2027, 2028],
    "kept sorted"
  );
  // Typing the target back is "this year follows the target".
  plan = setAnnualYear(plan, 2027, 40000);
  assert.deepEqual(plan.byYear.map((y) => y.year), [2026, 2028]);
  // A promotion moves the years nobody touched, and not the ones typed.
  const promoted = { ...plan, valueUsd: 48000 };
  assert.deepEqual(
    expandAnnual(promoted, 2029).map((g) => g.valueUsd),
    [65000, 48000, 50000, 48000]
  );
  // Nothing below zero, and a value that is not a number changes nothing.
  assert.equal(annualValueFor(setAnnualYear(plan, 2029, -5), 2029), 0);
  assert.deepEqual(setAnnualYear(plan, 2029, Number.NaN).byYear, plan.byYear);
});

test("RSU per anno: la proiezione usa la cifra dell'anno, non il target", () => {
  const price = 200;
  const asGrants = (p: AnnualPlan): Grant[] =>
    expandAnnual(p, 2029).map(({ typedPrice: _typedPrice, ...g }) => ({ ...g, priceAtGrant: price }));
  const flat = asGrants(target());
  const mine = asGrants(setAnnualYear(target(), 2026, 65000));
  // 65,000 at 200 dollars is 325 units, 40,000 is 200.
  assert.equal(grantUnits(mine[0]), 325);
  assert.equal(grantUnits(mine[1]), 200);
  assert.equal(grantUnits(flat[0]), 200);

  const run = (grants: Grant[]) =>
    project({
      grants,
      price,
      fxRate: 1.15,
      salary: 60000,
      today: TODAY,
      horizonYears: 3,
      calendar: VESTING_CALENDAR,
    });
  const a = run(flat);
  const b = run(mine);
  const units = (p: ReturnType<typeof run>, id: string) =>
    p.upcoming.filter((t) => t.grant === id).reduce((s, t) => s + t.units, 0);
  assert.equal(units(b, "annual-2026"), 325, "the 2026 award vests in full inside the horizon");
  assert.equal(units(b, "annual-2027"), units(a, "annual-2027"), "and the years after it do not move");
  assert.equal(b.totalUnits - a.totalUnits, 125);
});

test("RSU per anno: un salvataggio coi cambi «dal tal anno» resta con gli stessi numeri", () => {
  // The shape saves had before the table: a base and steps that stayed.
  const old = {
    enabled: true,
    monthDay: "11-20",
    fromYear: 2025,
    valueUsd: 10000,
    schedule: "quarterly",
    years: 3,
    usePlanDates: true,
    steps: [
      { fromYear: 2028, valueUsd: 16000 },
      { fromYear: 2027, valueUsd: 12000 },
    ],
  };
  const plan = normaliseAnnual(old, target(), { untilYear: 2031 });
  assert.equal(plan.valueUsd, 10000, "the base stays the target");
  assert.deepEqual(plan.byYear, [
    { year: 2027, valueUsd: 12000 },
    { year: 2028, valueUsd: 16000 },
    { year: 2029, valueUsd: 16000 },
    { year: 2030, valueUsd: 16000 },
    { year: 2031, valueUsd: 16000 },
  ]);
  assert.deepEqual(
    expandAnnual(plan, 2031).map((g) => g.valueUsd),
    [10000, 10000, 12000, 16000, 16000, 16000, 16000],
    "what the steps gave each year"
  );
  assert.equal("steps" in plan, false, "the old field is not carried along");
});

test("RSU per anno: la performance di un salvataggio vecchio finisce dentro gli anni", () => {
  const old = { ...target(), byYear: undefined, steps: [] };
  const plan = normaliseAnnual(old, target(), { untilYear: 2031, performance: 1.25 });
  // 40,000 at 125%: what the old projection used for every annual award.
  assert.deepEqual(
    expandAnnual(plan, 2031).map((g) => g.valueUsd),
    [50000, 50000, 50000, 50000, 50000, 50000]
  );
  // 100%, or a value that is not a rating, changes nothing.
  assert.deepEqual(normaliseAnnual(old, target(), { untilYear: 2031, performance: 1 }).byYear, []);
  assert.deepEqual(normaliseAnnual(old, target(), { untilYear: 2031, performance: "x" }).byYear, []);
  assert.deepEqual(normaliseAnnual(old, target(), { untilYear: 2031, performance: -1 }).byYear, []);
});

test("RSU per anno: un salvataggio vecchio senza cambi esce identico, e due passaggi sono uno", () => {
  // `steps: []` and no rating: what most saves look like. Nothing to convert,
  // so nothing should look unsaved.
  const old = { ...target(), byYear: undefined, steps: [] };
  const plan = normaliseAnnual(old, initialAnnual(TODAY), { untilYear: 2031, performance: 1 });
  assert.deepEqual(plan, target());
  const typed = setAnnualYear(target(), 2026, 65000);
  const once = normaliseAnnual(typed, initialAnnual(TODAY), { untilYear: 2031 });
  assert.deepEqual(once, typed);
  assert.deepEqual(normaliseAnnual(once, initialAnnual(TODAY), { untilYear: 2031 }), once);
  // Same keys in the same order: the "unsaved changes" check compares JSON.
  assert.equal(JSON.stringify(once), JSON.stringify(typed));
});

test("RSU per anno: un salvataggio rotto non rompe niente", () => {
  const base = target();
  assert.deepEqual(normaliseAnnual(undefined, base, { untilYear: 2031 }), base);
  assert.deepEqual(normaliseAnnual(null, base, { untilYear: 2031 }), base);
  assert.deepEqual(normaliseAnnual("40000", base, { untilYear: 2031 }), base);
  const broken = normaliseAnnual(
    {
      enabled: "yes",
      monthDay: "20 Nov",
      fromYear: 26,
      valueUsd: -3,
      schedule: "weekly",
      years: 0,
      usePlanDates: 1,
      byYear: [
        null,
        42,
        { year: "2026", valueUsd: 65000 },
        { year: 2027, valueUsd: Number.NaN },
        { year: 2026, valueUsd: 60000 },
        { year: 2026, valueUsd: 65000 },
      ],
      steps: "from 2028",
    },
    base,
    { untilYear: 2031 }
  );
  assert.deepEqual(broken, { ...base, byYear: [{ year: 2026, valueUsd: 65000 }] });
  assert.doesNotThrow(() => expandAnnual(broken, 2031));
});

test("RSU per anno: le azioni ricevute battono la divisione, ed è il caso dei 65.000 $", () => {
  // 65,000 at the 20-session mean of the grant day (171.145) is 380 shares; the
  // letter said 368.
  const price = 171.145;
  let plan = setAnnualYear(target(), 2026, 65000);
  plan = setAnnualUnits(plan, 2026, 368);
  assert.deepEqual(plan.byYear, [{ year: 2026, valueUsd: 65000, units: 368 }]);
  assert.equal(annualUnitsFor(plan, 2026), 368);
  const [g2026, g2027] = expandAnnual(plan, 2027).map(({ typedPrice: _t, ...g }) => ({ ...g, priceAtGrant: price }));
  assert.equal(grantUnits({ ...g2026, units: undefined }), 380, "what the archive's price gives");
  assert.equal(grantUnits(g2026), 368, "what was granted");
  assert.equal(g2027.units, undefined, "a year without a count keeps the division");
  assert.equal(grantUnits(g2027), Math.ceil(40000 / price));

  const run = (p: AnnualPlan) =>
    project({
      grants: expandAnnual(p, 2029).map(({ typedPrice: _t, ...g }) => ({ ...g, priceAtGrant: price })),
      price: 150,
      fxRate: 1.1,
      salary: 60000,
      today: TODAY,
      horizonYears: 3,
    });
  const units = (pr: ReturnType<typeof run>) =>
    pr.upcoming.filter((t) => t.grant === "annual-2026").reduce((s, t) => s + t.units, 0);
  assert.equal(units(run(plan)), 368, "the projection vests the shares received");

  // The dollars back to the target keep the count; clearing the count keeps
  // the dollars; clearing both drops the row.
  assert.deepEqual(setAnnualYear(plan, 2026, 40000).byYear, [{ year: 2026, units: 368 }]);
  assert.deepEqual(setAnnualUnits(plan, 2026, null).byYear, [{ year: 2026, valueUsd: 65000 }]);
  assert.deepEqual(setAnnualUnits(setAnnualYear(plan, 2026, 40000), 2026, null).byYear, []);
  // Not a count: cleared, never stored as a fraction or a zero.
  assert.equal(annualUnitsFor(setAnnualUnits(plan, 2026, 0), 2026), undefined);
  assert.equal(annualUnitsFor(setAnnualUnits(plan, 2026, Number.NaN), 2026), undefined);
  assert.equal(annualUnitsFor(setAnnualUnits(plan, 2026, 367.6), 2026), 368);
});

test("RSU per anno: le azioni ricevute passano dal salvataggio, e quelle rotte no", () => {
  const typed = setAnnualUnits(setAnnualYear(target(), 2026, 65000), 2026, 368);
  const back = normaliseAnnual(JSON.parse(JSON.stringify(typed)), initialAnnual(TODAY), { untilYear: 2031 });
  assert.equal(JSON.stringify(back), JSON.stringify(typed), "same keys, same order: nothing looks unsaved");
  const broken = normaliseAnnual(
    {
      ...target(),
      byYear: [
        { year: 2025, units: 0 },
        { year: 2026, units: 368.5 },
        { year: 2027, units: "368" },
        { year: 2028, valueUsd: 40000, units: 12 },
      ],
    },
    target(),
    { untilYear: 2031 }
  );
  assert.deepEqual(broken.byYear, [{ year: 2028, units: 12 }], "the target is not stored, the count is");
});

test("RSU per anno: l'assegnazione di novembre si prezza il 2, e fa le 368 azioni della lettera", () => {
  // The fact: 65,000 dollars granted on 20 November 2026 arrived as 368 shares.
  // The archive's fair market value of 2 November (the 20 sessions before it)
  // gives exactly that; the one of the 20th gives 380.
  const nov2 = fmvAt("2026-11-02", null);
  const nov20 = fmvAt("2026-11-20", null);
  assert.equal(nov2?.kind, "fmv");
  assert.equal(nov2?.price, 176.8875);
  assert.equal(Math.ceil(65000 / nov2!.price), 368);
  assert.equal(Math.ceil(65000 / nov20!.price), 380);

  const [g] = expandAnnual(setAnnualYear(target(), 2026, 65000), 2026);
  assert.equal(g.date, "2026-11-20", "dated the 20th: vesting counts from there");
  assert.equal(g.priceDate, "2026-11-02", "priced on the 2nd");
  assert.equal(grantUnits({ ...g, priceAtGrant: fmvAt(g.priceDate!, null)!.price }), 368);

  // A save from before the field gets the 2nd, and a typed day survives.
  const { priceMonthDay: _p, ...old } = target();
  assert.equal(normaliseAnnual(old, target(), { untilYear: 2031 }).priceMonthDay, "11-02");
  assert.equal(
    normaliseAnnual({ ...target(), priceMonthDay: "11-03" }, target(), { untilYear: 2031 }).priceMonthDay,
    "11-03"
  );
  assert.equal(normaliseAnnual({ ...target(), priceMonthDay: 1102 }, target(), { untilYear: 2031 }).priceMonthDay, "11-02");
});
