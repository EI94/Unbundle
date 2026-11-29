"use client";

import { useId, useState, useTransition } from "react";
import {
  addReadinessAreasAction,
  copyReadinessAreasAction,
  deleteReadinessAreaAction,
  moveReadinessAreaAction,
  renameReadinessAreaAction,
  resolveUnmatchedAreaAction,
  setReadinessAreasOptionsAction,
} from "@/lib/actions/ai-readiness-areas";
import type { AiReadinessActionState } from "@/lib/actions/ai-readiness";
import { AREA_TRANSVERSAL, AREA_UNMATCHED, areaChoice } from "@/lib/ai-readiness/areas";
import { READINESS_TEXT } from "@/lib/ai-readiness/dashboard-text";
import { READINESS_ANCHORS, areaMatchConfirmation } from "@/lib/ai-readiness/dashboard-view";
import { ActionMenu } from "@/components/uc/ui/action-menu";
import { Fold } from "@/components/ui-10/fold";
import { notifyDone } from "@/components/ui-10/toast";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";

const A = READINESS_TEXT.areas;
const SELECT = "h-11 w-full min-w-0 rounded-lg border border-input bg-background px-3 text-base text-foreground aria-invalid:border-destructive sm:h-9 sm:text-sm";

/**
 * Il blocco «Aree aziendali» di Impostazioni, a chi gestisce: le cifre (risposte e inviti per area, i gruppi da
 * abbinare) le prepara la pagina solo per chi gestisce, come oggi le persone in «Raccolta».
 */
export interface AreasPanelView {
  enabled: boolean;
  allowOther: boolean;
  list: ReadonlyArray<{ id: string; name: string; responses: number; invites: number; people: number }>;
  unmatched: ReadonlyArray<{ key: string; label: string; responses: number; invites: number; people: number }>;
  transversal: { responses: number; people: number };
  /** RF-6: l'avviso, non bloccante, sulle risposte attese per area. */
  warning: string | null;
  /** D4: le altre rilevazioni del workspace con un elenco, da cui copiare. */
  sources: ReadonlyArray<{ id: string; label: string }>;
}

type Area = AreasPanelView["list"][number];

/**
 * (Aree predefinite, docs/ai-readiness/AREE-PREDEFINITE.md, RF-1, RF-2, RF-3, RF-6, RF-7, D4) «Usa aree predefinite» e
 * «Consenti "Un'altra area"»; l'elenco, nell'ordine del menu, con risposte e inviti di ogni area e il «⋯» (su, giù,
 * rinomina, elimina); «Aggiungi aree» (una per riga, anche incollate); da acceso, «Da abbinare» e «Copia da un'altra
 * rilevazione» in pieghe chiuse. Eliminare chiede sempre nella finestra dell'app; un'area con persone collegate chiede
 * prima dove spostarle. Abbinare un'area libera a un'area chiede anche lei, con il numero di persone. Nessun pulsante pieno: il pieno della pagina resta il prossimo passo.
 */
