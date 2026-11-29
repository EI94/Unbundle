"use client";

import { useId, useState, useTransition } from "react";
import { changeRespondentAreaAction } from "@/lib/actions/ai-readiness-areas";
import { AREA_TRANSVERSAL, areaChoice, type ReadinessArea } from "@/lib/ai-readiness/areas";
import { READINESS_TEXT } from "@/lib/ai-readiness/dashboard-text";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { notifyDone } from "@/components/ui-10/toast";

const C = READINESS_TEXT.collection;
const V = READINESS_TEXT.invite;
const SELECT = "h-11 w-full min-w-0 rounded-lg border border-input bg-background px-3 text-base text-foreground aria-invalid:border-destructive sm:h-9 sm:text-sm";

/**
 * (Aree predefinite, RF-5, CA-9) «Cambia area» dalla riga di una persona in «Raccolta»: sempre, anche con le aree spente
 * e anche dopo la risposta. Spente: l'area si scrive. Accese: un'area dell'elenco o «Trasversale (nessuna area)». Le
 * risposte già inviate passano con la persona: i risultati per area si aggiornano da soli.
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
  person: { id: string; title: string; area: { choice: string } };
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
      <div className="grid gap-1.5" data-testid="change-area-field">
        <Label htmlFor={fieldId}>{C.changeAreaLabel}</Label>
        {areas ? (
          <select id={fieldId} value={value} onChange={(event) => setValue(event.target.value)} aria-invalid={error ? true : undefined} className={SELECT}>
            {value === "" ? <option value="">{V.unitChoose}</option> : null}
            <option value={AREA_TRANSVERSAL}>{V.unitTransversal}</option>
            {areas.map((area) => (
              <option key={area.id} value={areaChoice(area.id)}>
                {area.name}
              </option>
            ))}
          </select>
        ) : (
          <Input id={fieldId} value={value} onChange={(event) => setValue(event.target.value)} autoComplete="off" aria-invalid={error ? true : undefined} className="h-11 text-base sm:h-9 sm:text-sm" />
        )}
        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    </ConfirmDialog>
  );
}
