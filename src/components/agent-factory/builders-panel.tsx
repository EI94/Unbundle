"use client";

import { useState, useTransition } from "react";
import { Check, Copy, UserPlus } from "lucide-react";
import { BuilderFacts } from "@/components/agent-factory/builder-facts";
import { ChoiceSelect } from "@/components/uc/people/choice-select";
import { useUcAction } from "@/components/uc/catalog/use-uc-action";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { createWorkspaceInvitationAction } from "@/lib/actions/workspace-collaboration";
import { addBuilderAction, inviteCaseOnlyAction, removeBuilderAction, resendCaseOnlyInviteAction, revokeCaseOnlyInviteAction } from "@/lib/actions/use-case-workspace-team";
import type { BuilderRow } from "@/lib/db/queries/use-case-workspace-team";
import { ROLE_LABEL } from "@/lib/uc/views/labels";
import {
  builderCandidateGroups,
  builderStateText,
  builderWhereText,
  CASE_ONLY_TEXT,
  caseOnlyBuilderFacts,
  caseOnlyRemoveConfirm,
  EXTERNAL_ROLE_HINT,
  externalRemoveConfirm,
  type BuilderCandidateView,
} from "@/lib/use-cases/factory/builders-text";
import { TextAction } from "@/components/ui-10/row";
import { FACTORY_TEXT } from "./factory-text";

const T = FACTORY_TEXT.builders;

const LS_ROLES = [
  { value: "ls_sviluppatore", label: "Sviluppatore" },
  { value: "ls_analista", label: "Analista" },
  { value: "ls_lead", label: "Responsabile" },
] as const;
const EXTERNAL_ROLE = { value: "builder_esterno", label: "Sviluppatore esterno" } as const;
/** Nell'elenco di «Persona»: chi non è ancora nel workspace, da invitare con la sua e-mail. */
export const NEW_PERSON = "__nuova__";

export interface WhereChoice {
  useCaseId: string;
  code: string;
  title: string;
}

/** (8.0d-2) Un invito «Solo questo use case» in attesa o scaduto, con i fatti della riga già scritti (mai il token). */
export interface CaseOnlyInviteView {
  invitationId: string;
  email: string;
  expired: boolean;
  /** «da fuori · solo XX-0012 · invito inviato, scade il 3 dic» (`caseOnlyInviteFacts`). */
  facts: string[];
}

/** (8.0d-2) Uno use case del modulo dell'invito: `note`, il perché di uno spento («di XX-0013 non sei responsabile»). */
export interface CaseOnlyChoiceView {
  useCaseId: string;
  code: string;
  title: string;
  note: string | null;
}

/** «Chi costruisce», come lo legge la pagina del manager di Lateral Space. */
export interface FactoryBuildersData {
  rows: BuilderRow[];
  /** Le persone tra cui scegliere; `blocked`: perché da fuori oggi non può costruire (si vede, non si sceglie). */
  candidates: BuilderCandidateView[];
  choices: WhereChoice[];
  /** (8.2b) I repository (in minuscolo) con una chiave della CI viva: la conferma di «Togli» chiede di ruotarla. */
  ciLive: string[];
  /** Chi guarda può invitare nel workspace: l'e-mail nuova crea l'invito (come Analista). */
  canInvite: boolean;
  /** (8.0d-2) Gli inviti «Solo questo use case» in attesa o scaduti da poco, con «Rimanda» e «Annulla». */
  invites?: CaseOnlyInviteView[];
  /** (8.0d-2) Gli use case con la realizzazione aperta, per l'invito e per un caso in più a «Solo questo use case». */
  inviteChoices?: CaseOnlyChoiceView[];
}

/**
 * Una persona di «Chi costruisce»: nome, da fuori o no, ruolo, dove, la CLI (o perché da fuori oggi non costruisce),
 * e «Togli» con la conferma (8.0c): per chi viene da fuori i casi e i repository di GitHub (da togliere a mano), e con
 * una chiave della CI viva sui suoi repository la richiesta di ruotarla (8.2b).
 */
