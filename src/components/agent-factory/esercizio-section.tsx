import { Fold } from "@/components/ui-10/fold";
import { StatusDot } from "@/components/uc/ui/status-dot";
import type { AgentKeyState } from "@/lib/use-cases/esercizio/keys";
import type { ExerciseAbilities } from "@/lib/use-cases/esercizio/rules";
import { AGENT_KEY_TEXT, EXERCISE_TEXT, FORMAT, SIDE_TEXT } from "@/lib/use-cases/esercizio/text";
import { AGENT_CHANGING_EVENTS, alertLine, exercisePrimary, requestMeasuresLine, type ExerciseFacts, type ExerciseView } from "@/lib/use-cases/esercizio/view";
import { STEPS } from "@/lib/use-cases/esercizio/vocab";
import { AgentKeyActions } from "./agent-key-actions";
import { CloseAlertButton, ExerciseActions, JudgesSwitch } from "./esercizio-actions";
import { MeasureSection } from "./misura-section";
import type { MeasurePanelView } from "@/lib/use-cases/misura/view";
import { MEASURE_TEXT } from "@/lib/use-cases/misura/text";
import { MEASURE_ANCHOR } from "@/lib/use-cases/valore/vocab";

/**
 * La sezione «Esercizio» del progetto dell'agente (rilascio 8.3a, docs/rilascio-8/RILASCIO-8.3-SPEC.md §4.2 «Testi:
 * Progetto dell'agente › Esercizio»): come lavora l'agente sul lavoro vero. Si aggiorna da sola (la scrivono le sintesi,
 * gli esiti, i giudizi e il battito dell'agente, e il controllo).
 *
 * - In vista: lo stato in una riga (puntino più parola), la richiesta che aspetta l'ok, l'agente che non legge lo stato, i
 *   quattro numeri degli ultimi 7 giorni, gli allarmi (solo se ce ne sono), l'azione principale (piena solo se è il prossimo
 *   passo della pagina) e le secondarie.
 * - In piega, chiuse: «Gradini di autonomia», «Giudici», «Prova al 10 %» (chi costruisce), (8.3b) «Misura del mese»
 *   (`#misura`, quando c'è una misura: un mese per riga, «Chiedi di nuovo» a chi può chiedere al referente), «Storico»,
 *   «Chiave dell'agente» (chi costruisce; i pulsanti solo a chi la gestisce).
 * - Ai ruoli del cliente le misure e la richiesta, senza i dettagli tecnici (giudici da rivedere, prova, chiave).
 * - Mai una persona: lo storico dice il lato.
 */

const T = EXERCISE_TEXT;
const K = AGENT_KEY_TEXT;
const DAY = new Intl.DateTimeFormat("it-IT", { day: "2-digit", month: "2-digit", timeZone: "Europe/Rome" });
const DAY_YEAR = new Intl.DateTimeFormat("it-IT", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "Europe/Rome" });
const TIME = new Intl.DateTimeFormat("it-IT", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Rome" });
const ROME_DAY = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "Europe/Rome" });

/** «oggi alle 10:40», o «12/03 alle 10:40». */
function since(d: Date, now: Date): string {
  return `${ROME_DAY.format(d) === ROME_DAY.format(now) ? "oggi" : DAY.format(d)} alle ${TIME.format(d)}`;
}

/** La riga della chiave dell'agente, dallo stato (mai la chiave, mai chi). */
export function agentKeyLine(state: AgentKeyState, now: Date): string {
  switch (state.kind) {
    case "non_disponibile":
      return T.unavailable;
    case "non_collegata":
      return K.notConnected;
    case "mai_usata":
      return K.neverUsed(DAY_YEAR.format(state.key.createdAt));
    case "usata":
      return K.used(state.key.lastUsedAt ? since(state.key.lastUsedAt, now) : "—", DAY_YEAR.format(state.key.expiresAt));
    case "in_scadenza":
      return K.expiring(DAY_YEAR.format(state.key.expiresAt));
    case "rotazione":
      return K.rotation(DAY_YEAR.format(state.old.expiresAt));
    case "scaduta":
      return K.expired(DAY_YEAR.format(state.key.expiresAt));
    case "bloccata":
      return K.blocked(DAY_YEAR.format(state.key.revokedAt ?? state.key.expiresAt));
  }
}

