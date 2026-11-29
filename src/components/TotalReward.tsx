import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "../state/store.tsx";
import { Answer, Card, Line, NumField } from "./ui.tsx";
import Info from "./Info.tsx";
import SaveToBrowser from "./SaveToBrowser.tsx";
import { available, clear, read, write } from "../lib/storage.ts";
import { eur0, num, pct, todayISO } from "../lib/format.ts";
import { grossToNet, regimeForYear } from "../lib/tax.ts";
import { ESPP_PLAN, esppDiscountForYear } from "../lib/espp.ts";
import {
  BONUS_FACTORS,
  bonusFactor,
  bonusPctFor,
  normaliseBonusYears,
  setBonusFactor,
  type BonusFactor,
  type BonusYear,
} from "../lib/bonus.ts";
import { VESTING_CALENDAR, project, type Grant } from "../lib/rsu.ts";
import { dividends, fmvAt, historyAt, loadQuote, type Quote } from "../lib/prices.ts";

// The whole package, year by year.
//
// The two tools each answer one question well and neither answers the one
// people actually ask, which is "what does this job pay". That number is not
// the salary and it is not the salary plus a share price: it is four things
// landing in the same tax year, and the tax is what makes them impossible to
// add up in your head — every extra euro of RSU is taxed at the margin of a
// total that includes the bonus, and the marginal rate in Italy is not even
// monotonic.
//
// What belongs in here is **employment income**: salary, cash bonus, the gross
// value of the shares that vest, and the ESPP discount. The market gain beyond
// the discount does not belong — that is a position in shares whose value the
// market decides, and putting it in a pay figure would be counting a hope as a
// salary.

const KEY = "total";

/**
 * Quello che il tasto mette nel browser: il campo di questa scheda, e basta.
 *
 * È uno solo — la percentuale del bonus — e per un po' non l'ha salvato
 * nessuno: le altre due schede salvano i campi che mostrano, e questa era
 * l'unica delle tre senza il tasto. Chi scriveva il suo 12% se lo ritrovava a
 * zero al ricaricamento, senza che niente lo dicesse.
 *
 * Lo stipendio e le altre righe qui sotto non ci stanno apposta: questa scheda
 * le **legge**, non le modifica, e le salva la scheda che le possiede. Salvare
 * anche loro vorrebbe dire due sorgenti per lo stesso numero, e quella che
 * vince dipenderebbe dall'ordine in cui le schede si montano.
 */
interface TotalState {
  bonusPct: number;
  /**
   * Written only when a year has multipliers, so a save made before the field
   * existed does not look unsaved the moment the page loads.
   */
  bonusYears?: BonusYear[];
}

interface Row {
  year: number;
  salary: number;
  bonus: number;
  rsu: number;
  espp: number;
  gross: number;
  net: number;
  rate: number;
}

