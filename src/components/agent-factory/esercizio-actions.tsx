"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ActionMenu, type ActionMenuItem } from "@/components/uc/ui/action-menu";
import { notifyDone } from "@/components/ui-10/toast";
import {
  approveG2Action,
  approveStepAction,
  askStepChangeAction,
  closeAlertAction,
  requestStepAction,
  restartAgentAction,
  reviewJudgmentAction,
  stepDownAction,
  stopAgentAction,
  switchJudgesAction,
} from "@/lib/actions/use-case-esercizio";
import type { UcActionResult } from "@/lib/actions/uc-action-context";
import { EXERCISE_TEXT, STEP_TEXT } from "@/lib/use-cases/esercizio/text";
import { STEPS, type Step } from "@/lib/use-cases/esercizio/vocab";

/**
 * Le azioni di «Esercizio» (rilascio 8.3a, docs/rilascio-8/RILASCIO-8.3-SPEC.md §4.2 «Un'azione principale», «Le finestre
 * di conferma»): l'azione principale (piena solo se è il prossimo passo della pagina), le secondarie nel «⋯», le finestre
 * dell'app (mai `window.confirm`) con il loro campo e il verbo. Le regole le ricontrolla il server: qui solo i pulsanti che
 * la persona può usare.
 *
 * - Un rifiuto si legge nella finestra, vicino a dove si agisce, e la pagina si rilegge; un'azione riuscita lo dice con un
 *   avviso breve.
 * - Pulsanti alti 44 px al telefono; «Ferma l'agente» è rosso solo nella sua conferma.
 */

const T = EXERCISE_TEXT;
const D = T.dialogs;
const stepNo = (step: Step) => STEPS.indexOf(step);
const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
};

/** Un campo di testo di una finestra (il perché, la nota), con l'etichetta. */
function NoteField({ id, label, value, onChange, required = true, max = 500 }: { id: string; label: string; value: string; onChange: (v: string) => void; required?: boolean; max?: number }) {
  return (
    <label htmlFor={id} className="grid gap-1.5 text-sm">
      <span className="font-medium">{label}</span>
      <textarea
        id={id}
        value={value}
        required={required}
        maxLength={max}
        rows={2}
        onChange={(event) => onChange(event.target.value)}
        className="min-h-11 w-full min-w-0 rounded-md border bg-background px-2 py-1.5 text-base outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:text-sm"
      />
    </label>
  );
}

function Failure({ error }: { error: string | null }) {
  return error ? (
    <p role="alert" data-slot="esercizio-error" className="rounded-md border border-uc-rosso bg-uc-rosso-bg px-3 py-2 text-sm break-words">
      {error}
    </p>
  ) : null;
}

/** L'esecuzione di un'azione: il rifiuto nella finestra (e la pagina che si rilegge), l'avviso a cose fatte. */
function useAction() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  function run(call: () => Promise<UcActionResult<unknown>>, done: () => void) {
    setError(null);
    start(async () => {
      let result: UcActionResult<unknown>;
      try {
        result = await call();
      } catch {
        setError(T.failed);
        return;
      }
      if (!result.ok) {
        setError(result.message);
        router.refresh();
        return;
      }
      done();
      if (result.message) notifyDone(result.message);
      router.refresh();
    });
  }
  return { pending, error, setError, run };
}

export type ExercisePrimaryKind = { kind: "riaccendi" } | { kind: "approva"; step: Step } | { kind: "registra_ok"; step: Step } | { kind: "chiedi"; step: Step } | { kind: "rivedi"; count: number };

export interface ReviewItemView {
  id: string;
  question: string;
  runRef: string;
  passed: boolean;
  criterion: string | null;
  traceUrl: string | null;
}

export interface ExerciseActionsProps {
  workspaceId: string;
  caseId: string;
  version: number;
  step: Step;
  requestedStep: Step | null;
  /** Fermato dal cliente: riaccendere vuole l'ok dell'AI Board scritto nella nota. */
  stoppedByClient: boolean;
  limits: string | null;
  primary: ExercisePrimaryKind | null;
  /** Il pulsante principale è pieno solo se è il prossimo passo della pagina (un solo pieno per schermata). */
  filled: boolean;
  canStop: boolean;
  canStepDown: boolean;
  canAskChange: boolean;
  active: boolean;
  review: readonly ReviewItemView[];
  /**
   * L'agente ha già letto lo stato almeno una volta. Senza (il modello 1.6.0): «Ferma» e i gradini restano registrati, ma
   * l'agente non li vede; le finestre lo dicono, senza promettere tempi.
   */
  agentReads: boolean;
  /** Chi costruisce o Lateral Space: come si ferma l'agente oggi, con l'interruttore. */
  details: boolean;
}