export interface ExerciseSectionProps {
  workspaceId: string;
  caseId: string;
  code: string;
  read: { facts: ExerciseFacts; view: ExerciseView; abilities: ExerciseAbilities } | null;
  /** La chiave dell'agente, a chi costruisce (null: non si mostra). */
  keys: { state: AgentKeyState; manager: boolean; runsUrl: string } | null;
  /** Il pulsante principale può essere pieno: nessun altro pieno nella pagina. */
  filled: boolean;
  /** Chi costruisce o Lateral Space: i dettagli tecnici. */
  details: boolean;
  now: Date;
  /** (8.3b) «Misura del mese», già con gli euro tolti a chi non li vede; null: nessuna misura (o la 0046 non c'è). */
  measure?: MeasurePanelView | null;
}

export function ExerciseSection({ workspaceId, caseId, code, read, keys, filled, details, now, measure = null }: ExerciseSectionProps) {
  return (
    <section id={T.id} aria-labelledby="esercizio-titolo" className="min-w-0 scroll-mt-40 space-y-3">
      <h2 id="esercizio-titolo" tabIndex={-1} className="text-base font-semibold outline-none">
        {T.title}
      </h2>
      <p className="text-sm text-muted-foreground">{T.description}</p>
      {read ? <ExerciseBody workspaceId={workspaceId} caseId={caseId} code={code} read={read} keys={keys} filled={filled} details={details} now={now} measure={measure} /> : <p className="text-sm text-muted-foreground">{T.unavailable}</p>}
    </section>
  );
}

