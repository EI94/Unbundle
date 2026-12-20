"use client";

import { useEffect, useId, useRef, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { notifyDone } from "@/components/ui-10/toast";
import { AskPeopleStep, type AskPeopleIds } from "@/components/use-cases/detail/referent/ask-people";
import { askErrorView, askOtherRequestsHint, NEW_CONTACT } from "@/components/use-cases/detail/referent/ask-dialog-state";
import { askMeasureAction, listMeasurePeopleAction, type MeasureActionResult } from "@/lib/actions/use-case-misura";
import { MEASURE_TEXT } from "@/lib/use-cases/misura/text";
import type { MeasurePicker } from "@/lib/use-cases/misura/picker";
import { REFERENT_ERROR_MESSAGES } from "@/lib/use-cases/referent/labels";
import {
  initialMeasureDraft,
  measureChoicePayload,
  measureChosenName,
  measureDraftErrors,
  measureLead,
  measureRowLine,
  measureSendLabel,
  measureTitle,
  type MeasureDialogMode,
  type MeasureDraft,
} from "./misura-referent-state";

/**
 * (8.3b, B6b) «Indica il referente» e «Chiedi di nuovo» in «Misura del mese»: dopo l'avvio della realizzazione la scheda non
 * sceglie più il referente, e la misura del mese aspetterebbe. Una schermata: l'elenco di «Chiedi al referente» della
 * scheda (`AskPeopleStep`: i referenti, le persone del workspace, anche chi segue solo un corso, «Una persona nuova»), letto
 * quando la finestra si apre; in «Chiedi di nuovo» il referente della misura è già scelto e si può cambiare. Un solo pulsante
 * pieno, «Chiedi a {Nome}»; con un motivo che ferma l'invio solo «Chiudi». Dopo l'invio, la persona è il referente della
 * misura: anche i mesi dopo vanno a lei.
 */

const P = MEASURE_TEXT.picker;
const TOUCH = "min-h-11 sm:min-h-8";
const FAILED: MeasureActionResult<never> = { ok: false, code: "riprova", message: REFERENT_ERROR_MESSAGES.riprova };

/** L'elenco letto quando la finestra si apre. */
export type MeasurePickerState = { state: "loading" } | { state: "ready"; value: MeasurePicker } | { state: "failed"; message: string };

/** Il corpo e il piede della finestra, senza la finestra: lo rende anche la prova. */
export function MeasureReferentForm({
  formId,
  ids,
  picker,
  draft,
  errors,
  formError,
  sending,
  onChoice,
  onField,
  onSubmit,
  onClose,
}: {
  formId: string;
  ids: AskPeopleIds;
  picker: MeasurePickerState;
  draft: MeasureDraft;
  errors: Readonly<Record<string, string>>;
  formError: string | null;
  sending: boolean;
  onChoice: (value: string) => void;
  onField: (key: "name" | "email" | "role", value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onClose: () => void;
}) {
  const ready = picker.state === "ready" ? picker.value : null;
  const gate = ready?.gates[0] ?? null;
  const blocked = picker.state !== "ready" || gate !== null;
  const name = ready ? measureChosenName(draft, ready) : null;
  return (
    <>
      <form id={formId} noValidate onSubmit={onSubmit} data-slot="misura-referente" className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:px-6">
        {picker.state === "loading" ? (
          <p role="status" className="text-sm text-muted-foreground">
            {P.loading}
          </p>
        ) : null}
        {picker.state === "failed" ? (
          <p role="alert" className="text-sm break-words text-destructive">
            {picker.message}
          </p>
        ) : null}
        {ready ? (
          <AskPeopleStep
            ids={ids}
            notice={gate}
            contacts={ready.contacts}
            people={{ state: ready.membersFailed ? "failed" : "ready", members: ready.members }}
            draft={draft}
            errors={errors}
            limits={ready.limits}
            selfHint={ready.contacts.some((c) => c.reason === "sei_tu") ? MEASURE_TEXT.refusals.referente_sei_tu : null}
            otherHint={askOtherRequestsHint(ready, draft)}
            heading={P.heading}
            lead={null}
            rowLine={(option) => measureRowLine(option, ready)}
            onChoice={onChoice}
            onField={onField}
          />
        ) : null}
      </form>
      {formError ? (
        <p role="alert" data-slot="misura-referente-errore" className="px-4 pt-2 text-sm break-words text-destructive sm:px-6">
          {formError}
        </p>
      ) : null}
      <div data-slot="misura-referente-piede" className="mt-2 flex flex-col-reverse gap-2 rounded-b-xl border-t bg-muted/50 px-4 py-3 sm:flex-row sm:justify-end sm:px-6">
        <Button type="button" variant="outline" className={TOUCH} onClick={onClose}>
          {blocked ? P.close : P.cancel}
        </Button>
        {blocked ? null : (
          <Button type="submit" form={formId} className={TOUCH} data-action="misura-chiedi" aria-busy={sending || undefined} disabled={sending}>
            {measureSendLabel(name)}
          </Button>
        )}
      </div>
    </>
  );
}

export function MeasureReferentDialog({ workspaceId, caseId, mode, onClose }: { workspaceId: string; caseId: string; mode: MeasureDialogMode; onClose: () => void }) {
  const baseId = useId();
  const ids: AskPeopleIds = { heading: `${baseId}-chi`, error: `${baseId}-chi-errore`, name: `${baseId}-nome`, email: `${baseId}-email`, role: `${baseId}-ruolo` };
  const router = useRouter();
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const [picker, setPicker] = useState<MeasurePickerState>({ state: "loading" });
  const [draft, setDraft] = useState<MeasureDraft>({ choice: null, name: "", email: "", role: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [sending, startSend] = useTransition();

  useEffect(() => {
    let live = true;
    listMeasurePeopleAction(workspaceId, caseId)
      .then((result) => {
        if (!live) return;
        if (result.ok) {
          setPicker({ state: "ready", value: result.data });
          setDraft(initialMeasureDraft(result.data, mode));
        } else setPicker({ state: "failed", message: result.message });
      })
      .catch(() => {
        if (live) setPicker({ state: "failed", message: P.failed });
      });
    return () => {
      live = false;
    };
  }, [workspaceId, caseId, mode]);

  const update = (next: Partial<MeasureDraft>, clear: string[]) => {
    setDraft((d) => ({ ...d, ...next }));
    setErrors((current) => Object.fromEntries(Object.entries(current).filter(([k]) => !clear.includes(k))));
    setFormError(null);
  };

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending || picker.state !== "ready" || picker.value.gates.length > 0) return;
    const found = measureDraftErrors(draft, picker.value);
    if (Object.keys(found).length) {
      setErrors(found);
      return;
    }
    startSend(async () => {
      let result: MeasureActionResult<{ requestId: string }>;
      try {
        result = await askMeasureAction(workspaceId, caseId, { month: mode.month, contact: measureChoicePayload(draft), again: mode.again });
      } catch {
        result = FAILED;
      }
      if (result.ok) {
        if (result.message) notifyDone(result.message);
        onClose();
        router.refresh();
        return;
      }
      const view = askErrorView(result, { choice: draft.choice });
      setErrors(draft.choice === NEW_CONTACT ? view.fieldErrors : {});
      setFormError(view.formError ?? (draft.choice === NEW_CONTACT ? null : result.message));
    });
  }

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent showCloseButton={false} initialFocus={headingRef} className="flex max-h-[min(calc(100dvh-2rem),44rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-lg">
        <div data-slot="misura-referente-finestra" className="flex min-h-0 flex-1 flex-col">
          <div className="space-y-2 px-4 pt-4 sm:px-6 sm:pt-5">
            <DialogTitle ref={headingRef} tabIndex={-1} className="outline-none">
              {measureTitle(mode)}
            </DialogTitle>
            <DialogDescription>{measureLead(mode)}</DialogDescription>
          </div>
          <MeasureReferentForm
            formId={`${baseId}-form`}
            ids={ids}
            picker={picker}
            draft={draft}
            errors={errors}
            formError={formError}
            sending={sending}
            onChoice={(value) => update({ choice: value }, ["contact"])}
            onField={(key, value) => update({ [key]: value } as Partial<MeasureDraft>, [key === "name" ? "displayName" : key === "role" ? "roleLabel" : "email"])}
            onSubmit={onSubmit}
            onClose={onClose}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}
