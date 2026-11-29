import { useCallback, useEffect, useMemo, useState } from "react";
import { useStore } from "../state/store.tsx";
import { Card, Check, DateField, NumField, Segmented } from "./ui.tsx";
import { ArrowDownToLine, Close, Plus } from "./Icons.tsx";
import Info from "./Info.tsx";
import SaveToBrowser from "./SaveToBrowser.tsx";
import { eur0, monthShort, num, todayISO, usd } from "../lib/format.ts";
import { ESPP_PLAN, defaultWindow, enrolmentDates, fxDayFor } from "../lib/espp.ts";
import { VESTING_CALENDAR, newGrantId, project, type Grant } from "../lib/rsu.ts";
import { buildCalendar, type CalendarMonth } from "../lib/calendar.ts";
import { dividends, fmvAt, historyAt, loadQuote, type Quote } from "../lib/prices.ts";
import { available, clear, read, write } from "../lib/storage.ts";
import {
  DEFAULT_FEE_USD,
  DEFAULT_SPREAD_PCT,
  EMPTY_SAVE,
  normaliseSave,
  type CalendarSave,
  type Skipped,
  type UserEvent,
} from "../lib/position.ts";

const KEY = "calendar";

// The month-by-month view.
//
// Everything on screen comes from the same shared model the other tabs edit,
// so this is a third way of reading one description of your pay rather than a
// fourth set of assumptions. The row is the unit: a month, what happens in it,
// what reaches the bank, and what reaches the brokerage account — the last two
// kept in separate columns because they are separate accounts, and adding them
// would say the month you buy is a bad month when it is the month you were
// paid the most.

