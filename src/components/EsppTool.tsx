import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "../state/store.tsx";
import { Answer, Card, Check, Disclosure, Line, NumField, Select } from "./ui.tsx";
import Info from "./Info.tsx";
import SaveToBrowser from "./SaveToBrowser.tsx";
import RegimeEditor from "./RegimeEditor.tsx";
import { Close, FlatLine, Plus } from "./Icons.tsx";
import { dateShort, eur, eur0, monthYear, num, pct, todayISO, usd } from "../lib/format.ts";
import {
  ESPP_PLAN,
  defaultWindow,
  enrolmentDates,
  esppSalaryFor,
  esppWindows,
  fxDayFor,
  guaranteedFloor,
  normaliseChanges,
  normaliseSalaryLocks,
  pctFor,
  setSalaryLock,
  setStartPct,
  simulateEspp,
  windowContributions,
  windowMonths,
  type EsppChange,
  type EsppPlan,
  type EsppSalaryLock,
} from "../lib/espp.ts";
import { historyAt, liveFxRate, loadQuote, type Quote } from "../lib/prices.ts";
import { regimeForYear } from "../lib/tax.ts";
import { available, clear, read, write } from "../lib/storage.ts";

// The ESPP: what happens on purchase day, and how much the round trip returns.
//
// The form sits on the left and stays put, the answer on the right redraws as
// you type. A tool is a form and an answer, and as long as they sit one under
// the other, changing a number means scrolling to see what changed — which is
// half the reason these calculations exist.

const STEPS = Array.from({ length: 15 }, (_, i) => i + 1);

const KEY = "espp";

/** What the save button puts in the browser: the form fields, nothing else. */
interface EsppState {
  start: string;
  purchase: string;
  salary: number;
  percent: number;
  /**
   * Written only when there is at least one, so a save made before changes
   * existed does not look unsaved the moment the page loads.
   */
  changes?: EsppChange[];
  /** the same rule as `changes`: written only when there is at least one */
  salaryLocks?: EsppSalaryLock[];
  contribution: number | null;
  priceAtStart: number | null;
  priceAtPurchase: number | null;
  fxRate: number | null;
  plan: EsppPlan;
}

