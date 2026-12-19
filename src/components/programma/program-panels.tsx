"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { ParticipationList } from "@/components/home/participation-list";
import { Row, RowList, TextAction } from "@/components/ui-10/row";
import { SideSheet } from "@/components/ui-10/side-sheet";
import { Button } from "@/components/ui/button";
import { formatEuro, formatInteger, measuredSourceText } from "@/lib/use-cases/format";
import { keepTogether } from "@/lib/use-cases/line-breaks";
import { quarterLabel } from "@/lib/use-cases/quarter";
import { monthLabel, monthLongLabel } from "@/lib/use-cases/value-calc";
import { HOME_TEXT } from "@/lib/home/text";
import type { Scenario } from "@/lib/programma/curve";
import { REVIEW_RATIO } from "@/lib/programma/figures";
import {
  GAP_TEXT,
  PILLAR_HOW,
  PILLAR_TEXT,
  PROGRAM_TEXT,
  formatHours,
  formatPct,
  kpiValueText,
  longDate,
  maintenanceText,
  nextStepText,
  rateNoteText,
  readinessPillarText,
  salChangeText,
  signedEuro,
  signedInteger,
} from "@/lib/programma/text";
import type { Participation } from "@/lib/portfolio/participation";
import type { ProgramView, ViewCard } from "@/lib/programma/view";
import type { PendingValueTotal } from "@/lib/use-cases/views";
import { cn } from "@/lib/utils";
import { AsksEditor, CaseDevControl, CloseSalButton, CustomKpiForm, FactAsk, FactsEditor, KeyResultEditor, KpiCatalog, KpiEditor, LsCostsForm, WeightsForm } from "./program-forms";
import { ValueCostChart, breakevenText } from "./value-cost-chart";

const T = PROGRAM_TEXT;
const H = HOME_TEXT;

/**
 * I pannelli della Home dei revisori (rilascio 10; prima della pagina «Programma», rilascio 7), per `?apri=`. (Ondata
 * 6b, audit §3.27, F-156) I quattordici di prima diventano dodici: «Valore già in uso» (`in-uso`) e la fase «In uso»
 * (`in_uso`) erano quasi uguali, «Formazione» (`formazione`) e «Persone» (`persone`) lo stesso pannello con due titoli.
 * Gli indirizzi di prima restano tutti (`PROGRAM_PANEL_ALIASES`: `?apri=in-uso` e `?apri=formazione` aprono il pannello
 * unito; la campanella apre `?apri=rivedere`). In più «Tutti i numeri» (i quattro risultati e la curva), «Iniziative»
 * (la tabella) e «Impostazioni del programma» (dipendenti e ricavo; per Lateral Space canone, percentuale di sviluppo,
 * sviluppo per caso e pesi dell'indice, prima sparsi in quattro pannelli).
 */
export const PROGRAM_PANELS = [
  "valore",
  "dipendente",
  "indice",
  "curva",
  "in_uso",
  "in_realizzazione",
  "da_avviare",
  "supporto",
  "rivedere",
  "persone",
  "obiettivi",
  "sal",
  "numeri",
  "iniziative",
  "impostazioni",
] as const;
export type ProgramPanel = (typeof PROGRAM_PANELS)[number];

/** I dodici pannelli del Programma dopo l'unione (i tre della Home sono a parte): per i test e per chi li conta. */
export const PROGRAM_CORE_PANELS: readonly ProgramPanel[] = Object.freeze(PROGRAM_PANELS.filter((p) => p !== "numeri" && p !== "iniziative" && p !== "impostazioni"));

/**
 * I nomi che portano a un pannello di oggi: `?apri=scenari` è la curva con gli scenari (§2.4); (ondata 6b) i due
 * pannelli uniti, `?apri=in-uso` e `?apri=formazione`, aprono quello in cui sono entrati.
 */
export const PROGRAM_PANEL_ALIASES: Readonly<Record<string, ProgramPanel>> = Object.freeze({ scenari: "curva", "in-uso": "in_uso", formazione: "persone" });

export function isProgramPanel(value: string | null | undefined): value is ProgramPanel {
  return typeof value === "string" && (PROGRAM_PANELS as readonly string[]).includes(value);
}

/** Il pannello di un valore di `?apri=`, con gli alias; null per un valore sconosciuto (il pannello resta chiuso). */
export function programPanelOf(value: string | null | undefined): ProgramPanel | null {
  if (isProgramPanel(value)) return value;
  return typeof value === "string" && Object.hasOwn(PROGRAM_PANEL_ALIASES, value) ? PROGRAM_PANEL_ALIASES[value] : null;
}

const PANEL_TITLE: Record<ProgramPanel, string> = {
  valore: T.estimated,
  dipendente: T.perEmployee,
  indice: T.index,
  curva: T.chart,
  in_uso: T.stage.in_uso,
  in_realizzazione: T.stage.in_realizzazione,
  da_avviare: T.stage.da_avviare,
  supporto: T.support,
  rivedere: "Use case da rivedere",
  persone: H.rows.people,
  obiettivi: H.rows.goals,
  sal: H.rows.sal,
  numeri: H.panels.numbers,
  iniziative: H.panels.initiatives,
  impostazioni: H.panels.settings,
};

/** Il titolo di un pannello, per i test e per chi lo apre. */
export function programPanelTitle(panel: ProgramPanel): string {
  return PANEL_TITLE[panel];
}

type Open = (panel: ProgramPanel) => void;

/**
 * (Rilascio 10, §3.4) Quello che la Home dà ai pannelli oltre al Programma, prima sulla Panoramica di «Use case»: il
 * valore da misurare all'anno («Tutti i numeri») e «Chi propone, per area» («Persone»). Solo ai revisori, come la Home.
 */
export interface ProgramPanelExtras {
  pendingValue?: PendingValueTotal | null;
  participation?: Participation | null;
}

