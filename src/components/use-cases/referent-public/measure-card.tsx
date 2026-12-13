"use client";

import { useId, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CONTROL_CLASS } from "@/components/uc/referente/inputs/fields";
import { cn } from "@/lib/utils";
import type { ReferentMeasureView } from "@/lib/use-cases/referent/contract";
import { waitsForPrivacy } from "@/lib/use-cases/referent/state";
import { measureCardTexts, parseItNumber } from "@/lib/use-cases/misura/page";
import { MEASURE_TEXT } from "@/lib/use-cases/misura/text";
import type { RispondiMisuraBody } from "@/lib/use-cases/valore/contract";
import { saveMeasure } from "./api";

/**
 * (Rilascio 8.3b) Il blocco della misura del mese sulla pagina del referente (RILASCIO-8.3-SPEC.md §4.3 «Pagina del
 * referente»): «La misura di marzo», il lavoro del mese, i minuti di prima e di adesso, le ore, «Ti torna?» con «Sì», «Di
 * meno», «Di più», «Non so». Con «Di meno» o «Di più» i due numeri; per un beneficio in euro la cifra, con «Non so». Ogni tocco
 * si salva subito (nessun «Invia» della pagina): poi la pagina si rilegge e la risposta si legge in una riga, con «Cambia la
 * risposta» finché il link vale. Pensato per il telefono (390 px): i pulsanti vanno a capo, i campi sono larghi quanto la
 * scheda.
 */

const P = MEASURE_TEXT.page;
const CHOICE_CLASS = "min-h-11 h-auto w-full py-2.5 text-base whitespace-normal sm:w-auto";

/** L'ancora del titolo di un blocco, per il fuoco. */
export function measureTitleId(m: Pick<ReferentMeasureView, "month" | "benefitKey">): string {
  return `ucq-misura-${m.month}-${m.benefitKey}`.replace(/[^A-Za-z0-9_-]/g, "-");
}

export interface MeasureCardProps {
  token: string;
  measure: ReferentMeasureView;
  /** Più di un blocco nella pagina: il nome della voce sotto il titolo. */
  showLabel: boolean;
  /** L'informativa è sullo schermo: niente parte. */
  paused: boolean;
  /** La risposta è salvata: la pagina si rilegge. */
  onSaved: () => void;
  /** Il link non vale più, o la misura è chiusa: la pagina si ricarica o si rilegge. */
  onStale: (code: string) => void;
  /** Una scrittura aspetta l'informativa. */
  onPrivacyWait: () => void;
}

type Choice = "meno" | "piu" | null;

/** Il rifiuto del server è «campo: regola» (per le prove e la CLI): al referente si mostra la regola, con la maiuscola. */
function withoutField(message: string): string {
  const rule = message.replace(/^[A-Za-z]+(?:\.[A-Za-z_]+)*: /, "");
  return rule.charAt(0).toUpperCase() + rule.slice(1);
}

