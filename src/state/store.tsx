import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { DICTIONARIES, initialLang, type Dict, type Lang } from "../i18n/index.ts";
import { DEFAULT_REGIME, type TaxRegime } from "../lib/tax.ts";
import { DEFAULT_BONUS_PCT, DEFAULT_ESPP_PCT, DEFAULT_SALARY } from "../lib/meta.ts";
import type { EsppChange, EsppSalaryLock } from "../lib/espp.ts";
import type { BonusYear } from "../lib/bonus.ts";
import {
  expandAnnual,
  initialAnnual,
  initialOneOff,
  type AnnualPlan,
  type GrantInput,
} from "../lib/rsu.ts";
import { todayISO } from "../lib/format.ts";

export type Theme = "light" | "dark" | "auto";

// The state that survives a reload: language, theme and the tax regime, which
// once tuned to your own town you have no desire to tune again.
//
// Only **preferences** land here, never an amount. Personal numbers — salary,
// grants, percentages — live elsewhere (`src/lib/storage.ts`) and are written
// only by the explicit button in each tool, because a preference can be
// remembered without asking and a piece of data cannot.
//
// The description of your own pay is the exception, and only halfway. The
// salary, the cash bonus, the ESPP percentage and the RSU grants are shared
// across the tabs **in memory**: it is one person's package seen three ways,
// and typing the salary into three screens is three chances to type it
// differently. It is also what makes the walkthrough worth anything — the two
// or three answers it collects land here and every tab is already filled in.
//
// They are deliberately NOT written to localStorage. That would persist amounts
// without being asked, which is exactly the promise the disclaimer makes at the
// top of the page. A reload forgets them unless a tool's save button was used.

const THEME_KEY = "btr:theme";
const LANG_KEY = "btr:lang";
const REGIME_KEY = "btr:regime";

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? ({ ...fallback, ...JSON.parse(raw) } as T) : fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, typeof value === "string" ? value : JSON.stringify(value));
  } catch {
    /* quota full or storage denied: the page works anyway */
  }
}

interface Store {
  lang: Lang;
  /** shared across the tabs, in memory only */
  salary: number;
  setSalary: (v: number) => void;
  /** the cash bonus, as a percentage of salary */
  bonusPct: number;
  setBonusPct: (v: number) => void;
  /** the years whose cash bonus is not the target: the review's multipliers */
  bonusYears: BonusYear[];
  setBonusYears: Dispatch<SetStateAction<BonusYear[]>>;
  /** the share of pay put into the ESPP, before the first change below */
  esppPct: number;
  setEsppPct: (v: number) => void;
  /**
   * "From this month, this much": the percentage changed along the way.
   * Shared for the same reason as the percentage — the calendar and the total
   * reward have to deduct what the ESPP tab says, payslip by payslip.
   */
  esppChanges: EsppChange[];
  setEsppChanges: Dispatch<SetStateAction<EsppChange[]>>;
  /**
   * The windows whose deductions run on the salary they opened with rather
   * than today's: a raise in the middle of a window does not move them. Shared
   * so the calendar and the total reward deduct what the ESPP tab says, and
   * kept apart from `salary`, which stays the one the tax is worked out on.
   */
  esppSalaryLocks: EsppSalaryLock[];
  setEsppSalaryLocks: Dispatch<SetStateAction<EsppSalaryLock[]>>;
  /**
   * Which window you are buying in (its purchase day) and when you joined the
   * plan. Shared because the calendar has to read the same two answers: a
   * calendar whose ESPP numbers disagreed with the ESPP tab would be worse
   * than no calendar. `null` means "whatever the plan says by default".
   */
  esppPurchase: string | null;
  setEsppPurchase: (v: string | null) => void;
  esppEnrolled: string | null;
  setEsppEnrolled: (v: string | null) => void;
  /**
   * Le assegnazioni una tantum: il welcome grant, una retention. Sono successe
   * una volta, in una data, e nessuna regola le descrive.
   */
  oneOff: GrantInput[];
  setOneOff: Dispatch<SetStateAction<GrantInput[]>>;
  /** La regola dell'assegnazione annuale, con gli anni in cui è cambiata. */
  annual: AnnualPlan;
  setAnnual: Dispatch<SetStateAction<AnnualPlan>>;
  /**
   * Tutte le assegnazioni, la regola srotolata negli anni che tocca.
   *
   * È **derivata**, e per questo non ha un setter: chi la modificasse
   * scriverebbe una cosa che il prossimo render ricalcola e butta via. È
   * quello che leggono il grafico, il total reward e il calendario, che della
   * regola non hanno bisogno di sapere niente.
   */
  grants: GrantInput[];
  horizonYears: number;
  setHorizonYears: (v: number) => void;
  setLang: (l: Lang) => void;
  t: Dict;
  theme: Theme;
  setTheme: (v: Theme) => void;
  regime: TaxRegime;
  setRegime: (r: TaxRegime) => void;
  resetRegime: () => void;
}