function ExerciseBody({ workspaceId, caseId, code, read, keys, filled, details, now, measure = null }: ExerciseSectionProps & { read: NonNullable<ExerciseSectionProps["read"]> }) {
  const { facts: f, view: v, abilities: a } = read;
  const primary = exercisePrimary(v, a, f.boardInTeam, f.requestedStep);
  const tone = v.active ? "verde" : v.closedOrSuspended || f.stoppedAt ? "rosso" : "grigio";
  const n = v.numbers;
  const numbers: Array<[string, string]> = [
    [T.numbers.runs, FORMAT.int(n.runs)],
    [n.qualityKind === "da_solo" ? T.numbers.solo : T.numbers.clean, v.quality === null ? T.numbers.none : FORMAT.pct(v.quality)],
    [T.numbers.toPerson, n.toPerson === null ? T.numbers.none : FORMAT.pct(n.toPerson)],
    [T.numbers.cost, n.costPerRunUsd === null ? T.numbers.none : FORMAT.usd(n.costPerRunUsd)],
  ];
  const r = v.readiness;
  const nextText = r.to && r.threshold ? T.stepsNext(r.to, r.to === "1_propone" ? "ombra" : r.to === "4_da_solo" ? "giudici" : "senza_correzioni", r.threshold.ratio, r.threshold.weeks, r.now, r.weeksAbove) : T.stepsTop;
  const firstJudge = v.judges[0];
  const anyAction = Boolean(primary) || a.stop || a.stepDown || a.askChange;
  const keyPrimary = keys?.manager
    ? keys.state.kind === "non_collegata"
      ? "collega"
      : keys.state.kind === "scaduta" || keys.state.kind === "bloccata"
        ? "rinnova"
        : keys.state.kind === "in_scadenza"
          ? "ruota"
          : null
    : null;
  const keyMenu = keys?.manager && ["mai_usata", "usata", "in_scadenza", "rotazione"].includes(keys.state.kind) ? (["ruota", "revoca"] as const).filter((m) => m !== "ruota" || keys.state.kind !== "rotazione") : [];

  return (
    <>
      <p className="text-sm">
        <StatusDot tone={tone} label={v.stateLine} size="md" />
      </p>
      {v.requestLine ? <p className="text-sm text-muted-foreground">{v.requestLine}</p> : null}
      {v.notReadingLine ? (
        <p role="status" className="text-sm text-muted-foreground">
          {v.notReadingLine}
        </p>
      ) : null}
      {/* L'agente non ha mai letto lo stato (modello 1.6.0): «Ferma» e i gradini restano registrati; come si ferma oggi. */}
      {v.notReadYet && !v.closedOrSuspended ? (
        <p data-slot="esercizio-non-letto" className="text-sm break-words text-muted-foreground">
          {T.notReadYet} {details ? T.stopToday : T.stopTodayClient}
        </p>
      ) : null}
      {/* (Revisione del modello 1.9.0) Sintesi senza gradino da un agente che lo manda sempre: a chi costruisce, non «in ombra». */}
      {details && v.stepMissing > 0 ? (
        <p role="status" data-slot="esercizio-senza-gradino" className="text-sm break-words text-muted-foreground">
          {T.stepMissing(v.stepMissing)}
        </p>
      ) : null}
      {v.requestSnapshot && f.requestedStep ? <p className="text-sm text-muted-foreground">{requestMeasuresLine(v.requestSnapshot, f.requestedStep)}</p> : null}
      {f.hasRuns ? (
        <div className="space-y-1">
          <dl data-slot="esercizio-numeri" className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {numbers.map(([label, value]) => (
              <div key={label} className="min-w-0">
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="text-base font-semibold tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
          <p className="text-xs text-muted-foreground">{v.quality === null && n.qualityKind === "senza_correzioni" && n.outcomes > 0 ? T.fewOutcomes : T.numbers.window}</p>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{T.empty}</p>
      )}
      {v.alerts.length ? (
        <ul data-slot="esercizio-allarmi" className="divide-y rounded-md border px-3" aria-label={T.alertsHeading}>
          {v.alerts.map((al) => (
            <li key={al.id} className="flex min-h-11 flex-col gap-1 py-2 sm:flex-row sm:items-center sm:justify-between">
              <span className="min-w-0 space-y-1">
                <StatusDot tone={al.severity === "critico" ? "rosso" : "giallo"} label={alertLine(al, { since: (d) => since(d, now) })} sublabel={al.severity === "critico" ? T.critical : T.toWatch} size="md" className="min-w-0 break-words" />
                {details && al.kind === "dopo_rilascio" ? <span className="block text-xs text-muted-foreground">{T.releaseBack}</span> : null}
              </span>
              {a.closeAlert ? <CloseAlertButton workspaceId={workspaceId} caseId={caseId} alertId={al.id} /> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {anyAction ? (
        <ExerciseActions
          workspaceId={workspaceId}
          caseId={caseId}
          version={f.version}
          step={f.step}
          requestedStep={f.requestedStep}
          stoppedByClient={f.stoppedSide === "cliente"}
          limits={f.settings?.limits ?? null}
          primary={primary}
          filled={filled}
          canStop={a.stop}
          canStepDown={a.stepDown}
          canAskChange={a.askChange}
          active={v.active}
          agentReads={!v.notReadYet}
          details={details}
          review={v.review.map((item) => ({ id: item.id, question: v.judges.find((j) => j.key === item.judge)?.question ?? item.judge, runRef: item.runRef, passed: item.passed, criterion: item.criterion, traceUrl: item.traceUrl }))}
        />
      ) : null}
      {v.criticalOpen && f.requestedStep ? <p className="text-sm text-muted-foreground">{T.criticalOpen}</p> : null}

      <div className="min-w-0">
        <Fold id="esercizio-gradini" title={T.stepsTitle} summary={`${T.stepsSummary(v.step)} · ${nextText}`} level={3}>
          <ol className="space-y-1.5 text-sm">
            {STEPS.map((step) => (
              <li key={step} className={step === v.step ? "font-medium" : undefined}>
                {T.stepRow(step)}
                {step === v.step ? <span className="text-muted-foreground"> · {T.stepCurrent}</span> : null}
              </li>
            ))}
          </ol>
          <p className="text-sm text-muted-foreground">{T.stepsAlways}</p>
          {r.to && !r.calm ? <p className="text-sm text-muted-foreground">{T.stepsMissingCalm}</p> : null}
          {r.to && !r.judgesOk ? <p className="text-sm text-muted-foreground">{T.stepsMissingJudges}</p> : null}
          {r.to && r.threshold && r.total < r.threshold.minimum ? <p className="text-sm text-muted-foreground">{T.stepsMinimum(r.threshold.minimum)}</p> : null}
        </Fold>

        {details || v.judges.length > 0 ? (
          <Fold
            id="esercizio-giudici"
            title={T.judgesTitle}
            summary={firstJudge ? T.judgeLine(firstJudge.question, firstJudge.passRate, firstJudge.judged, T.judgeState[firstJudge.state]) : T.judgesNone}
            level={3}
          >
            {v.judges.length ? (
              <ul className="divide-y text-sm">
                {v.judges.map((j) => (
                  <li key={j.key} className="py-2 break-words">
                    {T.judgeLine(j.question, j.passRate, j.judged, T.judgeState[j.state])}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">{T.judgesNone}</p>
            )}
            <p className="text-sm text-muted-foreground">{f.judges.on ? T.judgesSpend(f.judges.monthSpendUsd, f.judges.capUsd) : T.judgesOff}</p>
            {v.judgesCapped ? <p className="text-sm text-muted-foreground">{T.judgesCapped}</p> : null}
            {a.switchJudges ? <JudgesSwitch workspaceId={workspaceId} caseId={caseId} on={f.judges.on} agentReads={!v.notReadYet} /> : null}
          </Fold>
        ) : null}

        {details && v.trial ? (
          <Fold id="esercizio-prova" title={T.trialTitle} summary={`${v.trial.role} · ${v.trial.model}`} level={3}>
            <p className="text-sm break-words">
              {T.trialLine(
                v.trial.role,
                v.trial.model,
                v.trial.runs,
                n.qualityKind,
                v.trial.verdict.kind === "in_corso" ? null : v.trial.verdict.qualityTrial,
                v.trial.verdict.kind === "in_corso" ? null : v.trial.verdict.qualityBase,
                v.trial.verdict.kind === "in_corso" ? null : v.trial.verdict.costChange,
              )}
            </p>
            {v.trial.verdict.kind === "in_corso" ? (
              <p className="text-sm text-muted-foreground">{T.trialRunning(Math.max(0, 200 - Math.min(v.trial.verdict.baseRuns, v.trial.verdict.trialRuns)))}</p>
            ) : v.trial.verdict.kind === "conviene" ? (
              <>
                <p className="text-sm">{T.trialGood}</p>
                <p className="text-xs text-muted-foreground">
                  <code className="rounded bg-muted px-1.5 py-0.5 font-mono break-all select-all">{T.trialLineCode(v.trial.role, v.trial.model)}</code>
                </p>
              </>
            ) : (
              <p className="text-sm">{T.trialBad}</p>
            )}
          </Fold>
        ) : null}

        {measure ? (
          <Fold id={MEASURE_ANCHOR} title={MEASURE_TEXT.panel.title} summary={measure.months[0]?.text ?? null} level={3}>
            <MeasureSection workspaceId={workspaceId} caseId={caseId} view={measure} />
          </Fold>
        ) : null}

        <Fold id="esercizio-storico" title={T.historyTitle} summary={v.history.length ? String(v.history.length) : null} level={3}>
          {v.history.length ? (
            <ul className="divide-y text-sm">
              {v.history.map((h) => (
                <li key={h.id} className="py-2 break-words">
                  <span className="tabular-nums text-muted-foreground">{`${DAY.format(h.at)} ${TIME.format(h.at)}`}</span> ·{" "}
                  {T.historyLine(`${T.history[h.kind]}${T.historyStep(h.fromStep, h.toStep)}`, SIDE_TEXT[h.side], h.note)}
                  {h.unread && AGENT_CHANGING_EVENTS.has(h.kind) ? <span className="text-muted-foreground"> · {T.historyUnread}</span> : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">{T.historyNone}</p>
          )}
        </Fold>

        {keys ? (
          <Fold id="esercizio-chiave" title={K.title} summary={agentKeyLine(keys.state, now)} level={3}>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-sm break-words">{agentKeyLine(keys.state, now)}</p>
              {keys.manager ? <AgentKeyActions workspaceId={workspaceId} caseId={caseId} code={code} runsUrl={keys.runsUrl} primary={keyPrimary} menu={keyMenu} /> : null}
            </div>
          </Fold>
        ) : null}
      </div>
    </>
  );
}