type Ask = "ferma" | "riaccendi" | "chiedi" | "approva" | "modifica" | "scendi" | "rivedi";

/** L'azione principale e le secondarie di «Esercizio». */
export function ExerciseActions(p: ExerciseActionsProps) {
  const { pending, error, setError, run } = useAction();
  const [ask, setAsk] = useState<Ask | null>(null);
  const [why, setWhy] = useState("");
  const [note, setNote] = useState("");
  const [down, setDown] = useState<Step | null>(null);
  const lower = STEPS.filter((s) => stepNo(s) < stepNo(p.step));
  const open = (next: Ask) => {
    setError(null);
    setWhy("");
    setNote("");
    setDown(lower[lower.length - 1] ?? null);
    setAsk(next);
  };
  const close = (next: boolean) => {
    if (!next) {
      setAsk(null);
      setError(null);
    }
  };
  const done = () => setAsk(null);
  const ids = [p.workspaceId, p.caseId] as const;

  const primaryLabel =
    p.primary?.kind === "riaccendi"
      ? T.restart
      : p.primary?.kind === "approva"
        ? T.approve(p.primary.step)
        : p.primary?.kind === "registra_ok"
          ? T.recordOk
          : p.primary?.kind === "chiedi"
            ? T.ask(p.primary.step)
            : p.primary?.kind === "rivedi"
              ? T.review(p.primary.count)
              : null;
  const primaryAsk: Ask | null = p.primary ? (p.primary.kind === "riaccendi" ? "riaccendi" : p.primary.kind === "chiedi" ? "chiedi" : p.primary.kind === "rivedi" ? "rivedi" : "approva") : null;

  const items: ActionMenuItem[] = [
    ...(p.canStop && p.active ? [{ label: T.stop, onSelect: () => open("ferma") }] : []),
    ...(p.canStepDown && lower.length > 0 ? [{ label: T.stepDown, onSelect: () => open("scendi") }] : []),
    ...(p.canAskChange && p.requestedStep ? [{ label: T.askChange, onSelect: () => open("modifica") }] : []),
  ];
  const target = p.primary && "step" in p.primary ? p.primary.step : p.requestedStep;
  const approveNeedsNote = p.primary?.kind === "registra_ok";

  return (
    <div data-slot="esercizio-actions" className="flex flex-wrap items-center gap-2">
      {primaryLabel && primaryAsk ? (
        <Button type="button" variant={p.filled ? "default" : "outline"} className="min-h-11 sm:min-h-9" disabled={pending} onClick={() => open(primaryAsk)}>
          {primaryLabel}
        </Button>
      ) : null}
      {/* Fermare è sempre a un tocco per chi può: fuori dal «⋯» quando non c'è un'azione principale. */}
      {!primaryLabel && p.canStop && p.active ? (
        <Button type="button" variant="outline" className="min-h-11 sm:min-h-9" disabled={pending} onClick={() => open("ferma")}>
          {T.stop}
        </Button>
      ) : null}
      <ActionMenu items={!primaryLabel && p.canStop && p.active ? items.filter((i) => i.label !== T.stop) : items} label={T.moreActions} />

      <ConfirmDialog
        open={ask === "ferma"}
        onOpenChange={close}
        title={D.stopTitle}
        description={p.agentReads ? D.stopBody : `${D.stopBodyUnread} ${p.details ? T.stopToday : T.stopTodayClient}`}
        confirmLabel={D.stopButton}
        destructive
        pending={pending}
        confirmDisabled={why.trim().length < 3}
        onConfirm={() => run(() => stopAgentAction(...ids, why), done)}
      >
        <NoteField id="esercizio-ferma-perche" label={D.why} value={why} onChange={setWhy} max={300} />
        <Failure error={error} />
      </ConfirmDialog>

      <ConfirmDialog
        open={ask === "riaccendi"}
        onOpenChange={close}
        title={D.restartTitle}
        description={`${p.agentReads ? D.restartBody(p.step) : D.restartBodyUnread}${p.stoppedByClient ? ` ${D.restartClient}` : ""}`}
        confirmLabel={D.restartButton}
        pending={pending}
        confirmDisabled={p.stoppedByClient ? note.trim().length < 10 : why.trim().length < 3}
        onConfirm={() => run(() => restartAgentAction(...ids, { why, boardOk: note, version: p.version }), done)}
      >
        {p.stoppedByClient ? <NoteField id="esercizio-riaccendi-ok" label={D.restartOkLabel} value={note} onChange={setNote} max={300} /> : null}
        <NoteField id="esercizio-riaccendi-perche" label={D.why} value={why} onChange={setWhy} required={!p.stoppedByClient} max={300} />
        <Failure error={error} />
      </ConfirmDialog>

      {target ? (
        <ConfirmDialog
          open={ask === "chiedi"}
          onOpenChange={close}
          title={D.askTitle(target)}
          description={D.askBody(p.step)}
          confirmLabel={D.askButton}
          pending={pending}
          confirmDisabled={why.trim().length < 3}
          onConfirm={() => run(() => requestStepAction(...ids, { to: target, why, version: p.version }), done)}
        >
          <NoteField id="esercizio-chiedi-perche" label={D.whyOneLine} value={why} onChange={setWhy} />
          <Failure error={error} />
        </ConfirmDialog>
      ) : null}

      {target ? (
        <ConfirmDialog
          open={ask === "approva"}
          onOpenChange={close}
          title={D.approveTitle(target)}
          description={p.agentReads ? D.approveBody(target, p.limits) : `${D.approveBody(target, p.limits)} ${D.approveUnread}`}
          confirmLabel={T.approve(target)}
          pending={pending}
          confirmDisabled={approveNeedsNote && note.trim().length < 10}
          onConfirm={() => run(() => approveStepAction(...ids, { to: target, note, version: p.version }), done)}
        >
          {approveNeedsNote ? <NoteField id="esercizio-approva-ok" label={D.approveNoteLabel} value={note} onChange={setNote} max={300} /> : null}
          <Failure error={error} />
        </ConfirmDialog>
      ) : null}

      {p.requestedStep ? (
        <ConfirmDialog
          open={ask === "modifica"}
          onOpenChange={close}
          title={D.changeTitle(p.requestedStep)}
          confirmLabel={D.changeButton}
          pending={pending}
          confirmDisabled={note.trim().length < 3}
          onConfirm={() => run(() => askStepChangeAction(...ids, { note, version: p.version }), done)}
        >
          <NoteField id="esercizio-modifica" label={D.why} value={note} onChange={setNote} />
          <Failure error={error} />
        </ConfirmDialog>
      ) : null}

      {down ? (
        <ConfirmDialog
          open={ask === "scendi"}
          onOpenChange={close}
          title={D.downTitle(down)}
          description={p.agentReads ? D.downBody : D.downBodyUnread}
          confirmLabel={D.downButton(down)}
          pending={pending}
          confirmDisabled={why.trim().length < 3}
          onConfirm={() => run(() => stepDownAction(...ids, down, why), done)}
        >
          {lower.length > 1 ? (
            <label htmlFor="esercizio-scendi-gradino" className="grid gap-1.5 text-sm">
              <span className="font-medium">{D.downPick}</span>
              <select
                id="esercizio-scendi-gradino"
                value={down}
                onChange={(event) => setDown(event.target.value as Step)}
                className="min-h-11 rounded-md border bg-background px-2 text-base sm:min-h-9 sm:text-sm"
              >
                {lower.map((s) => (
                  <option key={s} value={s}>
                    {`${stepNo(s)} · ${STEP_TEXT[s].name}`}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <NoteField id="esercizio-scendi-perche" label={D.why} value={why} onChange={setWhy} />
          <Failure error={error} />
        </ConfirmDialog>
      ) : null}

      <ReviewDialog open={ask === "rivedi"} onOpenChange={close} items={p.review} workspaceId={p.workspaceId} caseId={p.caseId} />
    </div>
  );
}

/** «Il giudice ha ragione?»: un giudizio per riga, con il link alla traccia, «Ha ragione» e «Ha torto». Mai chi rivede. */
function ReviewDialog({ open, onOpenChange, items, workspaceId, caseId }: { open: boolean; onOpenChange: (open: boolean) => void; items: readonly ReviewItemView[]; workspaceId: string; caseId: string }) {
  const { pending, error, run } = useAction();
  const [doneIds, setDoneIds] = useState<string[]>([]);
  const left = items.filter((i) => !doneIds.includes(i.id));
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{D.reviewTitle}</DialogTitle>
          <DialogDescription>{left.length === 0 ? D.reviewDone : T.review(left.length)}</DialogDescription>
        </DialogHeader>
        <ul className="grid gap-3">
          {left.map((item) => (
            <li key={item.id} className="grid gap-2 rounded-md border p-3 text-sm">
              <p className="font-medium break-words">{item.question}</p>
              <p className="text-muted-foreground break-words">
                {D.reviewLine(item.runRef, item.passed, item.criterion)}
                {item.traceUrl ? (
                  <>
                    {" · "}
                    <a href={item.traceUrl} target="_blank" rel="noreferrer noopener" className="underline">
                      {D.reviewTrace}
                    </a>
                    {/* Dove porta il link: l'host dello strumento delle tracce, scritto accanto. */}
                    <span> {D.reviewTraceHost(hostOf(item.traceUrl))}</span>
                  </>
                ) : null}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" className="min-h-11 sm:min-h-8" disabled={pending} onClick={() => run(() => reviewJudgmentAction(workspaceId, caseId, item.id, true), () => setDoneIds((d) => [...d, item.id]))}>
                  {D.reviewRight}
                </Button>
                <Button type="button" variant="outline" className="min-h-11 sm:min-h-8" disabled={pending} onClick={() => run(() => reviewJudgmentAction(workspaceId, caseId, item.id, false), () => setDoneIds((d) => [...d, item.id]))}>
                  {D.reviewWrong}
                </Button>
              </div>
            </li>
          ))}
        </ul>
        <Failure error={error} />
      </DialogContent>
    </Dialog>
  );
}

/** «Chiudi» su un allarme: la finestra con la nota, che resta nello storico. */
export function CloseAlertButton({ workspaceId, caseId, alertId }: { workspaceId: string; caseId: string; alertId: string }) {
  const { pending, error, setError, run } = useAction();
  const [open, setOpen] = useState(false);
  const [why, setWhy] = useState("");
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        className="min-h-11 shrink-0 sm:min-h-8"
        onClick={() => {
          setError(null);
          setWhy("");
          setOpen(true);
        }}
      >
        {T.alertClose}
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={D.closeTitle}
        description={D.closeBody}
        confirmLabel={D.closeButton}
        pending={pending}
        confirmDisabled={why.trim().length < 3}
        onConfirm={() => run(() => closeAlertAction(workspaceId, caseId, alertId, why), () => setOpen(false))}
      >
        <NoteField id={`allarme-${alertId}-perche`} label={D.why} value={why} onChange={setWhy} />
        <Failure error={error} />
      </ConfirmDialog>
    </>
  );
}

/** Accendere (con il tetto e l'ok del titolare) o spegnere i giudici: il responsabile. */
export function JudgesSwitch({ workspaceId, caseId, on, agentReads }: { workspaceId: string; caseId: string; on: boolean; agentReads: boolean }) {
  const { pending, error, setError, run } = useAction();
  const [open, setOpen] = useState(false);
  const [cap, setCap] = useState("");
  const [sample, setSample] = useState("");
  const [ok, setOk] = useState("");
  const show = () => {
    setError(null);
    setOpen(true);
  };
  return (
    <>
      <Button type="button" variant="outline" className="min-h-11 sm:min-h-8" onClick={show}>
        {on ? T.judgesOffAction : T.judgesOn}
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={on ? D.judgesOffTitle : D.judgesTitle}
        description={on ? (agentReads ? D.judgesOffBody : D.judgesOffBodyUnread) : D.judgesBody}
        confirmLabel={on ? D.judgesOffButton : D.judgesButton}
        pending={pending}
        confirmDisabled={!on && (cap.trim() === "" || ok.trim().length < 10)}
        onConfirm={() => run(() => switchJudgesAction(workspaceId, caseId, on ? { on: false } : { on: true, capUsd: cap, sample, ownerOk: ok }), () => setOpen(false))}
      >
        {on ? null : (
          <>
            <Field id="giudici-tetto" label={D.judgesCap} value={cap} onChange={setCap} inputMode="decimal" />
            <Field id="giudici-campione" label={D.judgesSample} value={sample} onChange={setSample} inputMode="decimal" />
            <NoteField id="giudici-ok" label={D.judgesNote} value={ok} onChange={setOk} max={300} />
          </>
        )}
        <Failure error={error} />
      </ConfirmDialog>
    </>
  );
}

function Field({ id, label, value, onChange, inputMode }: { id: string; label: string; value: string; onChange: (v: string) => void; inputMode?: "decimal" }) {
  return (
    <label htmlFor={id} className="grid gap-1.5 text-sm">
      <span className="font-medium">{label}</span>
      <input id={id} value={value} inputMode={inputMode} onChange={(event) => onChange(event.target.value)} className="min-h-11 w-full min-w-0 rounded-md border bg-background px-2 text-base sm:min-h-9 sm:text-sm" />
    </label>
  );
}

/** G2: «Porta in «Prova sul passato»», con la conferma. Il responsabile, con le evals di main sopra le soglie. */
export function G2Action({ workspaceId, caseId, filled, label, title, body }: { workspaceId: string; caseId: string; filled: boolean; label: string; title: string; body: string }) {
  const { pending, error, setError, run } = useAction();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        type="button"
        variant={filled ? "default" : "outline"}
        className="min-h-11 sm:min-h-9"
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
      >
        {label}
      </Button>
      <ConfirmDialog open={open} onOpenChange={setOpen} title={title} description={body} confirmLabel={label} pending={pending} onConfirm={() => run(() => approveG2Action(workspaceId, caseId), () => setOpen(false))}>
        <Failure error={error} />
      </ConfirmDialog>
    </>
  );
}