export default function TotalReward() {
  const {
    t,
    lang,
    regime,
    salary,
    bonusPct,
    setBonusPct,
    bonusYears,
    setBonusYears,
    esppPct,
    esppChanges,
    esppSalaryLocks,
    grants,
    horizonYears,
  } = useStore();
  const today = todayISO();
  const [quote, setQuote] = useState<Quote | null>(null);

  const [saved, setSaved] = useState(() => read<TotalState>(KEY));
  const s0 = saved?.data;
  const canSave = useMemo(() => available(), []);

  // Il salvataggio si rimette nel modello condiviso una volta sola, al
  // montaggio: dopo comanda quello che scrivi.
  const restored = useRef(false);
  useEffect(() => {
    if (restored.current || !s0) return;
    restored.current = true;
    if (typeof s0.bonusPct === "number") setBonusPct(s0.bonusPct);
    if (Array.isArray(s0.bonusYears)) setBonusYears(normaliseBonusYears(s0.bonusYears));
  }, [s0, setBonusPct, setBonusYears]);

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

  // The package is counted in calendar years, the current one included and
  // **whole**: from 1 January, not from today.
  //
  // The RSU tab looks ahead and drops what has already vested, which is right
  // for "what is still coming". Here it was wrong: once November's vest had
  // gone, 2026 had nothing left to come and vanished from the table, while its
  // salary and bonus were still being paid. A year's pay does not shrink as
  // the year goes by.
  const firstYear = Number(today.slice(0, 4));
  const years = useMemo(
    () => Array.from({ length: Math.round(horizonYears) + 1 }, (_, k) => firstYear + k),
    [firstYear, horizonYears]
  );
  const projection = useMemo(
    () =>
      project(
        {
          grants: resolved,
          price,
          fxRate: fx,
          salary,
          today: `${firstYear}-01-01`,
          horizonYears,
          calendar: VESTING_CALENDAR,
          dividends,
        },
        regime
      ),
    [resolved, price, fx, salary, firstYear, horizonYears, regime]
  );

  // What one share was worth as income. A vest already behind us is a fact:
  // it was taxed at the plan's fair market value on its day, converted at that
  // day's rate, and today's price has nothing to say about it. One still to
  // come can only be priced at today's, like everywhere else in the tool.
  const vestEur = useMemo(() => {
    const now = fx > 0 ? price / fx : 0;
    return (date: string) => {
      if (date > today) return now;
      const fmv = fmvAt(date, quote)?.price ?? price;
      const rate = historyAt(date)?.eurusd ?? fx;
      return rate > 0 ? fmv / rate : now;
    };
  }, [price, fx, today, quote]);

  // The ESPP discount year by year: the two purchases that fall in each year,
  // each window with the percentages of its own payslips. The reference and
  // purchase prices are the ones available now — a future window cannot have
  // a real close, so this is the flat-price case, which is also the honest
  // floor.
  //
  // Per year and no longer one figure for all of them: a percentage changed in
  // November 2026 leaves 2026's two purchases as they were, touches April 2027
  // for five payslips out of seven and everything after it in full. Without
  // changes every year is the same number it was, two equal windows.
  const esppByYear = useMemo(
    () =>
      new Map(
        years.map((year) => [
          year,
          esppDiscountForYear(
            {
              salary,
              pct: esppPct,
              changes: esppChanges,
              salaryLocks: esppSalaryLocks,
              year,
              plan: ESPP_PLAN,
              price,
              fxRate: fx,
              payPeriods: regime.payPeriods,
            },
            regimeForYear(regime, year)
          ),
        ])
      ),
    [years, salary, esppPct, esppChanges, esppSalaryLocks, price, fx, regime]
  );
  // "15% → 11%": the percentages in the order they apply, so the line reads
  // the same story the ESPP tab tells.
  const esppPcts = [esppPct, ...[...esppChanges].sort((a, b) => a.from.localeCompare(b.from)).map((c) => c.pct)]
    .filter((p, k, all) => k === 0 || p !== all[k - 1])
    .map((p) => `${num(p, lang, 0)}%`)
    .join(" → ");

  const rows = useMemo<Row[]>(() => {
    const byYear = new Map(projection.years.map((y) => [y.year, y]));
    // Every year of the horizon gets a row, vests or not: a year with no
    // shares still has a salary, and leaving it out read as a year off.
    return years.map((year) => {
      const rsu = (byYear.get(year)?.tranches ?? []).reduce((s, t) => s + t.units * vestEur(t.date), 0);
      const esppYear = esppByYear.get(year) ?? 0;
      // The target, times the multipliers of that year's review when known.
      const bonus = (salary * bonusPctFor(bonusPct, bonusYears, year)) / 100;
      const gross = salary + bonus + rsu + esppYear;
      // One calculation on the whole year, not four separate ones: the rate the
      // RSUs pay depends on the bonus being there, which is the entire reason
      // this table cannot be four columns added up afterwards. And with that
      // year's brackets — 2027 has its own.
      const net = grossToNet({ salary: gross }, regimeForYear(regime, year)).net;
      return {
        year,
        salary,
        bonus,
        rsu,
        espp: esppYear,
        gross,
        net,
        rate: gross > 0 ? (gross - net) / gross : 0,
      };
    });
  }, [projection, years, salary, bonusPct, bonusYears, esppByYear, regime, vestEur]);

  const totals = rows.reduce(
    (a, r) => ({
      gross: a.gross + r.gross,
      net: a.net + r.net,
      variable: a.variable + r.bonus + r.rsu + r.espp,
    }),
    { gross: 0, net: 0, variable: 0 }
  );

  const state: TotalState = { bonusPct, ...(bonusYears.length ? { bonusYears } : {}) };
  const factorLabel: Record<BonusFactor, string> = {
    company: t.total.factorCompany,
    personal: t.total.factorPersonal,
    proRata: t.total.factorProRata,
  };
  const dirty = JSON.stringify(state) !== JSON.stringify(saved?.data ?? null);

  return (
    <div className="tool">
      <div className="panel">
        <Card>
          <h2>{t.total.title}</h2>
          <p className="note">{t.total.intro}</p>
          <NumField
            lang={lang}
            label={t.total.bonus}
            suffix="%"
            dec={1}
            value={bonusPct}
            onChange={(v) => setBonusPct(Math.max(0, Math.min(100, v)))}
            hint={t.total.bonusHint(eur0((salary * bonusPct) / 100, lang))}
            info={
              <Info label={t.common.whatIsThis}>
                <p>{t.total.bonusWhy}</p>
              </Info>
            }
          />

          {/* One row per year of the table, each at the target until its
              review's multipliers are typed: a review pays target × company ×
              personal × pro rata, and one percentage for every year cannot
              say that. The same shape as the RSU table on the other tab. */}
          <h4 style={{ margin: "16px 0 4px", fontSize: "var(--t-13)" }}>{t.total.bonusYearsTitle}</h4>
          <p className="hint" style={{ marginTop: 0 }}>
            {t.total.bonusYearsHint}
          </p>
          {years.map((year) => {
            const row = bonusYears.find((y) => y.year === year);
            const yearPct = bonusPctFor(bonusPct, bonusYears, year);
            const amount = eur0((salary * yearPct) / 100, lang);
            const factors = BONUS_FACTORS.filter((k) => row?.[k] !== undefined).map((k) => num(row![k]!, lang, 2));
            return (
              <div key={year} className="bonus-year">
                <div className="bonus-year-head">
                  <strong>{year}</strong>
                  <span className="hint">
                    {bonusFactor(row) === 1
                      ? t.total.bonusAtTarget(`${num(bonusPct, lang, 1)}%`, amount)
                      : t.total.bonusAdjusted(
                          [`${num(bonusPct, lang, 1)}%`, ...factors].join(" × "),
                          `${num(yearPct, lang, 2)}%`,
                          amount
                        )}
                  </span>
                </div>
                <div className="bonus-factors">
                  {BONUS_FACTORS.map((k) => (
                    <NumField
                      key={k}
                      lang={lang}
                      label={factorLabel[k]}
                      suffix="×"
                      dec={2}
                      value={row?.[k] ?? 1}
                      onChange={(v) => setBonusYears((ys) => setBonusFactor(ys, year, k, v))}
                    />
                  ))}
                </div>
              </div>
            );
          })}
          <ul className="lines" style={{ marginTop: 16 }}>
            <Line name={t.common.salary} value={eur0(salary, lang)} />
            <Line name={t.espp.contribution} value={esppPcts} />
            <Line name={t.rsu.grants} value={num(grants.length, lang, 0)} />
          </ul>
          <p className="hint" style={{ marginTop: 12 }}>
            {t.total.rsuNote}
          </p>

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
        <div className="summary">
          <Card>
            <Answer
              items={[
                { name: t.total.answerGross(years[0], years[years.length - 1]), value: eur0(totals.gross, lang) },
                { name: t.total.answerNet(years[0], years[years.length - 1]), value: eur0(totals.net, lang) },
              ]}
            />
            <p className="note" style={{ marginTop: 14 }}>
              {t.total.variableShare(pct(totals.gross > 0 ? totals.variable / totals.gross : 0, lang, 0))}
            </p>
            <p className="hint">{t.total.variableHint}</p>
          </Card>
        </div>

        <div className="detail">
          <Card>
            <h2>{t.total.title}</h2>
            <div className="scroll-x">
              <table className="tbl">
                <thead>
                  <tr>
                    <th>{t.total.colYear}</th>
                    <th className="r optional-phone">{t.total.colSalary}</th>
                    <th className="r optional-phone">{t.total.colBonus}</th>
                    <th className="r">{t.total.colRsu}</th>
                    <th className="r optional">{t.total.colEspp}</th>
                    <th className="r">{t.total.colGross}</th>
                    <th className="r optional">{t.total.colRate}</th>
                    <th className="r">{t.total.colNet}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.year}>
                      <td style={{ fontWeight: 660 }}>{r.year}</td>
                      <td className="r optional-phone">{eur0(r.salary, lang)}</td>
                      <td className="r optional-phone">{eur0(r.bonus, lang)}</td>
                      <td className="r">{eur0(r.rsu, lang)}</td>
                      <td className="r optional">{eur0(r.espp, lang)}</td>
                      <td className="r">{eur0(r.gross, lang)}</td>
                      <td className="r optional neg">{pct(r.rate, lang)}</td>
                      <td className="r" style={{ fontWeight: 660, fontSize: "var(--t-20)" }}>
                        {eur0(r.net, lang)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ul className="lines" style={{ marginTop: 14 }}>
              <Line name={`${t.total.totalRow} · ${t.total.colGross}`} value={eur0(totals.gross, lang)} sum />
              <Line name={`${t.total.totalRow} · ${t.total.colNet}`} value={eur0(totals.net, lang)} sum />
            </ul>
            <p className="hint" style={{ marginTop: 12 }}>
              {t.total.rateNote}
            </p>
            <p className="hint" style={{ marginTop: 8 }}>
              {t.total.esppNote}
            </p>
          </Card>
        </div>
      </div>
    </div>
  );
}
