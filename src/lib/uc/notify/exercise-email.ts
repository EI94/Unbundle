/**
 * Le e-mail dell'esercizio (rilascio 8.3a, docs/rilascio-8/RILASCIO-8.3-SPEC.md §4.2 «Testi: e-mail» e «Notifiche ed
 * e-mail»): il piano di invio e il testo. Un blocco a parte, come le e-mail della chiave della CI: la coda porta solo id
 * (l'evento dello storico o l'allarme), i fatti si rileggono all'invio.
 *
 * - `allarme_esercizio`: solo per gli allarmi critici ancora aperti, a chi costruisce il caso (al più una al giorno per caso
 *   e tipo, la chiave di deduplica).
 * - `agente_fermo`, `agente_acceso`, `gradino_cambiato`: al team del caso, all'AI Board e al responsabile del cliente; mai a
 *   chi ha agito (lo esclude la coda).
 * - `gradino_da_approvare`: all'AI Board (o al responsabile, se nel team non c'è), solo se la richiesta è ancora aperta.
 * - **L'ok ai sub-responsabili** del workspace (Resend è uno di loro) vale per tutti, Lateral Space compreso: senza, l'e-mail
 *   si annulla e resta la campanella. Chi non è più nel pubblico (uscito dal team, sceso di ruolo) non la riceve.
 * - Fuori dalla dashboard «caso d'uso»; l'oggetto con il modello del rilascio 10 («{Cliente}: {cosa} «{Titolo}»», mai il
 *   codice); testi calmi, senza nomi e senza testi dell'agente. La nota di chi ha agito (il «perché») è quella che la persona
 *   ha scritto per lo storico, accorciata.
 *
 * Modulo puro.
 */
import { checkEmailLink } from "./email-templates.ts";
import { emailSubject, oneLine, render, type Block, type EmailBrand, type RenderedEmail } from "./email-render.ts";
import type { AlertKind, AlertSeverity, Side, Step } from "../../use-cases/esercizio/vocab.ts";
import { STEP_TEXT } from "../../use-cases/esercizio/text.ts";
import { alertTodoText } from "../../use-cases/esercizio/view.ts";

/** Le cinque e-mail (le stesse di `EXERCISE_EMAIL_TEMPLATES` del modulo delle notifiche). */
export const EXERCISE_EMAIL_TEMPLATE_KEYS = ["allarme_esercizio", "agente_fermo", "agente_acceso", "gradino_da_approvare", "gradino_cambiato"] as const;
export type ExerciseEmailTemplateKey = (typeof EXERCISE_EMAIL_TEMPLATE_KEYS)[number];

export function isExerciseEmailTemplate(key: string): key is ExerciseEmailTemplateKey {
  return (EXERCISE_EMAIL_TEMPLATE_KEYS as readonly string[]).includes(key);
}

/** I fatti di un'e-mail dell'esercizio, riletti all'invio. */
export interface ExerciseMailFacts {
  /** Il workspace ha l'ok ai sub-responsabili della versione di oggi: per tutti, Lateral Space compreso. */
  ack: boolean;
  /** Le concessioni di chi costruisce da fuori si sono lette (la 0037): se no, l'e-mail aspetta il giro dopo. */
  ready: boolean;
  /** Chi riceve è ancora nel pubblico del modello. */
  inAudience: boolean;
  useCaseId: string;
  event: {
    kind: string;
    fromStep: Step | null;
    toStep: Step | null;
    side: Side;
    note: string | null;
    at: Date;
    measures: Record<string, unknown> | null;
    /** Quando è nato l'agente non aveva mai letto lo stato (il modello 1.6.0): il cambio è registrato, l'agente non lo vede. */
    unread: boolean;
  } | null;
  alert: { kind: AlertKind; severity: AlertSeverity; open: boolean; facts: Record<string, unknown>; judge: string | null } | null;
  /** Il gradino chiesto adesso (null: nessuna richiesta aperta). */
  requestedStep: Step | null;
  /** I limiti del gradino 3 (`gradini.limiti` di agent.yaml), testo del team. */
  limits: string | null;
}