export function BuilderLine({ workspaceId, m, ciLive }: { workspaceId: string; m: BuilderRow; ciLive: ReadonlySet<string> }) {
  const role = m.external ? "Sviluppatore" : ROLE_LABEL[m.role as keyof typeof ROLE_LABEL];
  const ciRepos = m.repos.filter((repo) => ciLive.has(repo.toLowerCase()));
  // (8.0d-2) «Solo questo use case»: «da fuori · solo XX-0012 · CLI collegata»; «Togli» lo fa uscire dal workspace.
  const facts = m.caseOnly ? caseOnlyBuilderFacts(m.caseOnly) : [...(m.external ? ["esterno"] : []), role, builderWhereText(m.where, m.whereCodes), builderStateText(m)];
  const confirm = m.caseOnly
    ? caseOnlyRemoveConfirm({ name: m.name, codes: m.caseOnly.codes, repos: m.repos, ciRepos })
    : m.external
    ? externalRemoveConfirm({ name: m.name, openCases: m.openCases, repos: m.repos, ciRepos })
    : {
        title: `Togliere ${m.name} da chi costruisce?`,
        text: `Esce da tutti i casi aperti dove è ${role.toLowerCase()} e non entra in quelli nuovi; i compiti che ha lì tornano da prendere. I ruoli dati caso per caso restano; l'unico responsabile di un caso non si toglie.`,
      };
  return (
    <li className="flex min-h-11 items-center justify-between gap-3 py-2 text-sm">
      <span className="min-w-0">
        <span className="font-medium break-words">{m.name}</span>
        <BuilderFacts email={m.external ? null : m.email} facts={facts} />
      </span>
      <RemoveBuilder workspaceId={workspaceId} userId={m.userId} name={m.name} title={confirm.title} text={confirm.text} />
    </li>
  );
}

/**
 * «Togli» da chi costruisce, con la conferma dell'app: per chi viene da fuori dice quanti casi e i repository di GitHub
 * (che si tolgono a mano); per Lateral Space i casi aperti dal ruolo del team. Fantasma nella riga, rosso nella finestra.
 */
export function RemoveBuilder({ workspaceId, userId, name, title, text }: { workspaceId: string; userId: string; name: string; title: string; text: string }) {
  const { pending, run } = useUcAction();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" variant="ghost" className="min-h-11 shrink-0 sm:min-h-8" disabled={pending} aria-label={`Togli ${name} da chi costruisce`} onClick={() => setOpen(true)}>
        Togli
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={title}
        description={text}
        confirmLabel="Togli"
        destructive
        pending={pending}
        onConfirm={() => {
          setOpen(false);
          run(() => removeBuilderAction(workspaceId, userId));
        }}
      />
    </>
  );
}

/** Il link d'invito appena creato, con «Copia il link»: si vede una volta, come in Impostazioni › Team. */
function InviteReady({ url, message = T.inviteReady, copyLabel = T.copyLink }: { url: string; message?: string; copyLabel?: string }) {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }
  return (
    <div role="status" data-slot="builder-invite-ready" className="space-y-2 rounded-lg border p-3">
      <p className="text-sm">{message}</p>
      <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center">
        <Input readOnly value={url} aria-label={T.copyLink} onFocus={(event) => event.currentTarget.select()} className="min-h-11 min-w-0 font-mono text-base sm:min-h-9 sm:text-xs" />
        <Button type="button" variant="outline" className="min-h-11 shrink-0 sm:min-h-9" onClick={() => void copy()}>
          {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
          {copied ? T.copied : copyLabel}
        </Button>
      </div>
      {failed ? <p className="text-xs text-muted-foreground">{T.copyFailed}</p> : null}
    </div>
  );
}

/**
 * I gruppi di «Persona»: «Lateral Space» ed «Esterni» e, a chi può invitare nel workspace, «Una persona nuova, per
 * e-mail». Senza `canInvite` quella voce non c'è: l'invito lo rifiuterebbe il server.
 */