export function AreasPanel({ workspaceId, assessmentId, view }: { workspaceId: string; assessmentId: string; view: AreasPanelView }) {
  const ids = { add: useId(), rename: useId(), destination: useId(), copy: useId(), use: useId(), other: useId() };
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState("");
  const [renaming, setRenaming] = useState<{ area: Area; name: string; error: string | null } | null>(null);
  const [removing, setRemoving] = useState<{ area: Area; destination: string; error: string | null } | null>(null);
  const [resolutions, setResolutions] = useState<Record<string, string>>({});
  // Abbinare a un'area riscrive il nome che le persone hanno scritto: prima la finestra, con quante persone.
  const [matching, setMatching] = useState<{ key: string; value: string; ask: { title: string; description: string; confirmLabel: string }; error: string | null } | null>(null);
  const [copyFrom, setCopyFrom] = useState(view.sources[0]?.id ?? "");

  /** Un'azione: dopo, l'avviso breve o l'errore vicino a dove si agisce. */
  function run(task: () => Promise<AiReadinessActionState>, done?: () => void, failed?: (message: string) => void) {
    setError(null);
    startTransition(async () => {
      const result = await task();
      if (result.ok) {
        notifyDone(result.message ?? A.saved);
        done?.();
      } else {
        const message = Object.values(result.fieldErrors ?? {})[0] ?? result.message ?? A.failed;
        if (failed) failed(message);
        else setError(message);
      }
    });
  }

  const setOptions = (enabled: boolean, allowOther: boolean) => run(() => setReadinessAreasOptionsAction(workspaceId, assessmentId, { enabled, allowOther }));

  return (
    <section id={READINESS_ANCHORS.areas} aria-labelledby="aree-titolo" className="scroll-mt-20 space-y-4" data-slot="readiness-areas">
      <div className="space-y-1">
        <h2 id="aree-titolo" className="text-base font-semibold">
          {A.title}
        </h2>
        <p className="text-sm text-muted-foreground">{A.lead}</p>
      </div>

      <div className="divide-y rounded-xl border bg-card">
        <label htmlFor={ids.use} className="flex min-h-11 cursor-pointer items-center justify-between gap-4 px-4 py-2 text-sm sm:min-h-12">
          <span className="min-w-0">
            <span className="font-medium">{A.use}</span>
            {view.enabled ? null : <span className="block text-muted-foreground">{A.useOff}</span>}
          </span>
          <Switch id={ids.use} checked={view.enabled} disabled={pending} onCheckedChange={(on) => setOptions(on, view.allowOther)} data-testid="areas-use" />
        </label>
        {view.enabled ? (
          <label htmlFor={ids.other} className="flex min-h-11 cursor-pointer items-center justify-between gap-4 px-4 py-2 text-sm sm:min-h-12">
            <span className="min-w-0">
              <span className="font-medium">{A.allowOther}</span>
              <span className="block text-muted-foreground">{A.allowOtherHint}</span>
            </span>
            <Switch id={ids.other} checked={view.allowOther} disabled={pending} onCheckedChange={(on) => setOptions(true, on)} data-testid="areas-other" />
          </label>
        ) : null}
      </div>

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {view.warning ? (
        <p role="status" className="rounded-lg border px-4 py-2 text-sm" data-testid="areas-warning">
          {view.warning}
        </p>
      ) : null}

      {view.list.length ? (
        <div className="space-y-1.5">
          <h3 className="text-sm font-medium">{A.listLabel}</h3>
          <ol className="divide-y rounded-xl border bg-card" data-testid="areas-list">
            {view.list.map((area, index) => (
              <li key={area.id} className="flex min-h-11 items-center gap-3 px-4 py-2 text-sm sm:min-h-12">
                <span className="flex min-w-0 flex-1 flex-col gap-0.5 sm:flex-row sm:items-baseline sm:justify-between sm:gap-6">
                  <span className="min-w-0 font-medium break-words">{area.name}</span>
                  <span className="text-muted-foreground sm:text-right">{A.counts(area.responses, area.invites)}</span>
                </span>
                <ActionMenu
                  label={A.menu(area.name)}
                  items={[
                    ...(index > 0 ? [{ label: A.upItem, disabled: pending, onSelect: () => run(() => moveReadinessAreaAction(workspaceId, assessmentId, area.id, "su")) }] : []),
                    ...(index < view.list.length - 1 ? [{ label: A.downItem, disabled: pending, onSelect: () => run(() => moveReadinessAreaAction(workspaceId, assessmentId, area.id, "giu")) }] : []),
                    { label: A.rename, disabled: pending, onSelect: () => setRenaming({ area, name: area.name, error: null }) },
                    { label: A.remove, destructive: true, disabled: pending, onSelect: () => setRemoving({ area, destination: "", error: null }) },
                  ]}
                />
              </li>
            ))}
          </ol>
        </div>
      ) : null}

      <form
        noValidate
        className="grid gap-1.5"
        onSubmit={(event) => {
          event.preventDefault();
          if (!adding.trim()) return;
          run(() => addReadinessAreasAction(workspaceId, assessmentId, adding), () => setAdding(""));
        }}
      >
        <Label htmlFor={ids.add}>{A.addLabel}</Label>
        <Textarea id={ids.add} value={adding} onChange={(event) => setAdding(event.target.value)} rows={3} className="min-h-24 text-base sm:text-sm" data-testid="areas-add" />
        <p className="text-xs text-muted-foreground">{A.addHint}</p>
        <div>
          <Button type="submit" variant="outline" className="min-h-11 sm:min-h-9" disabled={pending || !adding.trim()}>
            {pending ? A.adding : A.add}
          </Button>
        </div>
      </form>

      {view.enabled && view.transversal.people ? (
        <p className="text-sm text-muted-foreground" data-testid="areas-transversal">
          {A.transversalCount(view.transversal.responses)}
        </p>
      ) : null}

      {view.enabled && view.unmatched.length ? (
        <div>
          <Fold id="aree-da-abbinare" title={A.unmatchedTitle(view.unmatched.length)} summary={A.unmatchedHint} level={3}>
            <ul className="mb-4 divide-y rounded-xl border bg-card" data-testid="areas-unmatched">
              {view.unmatched.map((group, index) => {
                const value = resolutions[group.key] ?? "";
                const selectId = `${ids.copy}-gruppo-${index}`;
                return (
                  <li key={group.key} className="grid gap-2 px-4 py-3 text-sm">
                    <span className="flex min-w-0 flex-col gap-0.5 sm:flex-row sm:items-baseline sm:justify-between sm:gap-6">
                      <span className="min-w-0 font-medium break-words">{group.label}</span>
                      <span className="text-muted-foreground">{A.counts(group.responses, group.invites)}</span>
                    </span>
                    <form
                      noValidate
                      className="flex flex-col gap-2 sm:flex-row sm:items-center"
                      onSubmit={(event) => {
                        event.preventDefault();
                        if (!value) return;
                        const ask = areaMatchConfirmation(group, value, view.list);
                        if (ask) setMatching({ key: group.key, value, ask, error: null });
                        else run(() => resolveUnmatchedAreaAction(workspaceId, assessmentId, group.key, value));
                      }}
                    >
                      <label htmlFor={selectId} className="sr-only">
                        {A.resolveLabel(group.label)}
                      </label>
                      <select id={selectId} value={value} onChange={(event) => setResolutions((current) => ({ ...current, [group.key]: event.target.value }))} className={SELECT}>
                        <option value="">{A.resolveChoose}</option>
                        {view.list.map((area) => (
                          <option key={area.id} value={areaChoice(area.id)}>
                            {A.resolveArea(area.name)}
                          </option>
                        ))}
                        <option value="nuova">{A.resolveNew}</option>
                        <option value={AREA_TRANSVERSAL}>{A.resolveTransversal}</option>
                      </select>
                      <Button type="submit" variant="outline" className="min-h-11 shrink-0 sm:min-h-9" disabled={pending || !value}>
                        {A.resolve}
                      </Button>
                    </form>
                  </li>
                );
              })}
            </ul>
          </Fold>
        </div>
      ) : null}

      {view.sources.length ? (
        <div>
          <Fold id="aree-copia" title={A.copyTitle} summary={A.copyHint} level={3}>
            <form
              noValidate
              className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-end"
              onSubmit={(event) => {
                event.preventDefault();
                if (copyFrom) run(() => copyReadinessAreasAction(workspaceId, assessmentId, copyFrom));
              }}
            >
              <div className="grid min-w-0 flex-1 gap-1.5">
                <Label htmlFor={ids.copy}>{A.copyLabel}</Label>
                <select id={ids.copy} value={copyFrom} onChange={(event) => setCopyFrom(event.target.value)} className={SELECT}>
                  {view.sources.map((source) => (
                    <option key={source.id} value={source.id}>
                      {source.label}
                    </option>
                  ))}
                </select>
              </div>
              <Button type="submit" variant="outline" className="min-h-11 shrink-0 sm:min-h-9" disabled={pending || !copyFrom}>
                {A.copy}
              </Button>
            </form>
          </Fold>
        </div>
      ) : null}

      {renaming ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open && !pending) setRenaming(null);
          }}
          title={A.renameTitle(renaming.area.name)}
          confirmLabel={A.renameSave}
          pending={pending}
          confirmDisabled={!renaming.name.trim()}
          onConfirm={() => {
            const target = renaming;
            run(
              () => renameReadinessAreaAction(workspaceId, assessmentId, target.area.id, target.name),
              () => setRenaming(null),
              (message) => setRenaming((current) => (current ? { ...current, error: message } : current)),
            );
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor={ids.rename}>{A.renameLabel}</Label>
            <Input
              id={ids.rename}
              value={renaming.name}
              maxLength={80}
              autoComplete="off"
              onChange={(event) => setRenaming({ ...renaming, name: event.target.value, error: null })}
              aria-invalid={renaming.error ? true : undefined}
              className="h-11 text-base sm:h-9 sm:text-sm"
            />
            <p className="text-xs text-muted-foreground">{A.renameHint}</p>
            {renaming.error ? (
              <p role="alert" className="text-xs text-destructive">
                {renaming.error}
              </p>
            ) : null}
          </div>
        </ConfirmDialog>
      ) : null}

      {matching ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open && !pending) setMatching(null);
          }}
          title={matching.ask.title}
          description={matching.ask.description}
          confirmLabel={matching.ask.confirmLabel}
          destructive
          pending={pending}
          onConfirm={() => {
            const target = matching;
            run(
              () => resolveUnmatchedAreaAction(workspaceId, assessmentId, target.key, target.value),
              () => setMatching(null),
              (message) => setMatching((current) => (current ? { ...current, error: message } : current)),
            );
          }}
        >
          {matching.error ? (
            <p role="alert" className="text-xs text-destructive">
              {matching.error}
            </p>
          ) : null}
        </ConfirmDialog>
      ) : null}

      {removing ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open && !pending) setRemoving(null);
          }}
          title={A.removeTitle(removing.area.name)}
          description={removing.area.people ? A.removeLinked(removing.area.people) : A.removeEmpty}
          confirmLabel={A.confirmRemove}
          destructive
          pending={pending}
          confirmDisabled={removing.area.people > 0 && !removing.destination}
          onConfirm={() => {
            const target = removing;
            run(
              () => deleteReadinessAreaAction(workspaceId, assessmentId, target.area.id, target.area.people ? target.destination : null),
              () => setRemoving(null),
              (message) => setRemoving((current) => (current ? { ...current, error: message } : current)),
            );
          }}
        >
          {removing.area.people ? (
            <div className="grid gap-1.5">
              <Label htmlFor={ids.destination}>{A.destination}</Label>
              <select
                id={ids.destination}
                value={removing.destination}
                onChange={(event) => setRemoving({ ...removing, destination: event.target.value, error: null })}
                aria-invalid={removing.error ? true : undefined}
                className={SELECT}
                data-testid="areas-destination"
              >
                <option value="">{A.resolveChoose}</option>
                {view.list
                  .filter((area) => area.id !== removing.area.id)
                  .map((area) => (
                    <option key={area.id} value={area.id}>
                      {area.name}
                    </option>
                  ))}
                <option value={AREA_UNMATCHED}>{A.destinationUnmatched}</option>
              </select>
              {removing.error ? (
                <p role="alert" className="text-xs text-destructive">
                  {removing.error}
                </p>
              ) : null}
            </div>
          ) : removing.error ? (
            <p role="alert" className="text-xs text-destructive">
              {removing.error}
            </p>
          ) : null}
        </ConfirmDialog>
      ) : null}
    </section>
  );
}
