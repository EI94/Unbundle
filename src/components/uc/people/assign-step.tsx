"use client";

import Link from "next/link";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { ChoiceSelect, type ChoiceGroup } from "./choice-select";
import { formatCountIt } from "@/lib/uc/views/format";


/** Un referente che si può scegliere per un ruolo. */
export interface AssignContactOption {
  id: string;
  name: string;
  roleLabel: string | null;
}

/** Il ruolo dello schema con le domande senza referente (righe «Senza referente»). */
export interface AssignRole {
  roleKey: string;
  roleLabel: string;
  questions: number;
  suggestedContactIds: readonly string[];
}

/** Prima i referenti con lo stesso ruolo, poi gli altri. */
export function contactGroupsFor(suggestedIds: readonly string[], contacts: readonly AssignContactOption[]): ChoiceGroup[] {
  const label = (c: AssignContactOption) => (c.roleLabel ? `${c.name} · ${c.roleLabel}` : c.name);
  const suggested = contacts.filter((c) => suggestedIds.includes(c.id));
  const others = contacts.filter((c) => !suggestedIds.includes(c.id));
  if (suggested.length === 0) return [{ options: others.map((c) => ({ value: c.id, label: label(c) })) }];
  return [
    { label: "Con questo ruolo", options: suggested.map((c) => ({ value: c.id, label: label(c) })) },
    ...(others.length > 0 ? [{ label: "Altri referenti", options: others.map((c) => ({ value: c.id, label: label(c) })) }] : []),
  ];
}

/** La scelta proposta: l'unico referente con lo stesso ruolo, se ce n'è uno solo. */
export function suggestedChoice(role: Pick<AssignRole, "suggestedContactIds">, contacts: readonly AssignContactOption[]): string {
  const usable = role.suggestedContactIds.filter((id) => contacts.some((c) => c.id === id));
  return usable.length === 1 ? usable[0] : "";
}

/**
 * Passo 1 di «Invia le domande» (DESIGN §3.9.2): per ogni ruolo con domande
 * senza referente, chi risponde. La scelta resta al pannello, che assegna con
 * «Avanti». Sostituisce «Assegna per ruolo» del catalogo.
 */
export function AssignStep({
  roles,
  contacts,
  choices,
  onChoose,
  includeAssigned,
  onIncludeAssigned,
  addHref,
}: {
  roles: readonly AssignRole[];
  contacts: readonly AssignContactOption[];
  choices: Readonly<Record<string, string>>;
  onChoose: (roleKey: string, contactId: string) => void;
  includeAssigned: boolean;
  onIncludeAssigned: (value: boolean) => void;
  /** «+ Aggiungi un referente»: il pannello di aggiunta, poi di nuovo qui. */
  addHref: string | null;
}) {
  return (
    <div className="space-y-4">
      <ul className="divide-y divide-border rounded-xl ring-1 ring-foreground/10">
        {roles.map((r) => (
          <li key={r.roleKey} className="flex min-w-0 flex-col gap-2 px-3 py-3 sm:flex-row sm:items-center">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium break-words">{r.roleLabel}</p>
              <p className="text-xs text-muted-foreground tabular-nums">
                {formatCountIt(r.questions)} {r.questions === 1 ? "domanda senza referente" : "domande senza referente"}
              </p>
            </div>
            <ChoiceSelect
              className="sm:w-64"
              ariaLabel={`Chi risponde per ${r.roleLabel}`}
              value={choices[r.roleKey] ?? ""}
              onChange={(v) => onChoose(r.roleKey, v)}
              placeholder="Scegli"
              groups={contactGroupsFor(r.suggestedContactIds, contacts)}
            />
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label htmlFor="uc-assign-overwrite" className="flex min-h-11 items-center gap-2 text-sm sm:min-h-8">
          <Switch id="uc-assign-overwrite" checked={includeAssigned} onCheckedChange={(v) => onIncludeAssigned(v)} />
          Affida anche quelle già affidate
        </label>
        {addHref && (
          <Button variant="ghost" className="min-h-11 sm:min-h-8" render={<Link href={addHref} scroll={false} />} nativeButton={false}>
            <Plus aria-hidden />
            Aggiungi un referente
          </Button>
        )}
      </div>
    </div>
  );
}
