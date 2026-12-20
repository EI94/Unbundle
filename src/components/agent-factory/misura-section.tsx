"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { MeasurePanelView } from "@/lib/use-cases/misura/view";
import { MEASURE_TEXT, fillMeasureText } from "@/lib/use-cases/misura/text";
import { MeasureReferentDialog } from "./misura-referent-dialog";
import type { MeasureDialogMode } from "./misura-referent-state";

/**
 * «Esercizio» › «Misura del mese» (rilascio 8.3b, B2; RILASCIO-8.3-SPEC.md §4.3 «Testi»): un mese per riga, dal più recente,
 * «Marzo: 1.860 ore in meno, confermate il 03/04 · Febbraio: aspetta la risposta». Gli euro del mese solo a chi vede già gli
 * euro dello use case (la vista li porta già tolti). «Chiedi di nuovo» su un mese senza risposta (o «Non so»), a chi può usare
 * «Chiedi al referente»; senza referente, la riga che lo dice. Mai una persona: chi ha risposto non c'è.
 *
 * (B6b) Il referente della misura si sceglie qui: dopo l'avvio della realizzazione la scheda non lo sceglie più. Senza
 * referente, accanto alla riga, «Indica il referente» (bordato) apre il selettore con l'elenco di «Chiedi al referente»; anche
 * «Chiedi di nuovo» lo apre, con il referente di adesso già scelto, per chiedere a lui o cambiarlo. Nessun pulsante pieno qui:
 * quello pieno sta nella finestra.
 */

const P = MEASURE_TEXT.panel;
const euro = (n: number) => fillMeasureText(P.value, { euro: new Intl.NumberFormat("it-IT", { useGrouping: "always", maximumFractionDigits: 0 }).format(n) });

export function MeasureSection({ workspaceId, caseId, view }: { workspaceId: string; caseId: string; view: MeasurePanelView }) {
  const [dialog, setDialog] = useState<MeasureDialogMode | null>(null);
  const first = view.firstAsk;
  return (
    <div className="space-y-2" data-slot="misura-del-mese">
      <p className="text-sm text-muted-foreground">{P.description}</p>
      <ul className="divide-y text-sm">
        {view.months.map((m) => (
          <li key={m.month} className="flex min-h-11 flex-col gap-2 py-2 sm:flex-row sm:items-center sm:justify-between">
            <span className="min-w-0 break-words">
              {m.text}
              {m.valueEur !== null ? <span className="text-muted-foreground"> · {euro(m.valueEur)}</span> : null}
            </span>
            {m.canAskAgain ? (
              <Button type="button" variant="outline" className="min-h-11 shrink-0 sm:min-h-8" data-action="misura-di-nuovo" onClick={() => setDialog({ again: true, month: m.month, monthLabel: m.monthLabel })}>
                {P.again}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {view.noReferent ? (
        <div data-slot="misura-senza-referente" className="flex min-h-11 flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-muted-foreground">{view.noReferent}</p>
          {first ? (
            <Button type="button" variant="outline" className="min-h-11 shrink-0 sm:min-h-8" data-action="misura-referente" onClick={() => setDialog({ again: false, month: first.month, monthLabel: first.monthLabel })}>
              {P.choose}
            </Button>
          ) : null}
        </div>
      ) : null}
      {dialog ? <MeasureReferentDialog workspaceId={workspaceId} caseId={caseId} mode={dialog} onClose={() => setDialog(null)} /> : null}
    </div>
  );
}
