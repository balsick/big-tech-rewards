import { useState } from "react";
import Header, { type Tab } from "./components/Header.tsx";
import Footer from "./components/Footer.tsx";
import Disclaimer from "./components/Disclaimer.tsx";
import EsppTool from "./components/EsppTool.tsx";
import RsuTool from "./components/RsuTool.tsx";
import TotalReward from "./components/TotalReward.tsx";
import CalendarTool from "./components/CalendarTool.tsx";
import Guided from "./components/Guided.tsx";
import { alreadySeen, type Seed } from "./lib/guided.ts";
import { useStore } from "./state/store.tsx";
import { initialAnnual, initialOneOff } from "./lib/rsu.ts";
import { todayISO } from "./lib/format.ts";

// The calendar spent its first weeks behind `?calendar=true`, reachable only by
// whoever was building it. It is a tab like the others now: the month-by-month
// view is the one that answers "what lands in my account and when", and keeping
// it behind an address nobody types meant almost nobody saw it.
const TABS: Tab[] = ["espp", "rsu", "total", "calendar"];

export default function App() {
  const { t, setSalary, setEsppPct, setEsppChanges, setOneOff, setAnnual } = useStore();
  const [tab, setTab] = useState<Tab>("espp");
  // Open on a first landing, and only then. Read once in the initialiser: in an
  // effect it would flash the page and then cover it.
  const [guided, setGuided] = useState(() => !alreadySeen());

  // The walkthrough's answers go straight into the shared model.
  //
  // They used to be passed down as a `seed` prop and applied by remounting the
  // tool with a new `key`, which worked and was a lot of machinery to make one
  // component accept new initial values. Now that the salary, the percentage
  // and the grants live in the store there is nothing to seed: the answers are
  // written where every tab already reads from, so all three are filled in and
  // not just the one you picked.
  const finish = (s: Seed) => {
    setSalary(s.salary);
    if (s.tool === "espp") {
      // The walkthrough asks for one percentage and shows its result with that
      // one alone: changes left over from before would make the tab disagree
      // with the number the walkthrough just gave.
      setEsppPct(s.percent);
      setEsppChanges([]);
    }
    else {
      // Il welcome è una cosa sola, con la sua data; il bonus è una regola che
      // si ripete. Prima erano tutti e due righe, e il secondo ne era tre.
      setOneOff(initialOneOff(todayISO(), s.welcomeUsd));
      setAnnual(initialAnnual(todayISO(), s.bonusUsd));
    }
    setTab(s.tool);
    setGuided(false);
  };

  return (
    <>
      <Header tab={tab} setTab={setTab} tabs={TABS} onGuide={() => setGuided(true)} />
      <main className="wrap">
        <Disclaimer />
        <p className="note" style={{ maxWidth: "62ch" }}>
          {t.app.intro}
        </p>
        {tab === "espp" ? (
          <EsppTool />
        ) : tab === "rsu" ? (
          <RsuTool />
        ) : tab === "calendar" ? (
          <CalendarTool />
        ) : (
          <TotalReward />
        )}
      </main>
      <Footer />
      <Guided open={guided} onClose={() => setGuided(false)} onFinish={finish} />
    </>
  );
}