/** Il caso dell'e-mail: il cliente, il titolo, lo stato. */
export interface ExerciseMailCase {
  clientName: string;
  title: string;
  status: string;
}

export type ExerciseEmailInput =
  | { template: "allarme_esercizio"; clientName: string; title: string; alert: string; link: string }
  | { template: "agente_fermo"; clientName: string; title: string; at: Date; now: Date; note: string | null; byUnbundle: boolean; unread: boolean; link: string }
  | { template: "agente_acceso"; clientName: string; title: string; at: Date; now: Date; step: Step; unread: boolean; link: string }
  | { template: "gradino_da_approvare"; clientName: string; title: string; step: Step; limits: string | null; measure: { ratio: number; weeks: number } | null; link: string }
  | { template: "gradino_cambiato"; clientName: string; title: string; step: Step; note: string | null; auto: string | null; unread: boolean; link: string };

export type ExerciseDeliveryPlan = { action: "send"; to: string; email: ExerciseEmailInput } | { action: "hold"; reason: string } | { action: "cancel"; reason: string };

/** Il motivo di un'e-mail senza l'ok ai sub-responsabili del workspace: resta la campanella. */
export const EXERCISE_SUBPROCESSORS_MISSING = "sub_responsabili_mancanti";

const cancel = (reason: string): ExerciseDeliveryPlan => ({ action: "cancel", reason });
const hold = (reason: string): ExerciseDeliveryPlan => ({ action: "hold", reason });

/**
 * Che cosa fare di un'e-mail dell'esercizio: inviarla (già composta dai fatti), tenerla, annullarla. Funzione pura, come
 * `planCiKeyDelivery`. `to`: l'indirizzo già controllato; `recipientIsUser`: la riga è per un utente (mai un contatto).
 */
export function planExerciseDelivery(i: {
  template: ExerciseEmailTemplateKey;
  to: string;
  recipientIsUser: boolean;
  workspaceId: string;
  c: ExerciseMailCase | null;
  f: ExerciseMailFacts | null | undefined;
  origin: string;
  now: Date;
}): ExerciseDeliveryPlan {
  if (!i.recipientIsUser) return cancel("destinatario_non_utente");
  const c = i.c;
  if (!c) return cancel("caso_assente");
  if (c.status === "chiuso") return cancel("caso_chiuso");
  // Un caso sospeso ferma l'agente: quell'e-mail parte; le altre aspettano la ripresa.
  if (c.status === "sospeso" && i.template !== "agente_fermo") return hold("caso_sospeso");
  const f = i.f;
  if (!f) return cancel("fatti_assenti");
  if (!f.ack) return cancel(EXERCISE_SUBPROCESSORS_MISSING);
  if (!f.ready) return hold("concessioni_non_lette");
  if (!f.inAudience) return cancel("destinatario_cambiato");
  const link = `${i.origin}/dashboard/${i.workspaceId.toLowerCase()}/use-cases/${f.useCaseId.toLowerCase()}/progetto`;
  const base = { clientName: i.c?.clientName ?? "", title: c.title, link };
  switch (i.template) {
    case "allarme_esercizio": {
      const a = f.alert;
      if (!a || !a.open) return cancel("allarme_rientrato");
      if (a.severity !== "critico") return cancel("allarme_non_critico");
      return { action: "send", to: i.to, email: { ...base, template: "allarme_esercizio", alert: alertTodoText({ kind: a.kind, facts: a.facts, judge: a.judge }) } };
    }
    case "agente_fermo": {
      const e = f.event;
      if (!e || e.kind !== "fermato") return cancel("evento_assente");
      // Fermato da Unbundle (il caso d'uso sospeso): la nota dello storico è della dashboard, l'e-mail dice il suo testo.
      const byUnbundle = e.side === "unbundle";
      return { action: "send", to: i.to, email: { ...base, template: "agente_fermo", at: e.at, now: i.now, note: byUnbundle ? null : e.note, byUnbundle, unread: e.unread } };
    }
    case "agente_acceso": {
      const e = f.event;
      if (!e || e.kind !== "riacceso" || !e.toStep) return cancel("evento_assente");
      return { action: "send", to: i.to, email: { ...base, template: "agente_acceso", at: e.at, now: i.now, step: e.toStep, unread: e.unread } };
    }
    case "gradino_da_approvare": {
      const e = f.event;
      if (!e || e.kind !== "chiesto" || !e.toStep) return cancel("evento_assente");
      if (f.requestedStep !== e.toStep) return cancel("richiesta_chiusa");
      const m = e.measures ?? {};
      const measure = typeof m.adesso === "number" && typeof m.settimane === "number" ? { ratio: m.adesso, weeks: m.settimane } : null;
      return { action: "send", to: i.to, email: { ...base, template: "gradino_da_approvare", step: e.toStep, limits: f.limits, measure } };
    }
    case "gradino_cambiato": {
      const e = f.event;
      if (!e || !e.toStep || !["approvato", "sceso", "sceso_da_solo"].includes(e.kind)) return cancel("evento_assente");
      return { action: "send", to: i.to, email: { ...base, template: "gradino_cambiato", step: e.toStep, note: e.kind === "sceso_da_solo" ? null : e.note, auto: e.kind === "sceso_da_solo" ? e.note : null, unread: e.unread } };
    }
  }
}