export function builderPersonGroups(data: Pick<FactoryBuildersData, "candidates" | "canInvite"> & { rows?: readonly BuilderRow[] }) {
  const caseOnly = caseOnlyCandidates(data.rows ?? []);
  return [
    ...builderCandidateGroups(data.candidates),
    // (8.0d-2) Chi lavora già «Solo questo use case»: un caso in più, mai «tutti».
    ...(caseOnly.length ? [{ label: CASE_ONLY_TEXT.candidatesGroup, options: caseOnly.map((p) => ({ value: p.userId, label: p.name })) }] : []),
    ...(data.canInvite ? [{ options: [{ value: NEW_PERSON, label: T.newEmail }] }] : []),
  ];
}

/** (8.0d-2) Le persone «Solo questo use case» di «Chi costruisce», per nome, con i casi a cui lavorano già. */
export function caseOnlyCandidates(rows: readonly BuilderRow[]): { userId: string; name: string; useCaseIds: string[] }[] {
  return rows
    .filter((r) => r.caseOnly)
    .map((r) => ({ userId: r.userId, name: r.name, useCaseIds: r.caseOnly?.useCaseIds ?? [] }))
    .sort((a, b) => a.name.localeCompare(b.name, "it"));
}

/** L'azione dell'invito, come la chiama il modulo (nei test, finta). */
export type InviteAction = typeof createWorkspaceInvitationAction;

/**
 * (Revisione 6b) L'invito di una persona nuova: il link d'invito del workspace per la sua e-mail, sempre come Analista
 * (il ruolo che serve per costruire). Unbundle non lo manda: lo manda chi aggiunge. Il server rifà i suoi controlli.
 */
export async function inviteNewBuilder(workspaceId: string, email: string, create: InviteAction = createWorkspaceInvitationAction): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  const form = new FormData();
  form.set("email", email.trim());
  form.set("role", "analyst");
  try {
    const result = await create(workspaceId, { ok: true }, form);
    if (result.ok && result.data) return { ok: true, url: result.data.inviteUrl };
    return { ok: false, error: result.fieldErrors?.email ?? result.message ?? T.inviteFailed };
  } catch {
    return { ok: false, error: T.inviteFailed };
  }
}

/**
 * (8.0c, rilascio 10 §3.6) «Aggiungi» a chi costruisce: la persona tra i collaboratori del workspace, in due gruppi
 * («Lateral Space» ed «Esterni»), il ruolo, e per chi viene da fuori il «Dove». Per una persona già presente da fuori
 * cambia il «Dove». (Ondata 6b) A chi può invitare nel workspace anche «Una persona nuova, per e-mail»: crea l'invito
 * come Analista (il link si manda a mano); quando la persona entra, si aggiunge da qui.
 */