export default function CalendarTool() {
  const {
    t,
    lang,
    regime,
    salary,
    esppPct,
    esppChanges,
    esppSalaryLocks,
    esppPurchase,
    esppEnrolled,
    grants,
    horizonYears,
  } = useStore();
  const today = todayISO();
  const [quote, setQuote] = useState<Quote | null>(null);
  const [months, setMonths] = useState<12 | 24 | 36>(12);
  // Gli stipendi si possono spegnere, e il calendario diventa quello delle
  // azioni: arrivi, posizione, vendite, conversioni, plusvalenze. Con la
  // posizione dentro, le righe della busta — accantonamenti, mensilità,
  // conguagli — sono dodici righe su dodici di rumore per chi sta guardando
  // quanto ha in mano. Non si salva, come l'orizzonte: è come guardi adesso,
  // non una cosa che hai descritto.
  const [showPay, setShowPay] = useState(true);

  // La posizione e gli eventi sono di questa scheda sola: nessun'altra li
  // legge, quindi non stanno nello store condiviso. Si salvano col tasto,
  // come tutto il resto della pagina — che promette di non tenere niente se
  // non glielo chiedi — e si rileggono **normalizzando** (`normaliseSave`),
  // non prendendo l'oggetto intero: è la lezione dello schermo beige.
  const [saved, setSaved] = useState(() => read<CalendarSave>(KEY));
  const [data, setData] = useState<CalendarSave>(() =>
    saved ? normaliseSave(saved.data) : EMPTY_SAVE
  );
  const canSave = useMemo(() => available(), []);
  const dirty = JSON.stringify(data) !== JSON.stringify(saved ? normaliseSave(saved.data) : null);
  const setEvents = (f: (e: UserEvent[]) => UserEvent[]) => setData((d) => ({ ...d, events: f(d.events) }));
  const patchEvent = (id: string, q: Partial<UserEvent>) =>
    setEvents((es) => es.map((e) => (e.id === id ? ({ ...e, ...q } as UserEvent) : e)));

  useEffect(() => {
    let alive = true;
    loadQuote().then((q) => alive && q && setQuote(q));
    return () => {
      alive = false;
    };
  }, []);

  const latest = historyAt(today);
  const price = quote?.close ?? latest?.close ?? 0;
  const fx = quote?.eurusd ?? latest?.eurusd ?? 1;

  const resolved = useMemo<Grant[]>(
    () => grants.map((g) => ({ ...g, priceAtGrant: g.typedPrice ?? fmvAt(g.priceDate ?? g.date, quote)?.price ?? price })),
    [grants, quote, price]
  );

  const projection = useMemo(
    () =>
      project(
        { grants: resolved, price, fxRate: fx, salary, today, horizonYears, calendar: VESTING_CALENDAR, dividends },
        regime
      ),
    [resolved, price, fx, salary, today, horizonYears, regime]
  );

  // The same two answers the ESPP tab is showing: which window, and when you
  // joined — the lookback reaches back to the enrolment, and reading it from
  // anywhere else would put two different prices in two tabs.
  const chosen = useMemo(() => {
    const d = defaultWindow(today, ESPP_PLAN);
    return esppPurchase && esppPurchase !== d.purchase
      ? { start: enrolmentDates(d.start, ESPP_PLAN, 1)[0], purchase: esppPurchase, closed: false }
      : d;
  }, [today, esppPurchase]);
  const enrolmentStart = esppEnrolled && esppEnrolled <= chosen.start ? esppEnrolled : chosen.start;
  const startPrice = historyAt(enrolmentStart)?.close ?? price;

  // Il cambio dei contributi di un acquisto, quando è già un fatto: il 15 prima
  // di lui (`fxDayFor`). Per un acquisto il cui 15 deve ancora arrivare non
  // esiste, e il calendario ripiega sul cambio di oggi — la stessa regola della
  // scheda ESPP, perché due regole per lo stesso acquisto farebbero due numeri.
  const fxContributionsFor = useCallback(
    (purchase: string) => {
      const d = fxDayFor(purchase, ESPP_PLAN);
      return d && d <= today ? historyAt(d)?.eurusd : undefined;
    },
    [today]
  );

  const calendar = useMemo(
    () =>
      buildCalendar({
        salary,
        today,
        months,
        espp: {
          pct: esppPct,
          changes: esppChanges,
          salaryLocks: esppSalaryLocks,
          plan: ESPP_PLAN,
          priceAtStart: startPrice,
        },
        projection,
        price,
        fxRate: fx,
        regime,
        fxContributionsFor,
        holding: data.holding,
        events: data.events,
      }),
    [
      salary,
      today,
      months,
      esppPct,
      esppChanges,
      esppSalaryLocks,
      startPrice,
      projection,
      price,
      fx,
      regime,
      fxContributionsFor,
      data,
    ]
  );
  const skippedById = useMemo(
    () => new Map<string, Skipped["reason"]>(calendar.skipped.map((x) => [x.id, x.reason])),
    [calendar.skipped]
  );

  const ordinary = calendar.ordinaryNet;
  const widest = Math.max(...calendar.months.map((m) => m.net), 1);
  const bar = (m: CalendarMonth) => Math.max(3, Math.round((Math.max(0, m.net) / widest) * 132));

  const label = (m: CalendarMonth) => `${monthShort(m.ym, lang)} ${String(m.year).slice(2)}`;

  /** The pills that say what this month is. */
  const what = (m: CalendarMonth) => {
    const out: { key: string; text: string; tone: "flat" | "blue" | "bad" | "warn" }[] = [];
    // The legend names four things by colour; a pill the legend promises in
    // blue has to BE blue. The contribution one was falling through to the
    // neutral branch, so the legend swatch and the pill disagreed.
    if (m.esppTax > 0.5) out.push({ key: "tax", text: t.calendar.esppTax(`−${eur0(m.esppTax, lang)}`), tone: "bad" });
    if (m.esppContribution > 0.5)
      out.push({
        key: "contrib",
        text: m.esppTax > 0.5
          ? t.calendar.esppRestart(`−${eur0(m.esppContribution, lang)}`)
          : t.calendar.contribution(`−${eur0(m.esppContribution, lang)}`),
        tone: "blue",
      });
    if (m.rsuSettlement > 0.5)
      out.push({ key: "settle", text: t.calendar.settlement(`−${eur0(m.rsuSettlement, lang)}`), tone: "bad" });
    if (m.rsuSettlement < -0.5)
      out.push({ key: "back", text: t.calendar.settlementBack(`+${eur0(-m.rsuSettlement, lang)}`), tone: "flat" });
    if (m.payslips > 1) out.push({ key: "extra", text: t.calendar.extraPay, tone: "warn" });
    const p = m.position;
    if (p.capitalGainTax > 0.5 && p.capitalGainTaxYear !== null)
      out.push({
        key: "cgt",
        text: t.calendar.gainTax(`−${eur0(p.capitalGainTax, lang)}`, p.capitalGainTaxYear),
        tone: "bad",
      });
    if (p.soldShares > 0)
      out.push({
        key: "sale",
        text: t.calendar.sold(num(p.soldShares, lang, 0), usd(p.saleUsd, lang, 0)),
        tone: "flat",
      });
    if (p.convertedUsd > 0.5)
      out.push({
        key: "conv",
        text: t.calendar.converted(usd(p.convertedUsd, lang, 0), `+${eur0(p.convertedEur, lang)}`),
        tone: "flat",
      });
    return out;
  };

  /** The pills that belong to the payslip, and go when the payslips do. */
  const PAY_PILLS = new Set(["tax", "contrib", "settle", "back", "extra"]);
  const shown = (m: CalendarMonth) => what(m).filter((p) => showPay || !PAY_PILLS.has(p.key));

  const tone = (k: "flat" | "blue" | "bad" | "warn") =>
    k === "bad"
      ? { color: "var(--bad)", background: "var(--bad-soft)" }
      : k === "warn"
        ? { color: "var(--warn)", background: "var(--warn-soft)" }
        : { color: "var(--text)", background: "var(--surface-2)" };

  /**
   * The dot the legend matches on.
   *
   * The tax and extra-pay pills carry their colour as a tint, so the legend's
   * swatch and the pill agree on sight. The contribution pill is deliberately
   * neutral — six months out of six it would be a wall of blue — so it carries
   * the colour as a dot instead, which is exactly the shape the legend uses.
   */
  const dotOf = (k: "flat" | "blue" | "bad" | "warn") =>
    k === "blue" ? "var(--chart-2)" : null;

  if (!(salary > 0) || !calendar.months.length) {
    return (
      <div className="tool">
        <Card>
          <p className="note">{t.calendar.empty}</p>
        </Card>
      </div>
    );
  }


  const newEvent = (kind: UserEvent["kind"]): UserEvent =>
    kind === "sale"
      ? { id: newGrantId(), kind: "sale", date: today, shares: 0, priceUsd: null }
      : {
          id: newGrantId(),
          kind: "convert",
          date: today,
          usd: null,
          spreadPct: DEFAULT_SPREAD_PCT,
          feeUsd: DEFAULT_FEE_USD,
        };

  return (
    <div className="tool wide">
      <div className="results">
        <div className="detail">
          <Card>
            <h2 style={{ marginTop: 0 }}>{t.calendar.positionTitle}</h2>
            <p className="note" style={{ marginTop: 0 }}>
              {t.calendar.positionIntro}
            </p>
            <div className="grid2 aligned">
              <NumField
                lang={lang}
                label={t.calendar.heldShares}
                dec={0}
                value={data.holding.shares}
                onChange={(v) =>
                  setData((d) => ({ ...d, holding: { ...d.holding, shares: Math.max(0, Math.round(v)) } }))
                }
                hint={t.calendar.heldSharesHint}
              />
              <NumField
                lang={lang}
                label={t.calendar.avgCost}
                suffix="€"
                dec={2}
                value={data.holding.avgCostEur}
                onChange={(v) =>
                  setData((d) => ({ ...d, holding: { ...d.holding, avgCostEur: Math.max(0, v) } }))
                }
                hint={t.calendar.avgCostHint}
                info={
                  <Info label={t.common.whatIsThis}>
                    <p>{t.calendar.avgCostWhy}</p>
                  </Info>
                }
              />
            </div>

            <h3>{t.calendar.eventsTitle}</h3>
            <p className="hint" style={{ marginTop: 0 }}>
              {t.calendar.eventsIntro}
            </p>
            {data.events.map((e) => (
              <div key={e.id} className="cal-event">
                <div className="row-inline" style={{ justifyContent: "space-between" }}>
                  <strong>{e.kind === "sale" ? t.calendar.saleLabel : t.calendar.convertLabel}</strong>
                  <button
                    className="icon-btn"
                    type="button"
                    aria-label={`${t.calendar.removeEvent}: ${
                      e.kind === "sale" ? t.calendar.saleLabel : t.calendar.convertLabel
                    }`}
                    onClick={() => setEvents((es) => es.filter((x) => x.id !== e.id))}
                  >
                    <Close />
                  </button>
                </div>
                <div className="grid2 has-date aligned">
                  <DateField label={t.calendar.eventDate} value={e.date} onChange={(v) => patchEvent(e.id, { date: v })} />
                  {e.kind === "sale" ? (
                    <>
                      <NumField
                        lang={lang}
                        label={t.calendar.saleShares}
                        dec={0}
                        value={e.shares}
                        onChange={(v) => patchEvent(e.id, { shares: Math.max(0, Math.round(v)) })}
                      />
                      <div>
                        <NumField
                          lang={lang}
                          label={t.calendar.salePrice}
                          suffix="$"
                          dec={2}
                          value={e.priceUsd ?? price}
                          onChange={(v) => patchEvent(e.id, { priceUsd: v })}
                          hint={e.priceUsd === null ? t.calendar.salePriceLatest(usd(price, lang)) : t.common.manual}
                        />
                        {e.priceUsd !== null ? (
                          <button className="btn link" type="button" onClick={() => patchEvent(e.id, { priceUsd: null })}>
                            {t.calendar.useLatest}
                          </button>
                        ) : null}
                      </div>
                    </>
                  ) : (
                    <>
                      <div>
                        <Check
                          label={t.calendar.convertAll}
                          checked={e.usd === null}
                          onChange={(all) => patchEvent(e.id, { usd: all ? null : 0 })}
                        />
                        {e.usd !== null ? (
                          <NumField
                            lang={lang}
                            label={t.calendar.convertUsd}
                            suffix="$"
                            dec={0}
                            value={e.usd}
                            onChange={(v) => patchEvent(e.id, { usd: Math.max(0, v) })}
                          />
                        ) : null}
                      </div>
                      <NumField
                        lang={lang}
                        label={t.calendar.spread}
                        suffix="%"
                        dec={2}
                        value={e.spreadPct}
                        onChange={(v) => patchEvent(e.id, { spreadPct: Math.max(0, v) })}
                        hint={t.calendar.spreadHint}
                      />
                      <NumField
                        lang={lang}
                        label={t.calendar.fee}
                        suffix="$"
                        dec={0}
                        value={e.feeUsd}
                        onChange={(v) => patchEvent(e.id, { feeUsd: Math.max(0, v) })}
                      />
                    </>
                  )}
                </div>
                {/* Un evento che non fa niente lo dice, invece di sparire: una
                    vendita prima di oggi è già dentro la posizione, una senza
                    azioni o una conversione senza dollari non hanno niente
                    su cui lavorare. */}
                {skippedById.get(e.id) ? (
                  <p className="hint cal-skipped">{t.calendar.skipped[skippedById.get(e.id)!]}</p>
                ) : null}
              </div>
            ))}
            <div className="row-inline" style={{ gap: 8, marginTop: 12, flexWrap: "wrap" }}>
              <button className="btn" type="button" onClick={() => setEvents((es) => [...es, newEvent("sale")])}>
                <Plus />
                {t.calendar.addSale}
              </button>
              <button className="btn" type="button" onClick={() => setEvents((es) => [...es, newEvent("convert")])}>
                <Plus />
                {t.calendar.addConvert}
              </button>
            </div>
            <p className="hint" style={{ marginTop: 12 }}>
              {t.calendar.gainNote}
            </p>

            <div style={{ marginTop: 14, borderTop: "1px solid var(--border)", paddingTop: 14 }}>
              <SaveToBrowser
                savedAt={saved?.at ?? null}
                dirty={dirty}
                available={canSave}
                onSave={() => setSaved(write(KEY, data))}
                onForget={() => {
                  clear(KEY);
                  setSaved(null);
                }}
              />
            </div>
          </Card>

          <Card>
            <div className="row-inline" style={{ justifyContent: "space-between", marginBottom: 6 }}>
              <h2 style={{ margin: 0 }}>{t.calendar.title}</h2>
              <span className="row-inline" style={{ gap: 14, flexWrap: "wrap", justifyContent: "flex-end" }}>
              <Check label={t.calendar.showPay} checked={showPay} onChange={setShowPay} />
              <Segmented<"12" | "24" | "36">
                label={t.calendar.horizon}
                value={String(months) as "12" | "24" | "36"}
                onChange={(v) => setMonths(Number(v) as 12 | 24 | 36)}
                options={[
                  { id: "12", label: t.calendar.monthCount(12) },
                  { id: "24", label: t.calendar.monthCount(24) },
                  { id: "36", label: t.calendar.monthCount(36) },
                ]}
              />
              </span>
            </div>

            {/* The two-ledger idea is the one thing worth saying before the
                table; the headline figures above it were restating what the
                rows already show, one row at a time and better. */}
            <p className="note" style={{ marginTop: 0, marginBottom: 14 }}>
              {showPay ? t.calendar.intro : t.calendar.introShares}
            </p>
            {esppPct > 0 || !showPay ? null : (
              <p className="hint" style={{ marginTop: -8, marginBottom: 14 }}>
                {t.calendar.noEspp}
              </p>
            )}

            <div className="scroll-x">
              <table className={`tbl cal${showPay ? "" : " no-pay"}`}>
                <thead>
                  <tr>
                    <th>{t.calendar.colMonth}</th>
                    <th>{t.calendar.colWhat}</th>
                    <th className="r bank">{t.calendar.colBank}</th>
                    <th>{t.calendar.colShares}</th>
                  </tr>
                </thead>
                <tbody>
                  {calendar.months.map((m, k) => {
                    const pills = shown(m);
                    const shares = m.rsuShares + m.esppShares;
                    return (
                      <tr
                        key={m.ym}
                        className={`${k > 0 && m.year !== calendar.months[k - 1].year ? "year-break" : ""}${
                          shares > 0 ? " has-shares" : ""
                        }`}
                      >
                        <td style={{ fontWeight: 660 }}>{label(m)}</td>
                        <td>
                          {pills.length ? (
                            <span className="pills">
                              {pills.map((p) => (
                                <span key={p.key} className="pill" style={tone(p.tone)}>
                                  {dotOf(p.tone) ? (
                                    <i className="pill-dot" style={{ background: dotOf(p.tone)! }} />
                                  ) : null}
                                  {p.text}
                                </span>
                              ))}
                              {m.vestUnits > 0 ? (
                                <span className="pill-plain">
                                  {t.calendar.vested(num(m.vestUnits, lang, 0), num(m.vestWithheld, lang, 0))}
                                </span>
                              ) : null}
                              {m.esppShares > 0 ? (
                                <span className="pill-plain">{t.calendar.bought(num(m.esppShares, lang, 0))}</span>
                              ) : null}
                            </span>
                          ) : showPay ? (
                            <span className="pill-plain">{t.calendar.ordinary}</span>
                          ) : null}
                        </td>
                        <td className="r bank">
                          <span className="cal-net">
                            <span className={m.net < ordinary * 0.5 ? "neg" : undefined}>{eur0(m.net, lang)}</span>
                            <span
                              className="cal-bar"
                              style={{
                                width: `${bar(m)}px`,
                                background:
                                  m.net < ordinary * 0.5
                                    ? "var(--bad)"
                                    : m.payslips > 1
                                      ? "var(--warn)"
                                      : m.esppContribution > 0.5
                                        ? "var(--chart-2)"
                                        : "var(--border-strong)",
                              }}
                            />
                          </span>
                        </td>
                        <td>
                          {shares > 0 ? (
                            <span className="cal-shares">
                              <ArrowDownToLine />
                              <span className="cal-shares-t">
                                <strong>{t.calendar.arriving(num(shares, lang, 0))}</strong>
                                <span>
                                  {usd(m.sharesUsd, lang, 0)} · {eur0(m.sharesEur, lang)}
                                </span>
                              </span>
                            </span>
                          ) : null}
                          {/* La posizione a fine mese: il mucchio, non il flusso.
                              In grigio perché è contesto — la notizia del mese
                              resta il riquadro qui sopra, quando c'è. */}
                          {m.position.shares > 0 || m.position.usdCash > 0.5 ? (
                            <span className="cal-held">
                              {m.position.shares > 0 ? (
                                <span>
                                  {t.calendar.held(num(m.position.shares, lang, 0))} ·{" "}
                                  {usd(m.position.valueUsd, lang, 0)} · {eur0(m.position.valueEur, lang)}
                                </span>
                              ) : null}
                              {m.position.usdCash > 0.5 ? (
                                <span>{t.calendar.cash(usd(m.position.usdCash, lang, 0))}</span>
                              ) : null}
                            </span>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="cal-legend">
              {showPay ? (
                <>
                  <span>
                    <i style={{ background: "var(--chart-2)" }} />
                    {t.calendar.legendContribution}
                  </span>
                  <span>
                    <i style={{ background: "var(--bad)" }} />
                    {t.calendar.legendTax}
                  </span>
                  <span>
                    <i style={{ background: "var(--warn)" }} />
                    {t.calendar.legendExtra}
                  </span>
                </>
              ) : null}
              <span>
                <ArrowDownToLine />
                {t.calendar.legendShares}
              </span>
            </div>

            {showPay ? (
              <>
                <p className="hint" style={{ marginTop: 12 }}>
                  {t.calendar.timing}
                </p>
                <p className="hint" style={{ marginTop: 8 }}>
                  {t.calendar.assumptions}
                </p>
              </>
            ) : null}
          </Card>
        </div>
      </div>
    </div>
  );
}