export default function EsppTool() {
  const {
    t,
    lang,
    regime: storeRegime,
    salary,
    setSalary,
    esppPct: percent,
    setEsppPct: setPercent,
    esppChanges: changes,
    setEsppChanges: setChanges,
    esppSalaryLocks: salaryLocks,
    setEsppSalaryLocks: setSalaryLocks,
    esppPurchase,
    setEsppPurchase,
    esppEnrolled: enrolled,
    setEsppEnrolled: setEnrolled,
  } = useStore();

  // The save is read once, in the initialisers: reading it in an effect would
  // mean showing the defaults for one frame and then overwriting them in front
  // of the user.
  const [saved, setSaved] = useState(() => read<EsppState>(KEY));
  const s0 = saved?.data;
  const canSave = useMemo(() => available(), []);

  // Un piano salvato è una **correzione** del piano di adesso, non un
  // rimpiazzo, e la differenza è la pagina bianca del 29 settembre.
  //
  // Un salvataggio porta l'oggetto com'era il giorno in cui è stato scritto.
  // Prendendolo intero, ogni campo aggiunto dopo arriva `undefined` — e
  // `fxDays`, entrato venerdì, viene letto con un `.map()`: chiunque avesse
  // mai premuto «salva» su questa scheda apriva il sito e trovava lo schermo
  // del colore dello sfondo, perché l'eccezione uccide l'albero intero.
  // Fondendolo sopra i valori di adesso, quello che il salvataggio conosce
  // vince e il resto esiste comunque.
  const [plan, setPlan] = useState<EsppPlan>(() => ({ ...ESPP_PLAN, ...s0?.plan }));
  const today = useMemo(() => todayISO(), []);
  const windows = useMemo(() => esppWindows(today, plan), [today, plan]);

  // The window is identified by its purchase day, and a restored save has to
  // pass through the list: a state saved last spring names a window that is no
  // longer on offer, and selecting it would put the tool on dates nothing can
  // price.
  const purchase = esppPurchase ?? defaultWindow(today, plan).purchase;
  // The discount is income of the year the purchase falls in, so it is taxed
  // with that year's brackets: the window that buys in April 2027 meets 2027's.
  const purchaseYear = Number(purchase.slice(0, 4));
  const regime = useMemo(() => regimeForYear(storeRegime, purchaseYear), [storeRegime, purchaseYear]);
  const setPurchase = setEsppPurchase;
  const chosen = windows.find((w) => w.purchase === purchase) ?? defaultWindow(today, plan);

  // When you joined the plan, which is NOT the same as which window you are
  // buying in. The lookback reaches back to the enrolment, so someone already
  // in since April carries April's price into the October window — and that
  // single fact can be worth more than the percentage they contribute.
  const joinable = useMemo(() => enrolmentDates(chosen.start, plan), [chosen.start, plan]);
  // A choice from an older window is meaningless once you move to a window that
  // starts before it, so it falls back rather than sitting there as a date the
  // plan could not have.
  const start = enrolled && enrolled <= chosen.start ? enrolled : chosen.start;
  const joinedWithWindow = start === chosen.start;
  // The salary and the percentage are shared with the other tabs, so a save is
  // restored into them once on mount rather than into local state.
  const restored = useRef(false);
  useEffect(() => {
    if (restored.current || !s0) return;
    restored.current = true;
    if (typeof s0.salary === "number") setSalary(s0.salary);
    if (typeof s0.percent === "number") setPercent(s0.percent);
    if (Array.isArray(s0.changes)) setChanges(normaliseChanges(s0.changes));
    if (Array.isArray(s0.salaryLocks)) setSalaryLocks(normaliseSalaryLocks(s0.salaryLocks));
    // A window from an old save only counts if the plan still offers it.
    const savedWindow = windows.find((w) => w.purchase === s0.purchase);
    if (savedWindow) setEsppPurchase(savedWindow.purchase);
    // "In the plan since" is saved as `start` and was never read back, so a
    // reload dropped it and the save looked changed straight away. Only an
    // earlier enrolment is restored: `start` equal to the window's own start
    // means "joined with this window", and pinning that date would carry it
    // into later windows as an enrolment nobody chose.
    if (
      savedWindow &&
      typeof s0.start === "string" &&
      s0.start < savedWindow.start &&
      enrolmentDates(savedWindow.start, plan).includes(s0.start)
    ) {
      setEnrolled(s0.start);
    }
  }, [s0, setSalary, setPercent, setChanges, setSalaryLocks, setEsppPurchase, setEnrolled, windows, plan]);
  // The contribution follows the percentage until you overwrite it: two states
  // for one field would be two truths, so the computed one is the floor and the
  // typed one sits on top.
  const [typedContribution, setTypedContribution] = useState<number | null>(s0?.contribution ?? null);

  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoteFailed, setQuoteFailed] = useState(false);
  const [typedStartPrice, setTypedStartPrice] = useState<number | null>(s0?.priceAtStart ?? null);
  const [typedEndPrice, setTypedEndPrice] = useState<number | null>(s0?.priceAtPurchase ?? null);
  const [typedFx, setTypedFx] = useState<number | null>(s0?.fxRate ?? null);
  const [fxNote, setFxNote] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    loadQuote().then((q) => {
      if (!alive) return;
      if (q) setQuote(q);
      else setQuoteFailed(true);
    });
    return () => {
      alive = false;
    };
  }, []);

  // The references: the start price comes from the stored history at the start
  // date, the purchase price from the latest close available — a future price
  // does not exist, and saying when the one you have is from is the only honest
  // thing to do.
  const historyStart = historyAt(start);
  const historyEnd = historyAt(purchase);
  const defaultStart = historyStart?.close ?? quote?.close ?? 0;
  const defaultEnd =
    (purchase > (quote?.date ?? "") ? quote?.close : historyEnd?.close) ?? quote?.close ?? historyEnd?.close ?? 0;
  // Il cambio **non** è quello del giorno dell'acquisto: fuori dagli Stati
  // Uniti la trattenuta esce dalla busta in euro e diventa dollari in un
  // giorno solo, dichiarato dal piano — il 15 marzo per l'acquisto di aprile,
  // il 15 settembre per quello di ottobre. Quindi quando la finestra si chiude
  // il cambio è già un fatto, e usare quello dell'acquisto vuol dire
  // rispondere con un numero che si muove ancora mentre quello vero si è
  // fermato: il 15 settembre 2026 era 1,153762 e otto sedute dopo 1,140641.
  //
  // Per una finestra il cui giorno di conversione deve ancora arrivare quel
  // tasso non esiste, e si ripiega sull'ultimo che c'è, dicendolo — la stessa
  // regola del prezzo d'acquisto.
  //
  // Questo è il cambio **dei contributi**: decide le azioni, quanto costano e lo
  // spicciolo che torna. Quanto *valgono* in euro è un'altra domanda, e ha il
  // suo cambio — quello del giorno dell'acquisto, o l'ultimo se l'acquisto
  // deve ancora arrivare (`fxValue`). Per un pezzo li ha decisi tutti e due
  // il cambio del 15, che per il valore non c'entra.
  const fxDay = fxDayFor(purchase, plan);
  const fxFixed = fxDay && fxDay <= today ? historyAt(fxDay) : null;
  const fxValue =
    (purchase > (quote?.date ?? "") ? quote?.eurusd : historyEnd?.eurusd) ??
    quote?.eurusd ??
    historyEnd?.eurusd ??
    1;
  const defaultFx = fxFixed?.eurusd ?? fxValue;

  const startPrice = typedStartPrice ?? defaultStart;
  const endPrice = typedEndPrice ?? defaultEnd;
  const fx = typedFx ?? defaultFx;

  // The salary the window deducts from, which is not always today's: the plan
  // holds it at what you earned when the window opened, so a raise in the
  // middle leaves the deduction where it was. Typed per window — the next one
  // opens on the new salary — and only for the deduction: the tax on the
  // discount stays on `salary`, the income it actually stacks on.
  const lockedSalary = salaryLocks.find((l) => l.purchase === purchase)?.salary ?? null;
  const esppSalary = esppSalaryFor(salary, salaryLocks, purchase);
  const setLockedSalary = (v: number | null) => {
    setSalaryLocks((ls) => setSalaryLock(ls, purchase, v));
    // Like every edit to the percentages: a hand-typed total that no longer
    // follows the salary it is a share of would hide the change just made.
    setTypedContribution(null);
  };

  // The window's payslips, each with its percentage. The months come from the
  // purchase day, like in the calendar, so the two cannot count a different
  // six months for the same purchase.
  const months = useMemo(() => windowMonths(purchase, plan.months), [purchase, plan.months]);
  const firstMonth = months[0] ?? purchase.slice(0, 7);
  const win = useMemo(
    () =>
      windowContributions({
        salary: esppSalary,
        pct: percent,
        changes,
        purchase,
        months: plan.months,
        payPeriods: storeRegime.payPeriods,
      }),
    [esppSalary, percent, changes, purchase, plan.months, storeRegime.payPeriods]
  );
  // What the slider shows: the percentage of the window's first payslip,
  // which a change made in an earlier window may already have moved.
  const startPct = pctFor(percent, changes, firstMonth);
  // Only the changes that fall inside this window are listed here: one on the
  // first month is the slider itself, and one before it is where the slider's
  // value comes from.
  const inWindow = changes
    .filter((c) => c.from > firstMonth && c.from <= months[months.length - 1])
    .sort((a, b) => a.from.localeCompare(b.from));
  const varies = win.months.some((m) => m.pct !== startPct);
  const freeMonths = months.slice(1).filter((m) => !inWindow.some((c) => c.from === m));
  const pctOptions = (current: number) =>
    [...new Set([...STEPS.filter((p) => p <= plan.maxPct), current])]
      .sort((a, b) => a - b)
      .map((p) => ({ id: String(p), label: `${num(p, lang, 0)}%` }));
  // Every edit to the percentages drops the hand-typed total, as the slider
  // always did: a total that no longer follows them would hide the change
  // just made.
  const editChanges = (f: (cs: EsppChange[]) => EsppChange[]) => {
    setChanges((cs) => normaliseChanges(f(cs)));
    setTypedContribution(null);
  };
  const addChange = () => {
    // The month you are most likely describing is this one, if the window
    // has it; otherwise the first free one after the last change. And at the
    // percentage already in force there, so the new line changes one number
    // rather than asking for two.
    const last = inWindow.length ? inWindow[inWindow.length - 1].from : firstMonth;
    const thisMonth = today.slice(0, 7);
    const at =
      freeMonths.find((m) => m === thisMonth && m > last) ?? freeMonths.find((m) => m > last) ?? freeMonths[0];
    if (!at) return;
    editChanges((cs) => [...cs, { from: at, pct: pctFor(percent, cs, at) }]);
  };

  const contribution = typedContribution ?? win.total;
  // "15% on 1 payslip, 11% on 6", in the order the percentages first appear.
  const byPct = [...win.months.reduce((acc, m) => acc.set(m.pct, (acc.get(m.pct) ?? 0) + m.payslips), new Map<number, number>())];

  const result = useMemo(
    () =>
      contribution > 0 && startPrice > 0 && endPrice > 0 && fx > 0 && salary > 0
        ? simulateEspp(
            {
              salary,
              contributed: contribution,
              priceAtStart: startPrice,
              priceAtPurchase: endPrice,
              fxRate: fxValue,
              fxContributions: fx,
              plan,
            },
            regime
          )
        : null,
    [salary, contribution, startPrice, endPrice, fx, fxValue, plan, regime]
  );

  const state: EsppState = {
    start,
    purchase,
    salary,
    percent,
    ...(changes.length ? { changes } : {}),
    ...(salaryLocks.length ? { salaryLocks } : {}),
    contribution: typedContribution,
    priceAtStart: typedStartPrice,
    priceAtPurchase: typedEndPrice,
    fxRate: typedFx,
    plan,
  };
  // "Dirty" is decided by comparing the JSON rather than the individual fields:
  // the fields change every time the tool changes, the comparison does not.
  const dirty = JSON.stringify(state) !== JSON.stringify(saved?.data ?? null);

  const setFlat = () => setTypedEndPrice(startPrice);
  const isFlat = Math.abs(endPrice - startPrice) < 1e-9;

  // The number people open this page for comes **first** in the source, so it
  // comes first on a phone; on desktop the grid puts it back in the right
  // column, above the detail, with the form fixed on the left.
  const headline = !result ? (
    <Card>
      <p className="note">{t.espp.missing}</p>
    </Card>
  ) : (
    <Card>
      {/* The whole round trip, in the order it happens: you pay this, you get
          these shares, they are worth that, and the gain is what is left over.
          The gain used to be the headline on its own, which stated the
          conclusion before any of the three figures it comes from — and left
          the shares, the thing you actually end up holding, as a clause in a
          sentence underneath. */}
      <Answer
        items={[
          { name: t.espp.answerCost, value: eur0(result.outlay, lang) },
          {
            name: t.espp.answerShares,
            value: num(result.shares, lang, plan.fractionalShares ? 4 : 0),
          },
          {
            name: t.espp.answerValue,
            value: eur0(result.marketValue, lang),
            alt: usd(result.marketValueUsd, lang, 0),
            hint: t.espp.answerValueHint(usd(endPrice, lang)),
          },
          {
            name: t.espp.youGain,
            value: eur0(result.gain, lang),
            hint: t.espp.gainRoi(pct(result.roi, lang), eur0(result.outlay, lang)),
          },
        ]}
      />
      <p className="note" style={{ marginTop: 14 }}>
        {t.espp.gainLine(
          pct(result.roi, lang),
          eur0(result.outlay, lang),
          num(result.shares, lang, plan.fractionalShares ? 4 : 0),
          eur0(result.marketValue, lang),
          plan.months
        )}
      </p>
      {/* Quanto esce dalla busta ogni mese: il numero più concreto di tutta la
          scheda, e non c'era da nessuna parte. «Quanto ti costa» non è quello
          — comprende la tassa sullo sconto, che arriva su un cedolino solo —
          quindi sta qui, davanti alla riga che il costo lo scompone, e non
          come sottotitolo di una cifra che non decompone. */}
      <p className="hint">
        {(varies ? t.espp.setAsideAverage : t.espp.setAside)(
          eur0(contribution / Math.max(1, plan.months), lang),
          plan.months,
          eur0(contribution, lang)
        )}{" "}
        {t.espp.costBreak(
          eur0(result.spent, lang),
          eur0(Math.round(result.outlay) - Math.round(result.spent), lang)
        )}{" "}
        {t.espp.annualised(pct(result.annualisedRoi, lang))}
      </p>
    </Card>
  );

  return (
    <div className="tool">
      <div className="panel">
        <Card>
          <h2>{t.espp.title}</h2>
          {/* The window, not two free dates. A period runs from one purchase
              day to the next, so every pair of dates you could have typed but
              these was a plan that does not exist. */}
          <Select<string>
            label={t.espp.windowPick}
            value={purchase}
            onChange={setPurchase}
            options={windows.map((w) => ({
              id: w.purchase,
              label: `${t.espp.windowLabel(dateShort(w.start, lang), dateShort(w.purchase, lang))} \u00b7 ${
                w.closed ? t.espp.windowClosed : t.espp.windowOpen
              }`,
            }))}
          />
          <p className="hint" style={{ marginTop: 6 }}>
            {windows.length < 2
              ? t.espp.windowOnlyOne
              : chosen.closed
                ? t.espp.windowClosedHint
                : t.espp.windowOpenHint}
          </p>

          <div style={{ marginTop: 14 }}>
            <Select<string>
              label={t.espp.enrolled}
              value={start}
              onChange={setEnrolled}
              options={joinable.map((d) => ({
                id: d,
                label:
                  d === chosen.start
                    ? `${dateShort(d, lang)} · ${t.espp.enrolledFirst}`
                    : dateShort(d, lang),
              }))}
            />
            {/* A div and not a <p>: the popover Info renders a block, which a
                paragraph cannot contain. */}
            <div className="hint" style={{ marginTop: 6 }}>
              {joinedWithWindow ? t.espp.enrolledSameAsWindow : t.espp.enrolledCarried(dateShort(start, lang))}
              <Info label={t.common.whatIsThis}>
                <p>{t.espp.enrolledWhy}</p>
              </Info>
            </div>
          </div>

          <h3>{t.espp.contribution}</h3>
          <div style={{ display: "flex", alignItems: "baseline", gap: 10 }}>
            <span className="mid" style={{ fontSize: 26 }}>
              {num(startPct, lang, 0)}%
            </span>
            <span className="hint" style={{ margin: 0 }}>
              {inWindow.length ? t.espp.contributionFirst(monthYear(firstMonth, lang)) : t.espp.contributionHint}
            </span>
          </div>
          {/* A discrete slider: the steps are whole percentage points, because
              that is how the percentage is picked on the plan's own portal. */}
          <input
            type="range"
            min={1}
            max={plan.maxPct}
            step={1}
            value={startPct}
            aria-label={t.espp.contribution}
            onChange={(ev) => {
              const next = setStartPct(percent, changes, firstMonth, Number(ev.target.value));
              setPercent(next.pct);
              setChanges(next.changes);
              setTypedContribution(null);
            }}
          />
          <div className="ticks" aria-hidden>
            {STEPS.filter((p) => p <= plan.maxPct && (p === 1 || p % 5 === 0 || p === plan.maxPct)).map((p) => (
              <span key={p}>{p}%</span>
            ))}
          </div>

          {/* Changes along the way, as "from this month, this much": that is
              how the plan's portal takes them, and one line covers every
              payslip after it — the next windows included. */}
          <div style={{ marginTop: 14 }}>
            {/* A div around the popover and not an <h4> holding it: Info
                renders a block, which a heading cannot contain. */}
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <h4 style={{ margin: 0, fontSize: "var(--t-13)" }}>{t.espp.changesTitle}</h4>
              <Info label={t.common.whatIsThis}>
                <p>{t.espp.changesWhy}</p>
              </Info>
            </div>
            {inWindow.length === 0 ? (
              <p className="hint" style={{ marginTop: 4 }}>
                {t.espp.changesEmpty}
              </p>
            ) : (
              inWindow.map((c) => (
                <div key={c.from} className="espp-change">
                  <Select<string>
                    label={t.espp.changeFrom}
                    value={c.from}
                    onChange={(v) => editChanges((cs) => cs.map((x) => (x.from === c.from ? { ...x, from: v } : x)))}
                    options={months
                      .slice(1)
                      .filter((m) => m === c.from || freeMonths.includes(m))
                      .map((m) => ({ id: m, label: monthYear(m, lang) }))}
                  />
                  <Select<string>
                    label={t.espp.changePct}
                    value={String(c.pct)}
                    onChange={(v) =>
                      editChanges((cs) => cs.map((x) => (x.from === c.from ? { ...x, pct: Number(v) } : x)))
                    }
                    options={pctOptions(c.pct)}
                  />
                  <button
                    className="icon-btn"
                    type="button"
                    aria-label={`${t.espp.changeRemove}: ${monthYear(c.from, lang)}`}
                    onClick={() => editChanges((cs) => cs.filter((x) => x.from !== c.from))}
                  >
                    <Close />
                  </button>
                </div>
              ))
            )}
            {freeMonths.length ? (
              <button className="btn link" type="button" onClick={addChange}>
                <Plus />
                {t.espp.changeAdd}
              </button>
            ) : null}
          </div>

          {/* The free field is in **euro**, not in percent: the plan portal takes
              whole percentage points, so a hand-typed percentage is not another
              case, it is the slider's case typed worse. What the percentage
              cannot give you is the real amount — a window you joined halfway,
              a month of unpaid leave, a cap in another currency. */}
          <div style={{ marginTop: 12 }}>
            <NumField
              lang={lang}
              label={t.espp.saved}
              suffix="€"
              value={contribution}
              onChange={setTypedContribution}
              hint={
                typedContribution !== null
                  ? t.espp.savedManual
                  : varies
                    ? t.espp.savedHintSteps(byPct.map(([p, n]) => t.espp.onPayslips(`${num(p, lang, 0)}%`, n)))
                    : t.espp.savedHint(`${num(startPct, lang, 0)}%`, plan.months, lockedSalary !== null)
              }
            />
            {typedContribution !== null ? (
              <button className="btn link" type="button" onClick={() => setTypedContribution(null)}>
                {t.common.reset}
              </button>
            ) : null}
          </div>

          {/* Two salaries, because they answer two questions: the bracket the
              discount is taxed in (today's) and what the percentage is a share
              of (the one the window opened with). They are the same number
              until a raise lands in the middle of a window. */}
          <div className="grid2 aligned">
            <NumField
              lang={lang}
              label={t.common.salary}
              suffix="€"
              dec={0}
              value={salary}
              onChange={setSalary}
              hint={t.espp.salaryForTax}
              info={
                <Info label={t.common.whatIsThis}>
                  <p>{t.common.salaryWhy}</p>
                  <p>{t.common.salaryWhy2}</p>
                </Info>
              }
            />
            <NumField
              lang={lang}
              label={t.espp.salaryLocked}
              suffix="€"
              dec={0}
              value={esppSalary}
              onChange={setLockedSalary}
              hint={lockedSalary !== null ? t.espp.salaryLockedOn : t.espp.salaryLockedSame}
              info={
                <Info label={t.common.whatIsThis}>
                  <p>{t.espp.salaryLockedWhy}</p>
                  <p>{t.espp.salaryLockedWhy2}</p>
                </Info>
              }
            />
          </div>
          {lockedSalary !== null ? (
            <button className="btn link" type="button" onClick={() => setLockedSalary(null)}>
              {t.espp.salaryLockedReset}
            </button>
          ) : null}

          <div className="grid2 aligned" style={{ marginTop: 18 }}>
            <NumField
              lang={lang}
              label={t.common.priceStart}
              suffix="$"
              value={startPrice}
              onChange={setTypedStartPrice}
              hint={
                typedStartPrice !== null
                  ? t.common.manual
                  : historyStart
                    ? `${t.common.fromHistory} ${dateShort(historyStart.closeOn, lang)}`
                    : t.common.fromQuote
              }
            />
            <NumField
              lang={lang}
              label={t.common.priceEnd}
              suffix="$"
              value={endPrice}
              onChange={setTypedEndPrice}
              hint={
                typedEndPrice !== null
                  ? isFlat
                    ? t.espp.flatStockOn
                    : t.common.manual
                  : quote
                    ? `${t.common.fromQuote} ${dateShort(quote.date, lang)}`
                    : historyEnd
                      ? `${t.common.fromHistory} ${dateShort(historyEnd.closeOn, lang)}`
                      : t.common.fromQuote
              }
            />
          </div>
          <div className="row-inline" style={{ marginTop: 10 }}>
            <button className="btn" type="button" onClick={setFlat}>
              <FlatLine />
              {t.espp.flatStock}
            </button>
            <Info label={t.espp.flatStock}>
              <p>{t.espp.flatStockHint}</p>
            </Info>
            {typedEndPrice !== null || typedStartPrice !== null ? (
              <button
                className="btn link"
                type="button"
                onClick={() => {
                  setTypedEndPrice(null);
                  setTypedStartPrice(null);
                }}
              >
                {t.common.reset}
              </button>
            ) : null}
          </div>

          <NumField
            lang={lang}
            label={t.espp.fxContributions}
            dec={4}
            value={fx}
            onChange={setTypedFx}
            hint={
              typedFx !== null
                ? (fxNote ?? t.common.manual)
                : fxFixed && fxDay
                  ? t.espp.fxFixedOn(dateShort(fxDay, lang))
                  : t.common.fxHint
            }
          />
          <button
            className="btn link"
            type="button"
            onClick={() =>
              liveFxRate().then((r) => {
                if (!r) return;
                setTypedFx(r.eurusd);
                setFxNote(`${t.common.fromLive} ${r.date}`);
              })
            }
          >
            {t.common.liveFx}
          </button>

          <div style={{ marginTop: 16 }}>
            <Disclosure label={t.espp.planTitle}>
              <div className="grid2">
                <NumField
                  lang={lang}
                  label={t.espp.discount}
                  suffix="%"
                  value={plan.discount}
                  onChange={(v) => setPlan({ ...plan, discount: v })}
                />
                <NumField
                  lang={lang}
                  label={t.espp.periodMonths}
                  dec={0}
                  value={plan.months}
                  onChange={(v) => setPlan({ ...plan, months: Math.max(1, Math.round(v)) })}
                />
                <NumField
                  lang={lang}
                  label={t.espp.cap}
                  suffix="%"
                  dec={0}
                  value={plan.maxPct}
                  onChange={(v) => setPlan({ ...plan, maxPct: Math.max(1, Math.round(v)) })}
                />
                <NumField
                  lang={lang}
                  label={t.espp.capUsd}
                  suffix="$"
                  dec={0}
                  value={plan.maxUsd}
                  onChange={(v) => setPlan({ ...plan, maxUsd: Math.max(0, v) })}
                  info={
                    <Info label={t.common.whatIsThis}>
                      <p>{t.espp.capUsdHint}</p>
                    </Info>
                  }
                />
              </div>
              <div style={{ display: "grid", gap: 8, marginTop: 10 }}>
                <Check
                  label={t.espp.lookbackOn}
                  checked={plan.lookback}
                  onChange={(v) => setPlan({ ...plan, lookback: v })}
                />
                <Check
                  label={t.espp.fractional}
                  checked={plan.fractionalShares}
                  onChange={(v) => setPlan({ ...plan, fractionalShares: v })}
                />
              </div>
            </Disclosure>
          </div>

          <div style={{ marginTop: 14, borderTop: "1px solid var(--border)", paddingTop: 14 }}>
            <Disclosure label={t.tax.title}>
              <RegimeEditor salary={salary} />
            </Disclosure>
          </div>

          <div style={{ marginTop: 14, borderTop: "1px solid var(--border)", paddingTop: 14 }}>
            <SaveToBrowser
              savedAt={saved?.at ?? null}
              dirty={dirty}
              available={canSave}
              onSave={() => setSaved(write(KEY, state))}
              onForget={() => {
                clear(KEY);
                setSaved(null);
              }}
            />
          </div>
        </Card>
      </div>

      <div className="results">
        <div className="summary">{headline}</div>

        <div className="detail">
        {quoteFailed && !quote ? (
          <Card>
            <p className="note">{t.common.quoteMissing}</p>
          </Card>
        ) : null}

        {result ? (
          <>
            <Card>
              <h2>{t.espp.payslipTitle}</h2>
              {/* What leaves THAT payslip, not the total cost: the surtaxes are
                  due but settled the following year, and printing them here
                  overstated the month by about four points. */}
              <p className="mid">{eur0(result.withheldOnPayslip, lang)}</p>
              <p className="note">
                {t.espp.payslipLine(
                  eur0(result.discountValue, lang),
                  pct(result.taxRate - result.surtaxLater / Math.max(1, result.discountValue), lang)
                )}
              </p>
              <p className="note">
                {t.espp.payslipSurtax(
                  eur0(result.surtaxLater, lang),
                  eur0(result.taxWithheld, lang),
                  pct(result.taxRate, lang)
                )}
              </p>
              <p className="note">
                {t.espp.payslipRest(
                  eur(result.refunded, lang),
                  eur0(Math.abs(result.payslipEffect), lang),
                  result.payslipEffect < 0 ? t.espp.lower : t.espp.higher
                )}
              </p>
              {/* Without this line the "refund" suddenly becomes enormous and
                  nothing explains why: the cap is the only thing that does. */}
              {result.aboveCap > 0.5 ? (
                <p className="hint">
                  {t.espp.capHit(eur0(result.aboveCap, lang), usd(plan.maxUsd, lang, 0))}
                </p>
              ) : null}
            </Card>

            <Card>
              <h2>{t.espp.salaryEquivTitle}</h2>
              <p className="mid">{eur0(result.salaryEquivalent, lang)}</p>
              <p className="note">
                {t.espp.salaryEquivLine(
                  Math.round(result.shareOfSalary * 100),
                  eur0(result.gain, lang),
                  eur0(result.perMonth, lang)
                )}
              </p>
            </Card>

            <Card>
              <h2>{t.espp.stepsTitle}</h2>
              <ul className="lines">
                <Line
                  name={t.espp.steps.reference}
                  hint={t.espp.steps.referenceHint(plan.lookback)}
                  value={usd(result.referencePrice, lang)}
                />
                <Line
                  name={t.espp.steps.buy}
                  hint={t.espp.steps.buyHint(`${num(plan.discount, lang, 2)}%`, usd(result.referencePrice, lang))}
                  value={usd(result.purchasePrice, lang)}
                />
                <Line
                  name={t.espp.steps.savedUsd}
                  hint={eur(contribution, lang)}
                  value={usd(result.contributedUsd, lang)}
                />
                <Line
                  name={t.espp.steps.bought}
                  hint={plan.fractionalShares ? undefined : t.espp.steps.boughtHint}
                  value={num(result.shares, lang, plan.fractionalShares ? 4 : 0)}
                />
                <Line name={t.espp.steps.cost} value={eur(result.spent, lang)} />
                <Line name={t.espp.steps.rest} value={eur(result.refunded, lang)} />
                <Line name={t.espp.steps.value} value={eur(result.marketValue, lang)} />
                <Line name={t.espp.steps.tax} value={`−${eur(result.taxWithheld, lang)}`} tone="neg" />
                <Line name={t.espp.steps.out} value={eur(result.outlay, lang)} sum />
              </ul>
            </Card>

            {endPrice < startPrice ? (
              <Card>
                <h2>{t.espp.fellTitle}</h2>
                <p className="note">{t.espp.fell(usd(startPrice, lang), usd(endPrice, lang))}</p>
              </Card>
            ) : null}
          </>
        ) : null}

        {/* The explanation comes **after** the result: whoever lands here wants
            the number first, and reads the rules if that number surprises them. */}
        <Card>
          <h2>{t.espp.howTitle}</h2>
          <ul className="lines" style={{ gap: 12 }}>
            <li style={{ display: "block" }}>
              <strong style={{ fontSize: "var(--t-13)" }}>{t.espp.how1Title}</strong>
              <p className="note" style={{ marginTop: 2 }}>
                {t.espp.how1}
              </p>
            </li>
            <li style={{ display: "block" }}>
              <strong style={{ fontSize: "var(--t-13)" }}>{t.espp.how2Title}</strong>
              <p className="note" style={{ marginTop: 2 }}>
                {t.espp.how2}
              </p>
            </li>
          </ul>
          <p className="hint">{t.espp.guaranteed(pct(guaranteedFloor(plan.discount), lang))}</p>
        </Card>
        </div>
      </div>
    </div>
  );
}