export function AddBuilder({ workspaceId, data, onDone }: { workspaceId: string; data: FactoryBuildersData; onDone?: () => void }) {
  const { pending, run } = useUcAction();
  const [inviting, startInvite] = useTransition();
  const [userId, setUserId] = useState("");
  const [role, setRole] = useState("");
  const [where, setWhere] = useState<"tutti" | "alcuni">("tutti");
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [email, setEmail] = useState("");
  const [emailError, setEmailError] = useState<string | null>(null);
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
  const [consent, setConsent] = useState(false);
  const { candidates, choices } = data;
  const newPerson = data.canInvite && userId === NEW_PERSON;
  // (8.0d-2) Una persona «Solo questo use case»: un caso in più, con gli use case dell'invito e la spunta del cliente.
  const caseOnlyPerson = caseOnlyCandidates(data.rows).find((p) => p.userId === userId) ?? null;
  const candidate = candidates.find((c) => c.userId === userId && !c.blocked) ?? null;
  const external = (candidate !== null && !candidate.isLateralSpace) || caseOnlyPerson !== null;
  const roles = external ? [EXTERNAL_ROLE] : LS_ROLES;
  const ready = caseOnlyPerson ? role === EXTERNAL_ROLE.value && picked.size > 0 && consent : Boolean(candidate && role && (!external || where === "tutti" || picked.size > 0));
  const groups = builderPersonGroups(data);

  const invite = () => {
    setEmailError(null);
    startInvite(async () => {
      const result = await inviteNewBuilder(workspaceId, email);
      if (result.ok) {
        setInviteUrl(result.url);
        setEmail("");
      } else setEmailError(result.error);
    });
  };

  return (
    <form
      className="space-y-3"
      data-slot="builder-add"
      onSubmit={(e) => {
        e.preventDefault();
        if (newPerson) {
          if (email.trim()) invite();
          return;
        }
        if (!ready) return;
        const input = caseOnlyPerson
          ? { userId, role: EXTERNAL_ROLE.value, where: [...picked], consent }
          : { userId, role, where: external ? (where === "tutti" ? "tutti" : [...picked]) : "tutti" };
        run(() => addBuilderAction(workspaceId, input), {
          onSuccess: () => {
            setUserId("");
            setRole("");
            setWhere("tutti");
            setPicked(new Set());
            setConsent(false);
            onDone?.();
          },
        });
      }}
    >
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <div className="min-w-0 space-y-1.5">
          <Label htmlFor="builder-person" className="text-xs">
            {T.person}
          </Label>
          <ChoiceSelect
            id="builder-person"
            value={userId}
            placeholder={T.choose}
            onChange={(v) => {
              setInviteUrl(null);
              if (v === NEW_PERSON && data.canInvite) {
                setUserId(NEW_PERSON);
                setRole("");
                return;
              }
              setPicked(new Set());
              setConsent(false);
              if (caseOnlyCandidates(data.rows).some((p) => p.userId === v)) {
                setUserId(v);
                setRole(EXTERNAL_ROLE.value);
                return;
              }
              const next = candidates.find((c) => c.userId === v && !c.blocked);
              setUserId(next ? v : "");
              setRole(next ? (next.isLateralSpace ? "ls_sviluppatore" : EXTERNAL_ROLE.value) : "");
            }}
            groups={groups}
          />
          {newPerson ? null : <p className="text-xs text-muted-foreground">{data.canInvite ? T.notFound : T.notFoundNoInvite}</p>}
        </div>
        {newPerson ? (
          <div className="min-w-0 space-y-1.5">
            <Label htmlFor="builder-email" className="text-xs">
              {T.emailLabel}
            </Label>
            <Input
              id="builder-email"
              type="email"
              autoComplete="off"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              aria-invalid={emailError ? true : undefined}
              aria-describedby="builder-email-hint"
              className="min-h-11 text-base sm:min-h-9 sm:text-sm"
            />
            <p id="builder-email-hint" className={emailError ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
              {emailError ?? T.emailHint}
            </p>
          </div>
        ) : (
          <div className="min-w-0 space-y-1.5">
            <Label htmlFor="builder-role" className="text-xs">
              {T.role}
            </Label>
            <ChoiceSelect id="builder-role" value={role} placeholder={T.choose} disabled={!candidate && !caseOnlyPerson} onChange={setRole} groups={[{ options: roles.map((r) => ({ value: r.value, label: r.label })) }]} />
          </div>
        )}
      </div>

      {caseOnlyPerson ? (
        <CaseOnlyMoreCases
          choices={data.inviteChoices ?? []}
          has={caseOnlyPerson.useCaseIds}
          picked={picked}
          onPicked={setPicked}
          consent={consent}
          onConsent={setConsent}
        />
      ) : external ? (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">{EXTERNAL_ROLE_HINT}</p>
          <fieldset className="space-y-1.5">
            <legend className="text-xs font-medium">{T.where}</legend>
            <label className="flex min-h-11 items-center gap-2 text-sm sm:min-h-8">
              <input type="radio" name="builder-where" value="tutti" checked={where === "tutti"} onChange={() => setWhere("tutti")} />
              {T.whereAll}
            </label>
            <label className="flex min-h-11 items-center gap-2 text-sm sm:min-h-8">
              <input type="radio" name="builder-where" value="alcuni" checked={where === "alcuni"} onChange={() => setWhere("alcuni")} />
              {T.whereSome}
            </label>
          </fieldset>
          {where === "alcuni" ? (
            choices.length ? (
              <ul className="max-h-64 space-y-1 overflow-y-auto rounded-md border p-2" aria-label={T.whereLabel}>
                {choices.map((c) => (
                  <li key={c.useCaseId}>
                    <label className="flex min-h-11 items-start gap-2 py-1 text-sm sm:min-h-8">
                      <Checkbox
                        className="mt-0.5"
                        checked={picked.has(c.useCaseId)}
                        onCheckedChange={(checked) => {
                          const next = new Set(picked);
                          if (checked) next.add(c.useCaseId);
                          else next.delete(c.useCaseId);
                          setPicked(next);
                        }}
                      />
                      <span className="min-w-0">
                        {c.code ? <span className="font-medium tabular-nums">{c.code}</span> : null}
                        {c.code ? " · " : ""}
                        {c.title}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">{T.noChoices}</p>
            )
          ) : null}
        </div>
      ) : null}

      {/* (Rilascio 10, §3.6) Bordato: il pulsante pieno della pagina è il prossimo passo. */}
      {newPerson ? (
        <Button type="submit" variant="outline" className="min-h-11 sm:min-h-9" disabled={inviting || !email.trim()}>
          <UserPlus aria-hidden />
          {T.invite}
        </Button>
      ) : (
        <Button type="submit" variant="outline" className="min-h-11 sm:min-h-9" disabled={pending || !ready}>
          {T.add}
        </Button>
      )}
      {inviteUrl ? <InviteReady url={inviteUrl} /> : null}
    </form>
  );
}

/** (8.0d-2) La spunta del cliente (D5): obbligatoria per l'invito e per un caso in più a «Solo questo use case». */
function ConsentBox({ id, checked, onChange }: { id: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label htmlFor={id} className="flex min-h-11 items-start gap-2 py-1 text-sm sm:min-h-8">
      <Checkbox id={id} className="mt-0.5" checked={checked} onCheckedChange={(value) => onChange(value === true)} />
      <span className="min-w-0">{CASE_ONLY_TEXT.consent}</span>
    </label>
  );
}

/** (8.0d-2) Uno use case dell'invito come opzione: «XX-0012 · Titolo», spento con il perché (`note`). */
function choiceOption(c: CaseOnlyChoiceView) {
  return { value: c.useCaseId, label: c.code ? `${c.code} · ${c.title}` : c.title, ...(c.note ? { disabled: true, note: c.note } : {}) };
}

/**
 * (8.0d-2, §2.2 punto 7) «Aggiungi» per una persona «Solo questo use case»: niente «In tutti i casi», solo gli use case in
 * più, con gli stessi controlli dell'invito (gli spenti dicono perché; quelli che ha già sono spenti, «ci lavora già») e
 * la spunta del cliente.
 */
function CaseOnlyMoreCases({
  choices,
  has,
  picked,
  onPicked,
  consent,
  onConsent,
}: {
  choices: readonly CaseOnlyChoiceView[];
  has: readonly string[];
  picked: ReadonlySet<string>;
  onPicked: (next: ReadonlySet<string>) => void;
  consent: boolean;
  onConsent: (checked: boolean) => void;
}) {
  const mine = new Set(has.map((id) => id.toLowerCase()));
  return (
    <div className="space-y-2" data-slot="case-only-more">
      <p className="text-xs text-muted-foreground">{CASE_ONLY_TEXT.addHint}</p>
      {choices.length ? (
        <ul className="max-h-64 space-y-1 overflow-y-auto rounded-md border p-2" aria-label={CASE_ONLY_TEXT.addCases}>
          {choices.map((c) => {
            const already = mine.has(c.useCaseId.toLowerCase());
            const note = already ? CASE_ONLY_TEXT.alreadyHas : c.note;
            return (
              <li key={c.useCaseId}>
                <label className="flex min-h-11 items-start gap-2 py-1 text-sm sm:min-h-8">
                  <Checkbox
                    className="mt-0.5"
                    disabled={Boolean(note)}
                    checked={already || picked.has(c.useCaseId)}
                    onCheckedChange={(checked) => {
                      const next = new Set(picked);
                      if (checked) next.add(c.useCaseId);
                      else next.delete(c.useCaseId);
                      onPicked(next);
                    }}
                  />
                  <span className="min-w-0">
                    {c.code ? <span className="font-medium tabular-nums">{c.code}</span> : null}
                    {c.code ? " · " : ""}
                    {c.title}
                    {note ? <span className="block text-xs text-muted-foreground">{note}</span> : null}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">{CASE_ONLY_TEXT.noChoices}</p>
      )}
      <ConsentBox id="builder-case-only-consent" checked={consent} onChange={onConsent} />
    </div>
  );
}

/**
 * (8.0d-2, §2.2, §2.9) «Invita da fuori, per un solo use case»: «E-mail», «Use case» (gli spenti con il perché), la
 * spunta del cliente e «Invita». Il server ricontrolla tutto. Con l'e-mail partita, il messaggio; senza (manca l'ok del
 * cliente ai sub-responsabili, o l'invio non è riuscito), il link da mandare a mano, con «Copia».
 */
export function CaseOnlyInviteForm({ workspaceId, choices }: { workspaceId: string; choices: readonly CaseOnlyChoiceView[] }) {
  const { pending, run } = useUcAction();
  const [email, setEmail] = useState("");
  const [useCaseId, setUseCaseId] = useState("");
  const [consent, setConsent] = useState(false);
  const [link, setLink] = useState<{ url: string; message: string } | null>(null);
  const usable = choices.some((c) => !c.note && c.useCaseId === useCaseId);
  const ready = email.trim() !== "" && usable && consent;
  if (!choices.length) return <p className="text-sm text-muted-foreground">{CASE_ONLY_TEXT.noChoices}</p>;
  return (
    <form
      className="space-y-3"
      data-slot="case-only-invite"
      onSubmit={(e) => {
        e.preventDefault();
        if (!ready) return;
        setLink(null);
        run(() => inviteCaseOnlyAction(workspaceId, { email: email.trim(), useCaseId, consent }), {
          onSuccess: (data) => {
            setLink(data.link ? { url: data.link, message: data.note } : null);
            setEmail("");
            setUseCaseId("");
            setConsent(false);
          },
        });
      }}
    >
      <p className="text-sm text-muted-foreground">{CASE_ONLY_TEXT.inviteLead}</p>
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <div className="min-w-0 space-y-1.5">
          <Label htmlFor="case-only-email" className="text-xs">
            {CASE_ONLY_TEXT.email}
          </Label>
          <Input
            id="case-only-email"
            type="email"
            autoComplete="off"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            className="min-h-11 text-base sm:min-h-9 sm:text-sm"
          />
        </div>
        <div className="min-w-0 space-y-1.5">
          <Label htmlFor="case-only-use-case" className="text-xs">
            {CASE_ONLY_TEXT.useCase}
          </Label>
          <ChoiceSelect id="case-only-use-case" value={useCaseId} placeholder={CASE_ONLY_TEXT.choose} onChange={setUseCaseId} groups={[{ options: choices.map(choiceOption) }]} />
        </div>
      </div>
      <ConsentBox id="case-only-consent" checked={consent} onChange={setConsent} />
      {/* (Rilascio 10, §3.6) Bordato: il pulsante pieno della pagina è il prossimo passo. */}
      <Button type="submit" variant="outline" className="min-h-11 sm:min-h-9" disabled={pending || !ready}>
        <UserPlus aria-hidden />
        {CASE_ONLY_TEXT.invite}
      </Button>
      {link ? <InviteReady url={link.url} message={link.message} copyLabel={CASE_ONLY_TEXT.copy} /> : null}
    </form>
  );
}

/**
 * (8.0d-2, §2.4, §2.9) Un invito in attesa o scaduto: «{e-mail} · da fuori · solo XX-0012 · invito inviato, scade il …»,
 * con «Rimanda» (un invito nuovo, il vecchio non vale più) e «Annulla». Senza l'ok del cliente «Rimanda» dà il link.
 */
export function CaseOnlyInviteLine({ workspaceId, invite }: { workspaceId: string; invite: CaseOnlyInviteView }) {
  const { pending, run } = useUcAction();
  const [link, setLink] = useState<{ url: string; message: string } | null>(null);
  return (
    <li className="space-y-2 py-2 text-sm" data-invite={invite.expired ? "scaduto" : "in_attesa"}>
      <div className="flex min-h-11 items-center justify-between gap-3">
        <span className="min-w-0">
          <span className="font-medium break-all">{invite.email}</span>
          <BuilderFacts email={null} facts={invite.facts} />
        </span>
        <span className="flex shrink-0 gap-1">
          <Button
            type="button"
            variant="ghost"
            className="min-h-11 sm:min-h-8"
            disabled={pending}
            aria-label={`${CASE_ONLY_TEXT.resend} l'invito a ${invite.email}`}
            onClick={() => run(() => resendCaseOnlyInviteAction(workspaceId, invite.invitationId), { onSuccess: (data) => setLink(data.link ? { url: data.link, message: data.note } : null) })}
          >
            {CASE_ONLY_TEXT.resend}
          </Button>
          <Button
            type="button"
            variant="ghost"
            className="min-h-11 sm:min-h-8"
            disabled={pending}
            aria-label={`${CASE_ONLY_TEXT.cancel} l'invito a ${invite.email}`}
            onClick={() => run(() => revokeCaseOnlyInviteAction(workspaceId, invite.invitationId))}
          >
            {CASE_ONLY_TEXT.cancel}
          </Button>
        </span>
      </div>
      {link ? <InviteReady url={link.url} message={link.message} copyLabel={CASE_ONLY_TEXT.copy} /> : null}
    </li>
  );
}

/**
 * Il corpo del pannello «Chi costruisce»: l'elenco con «Togli» (e, 8.0d-2, gli inviti «Solo questo use case» in attesa),
 * poi «Aggiungi» (bordato) che apre il modulo e, sotto, «Invita da fuori, per un solo use case».
 */
export function BuildersPanelBody({ workspaceId, data }: { workspaceId: string; data: FactoryBuildersData }) {
  const [adding, setAdding] = useState(false);
  const [inviting, setInviting] = useState(false);
  const ciLive = new Set(data.ciLive);
  const invites = data.invites ?? [];
  return (
    <div className="space-y-4" data-slot="factory-builders">
      <p className="text-sm text-muted-foreground">{T.lead}</p>
      {data.rows.length || invites.length ? (
        <ul className="divide-y">
          {data.rows.map((m) => (
            <BuilderLine key={m.userId} workspaceId={workspaceId} m={m} ciLive={ciLive} />
          ))}
          {invites.map((invite) => (
            <CaseOnlyInviteLine key={invite.invitationId} workspaceId={workspaceId} invite={invite} />
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">{T.empty}</p>
      )}
      {adding ? (
        <div className="border-t pt-4">
          <AddBuilder workspaceId={workspaceId} data={data} />
        </div>
      ) : (
        <Button type="button" variant="outline" className="min-h-11 sm:min-h-9" onClick={() => setAdding(true)}>
          <UserPlus aria-hidden />
          {T.add}
        </Button>
      )}
      {data.inviteChoices === undefined ? null : inviting ? (
        <div className="border-t pt-4">
          <CaseOnlyInviteForm workspaceId={workspaceId} choices={data.inviteChoices} />
        </div>
      ) : (
        <div>
          <TextAction onClick={() => setInviting(true)}>{CASE_ONLY_TEXT.inviteLink}</TextAction>
        </div>
      )}
    </div>
  );
}