// ── Testi ─────────────────────────────────────────────────────────────

const TIME = new Intl.DateTimeFormat("it-IT", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Rome" });
const DAY = new Intl.DateTimeFormat("it-IT", { day: "2-digit", month: "2-digit", timeZone: "Europe/Rome" });
const ROME_DAY = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "Europe/Rome" });
const PCT = new Intl.NumberFormat("it-IT", { maximumFractionDigits: 0 });

/** «Dalle 10:42 di oggi», o «Dal 12/03 alle 10:42» se l'e-mail parte un altro giorno. */
function sinceText(at: Date, now: Date): string {
  return ROME_DAY.format(at) === ROME_DAY.format(now) ? `Dalle ${TIME.format(at)} di oggi` : `Dal ${DAY.format(at)} alle ${TIME.format(at)}`;
}

/** (Revisione) L'agente non ha mai letto lo stato (il modello 1.6.0): il cambio è registrato, l'agente non lo vede. */
const UNREAD = "Registrato; l'agente non lo legge ancora.";

/** Il piede: le e-mail dell'esercizio vanno anche alle persone del cliente, quindi non sono «interne». */
const FOOTER: Block = { small: "Email automatica di Unbundle." };

/** Il link alla sezione «Esercizio»: il link pulito più il solo frammento fisso `#esercizio` (non arriva al server). */
function exerciseLink(link: string): string {
  return `${checkEmailLink(link, "dashboard")}#esercizio`;
}

const note = (text: string | null) => (text ? oneLine(text, 200) : null);
const n = (step: Step) => STEP_TEXT[step];

