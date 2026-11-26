// The position: what you hold, month by month, and what you do with it.
//
// The calendar was a calendar of FLOWS — the shares that arrive in a month and
// what they are worth. The question people actually carry around is the STOCK:
// how many do I have by then, and what is the pile worth. And once there is a
// pile, the two things people do with it are sell some and bring the money
// home — which is where the second pocket comes from. **Selling does not give
// you euros, it gives you dollars**, on the broker's cash account; converting
// is the separate step that moves them to the bank, and it has its own costs.
//
// So there are two pockets, shares and dollars, and four things that move
// them: a vest and a purchase add shares, a sale turns shares into dollars, a
// conversion turns dollars into euros that land on the payslip account.
//
// And a sale has a consequence that nobody types in: the tax on the gain. The
// broker is foreign, so nothing is withheld when you sell — the 26% is paid
// with the tax return **the following year**. A sale in October becomes an
// outflow the next June, and that is exactly the kind of month the calendar
// exists to warn about.

export const CAPITAL_GAIN_RATE = 0.26;

/**
 * The month the tax on a year's gains is paid: June of the year after, with
 * the balance of the tax return. Through the 730 it would arrive on the July
 * payslip instead; either way it is the middle of the following year, not the
 * day of the sale.
 */
export const CAPITAL_GAIN_DUE_MONTH = 6;

/** What you already hold today: the calendar only sees the future. */
export interface Holding {
  shares: number;
  /**
   * The average cost per share **in euro**: the tax basis.
   *
   * Not what the broker shows. The broker's cost basis is in dollars; the
   * Italian one is the value each lot was taxed at as income — at vest for an
   * RSU, at purchase for the ESPP, the discount having been taxed already —
   * converted at the rate of that day. Across lots, the weighted average.
   */
  avgCostEur: number;
}

export type UserEvent =
  | {
      id: string;
      kind: "sale";
      date: string;
      shares: number;
      /** null: the latest close, which for a future sale is the price there is */
      priceUsd: number | null;
    }
  | {
      id: string;
      kind: "convert";
      date: string;
      /** null: every dollar on the account at that moment */
      usd: number | null;
      /** the broker's markup on the rate, in percent */
      spreadPct: number;
      /** the fixed fee for the transfer, in dollars */
      feeUsd: number;
    };

/** Shares that arrive, with the tax basis each of them carries. */
export interface Arrival {
  date: string;
  shares: number;
  /** euro per share: the value it was taxed at as income */
  basisEur: number;
}

export interface PositionInput {
  today: string;
  /** the months the calendar shows, "YYYY-MM", in order */
  months: string[];
  holding: Holding;
  arrivals: Arrival[];
  events: UserEvent[];
  /** USD per share and dollars per euro: for a future day, today's are the ones there are */
  price: number;
  fxRate: number;
}

export interface PositionMonth {
  ym: string;
  /** at the end of the month */
  shares: number;
  avgCostEur: number;
  usdCash: number;
  valueUsd: number;
  valueEur: number;
  /** what the user did this month */
  soldShares: number;
  saleUsd: number;
  gainEur: number;
  convertedUsd: number;
  /** euro that land in the bank this month from a conversion, costs taken off */
  convertedEur: number;
  convertCostEur: number;
  /** the tax on last year's gains, paid this month */
  capitalGainTax: number;
  capitalGainTaxYear: number | null;
}

export interface Skipped {
  id: string;
  reason: "beforeToday" | "noShares" | "noCash";
}

export interface PositionResult {
  months: PositionMonth[];
  /** net gain in euro per tax year: a loss offsets a gain of the same year */
  realizedByYear: Record<number, number>;
  /** events that did nothing, and why — so the page can say it instead of ignoring them */
  skipped: Skipped[];
}

const monthOf = (iso: string) => iso.slice(0, 7);
const round2 = (v: number) => Math.round(v * 100) / 100;

/**
 * Walk the facts in date order and read the pile off at the end of each month.
 *
 * Date order and not month buckets, because the order inside a month matters:
 * a sale on the 10th cannot sell shares that vest on the 20th. On the same day
 * the arrivals go first — a vest and a sale on 20 February sell what vested.
 *
 * Events dated before today are **skipped, and said so**. The holding the user
 * types is what they have today, so a sale they have already made is inside
 * it; replaying it would take the same shares away twice.
 */
