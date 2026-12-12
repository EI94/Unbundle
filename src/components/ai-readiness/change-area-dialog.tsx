"use client";

import { useId, useState, useTransition } from "react";
import { changeRespondentAreaAction } from "@/lib/actions/ai-readiness-areas";
import { AREA_ERRORS, AREA_TRANSVERSAL, areaChoice, type ReadinessArea } from "@/lib/ai-readiness/areas";
import { READINESS_TEXT } from "@/lib/ai-readiness/dashboard-text";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { notifyDone } from "@/components/ui-10/toast";

const C = READINESS_TEXT.collection;
const V = READINESS_TEXT.invite;
const SELECT = "h-11 w-full min-w-0 rounded-lg border border-input bg-background px-3 text-base text-foreground aria-invalid:border-destructive sm:h-9 sm:text-sm";

/**
 * Il campo di «Cambia area»: spente, l'area si scrive; accese, un'area dell'elenco o «Trasversale (nessuna area)».
 * (Decisione del titolare: si blocca quando rivela) Per chi ha già risposto, le scelte che renderebbero riconoscibili le
 * sue risposte («Trasversale» compresa) restano nel menu ma spente, «(non ora)», con il motivo sotto; il server
 * ricontrolla comunque, con le risposte di quel momento. Il motivo dice quale gruppo cambierebbe (decisione del
 * titolare, 12/12/2026): il punteggio di un'area, i conteggi di una domanda a scelta (`why`) o tutti e due.
 */
export function ChangeAreaField({
  fieldId,
  areas,
  blocked,
  why,
  value,
  error,
  onChange,
}: {
  fieldId: string;
  areas: readonly ReadinessArea[] | null;
  /** Le scelte (`area:<id>`, `trasversale`) che ora renderebbero riconoscibili le risposte della persona. */
  blocked: readonly string[];
  /** (P6) Perché: senza, il punteggio di un'area; `choice` i conteggi di una domanda a scelta; `both` tutti e due. */
  why?: "choice" | "both";
  value: string;
  error: string | null;
  onChange: (value: string) => void;
}) {
  const reasonId = `${fieldId}-motivo`;
  const showReason = Boolean(areas && blocked.length);
  return (
    <div className="grid gap-1.5" data-testid="change-area-field">
      <Label htmlFor={fieldId}>{C.changeAreaLabel}</Label>
      {areas ? (
        <select
          id={fieldId}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={showReason ? reasonId : undefined}
          className={SELECT}
        >
          {value === "" ? <option value="">{V.unitChoose}</option> : null}
          <option value={AREA_TRANSVERSAL} disabled={blocked.includes(AREA_TRANSVERSAL)}>
            {blocked.includes(AREA_TRANSVERSAL) ? C.changeAreaBlockedOption(V.unitTransversal) : V.unitTransversal}
          </option>
          {areas.map((area) => {
            const off = blocked.includes(areaChoice(area.id));
            return (
              <option key={area.id} value={areaChoice(area.id)} disabled={off}>
                {off ? C.changeAreaBlockedOption(area.name) : area.name}
              </option>
            );
          })}
        </select>
      ) : (
        <Input id={fieldId} value={value} onChange={(event) => onChange(event.target.value)} autoComplete="off" aria-invalid={error ? true : undefined} className="h-11 text-base sm:h-9 sm:text-sm" />
      )}
      {showReason ? (
        <p id={reasonId} className="text-xs text-muted-foreground" data-testid="change-area-reason">
          {why === "choice" ? AREA_ERRORS.revealsChoice : why === "both" ? AREA_ERRORS.revealsBoth : AREA_ERRORS.reveals}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/**
 * (Aree predefinite, RF-5, CA-9) «Cambia area» dalla riga di una persona in «Raccolta», anche con le aree spente. Prima
 * della risposta sempre; dopo, solo se lo spostamento non rende riconoscibile il suo punteggio (decisione del titolare).
 * Le risposte già inviate passano con la persona: i risultati per area si aggiornano da soli.
 */
export function ChangeAreaDialog({
  workspaceId,
  assessmentId,
  person,
  areas,
  onClose,
}: {
  workspaceId: string;
  assessmentId: string;
  person: { id: string; title: string; area: { choice: string; blocked?: readonly string[]; why?: "choice" | "both" } };
  /** Le aree predefinite, se accese; null: si scrive. */
  areas: readonly ReadinessArea[] | null;
  onClose: () => void;
}) {
  const fieldId = useId();
  const [value, setValue] = useState(person.area.choice);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
      title={C.changeAreaTitle(person.title)}
      description={C.changeAreaHint}
      confirmLabel={pending ? C.changeAreaSaving : C.changeAreaSave}
      pending={pending}
      onConfirm={() => {
        setError(null);
        startTransition(async () => {
          const result = await changeRespondentAreaAction(workspaceId, assessmentId, person.id, value);
          if (result.ok) {
            notifyDone(result.message ?? READINESS_TEXT.areas.saved);
            onClose();
          } else setError(result.fieldErrors?.area ?? result.message ?? READINESS_TEXT.areas.failed);
        });
      }}
    >
      <ChangeAreaField fieldId={fieldId} areas={areas} blocked={person.area.blocked ?? []} why={person.area.why} value={value} error={error} onChange={setValue} />
    </ConfirmDialog>
  );
}