/** L'e-mail dell'esercizio, con l'intestazione come le altre (`brand`). */
export function renderExerciseEmail(input: ExerciseEmailInput, brand?: EmailBrand): RenderedEmail {
  const client = oneLine(input.clientName, 80);
  const title = oneLine(input.title, 120);
  const caso = `del caso d'uso «${title}»`;
  switch (input.template) {
    case "allarme_esercizio":
      return render(
        emailSubject(client, "un allarme in esercizio", title),
        [
          { p: "Buongiorno," },
          { p: `l'agente ${caso} ha un allarme: ${oneLine(input.alert, 160)} Si chiude da solo quando rientra.` },
          { link: { href: exerciseLink(input.link), label: "Guarda l'esercizio" } },
          FOOTER,
        ],
        brand,
      );
    case "agente_fermo": {
      const why = input.byUnbundle ? "il caso d'uso è sospeso" : note(input.note);
      const whyText = why ? (input.byUnbundle ? ` Lo ha fermato Unbundle: ${why}.` : ` Perché: «${why}».`) : "";
      return render(
        emailSubject(client, "l'agente è fermo", title),
        input.unread
          ? [
              { p: "Buongiorno," },
              { p: `${sinceText(input.at, input.now)} il fermo dell'agente ${caso} è registrato.${whyText}` },
              { p: `${UNREAD} Finché non lo legge, si ferma davvero solo con il suo interruttore: lo spegne il team.` },
              { link: { href: exerciseLink(input.link), label: "Apri il caso d'uso" } },
              FOOTER,
            ]
          : [
              { p: "Buongiorno," },
              { p: `${sinceText(input.at, input.now)} l'agente ${caso} non agisce più: quello che arriva passa a una persona.${whyText}` },
              { p: "Si riaccende dalla pagina del caso d'uso." },
              { link: { href: exerciseLink(input.link), label: "Apri il caso d'uso" } },
              FOOTER,
            ],
        brand,
      );
    }
    case "agente_acceso":
      return render(
        emailSubject(client, "l'agente è di nuovo acceso", title),
        [
          { p: "Buongiorno," },
          input.unread
            ? { p: `${sinceText(input.at, input.now)} la riaccensione dell'agente ${caso} è registrata. ${UNREAD} Lavora come prima.` }
            : { p: `${sinceText(input.at, input.now)} l'agente ${caso} lavora di nuovo, al gradino ${input.step.slice(0, 1)}: ${n(input.step).does}.` },
          { link: { href: exerciseLink(input.link), label: "Apri il caso d'uso" } },
          FOOTER,
        ],
        brand,
      );
    case "gradino_da_approvare": {
      const limits = input.step === "3_da_solo_con_soglia" && input.limits ? oneLine(input.limits, 120) : null;
      const does = limits ? `l'agente farebbe da solo ${limits}, il resto passerebbe a una persona` : `l'agente ${n(input.step).does}`;
      const measure = input.measure
        ? input.measure.weeks > 0
          ? ` Nelle ultime ${input.measure.weeks} settimane il ${PCT.format(input.measure.ratio * 100)} % delle sue uscite è stato accettato senza correzioni.`
          : ` In ombra è stato uguale alle persone il ${PCT.format(input.measure.ratio * 100)} % delle volte.`
        : "";
      return render(
        emailSubject(client, "un gradino da approvare", title),
        [
          { p: "Buongiorno," },
          { p: `per il caso d'uso «${title}» il team chiede il gradino ${input.step.slice(0, 1)}, «${n(input.step).name}»: ${does}.${measure}` },
          { link: { href: exerciseLink(input.link), label: "Guarda le misure e decidi" } },
          FOOTER,
        ],
        brand,
      );
    }
    case "gradino_cambiato": {
      const why = note(input.note);
      const auto = note(input.auto);
      return render(
        emailSubject(client, `al gradino ${input.step.slice(0, 1)}`, title),
        [
          { p: "Buongiorno," },
          {
            p: auto
              ? `Unbundle ha riportato l'agente ${caso} al gradino ${input.step.slice(0, 1)} per un allarme: ${auto}`
              : `da oggi l'agente ${caso} ${n(input.step).does}.${why ? ` Perché: «${why}».` : ""}`,
          },
          ...(input.unread ? [{ p: `${UNREAD} Lavora come prima.` } satisfies Block] : []),
          { p: "Si torna indietro in un tocco dalla pagina del caso d'uso." },
          { link: { href: exerciseLink(input.link), label: "Apri il caso d'uso" } },
          FOOTER,
        ],
        brand,
      );
    }
  }
}