export function MeasureCard({ token, measure, showLabel, paused, onSaved, onStale, onPrivacyWait }: MeasureCardProps) {
  const id = useId();
  const [editing, setEditing] = useState(measure.answer === null);
  const [choice, setChoice] = useState<Choice>(null);
  const [nowText, setNowText] = useState("");
  const [workText, setWorkText] = useState("");
  const [minutesText, setMinutesText] = useState("");
  const [euroText, setEuroText] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const firstNumber = useRef<HTMLInputElement>(null);
  const typedNow = parseItNumber(nowText);
  const t = measureCardTexts(measure, { typed: typedNow, showLabel });
  const titleId = measureTitleId(measure);
  const errorId = `${id}-errore`;
  const canAnswer = measure.open && editing;

  async function send(body: RispondiMisuraBody, key: string) {
    if (paused || busy) return;
    setError(null);
    setBusy(key);
    const r = await saveMeasure(token, body);
    setBusy(null);
    if (r.ok) {
      setEditing(false);
      setChoice(null);
      onSaved();
      return;
    }
    if (waitsForPrivacy(r.code)) {
      onPrivacyWait();
      return;
    }
    if (r.code === "link_non_valido" || r.code === "misura_chiusa") {
      onStale(r.code);
      return;
    }
    setError(r.issues[0] ? withoutField(r.issues[0].message) : r.message);
  }

  const base = { mese: measure.month, beneficio: measure.benefitKey };
  /** I minuti di adesso scritti la prima volta: null se mancano o non sono un numero (e allora l'errore). */
  const minutesFirst = (): number | null | "x" => {
    if (!t.askNow) return null;
    if (typedNow === null) return "x";
    return typedNow;
  };

  function yes() {
    const first = minutesFirst();
    if (first === "x") {
      setError(P.number);
      return;
    }
    void send(first === null ? { ...base, risposta: "si" } : { ...base, risposta: "si", minutiAdesso: first }, "si");
  }

  function numbers() {
    if (!choice) return;
    const work = workText.trim() ? parseItNumber(workText) : null;
    const minutes = minutesText.trim() ? parseItNumber(minutesText) : t.askNow ? typedNow : null;
    if ((workText.trim() && (work === null || !Number.isInteger(work))) || (minutesText.trim() && minutes === null) || (work === null && minutes === null)) {
      setError(P.number);
      return;
    }
    void send({ ...base, risposta: choice, ...(work === null ? {} : { lavoro: work }), ...(minutes === null ? {} : { minutiAdesso: minutes }) }, "numeri");
  }

  function euro() {
    const n = parseItNumber(euroText);
    if (n === null) {
      setError(P.number);
      return;
    }
    void send({ ...base, risposta: "euro", euro: n }, "euro");
  }

  const spinner = (key: string) => (busy === key ? <Loader2 className="animate-spin" aria-hidden /> : null);
  const field = (fieldId: string, label: string, value: string, onChange: (v: string) => void, ref?: React.Ref<HTMLInputElement>) => (
    <div className="min-w-0 flex-1 space-y-1.5">
      <label htmlFor={fieldId} className="block text-base font-medium">
        {label}
      </label>
      <input
        ref={ref}
        id={fieldId}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        value={value}
        aria-invalid={error === P.number ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        onChange={(e) => {
          setError(null);
          onChange(e.target.value);
        }}
        className={CONTROL_CLASS}
      />
    </div>
  );

  return (
    <div role="group" aria-labelledby={titleId} data-slot="referent-measure" data-month={measure.month} data-benefit={measure.benefitKey} className="space-y-3 rounded-xl border bg-card px-4 py-4 sm:px-5">
      <div className="space-y-1">
        <h3 id={titleId} tabIndex={-1} className="rounded-md text-lg leading-snug font-semibold break-words outline-none focus-visible:ring-3 focus-visible:ring-ring/40">
          {t.title}
        </h3>
        {t.label ? <p className="text-sm break-words text-muted-foreground">{t.label}</p> : null}
      </div>
      <div className="space-y-2 text-base leading-7 break-words">
        {t.worked ? <p>{t.worked}</p> : null}
        {t.before ? <p>{t.before}</p> : null}
        {t.now ? <p>{t.now}</p> : null}
        {t.askNow && canAnswer ? (
          <div className="space-y-2">
            {field(`${id}-adesso`, t.askNow, nowText, setNowText)}
            <Button type="button" variant="outline" className={CHOICE_CLASS} aria-busy={busy === "non_so_adesso" || undefined} onClick={() => void send({ ...base, risposta: "non_so" }, "non_so_adesso")}>
              {spinner("non_so_adesso")}
              {P.dontKnow}
            </Button>
          </div>
        ) : null}
        {t.hours ? <p className="font-medium">{t.hours}</p> : null}
      </div>

      {!editing && t.answered ? (
        <div className="space-y-2">
          <p role="status" className="text-base break-words">
            {t.answered}
          </p>
          {measure.open ? (
            <Button
              type="button"
              variant="ghost"
              className="min-h-11 px-0 underline sm:min-h-8"
              onClick={() => {
                setError(null);
                setEditing(true);
              }}
            >
              {P.change}
            </Button>
          ) : null}
        </div>
      ) : null}

      {!measure.open && measure.answer === null ? <p className="text-base text-muted-foreground">{P.closed}</p> : null}

      {canAnswer && measure.kind === "ore" ? (
        <div className="space-y-3">
          <p className="text-base font-medium">{t.question}</p>
          <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
            <Button type="button" variant="outline" className={CHOICE_CLASS} aria-busy={busy === "si" || undefined} onClick={yes}>
              {spinner("si")}
              {P.yes}
            </Button>
            {(["meno", "piu"] as const).map((c) => (
              <Button
                key={c}
                type="button"
                variant="outline"
                aria-pressed={choice === c}
                className={cn(CHOICE_CLASS, choice === c && "border-foreground")}
                onClick={() => {
                  setError(null);
                  setChoice(c);
                  requestAnimationFrame(() => firstNumber.current?.focus());
                }}
              >
                {c === "meno" ? P.less : P.more}
              </Button>
            ))}
            <Button type="button" variant="outline" className={CHOICE_CLASS} aria-busy={busy === "non_so" || undefined} onClick={() => void send({ ...base, risposta: "non_so" }, "non_so")}>
              {spinner("non_so")}
              {P.dontKnow}
            </Button>
          </div>
          {choice ? (
            <div className="space-y-3">
              <div className="flex flex-col gap-3 min-[400px]:flex-row">
                {field(`${id}-lavoro`, t.howMany, workText, setWorkText, firstNumber)}
                {field(`${id}-minuti`, t.minutesNow, minutesText, setMinutesText)}
              </div>
              <Button type="button" className={CHOICE_CLASS} aria-busy={busy === "numeri" || undefined} onClick={numbers}>
                {spinner("numeri")}
                {P.send}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {canAnswer && measure.kind === "euro" ? (
        <div className="space-y-3">
          {field(`${id}-euro`, P.euro, euroText, setEuroText)}
          <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
            <Button type="button" className={CHOICE_CLASS} aria-busy={busy === "euro" || undefined} onClick={euro}>
              {spinner("euro")}
              {P.send}
            </Button>
            <Button type="button" variant="outline" className={CHOICE_CLASS} aria-busy={busy === "non_so" || undefined} onClick={() => void send({ ...base, risposta: "non_so" }, "non_so")}>
              {spinner("non_so")}
              {P.dontKnow}
            </Button>
          </div>
        </div>
      ) : null}

      {error ? (
        <p id={errorId} role="alert" className="text-sm break-words text-uc-rosso">
          {error}
        </p>
      ) : null}
    </div>
  );
}