const ctx = createContext<Store | null>(null);

function initialTheme(): Theme {
  try {
    const v = localStorage.getItem(THEME_KEY);
    if (v === "light" || v === "dark" || v === "auto") return v;
  } catch {
    /* ignore */
  }
  return "auto";
}

export function Provider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(() => initialLang());
  const [theme, setThemeState] = useState<Theme>(initialTheme);
  const [regime, setRegimeState] = useState<TaxRegime>(() => read(REGIME_KEY, DEFAULT_REGIME));
  const [salary, setSalary] = useState(DEFAULT_SALARY);
  const [bonusPct, setBonusPct] = useState(DEFAULT_BONUS_PCT);
  const [bonusYears, setBonusYears] = useState<BonusYear[]>([]);
  const [esppPct, setEsppPct] = useState(DEFAULT_ESPP_PCT);
  const [esppChanges, setEsppChanges] = useState<EsppChange[]>([]);
  const [esppSalaryLocks, setEsppSalaryLocks] = useState<EsppSalaryLock[]>([]);
  const [esppPurchase, setEsppPurchase] = useState<string | null>(null);
  const [esppEnrolled, setEsppEnrolled] = useState<string | null>(null);
  const [oneOff, setOneOff] = useState<GrantInput[]>(() => initialOneOff(todayISO()));
  const [annual, setAnnual] = useState<AnnualPlan>(() => initialAnnual(todayISO()));
  const [horizonYears, setHorizonYears] = useState(3);

  // La regola si srotola fino in fondo alla finestra: un'assegnazione fatta
  // dopo non può vestire dentro, e una fatta prima vesta ancora. Spostando
  // l'orizzonte da tre a cinque anni gli ultimi due anni compaiono da soli —
  // prima non c'erano, e il grafico mostrava un pacchetto che si ferma.
  const grants = useMemo(
    () => [...oneOff, ...expandAnnual(annual, Number(todayISO().slice(0, 4)) + horizonYears)],
    [oneOff, annual, horizonYears]
  );

  const setLang = useCallback((l: Lang) => {
    setLangState(l);
    write(LANG_KEY, l);
    document.documentElement.lang = l;
  }, []);

  const setTheme = useCallback((v: Theme) => {
    setThemeState(v);
    write(THEME_KEY, v);
  }, []);

  const setRegime = useCallback((r: TaxRegime) => {
    setRegimeState(r);
    write(REGIME_KEY, r);
  }, []);

  const resetRegime = useCallback(() => {
    setRegimeState(DEFAULT_REGIME);
    write(REGIME_KEY, DEFAULT_REGIME);
  }, []);

  // The theme is applied on the root element: "auto" writes nothing and lets
  // the media query answer, so following the system stays the real default
  // rather than a copy of the system's state at first load.
  useEffect(() => {
    const root = document.documentElement;
    if (theme === "auto") root.removeAttribute("data-theme");
    else root.setAttribute("data-theme", theme);
  }, [theme]);

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  const value = useMemo<Store>(
    () => ({
      lang,
      setLang,
      t: DICTIONARIES[lang],
      theme,
      setTheme,
      regime,
      setRegime,
      resetRegime,
      salary,
      setSalary,
      bonusPct,
      setBonusPct,
      bonusYears,
      setBonusYears,
      esppPct,
      setEsppPct,
      esppChanges,
      setEsppChanges,
      esppSalaryLocks,
      setEsppSalaryLocks,
      esppPurchase,
      setEsppPurchase,
      esppEnrolled,
      setEsppEnrolled,
      oneOff,
      setOneOff,
      annual,
      setAnnual,
      grants,
      horizonYears,
      setHorizonYears,
    }),
    [
      lang,
      setLang,
      theme,
      setTheme,
      regime,
      setRegime,
      resetRegime,
      salary,
      bonusPct,
      bonusYears,
      esppPct,
      esppChanges,
      esppSalaryLocks,
      esppPurchase,
      esppEnrolled,
      oneOff,
      annual,
      grants,
      horizonYears,
    ]
  );

  return <ctx.Provider value={value}>{children}</ctx.Provider>;
}

export function useStore(): Store {
  const v = useContext(ctx);
  if (!v) throw new Error("useStore used outside the Provider");
  return v;
}