function Section({ title, children, className }: { title?: string; children: ReactNode; className?: string }) {
  return (
    <section className={cn("space-y-2", className)}>
      {title ? <h3 className="text-sm font-semibold">{title}</h3> : null}
      {children}
    </section>
  );
}

function Pairs({ rows }: { rows: Array<[string, ReactNode]> }) {
  return (
    <dl className="divide-y rounded-lg border text-sm">
      {rows.map(([k, v]) => (
        <div key={k} className="flex items-baseline justify-between gap-3 px-3 py-2">
          <dt className="text-muted-foreground">{k}</dt>
          <dd className="text-right font-medium tabular-nums">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** L'andamento ai mesi fotografati, dal più recente: solo con almeno due mesi. */
function Trend({ rows }: { rows: Array<[string, string]> }) {
  if (rows.length < 2) return null;
  return (
    <Section title="Andamento">
      <Pairs rows={[...rows].reverse().map(([period, text]) => [monthLongLabel(period), text] as [string, ReactNode])} />
    </Section>
  );
}

function Source({ children }: { children: ReactNode }) {
  return <p className="text-xs text-muted-foreground">{children}</p>;
}

/** «1,5»: euro di valore per euro di mantenimento. */
function formatRatio(n: number): string {
  return n.toLocaleString("it-IT", { maximumFractionDigits: 1 });
}

/** «+12.000 € dal SAL del 3 novembre»: il cambiamento dall'ultimo SAL; null il giorno del SAL o senza SAL. */
function deltaOf(now: number | null, then: number | null | undefined, kind: "euro" | "int", on: string | undefined): string | null {
  if (now === null || then === null || then === undefined || !on) return null;
  const diff = now - then;
  if (Math.round(diff) === 0) return null;
  return `${kind === "euro" ? signedEuro(diff) : signedInteger(diff)} ${T.sinceSal(on)}`;
}

/** Le parti di un fatto, senza quelle vuote: «412.000 € · su 20 use case». */
const joinFact = (...parts: Array<string | null | undefined | false>) => parts.filter(Boolean).join(" · ");

/**
 * (8.3b) Da dove viene il valore di uno use case e il suo mantenimento: «Misurato in esercizio · media di gennaio–marzo × 12
 * · confermato il 03/04», o (B6b) per uno use case con l'agente al lavoro, dove una misura può arrivare, «Stimato · nessuna
 * misura confermata»; poi, con l'esercizio, «Mantenimento: il più alto tra la stima (…) e il costo misurato delle
 * esecuzioni (…).».
 */
function CardProvenance({ card }: { card: ViewCard }) {
  const source = card.measured || card.atWork ? measuredSourceText(card.measured) : null;
  const maintenance = card.maintenance ? maintenanceText(card.maintenance, { runningNow: card.runningNow }) : null;
  if (!source && !maintenance) return null;
  return (
    <div data-slot="card-provenance" className="space-y-0.5 text-xs text-muted-foreground">
      {source ? <p data-measured={card.measured ? "true" : "false"}>{keepTogether(source)}</p> : null}
      {maintenance ? <p data-slot="card-maintenance">{keepTogether(maintenance)}</p> : null}
    </div>
  );
}

/**
 * La riga di uno use case nei pannelli: codice e titolo che aprono la scheda, poi le cifre su colonne separate. (Ondata
 * 6b) Lo sviluppo di Lateral Space del singolo use case si cambia in «Impostazioni del programma». (8.3b) Sotto, da dove
 * viene il valore e il mantenimento (`CardProvenance`).
 */
function CardRow({ card, view }: { card: ViewCard; view: ProgramView }) {
  return (
    <li className="space-y-1.5 px-3 py-2.5">
      <Link href={card.href} className="block text-sm font-medium break-words hover:underline">
        {card.code ? <span className="mr-1 font-mono text-xs text-muted-foreground">{card.code}</span> : null}
        {card.title}
      </Link>
      <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-xs text-muted-foreground tabular-nums sm:grid-cols-4">
        <span>
          {T.colValue}: <span className="text-foreground">{formatEuro(card.value)}</span>
        </span>
        <span>
          {T.colOneoff}: <span className="text-foreground">{formatEuro(card.oneoff)}</span>
          {card.lsDev > 0 ? ` (di cui Lateral Space ${formatEuro(card.lsDev)})` : ""}
        </span>
        <span>
          {T.colRun}: <span className="text-foreground">{formatEuro(card.run)}</span>
        </span>
        {card.stage === "in_uso" ? (
          card.run > 0 ? (
            <span>
              {formatRatio(card.value / card.run)} € per euro di mantenimento
              {card.value / card.run < REVIEW_RATIO ? <span className="ml-1 font-medium text-foreground">· da rivedere</span> : null}
            </span>
          ) : (
            <span />
          )
        ) : (
          <span>In uso da {monthLabel(card.goLiveMonth)}</span>
        )}
        {view.ls && card.supportYear > 0 ? (
          <span>
            {"Supporto all'anno: "}
            <span className="text-foreground">{formatEuro(card.supportYear)}</span>
          </span>
        ) : null}
      </div>
      <CardProvenance card={card} />
    </li>
  );
}

/** (Ondata 6b) Dove si cambiano i costi di Lateral Space, a chi li cambia: un tocco, al posto dei moduli di prima. */
function SettingsLink({ view, open }: { view: ProgramView; open?: Open }) {
  if (!view.ls || !open) return null;
  return (
    <TextAction onClick={() => open("impostazioni")} opensPanel>
      {H.panels.settings}
    </TextAction>
  );
}

function StagePanel({ view, stage, open }: { view: ProgramView; stage: "in_uso" | "in_realizzazione" | "da_avviare"; open?: Open }) {
  const row = view.initiatives.find((r) => r.stage === stage);
  if (!row) return <p className="text-sm text-muted-foreground">Nessuno use case.</p>;
  // (8.3b) Il valore misurato e i costi delle esecuzioni: la media dei mesi confermati e il cambio, una volta per pannello.
  const measured = row.cards.some((c) => c.measured);
  const measuredRuns = row.cards.some((c) => c.maintenance != null && c.maintenance.measuredEurYear !== null);
  const groups =
    stage === "da_avviare"
      ? [...new Set(row.cards.map((c) => c.quarter ?? ""))].sort((a, b) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b))).map((q) => ({ label: q ? quarterLabel(q) : "Più avanti", cards: row.cards.filter((c) => (c.quarter ?? "") === q) }))
      : [{ label: null, cards: row.cards }];
  return (
    <div className="space-y-4">
      <Pairs
        rows={[
          ["Use case", formatInteger(row.count)],
          [T.colValue, formatEuro(row.value)],
          [T.colOneoff, formatEuro(row.oneoff)],
          [T.colRun, formatEuro(row.run)],
          ...(stage === "in_uso" && view.results.measuredInUse > 0 ? ([[T.measuredInUse, formatEuro(view.results.measuredInUse)]] as Array<[string, ReactNode]>) : []),
          ...(row.lsDev > 0 ? ([["Di cui sviluppo Lateral Space", formatEuro(row.lsDev)]] as Array<[string, ReactNode]>) : []),
        ]}
      />
      {groups.map((g) => (
        <Section key={g.label ?? "tutti"} title={g.label ? `${g.label} · ${formatInteger(g.cards.length)}` : undefined}>
          <ul className="divide-y rounded-lg border">
            {g.cards.map((c) => (
              <CardRow key={c.id} card={c} view={view} />
            ))}
          </ul>
        </Section>
      ))}
      <Source>Valore e costi dalle schede degli use case. Il costo di realizzazione conta per gli use case da costruire.</Source>
      {measured ? <Source>{T.measuredNote}</Source> : null}
      {measuredRuns && view.exercise ? <Source>{rateNoteText(view.exercise.rate)}</Source> : null}
      <SettingsLink view={view} open={open} />
    </div>
  );
}

function CurvePanel({ view }: { view: ProgramView }) {
  const [scenario, setScenario] = useState<Scenario>("base");
  const curve = view.curve[scenario];
  const c = view.costs;
  const rows = curve.monthly.map((m, i) => ({ ...m, valueCum: curve.value[i + 1], costCum: curve.cost[i + 1], future: i >= curve.today }));
  return (
    <div className="space-y-5">
      <div role="radiogroup" aria-label="Scenario" className="inline-flex rounded-lg border p-0.5">
        {(["prudente", "base", "ambizioso"] as const).map((s) => (
          <button
            key={s}
            type="button"
            role="radio"
            aria-checked={scenario === s}
            onClick={() => setScenario(s)}
            className={cn("min-h-11 rounded-md px-3 text-sm sm:min-h-7", scenario === s ? "bg-muted font-medium" : "text-muted-foreground")}
          >
            {s === "prudente" ? "Prudente" : s === "base" ? "Base" : "Ambizioso"}
          </button>
        ))}
      </div>
      <Source>{scenario === "base" ? "Il valore stimato degli use case." : scenario === "prudente" ? "Il valore degli use case non ancora in uso al 70 %." : "Il valore degli use case non ancora in uso al 130 %."} I costi non cambiano.</Source>
      <ValueCostChart curve={curve} compact />
      <p className="text-sm font-medium">{breakevenText(curve)}</p>
      <Section title="I costi">
        <Pairs
          rows={[
            ["Fino a oggi", formatEuro(c.toDate)],
            ["Mantenimento all'anno di ciò che è in uso", formatEuro(c.runInUse)],
            ["Avvio degli use case non ancora in uso", formatEuro(c.buildPlanned)],
            ...(c.lsDev > 0 ? ([["Di cui sviluppo Lateral Space", formatEuro(c.lsDev)]] as Array<[string, ReactNode]>) : []),
            ...(c.support ? ([[T.support, `${formatEuro(c.support.monthNow)} al mese`]] as Array<[string, ReactNode]>) : []),
          ]}
        />
      </Section>
      <Section title="Mese per mese">
        <div className="max-h-80 overflow-auto rounded-lg border">
          <table className="w-full text-xs tabular-nums">
            <caption className="sr-only">Valore e costo cumulati, mese per mese</caption>
            <thead className="sticky top-0 bg-background">
              <tr className="border-b text-left text-muted-foreground">
                <th scope="col" className="px-2 py-1.5 font-medium">
                  Mese
                </th>
                <th scope="col" className="px-2 py-1.5 text-right font-medium">
                  {T.value}
                </th>
                <th scope="col" className="px-2 py-1.5 text-right font-medium">
                  {T.cost}
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.month} className={cn("border-b last:border-0", r.future && "text-muted-foreground")}>
                  <th scope="row" className="px-2 py-1 text-left font-normal">
                    {monthLabel(r.month)}
                    {r.future ? <span className="text-[11px]"> · previsione</span> : null}
                  </th>
                  <td className="px-2 py-1 text-right">{formatEuro(r.valueCum)}</td>
                  <td className="px-2 py-1 text-right">{formatEuro(r.costCum)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Source>
          {formatInteger(c.coverage.counted)} use case su {formatInteger(c.coverage.total)} hanno un valore o un costo: gli altri entrano nella curva quando li avranno.
        </Source>
      </Section>
    </div>
  );
}

function SupportPanel({ view, open }: { view: ProgramView; open?: Open }) {
  const s = view.costs.support;
  return (
    <div className="space-y-4">
      {s ? (
        <Pairs
          rows={[
            ["Al mese", formatEuro(s.monthNow)],
            ["All'anno, al ritmo di oggi", formatEuro(s.perYear)],
            ["Fino a oggi", formatEuro(s.toDate)],
            ["Periodo", s.from ? `da ${monthLongLabel(s.from)}${s.to ? ` a ${monthLongLabel(s.to)}` : ""}` : "dall'inizio"],
          ]}
        />
      ) : (
        <p className="text-sm text-muted-foreground">Nessun canone di supporto.</p>
      )}
      {view.ls ? <Source>{H.panels.settingsLsShare}</Source> : null}
      <SettingsLink view={view} open={open} />
    </div>
  );
}

function IndexPanel({ view, open }: { view: ProgramView; open?: Open }) {
  return (
    <div className="space-y-4">
      <p className="text-3xl font-semibold tabular-nums">
        {view.index.value === null ? (
          "—"
        ) : (
          <>
            {view.index.value}
            <span className="text-base font-normal text-muted-foreground">/100</span>
          </>
        )}
      </p>
      <Trend rows={view.trend.map((t) => [t.period, t.index === null ? "—" : `${Math.round(t.index)}/100`])} />
      <ul className="divide-y rounded-lg border">
        {view.index.pillars.map((p) => (
          <li key={p.pillar} className="space-y-1 px-3 py-2.5">
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-sm font-medium">{PILLAR_TEXT[p.pillar]}</span>
              <span className="text-sm tabular-nums">{p.score === null ? "—" : `${Math.round(p.score)}/100`}</span>
            </div>
            <p className="text-xs text-muted-foreground">
              {p.gap ? GAP_TEXT[p.gap] : PILLAR_HOW[p.pillar]}
              {p.source === "ai_readiness" ? " Oggi dall'AI Readiness." : p.source === "kpi" ? " Oggi dal KPI «Uso settimanale dell'AI»." : ""} Peso {p.weight}.
            </p>
          </li>
        ))}
      </ul>
      <Source>{"L'indice è la media pesata dei pilastri che contano."}</Source>
      <SettingsLink view={view} open={open} />
    </div>
  );
}

function PeoplePanel({ view, participation = null }: { view: ProgramView; participation?: Participation | null }) {
  const p = view.people;
  const byArea = participation && participation.rows.length > 0 ? participation : null;
  return (
    <div className="space-y-5">
      {p.training ? (
        <Pairs
          rows={[
            ["Persone formate", p.trainedPct !== null ? `${formatInteger(p.training.trained)} · ${formatPct(p.trainedPct)}` : formatInteger(p.training.trained)],
            ["Ore d'aula", formatHours(p.training.hours)],
            ["Sessioni tenute", formatInteger(p.training.sessions)],
            ["Esercitazioni completate", formatInteger(p.training.exercises)],
          ]}
        />
      ) : (
        <p className="text-sm text-muted-foreground">Nessuna formazione registrata.</p>
      )}
      <Section title={T.levelsLabel}>
        {p.levels ? (
          <ul className="space-y-1">
            {p.levels.bars.map((b) => (
              <li key={b.label} className="grid grid-cols-[5.5rem_minmax(0,1fr)_4.5rem] items-center gap-2 text-xs">
                <span>{b.label}</span>
                <span className="h-2 rounded-full bg-muted">
                  <span className="block h-2 rounded-full bg-uc-serie-1" style={{ width: `${Math.round(b.share * 100)}%` }} />
                </span>
                <span className="text-right tabular-nums">{formatInteger(b.count)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">{T.levelsHidden}</p>
        )}
        {p.levels ? (
          <Source>
            Solo gruppi: mai il livello di una persona. Da {formatInteger(p.levels.total)} {"risposte all'AI Readiness."}
            {p.levels.grouped ? " Livelli uniti a coppie: da solo, un livello avrebbe meno di 5 risposte." : ""}
          </Source>
        ) : null}
      </Section>
      {p.weeklyUsePct !== null ? <p className="text-sm tabular-nums">{T.weeklyUse(p.weeklyUsePct)}</p> : null}
      {p.readiness ? (
        <Section title="AI Readiness">
          <Pairs rows={[["Media", `${p.readiness.overall.toLocaleString("it-IT", { maximumFractionDigits: 1 })} su 5`], ...Object.entries(p.readiness.pillars).map(([k, v]) => [readinessPillarText(k), v === null ? "—" : v.toLocaleString("it-IT", { maximumFractionDigits: 1 })] as [string, ReactNode])]} />
        </Section>
      ) : null}
      {p.areas.length ? (
        <Section title="Prontezza per area">
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full text-xs tabular-nums">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th scope="col" className="px-2 py-1.5 font-medium">
                    Area
                  </th>
                  {Object.keys(p.areas[0].pillars).map((k) => (
                    <th key={k} scope="col" className="px-2 py-1.5 text-right font-medium">
                      {readinessPillarText(k)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {p.areas.map((a) => (
                  <tr key={a.unit} className="border-b last:border-0">
                    <th scope="row" className="px-2 py-1 text-left font-normal">
                      {a.unit}
                    </th>
                    {Object.values(a.pillars).map((v, i) => (
                      <td key={i} className="px-2 py-1 text-right">
                        {v === null ? "—" : v.toLocaleString("it-IT", { maximumFractionDigits: 1 })}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Source>{"Un'area con meno di 5 risposte non si mostra."}</Source>
        </Section>
      ) : null}
      {byArea ? (
        // (Rilascio 10) Prima in fondo alla Panoramica di «Use case»: solo numeri per area e società, mai chi propone.
        <Section title={H.contributor.byArea}>
          <ParticipationList participation={byArea} />
        </Section>
      ) : null}
    </div>
  );
}

function GoalsPanel({ view }: { view: ProgramView }) {
  const cards = view.initiatives.flatMap((r) => r.cards).map((c) => ({ id: c.id, code: c.code, title: c.title }));
  const keyResults = view.objectives.flatMap((o) => o.keyResults.map((kr) => ({ id: kr.id, title: kr.title })));
  const [open, setOpen] = useState<string | null>(null);
  const strategyHref = `/dashboard/${view.workspaceId}/strategy`;
  return (
    <div className="space-y-6">
      <Section title="Risultati chiave">
        {view.objectives.length ? (
          view.objectives.map((o) => (
            <div key={o.id} className="space-y-2">
              <p className="text-sm font-medium">
                {o.title}
                {o.timeframe ? <span className="font-normal text-muted-foreground"> · {o.timeframe}</span> : null}
              </p>
              <ul className="divide-y rounded-lg border">
                {o.keyResults.map((kr) => (
                  <li key={kr.id} className="space-y-2 px-3 py-2.5">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                      <span className="min-w-0 text-sm break-words">{kr.title}</span>
                      <span className="text-xs text-muted-foreground tabular-nums">
                        base {kpiValueText(kr.base, kr.unit)} · adesso <span className="text-foreground">{kpiValueText(kr.now, kr.unit)}</span> · obiettivo {kpiValueText(kr.target, kr.unit)}
                        {kr.progress !== null ? ` · ${Math.round(kr.progress)} %` : ""}
                      </span>
                    </div>
                    {kr.progress !== null ? (
                      <span className="block h-1.5 rounded-full bg-muted" aria-hidden>
                        <span className="block h-1.5 rounded-full bg-uc-serie-3" style={{ width: `${Math.round(kr.progress)}%` }} />
                      </span>
                    ) : null}
                    {view.viewer.canEdit ? (
                      open === kr.id ? (
                        <KeyResultEditor workspaceId={view.workspaceId} kr={kr} today={view.today} cards={cards} />
                      ) : (
                        <Button type="button" variant="ghost" size="sm" className="-ml-2 min-h-11 sm:min-h-7" onClick={() => setOpen(kr.id)}>
                          Aggiorna
                        </Button>
                      )
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ))
        ) : (
          <div className="space-y-2">
            <p className="text-sm text-muted-foreground">{T.noGoals}</p>
            <Button render={<Link href={strategyHref} />} nativeButton={false} variant="outline" size="sm" className="min-h-11 sm:min-h-8">
              {T.addInStrategy}
            </Button>
          </div>
        )}
      </Section>
      <Section title="KPI">
        {view.kpis.length ? (
          <ul className="divide-y rounded-lg border">
            {view.kpis.map((k) => (
              <li key={k.id} className="space-y-2 px-3 py-2.5">
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                  <span className="min-w-0 text-sm break-words">
                    {k.label}
                    <span className="ml-1 text-xs text-muted-foreground">{k.kind === "risultato" ? "Risultato" : "Iniziativa"}</span>
                  </span>
                  <span className="text-sm font-medium tabular-nums">{kpiValueText(k.now, k.unit)}</span>
                </div>
                <p className="text-xs text-muted-foreground">
                  {k.source === "automatico" ? "Calcolato da Unbundle." : k.source === "formula" ? (view.viewer.canEdit ? `Formula: ${k.formula}.` : "Calcolato con una formula.") : k.lastPeriod ? `${k.lastSource === "brain" ? "Automatico" : "A mano"}, ultimo valore di ${monthLongLabel(k.lastPeriod)}.` : "A mano: nessun valore ancora."}
                  {k.target !== null ? ` Obiettivo ${kpiValueText(k.target, k.unit)}.` : ""}
                  {k.broken ? " La formula usa un KPI che non c'è più." : ""}
                </p>
                {k.progress !== null ? (
                  <span className="block h-1.5 rounded-full bg-muted" aria-hidden>
                    <span className="block h-1.5 rounded-full bg-uc-serie-3" style={{ width: `${Math.round(k.progress)}%` }} />
                  </span>
                ) : null}
                {view.viewer.canEdit ? (
                  open === k.id ? (
                    <KpiEditor workspaceId={view.workspaceId} kpi={k} keyResults={keyResults} month={view.today.slice(0, 7)} />
                  ) : (
                    <Button type="button" variant="ghost" size="sm" className="-ml-2 min-h-11 sm:min-h-7" onClick={() => setOpen(k.id)}>
                      {k.source === "manuale" ? "Scrivi il valore" : T.edit}
                    </Button>
                  )
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">Nessun KPI attivo.</p>
        )}
        {view.viewer.canEdit ? (
          <div className="space-y-2 pt-2">
            <p className="text-xs font-medium">Catalogo</p>
            <KpiCatalog workspaceId={view.workspaceId} active={view.kpis} />
            <CustomKpiForm workspaceId={view.workspaceId} />
          </div>
        ) : null}
      </Section>
      {/* (Rilascio 10, §2.3) La pagina «Obiettivi» (`/strategy`) si apre da qui. */}
      {view.objectives.length ? <TextAction href={strategyHref}>{H.panels.openGoals}</TextAction> : null}
    </div>
  );
}

/** Il SAL: cosa è cambiato, i prossimi passi e le decisioni per la leadership (prima la sezione «Per il SAL»). */
function SalPanel({ view }: { view: ProgramView }) {
  return (
    <div className="space-y-5">
      {view.sal.lastOn ? (
        <Section title={T.changedSince(view.sal.lastOn)}>
          {view.sal.changes.length ? (
            <ul className="space-y-1 text-sm">
              {view.sal.changes.map((c) => (
                <li key={c.key}>{salChangeText(c)}</li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">{T.nothingChanged}</p>
          )}
        </Section>
      ) : (
        <p className="text-sm text-muted-foreground">{T.noSalYet}</p>
      )}
      <Section title={T.nextSteps}>
        {view.nextSteps.length ? (
          <ul className="space-y-1.5 text-sm">
            {view.nextSteps.map((s, i) => (
              <li key={i} className="flex gap-2">
                <span aria-hidden className="text-muted-foreground">
                  →
                </span>
                <span className="min-w-0">{nextStepText(s, view.companyName)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">{H.panels.salNothing}</p>
        )}
      </Section>
      <Section title={T.asks}>
        <AsksEditor workspaceId={view.workspaceId} asks={view.asks} canEdit={view.viewer.canEdit} />
      </Section>
      <Source>Ogni mese il sistema fotografa i numeri da solo; un SAL chiuso li fotografa quel giorno.</Source>
    </div>
  );
}

/**
 * «Tutti i numeri»: i quattro risultati, ognuno con il suo pannello, e la curva del valore e del costo. (Rilascio 10)
 * Sotto il valore stimato, il valore da misurare all'anno (prima sulla Panoramica), quando c'è.
 */
function NumbersPanel({ view, open, pendingValue = null }: { view: ProgramView; open: Open; pendingValue?: PendingValueTotal | null }) {
  // Subito dopo i dipendenti, una volta sola, la domanda sul ricavo (facoltativa).
  const [askRevenue, setAskRevenue] = useState(false);
  const r = view.results;
  const sal = view.lastSal;
  const curve = view.curve.base;
  const hasCurve = Math.max(...curve.value, ...curve.cost) > 0;
  const countedPillars = view.index.pillars.filter((p) => p.score !== null && p.weight > 0).length;
  const employees = view.company.employees;
  const perEmployeeFact =
    r.inUseCount === 0
      ? joinFact("—", T.perEmployeeLater)
      : joinFact(
          r.perEmployee === null ? "—" : formatEuro(r.perEmployee),
          deltaOf(r.perEmployee, sal?.perEmployee, "euro", sal?.on) ??
            (r.perEmployeeOfRevenuePct !== null && r.perEmployeeOfRevenuePct > 0 ? T.ofRevenue(r.perEmployeeOfRevenuePct) : employees ? `su ${formatInteger(employees)} dipendenti` : null),
        );
  return (
    <div className="space-y-6">
      <RowList label={T.results}>
        <li>
          <Row data-row="valore" title={T.estimated} fact={keepTogether(joinFact(formatEuro(r.estimated), deltaOf(r.estimated, sal?.estimated, "euro", sal?.on) ?? T.onUseCases(r.estimatedCount)))} onClick={() => open("valore")} />
        </li>
        {pendingValue ? (
          <li>
            <Row data-row="da-misurare" title={H.panels.pending} fact={keepTogether(H.panels.pendingFact(pendingValue.amountEur, pendingValue.count))} />
          </li>
        ) : null}
        <li>
          <Row
            data-row="in-uso"
            title={T.inUse}
            fact={
              <>
                {keepTogether(r.inUseCount ? joinFact(formatEuro(r.inUse), deltaOf(r.inUse, sal?.inUse, "euro", sal?.on) ?? T.onUseCases(r.inUseCount)) : joinFact(T.noneInUse, r.firstGoLive ? T.firstGoLive(r.firstGoLive) : null))}
                {/* (8.3b) La seconda riga, solo se c'è: «di cui misurato: 190.000 €». */}
                {r.inUseCount && r.measuredInUse > 0 ? (
                  <span data-slot="measured-in-use" className="block">
                    {keepTogether(T.ofWhichMeasured(r.measuredInUse))}
                  </span>
                ) : null}
              </>
            }
            onClick={() => open("in_uso")}
          />
        </li>
        <li>
          {employees && !(askRevenue && view.company.revenueEur === null) ? (
            <Row data-row="dipendente" title={T.perEmployee} fact={keepTogether(perEmployeeFact)} onClick={() => open("dipendente")} />
          ) : (
            <div data-row="dipendente" className="space-y-2 px-4 py-3">
              <p className="text-sm font-medium">{T.perEmployee}</p>
              {employees ? (
                <FactAsk workspaceId={view.workspaceId} company={view.companyName} canEdit={view.viewer.canEdit} step="ricavo" onDone={() => setAskRevenue(false)} />
              ) : (
                <FactAsk workspaceId={view.workspaceId} company={view.companyName} canEdit={view.viewer.canEdit} step="dipendenti" onEmployeesSaved={() => setAskRevenue(true)} />
              )}
            </div>
          )}
        </li>
        <li>
          <Row
            data-row="indice"
            title={T.index}
            fact={keepTogether(joinFact(view.index.value === null ? "—" : `${view.index.value}/100`, deltaOf(view.index.value, sal?.index, "int", sal?.on) ?? (countedPillars > 0 && countedPillars < 4 ? T.onPillars(countedPillars) : null)))}
            onClick={() => open("indice")}
          />
        </li>
      </RowList>
      <Section title={T.chart}>
        {hasCurve ? (
          <>
            <p className="text-sm text-muted-foreground">{breakevenText(curve, T.programBreakeven)}</p>
            <div className="rounded-xl border bg-card p-3">
              <ValueCostChart curve={curve} compact />
            </div>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">{T.noValueYet}</p>
        )}
        <TextAction onClick={() => open("curva")}>{T.chartMore}</TextAction>
      </Section>
      <Source>{T.sources}</Source>
    </div>
  );
}

/** Una riga della tabella delle iniziative: il nome, poi valore, avvio e mantenimento su colonne separate. */
function InitiativeRow({ name, sub, value, oneoff, run, onClick }: { name: string; sub: string; value: string | null; oneoff: string | null; run: string | null; onClick: () => void }) {
  const cell = (label: string, text: string | null) => (
    <span className="flex items-baseline justify-between gap-2 text-sm tabular-nums sm:block sm:text-right">
      <span className="text-xs text-muted-foreground sm:sr-only">{label}</span>
      {text === null ? (
        <span className="text-muted-foreground">
          <span aria-hidden>—</span>
          <span className="sr-only">nessuno</span>
        </span>
      ) : (
        <span>{text}</span>
      )}
    </span>
  );
  return (
    <button type="button" onClick={onClick} className="group grid min-h-11 w-full grid-cols-[minmax(0,1fr)_1rem] gap-x-3 gap-y-1 px-4 py-3 text-left outline-none hover:bg-muted/40 focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/50 sm:grid-cols-[minmax(0,1.4fr)_repeat(3,minmax(0,1fr))_1rem] sm:items-center">
      <span className="min-w-0">
        <span className="block text-sm font-medium">{name}</span>
        <span className="block text-xs text-muted-foreground">{sub}</span>
      </span>
      <span className="col-start-1 space-y-0.5 sm:contents">
        {cell(T.colValue, value)}
        {cell(T.colOneoff, oneoff)}
        {cell(T.colRun, run)}
      </span>
      <span className="col-start-2 row-start-1 self-center sm:col-start-auto sm:row-start-auto">
        <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground group-hover:text-foreground" />
      </span>
    </button>
  );
}

/** «Iniziative»: la formazione, le fasi del programma con valore e costi, il supporto, e gli use case da rivedere. */
function InitiativesPanel({ view, open }: { view: ProgramView; open: Open }) {
  const people = view.people;
  const supportRow = view.costs.support;
  const reviewNames = view.review.map((x) => x.title).join(", ");
  return (
    <div className="space-y-4">
      <div className="overflow-hidden rounded-xl border bg-card">
        <div className="hidden grid-cols-[minmax(0,1.4fr)_repeat(3,minmax(0,1fr))_1rem] gap-3 border-b px-4 py-2 text-xs text-muted-foreground sm:grid" aria-hidden>
          <span />
          <span className="text-right">{T.colValue}</span>
          <span className="text-right">{T.colOneoff}</span>
          <span className="text-right">{T.colRun}</span>
          <span />
        </div>
        <ul className="divide-y">
          {people.training ? (
            <li>
              <InitiativeRow name={T.training} sub={T.trainingLine(people.training.trained, people.training.hours)} value={null} oneoff={null} run={null} onClick={() => open("persone")} />
            </li>
          ) : null}
          {view.initiatives.map((row) => (
            <li key={row.stage}>
              <InitiativeRow
                name={T.stage[row.stage]}
                sub={row.count === 1 ? "1 use case" : `${formatInteger(row.count)} use case`}
                value={formatEuro(row.value)}
                oneoff={formatEuro(row.oneoff)}
                run={formatEuro(row.run)}
                onClick={() => open(row.stage)}
              />
            </li>
          ))}
          {supportRow ? (
            <li>
              <InitiativeRow name={T.support} sub={T.supportMonth(supportRow.monthNow)} value={null} oneoff={null} run={formatEuro(supportRow.perYear)} onClick={() => open("supporto")} />
            </li>
          ) : view.ls ? (
            <li>
              <InitiativeRow name={T.support} sub="Nessun canone impostato" value={null} oneoff={null} run={null} onClick={() => open("supporto")} />
            </li>
          ) : null}
        </ul>
      </div>
      {view.review.length ? (
        <button type="button" onClick={() => open("rivedere")} className="group flex min-h-11 w-full items-start gap-2 rounded-xl border bg-uc-giallo-bg p-3 text-left text-sm outline-none hover:bg-muted/40 focus-visible:ring-3 focus-visible:ring-ring/50" data-slot="review-alert">
          <span aria-hidden className="mt-1.5 size-2 shrink-0 rounded-full bg-uc-giallo" />
          <span className="min-w-0 flex-1">
            <b className="font-semibold">{T.review(view.review.length)}</b> · {reviewNames} {view.review.length === 1 ? T.reviewWhy : T.reviewWhyMany}
          </span>
          <ChevronRight aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground group-hover:text-foreground" />
        </button>
      ) : null}
      <Source>Valore e costi dalle schede degli use case. Il costo di realizzazione conta per gli use case da costruire.</Source>
    </div>
  );
}

/**
 * «Impostazioni del programma» (ondata 6b, audit §3.27, F-146, F-149), per chi modifica: dipendenti e ricavo; per
 * Lateral Space anche canone e percentuale di sviluppo, lo sviluppo di ogni use case e i pesi dell'indice, che prima
 * stavano in «Supporto», nei pannelli delle fasi e in «Indice».
 */
function SettingsPanel({ view }: { view: ProgramView }) {
  return (
    <div className="space-y-6">
      <Pairs
        rows={[
          ["Dipendenti", view.company.employees === null ? "—" : `${formatInteger(view.company.employees)} · ${view.company.employeesSource === "discovery" ? "dall'intervista iniziale" : "scritto a mano"}`],
          ["Ricavo dell'ultimo anno", view.company.revenueEur === null ? "—" : `${formatEuro(view.company.revenueEur)} · ${view.company.revenueSource === "discovery" ? "dall'intervista iniziale" : "scritto a mano"}`],
        ]}
      />
      {view.viewer.canEdit ? <FactsEditor view={view} /> : null}
      {view.ls ? (
        <>
          <Section title={H.panels.settingsLsCosts}>
            <Source>{H.panels.settingsLsShare}</Source>
            <LsCostsForm view={view} />
          </Section>
          {view.ls.caseDev.length ? (
            <Section title={H.panels.settingsCaseDevTitle}>
              <Source>{H.panels.settingsCaseDevHow}</Source>
              <ul className="divide-y rounded-lg border" data-slot="program-case-dev">
                {view.ls.caseDev.map((dev) => (
                  <li key={dev.id} className="space-y-1.5 px-3 py-2.5">
                    <p className="text-sm font-medium break-words">
                      {dev.code ? <span className="mr-1 font-mono text-xs text-muted-foreground">{dev.code}</span> : null}
                      {dev.title}
                    </p>
                    <CaseDevControl workspaceId={view.workspaceId} item={dev} devPct={view.ls?.devPct ?? null} />
                  </li>
                ))}
              </ul>
            </Section>
          ) : null}
          <Section title={H.panels.settingsWeights}>
            <WeightsForm workspaceId={view.workspaceId} weights={view.ls.weights} />
          </Section>
        </>
      ) : null}
    </div>
  );
}

/** Il contenuto di un pannello. */
/** Il contenuto di un pannello (esportato per le prove: il `SideSheet` vive in un portale). */
export function PanelBody({ panel, view, open, extras = {} }: { panel: ProgramPanel; view: ProgramView; open: Open; extras?: ProgramPanelExtras }) {
  const r = view.results;
  switch (panel) {
    case "valore":
      return (
        <div className="space-y-4">
          <p className="text-3xl font-semibold tabular-nums">{formatEuro(r.estimated)}</p>
          <Pairs
            rows={[
              ...view.initiatives.map((row) => [T.stage[row.stage], formatEuro(row.value)] as [string, ReactNode]),
              // (8.3b) «Valore misurato sul totale»: il misurato in esercizio più la realizzazione, e quanto viene da ognuno
              // (B6b: solo le parti che ci sono).
              ...(view.metrics.valore_misurato_pct !== null
                ? ([[T.measuredShare, view.metrics.valore_misurato_pct > 0 ? joinFact(formatPct(view.metrics.valore_misurato_pct), T.measuredSplit(view.measuredParts.esercizio, view.measuredParts.realizzazione)) : formatPct(0)]] as Array<
                    [string, ReactNode]
                  >)
                : []),
            ]}
          />
          <Trend rows={view.trend.map((t) => [t.period, t.estimated === null ? "—" : formatEuro(t.estimated)])} />
          <Source>Le cifre delle schede degli use case approvati, in realizzazione e in uso, {T.onUseCases(r.estimatedCount)}.</Source>
        </div>
      );
    case "in_uso":
      // (Ondata 6b) «Valore già in uso» e la fase «In uso» sono un pannello solo: l'andamento, poi gli use case.
      return (
        <div className="space-y-4">
          <Trend rows={view.trend.map((t) => [t.period, t.inUse === null ? "—" : formatEuro(t.inUse)])} />
          <StagePanel view={view} stage="in_uso" open={open} />
        </div>
      );
    case "dipendente":
      return (
        <div className="space-y-4">
          <p className="text-3xl font-semibold tabular-nums">{r.perEmployee === null || r.inUseCount === 0 ? "—" : formatEuro(r.perEmployee)}</p>
          <Trend rows={view.trend.map((t) => [t.period, t.perEmployee === null ? "—" : formatEuro(t.perEmployee)])} />
          <Source>{"Il valore già in uso all'anno diviso per i dipendenti."}{r.perEmployeeOfRevenuePct !== null && r.perEmployeeOfRevenuePct > 0 ? ` È ${T.ofRevenue(r.perEmployeeOfRevenuePct)}.` : ""}</Source>
          <Pairs
            rows={[
              ["Dipendenti", view.company.employees === null ? "—" : `${formatInteger(view.company.employees)} · ${view.company.employeesSource === "discovery" ? "dall'intervista iniziale" : "scritto a mano"}`],
              ["Ricavo dell'ultimo anno", view.company.revenueEur === null ? "—" : `${formatEuro(view.company.revenueEur)} · ${view.company.revenueSource === "discovery" ? "dall'intervista iniziale" : "scritto a mano"}`],
            ]}
          />
          {view.viewer.canEdit ? <FactsEditor view={view} /> : null}
        </div>
      );
    case "indice":
      return <IndexPanel view={view} open={open} />;
    case "curva":
      return <CurvePanel view={view} />;
    case "in_realizzazione":
    case "da_avviare":
      return <StagePanel view={view} stage={panel} open={open} />;
    case "supporto":
      return <SupportPanel view={view} open={open} />;
    case "persone":
      // (Ondata 6b) «Formazione» e «Persone» sono un pannello solo: formazione, livelli, AI Readiness, chi propone.
      return <PeoplePanel view={view} participation={extras.participation ?? null} />;
    case "rivedere":
      return (
        <div className="space-y-3">
          {view.review.length ? (
            <ul className="divide-y rounded-lg border">
              {view.review.map((x) => (
                <li key={x.id} className="space-y-1 px-3 py-2.5">
                  <Link href={x.href} className="text-sm font-medium hover:underline">
                    {x.code ? <span className="mr-1 font-mono text-xs text-muted-foreground">{x.code}</span> : null}
                    {x.title}
                  </Link>
                  <p className="text-xs text-muted-foreground tabular-nums">
                    {formatEuro(x.value)} {x.measured ? "all'anno, misurato in esercizio, per" : "all'anno per"} {formatEuro(x.run)} di mantenimento: {x.ratio.toLocaleString("it-IT", { maximumFractionDigits: 1 })} € per ogni euro.
                  </p>
                </li>
              ))}
            </ul>
          ) : null}
          <Source>Uno use case in uso è da rivedere se rende meno di {REVIEW_RATIO} € per ogni euro che costa tenerlo acceso.</Source>
        </div>
      );
    case "obiettivi":
      return <GoalsPanel view={view} />;
    case "sal":
      return <SalPanel view={view} />;
    case "numeri":
      return <NumbersPanel view={view} open={open} pendingValue={extras.pendingValue ?? null} />;
    case "iniziative":
      return <InitiativesPanel view={view} open={open} />;
    case "impostazioni":
      return <SettingsPanel view={view} />;
  }
}

/**
 * Il pannello aperto (`SideSheet`): a destra da 640 px, a tutto schermo al telefono; si chiude con ✕, Esc, un tocco
 * fuori o «Indietro». Il pannello del SAL ha il suo pulsante pieno, «Chiudi il SAL», a chi lo può chiudere.
 */
export function ProgramPanelSheet({
  panel,
  view,
  onOpen,
  onClose,
  extras = {},
}: {
  panel: ProgramPanel | null;
  view: ProgramView;
  onOpen: Open;
  onClose: () => void;
  extras?: ProgramPanelExtras;
}) {
  const footer =
    panel === "sal" ? (
      view.viewer.canEdit ? (
        <CloseSalButton workspaceId={view.workspaceId} filled />
      ) : (
        <p className="text-sm text-muted-foreground">{H.panels.salTurn}</p>
      )
    ) : null;
  return (
    <SideSheet open={panel !== null} onClose={onClose} title={panel ? PANEL_TITLE[panel] : ""} footer={footer}>
      {panel ? <PanelBody panel={panel} view={view} open={onOpen} extras={extras} /> : null}
      {panel ? <p className="pt-2 text-xs text-muted-foreground">Aggiornato al {longDate(view.today)}.</p> : null}
    </SideSheet>
  );
}