export function walkPosition(i: PositionInput): PositionResult {
  const firstMonth = i.months[0];
  const lastMonth = i.months[i.months.length - 1];
  const inWindow = (d: string) => monthOf(d) >= firstMonth && monthOf(d) <= lastMonth;

  const skipped: Skipped[] = [];
  type Step =
    | { date: string; order: 0; kind: "in"; a: Arrival }
    | { date: string; order: 1; kind: "user"; e: UserEvent };
  const steps: Step[] = [];
  for (const a of i.arrivals) {
    if (a.shares > 0 && a.date >= i.today && inWindow(a.date)) {
      steps.push({ date: a.date, order: 0, kind: "in", a });
    }
  }
  for (const e of i.events) {
    if (e.date < i.today) {
      skipped.push({ id: e.id, reason: "beforeToday" });
      continue;
    }
    if (inWindow(e.date)) steps.push({ date: e.date, order: 1, kind: "user", e });
  }
  steps.sort((x, y) => x.date.localeCompare(y.date) || x.order - y.order);

  let shares = Math.max(0, i.holding.shares);
  let cost = shares * Math.max(0, i.holding.avgCostEur);
  let usd = 0;
  const realized: Record<number, number> = {};

  const blank = (ym: string): PositionMonth => ({
    ym,
    shares: 0,
    avgCostEur: 0,
    usdCash: 0,
    valueUsd: 0,
    valueEur: 0,
    soldShares: 0,
    saleUsd: 0,
    gainEur: 0,
    convertedUsd: 0,
    convertedEur: 0,
    convertCostEur: 0,
    capitalGainTax: 0,
    capitalGainTaxYear: null,
  });
  const byMonth = new Map(i.months.map((m) => [m, blank(m)]));
  const eur = (usdAmount: number) => (i.fxRate > 0 ? usdAmount / i.fxRate : 0);

  let s = 0;
  for (const ym of i.months) {
    const m = byMonth.get(ym)!;
    for (; s < steps.length && monthOf(steps[s].date) === ym; s++) {
      const step = steps[s];
      if (step.kind === "in") {
        shares += step.a.shares;
        cost += step.a.shares * step.a.basisEur;
        continue;
      }
      const e = step.e;
      if (e.kind === "sale") {
        const n = Math.min(Math.max(0, e.shares), shares);
        if (n <= 0) {
          skipped.push({ id: e.id, reason: "noShares" });
          continue;
        }
        const avg = shares > 0 ? cost / shares : 0;
        const priceUsd = e.priceUsd && e.priceUsd > 0 ? e.priceUsd : i.price;
        const proceedsUsd = n * priceUsd;
        // The gain is in euro, each side at its own day's rate: the basis was
        // fixed when the lot was taxed as income, the proceeds are converted
        // now. So a dollar that fell can make a loss out of a price that rose.
        const gain = eur(proceedsUsd) - n * avg;
        cost -= n * avg;
        shares -= n;
        usd += proceedsUsd;
        const year = Number(e.date.slice(0, 4));
        realized[year] = (realized[year] ?? 0) + gain;
        m.soldShares += n;
        m.saleUsd += proceedsUsd;
        m.gainEur += gain;
      } else {
        const amount = e.usd === null ? usd : Math.min(Math.max(0, e.usd), usd);
        if (amount <= 0) {
          skipped.push({ id: e.id, reason: "noCash" });
          continue;
        }
        const spread = amount * (Math.max(0, e.spreadPct) / 100);
        const fee = Math.min(Math.max(0, e.feeUsd), amount - spread);
        const landedUsd = Math.max(0, amount - spread - fee);
        usd -= amount;
        m.convertedUsd += amount;
        m.convertedEur += eur(landedUsd);
        m.convertCostEur += eur(spread + fee);
      }
    }
    m.shares = shares;
    m.avgCostEur = shares > 0 ? cost / shares : 0;
    m.usdCash = usd;
    m.valueUsd = shares * i.price;
    m.valueEur = eur(shares * i.price);
  }

  // The tax on each year's gains, in June of the year after. A loss that is
  // bigger than the year's gains makes it zero; carrying the loss forward to
  // later years is allowed and is not modelled here.
  for (const [y, gain] of Object.entries(realized)) {
    if (gain <= 0) continue;
    const due = `${Number(y) + 1}-${String(CAPITAL_GAIN_DUE_MONTH).padStart(2, "0")}`;
    const m = byMonth.get(due);
    if (!m) continue;
    m.capitalGainTax += gain * CAPITAL_GAIN_RATE;
    m.capitalGainTaxYear = Number(y);
  }

  for (const m of byMonth.values()) {
    for (const k of ["gainEur", "convertedEur", "convertCostEur", "capitalGainTax"] as const) {
      m[k] = round2(m[k]);
    }
  }
  return { months: i.months.map((m) => byMonth.get(m)!), realizedByYear: realized, skipped };
}

// ------------------------------------------------------------ persistence

/**
 * What is saved: the holding and the events, and a version.
 *
 * Read by normalising, never by taking the object whole. That is the lesson of
 * the beige screen of 29 September: a save carries the shape of the day it was
 * written, and a field added afterwards arrives `undefined` into code that
 * reads it. Here every event is rebuilt from what it contains, anything it
 * lacks gets today's default, and anything that cannot be read as an event is
 * dropped — one bad row costs that row, not the page.
 */
export interface CalendarSave {
  v: 1;
  holding: Holding;
  events: UserEvent[];
}

export const EMPTY_SAVE: CalendarSave = { v: 1, holding: { shares: 0, avgCostEur: 0 }, events: [] };

const num = (v: unknown, fallback: number) =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback;
const numOrNull = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const isDate = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);

export const DEFAULT_SPREAD_PCT = 1;
export const DEFAULT_FEE_USD = 25;

export function normaliseEvent(raw: unknown): UserEvent | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === "string" && r.id ? r.id : null;
  if (!id || !isDate(r.date)) return null;
  if (r.kind === "sale") {
    return { id, kind: "sale", date: r.date, shares: Math.max(0, num(r.shares, 0)), priceUsd: numOrNull(r.priceUsd) };
  }
  if (r.kind === "convert") {
    return {
      id,
      kind: "convert",
      date: r.date,
      usd: numOrNull(r.usd),
      spreadPct: Math.max(0, num(r.spreadPct, DEFAULT_SPREAD_PCT)),
      feeUsd: Math.max(0, num(r.feeUsd, DEFAULT_FEE_USD)),
    };
  }
  return null;
}

export function normaliseSave(raw: unknown): CalendarSave {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const h = (r.holding && typeof r.holding === "object" ? r.holding : {}) as Record<string, unknown>;
  return {
    v: 1,
    holding: {
      shares: Math.max(0, num(h.shares, 0)),
      avgCostEur: Math.max(0, num(h.avgCostEur, 0)),
    },
    events: Array.isArray(r.events)
      ? r.events.map(normaliseEvent).filter((e): e is UserEvent => e !== null)
      : [],
  };
}
