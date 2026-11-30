/**
 * `use-case-admin esercizio-gradino --workspace <id> --case <codice> --to 1|2 --reason "…" [--actor <userId>] [--apply …]`
 * (rilascio 8.3a, per il modello 1.9.0: RILASCIO-8.3a-CONTRATTO.md §9, RUNBOOK §10.29): il gradino di partenza di un caso
 * che con la 1.6.0 lavora già al gradino 1 o 2 di `agent.yaml`, prima di passare l'agente alla 1.9.0 (che legge lo stato:
 * senza, alla prima lettura tornerebbe in ombra). Stessa scrittura per ogni punto di partenza: nessuna riga dello stato,
 * oppure una riga nata da una sintesi, da un battito, da una lettura dello stato o da «Ferma».
 *
 * - A secco (predefinito): lo stato di adesso e che cosa farebbe («scrive», «niente da cambiare», «fermo» con il perché),
 *   in transazioni di sola lettura.
 * - Con `--apply` (e le conferme dello smistatore; in produzione `--environment production --production-approved`) serve
 *   `--actor <userId>`: una persona di Lateral Space (e-mail verificata in `UC_LS_EMAIL_DOMAINS`) che compare nello storico,
 *   con `--reason`. Solo con il dossier prima del collaudo: da «In prova» in poi il primo gradino in più vuole l'ok dell'AI
 *   Board e firma il G3 (D7), e si chiede come sempre. Scrive solo se il caso è
 *   ancora a `0_ombra` e il suo gradino non è mai cambiato: l'upsert della riga dello stato (la versione sale, una richiesta
 *   aperta si chiude) e la riga «approvato» dello storico, in una transazione sotto il lock dello stato del caso
 *   (`seedStartingStep`). Già a quel gradino: «niente da cambiare» (si può rilanciare). Altrimenti si ferma con lo stato di
 *   adesso.
 * - Mai persone, chiavi o messaggi del database nell'uscita: il codice, gli stati, la versione.
 */
import { AdminStop, DRY_RUN_NOTE, done, schemaMissing, type AdminCommand, type AdminContext } from "../../src/lib/use-cases/admin/cli.ts";
import { esercizioStoreReady } from "../../src/lib/db/queries/use-case-esercizio-ready.ts";
import { SEED_STEPS, loadSeedFacts, seedDossierRefusal, seedStartingStep, seedStateReport, seedVerdict } from "../../src/lib/db/queries/use-case-esercizio-seed.ts";
import { parseLsDomains, userContextFrom } from "../../src/lib/uc/lateral-space.ts";
import { hasLink } from "../../src/lib/use-cases/esercizio/inputs.ts";
import { cleanNote } from "../../src/lib/use-cases/esercizio/rules.ts";
import { EXERCISE_LIMITS } from "../../src/lib/use-cases/esercizio/vocab.ts";
import type { UcExecutor } from "../../src/lib/db/uc-executor.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CODE = /^[A-Z0-9][A-Z0-9-]{1,39}$/;
/** Il perché nello storico: una frase, come le note delle azioni dell'esercizio. */
const REASON_MIN = 10;

/** L'esecutore dei moduli sopra il database dell'operatore: a secco una lettura per istruzione, con --apply un'unica transazione. */
function executorFor(ctx: AdminContext, write: boolean): UcExecutor {
  return {
    async batch(statements) {
      if (write) return (await ctx.db.write(statements)) as never;
      const out = [];
      for (const s of statements) out.push(await ctx.db.read(s.text, s.params));
      return out as never;
    },
  };
}

export const command: AdminCommand = {
  name: "esercizio-gradino",
  options: { values: ["case", "to", "reason", "actor"] },
  async run(ctx) {
    if (ctx.scope.kind !== "workspace") throw new AdminStop("opzioni", "Serve --workspace <uuid>: il caso è di un workspace.");
    const workspaceId = ctx.scope.workspaceId;
    const code = (ctx.value("case") ?? "").trim();
    if (!CODE.test(code)) throw new AdminStop("opzioni", "Serve --case <codice> dello use case, per esempio XX-0049.");
    const rawTo = ctx.value("to");
    const to = rawTo === "1" || rawTo === "2" ? SEED_STEPS[rawTo] : null;
    if (!to) throw new AdminStop("opzioni", "Serve --to 1 oppure --to 2: il gradino di oggi in agent.yaml (dal 3 in su decide l'AI Board).");
    const reasonRaw = ctx.value("reason");
    const reason = cleanNote(reasonRaw, REASON_MIN, EXERCISE_LIMITS.note);
    if (!reason) throw new AdminStop("opzioni", `Serve --reason "…": perché, almeno ${REASON_MIN} caratteri (resta nello storico del caso).`);
    if (hasLink(reason)) throw new AdminStop("opzioni", "--reason: niente indirizzi web né e-mail (resta nello storico).");
    const actor = ctx.value("actor");
    if (actor !== null && !UUID.test(actor)) throw new AdminStop("opzioni", "--actor vuole l'id (uuid) di una persona.");
    if (ctx.apply && !actor) throw new AdminStop("opzioni", "Con --apply serve --actor <userId>: chi scrive il gradino compare nello storico.");
    if (ctx.apply && actor) {
      // Chi scrive il gradino è una persona di Lateral Space, con l'e-mail verificata (mai l'e-mail nell'uscita).
      const lsDomains = parseLsDomains(ctx.lsEmailDomains);
      if (lsDomains.length === 0) throw new AdminStop("opzioni", "Con --apply serve UC_LS_EMAIL_DOMAINS: chi scrive il gradino è una persona di Lateral Space.");
      const [person] = await ctx.db.read(`SELECT email, email_verified FROM users WHERE id = $1::uuid`, [actor]);
      if (!person) throw new AdminStop("opzioni", "--actor: persona non trovata.");
      const who = userContextFrom({ id: actor, email: person.email === null ? null : String(person.email), emailVerified: person.email_verified as Date | string | boolean | null }, lsDomains);
      if (!who.isLateralSpace) throw new AdminStop("non_lateral_space", "--actor: serve una persona di Lateral Space, con l'e-mail verificata.");
    }

    const reader = executorFor(ctx, false);
    if (!(await esercizioStoreReady(reader))) {
      return schemaMissing(ctx.command, "0045", "Manca la migrazione 0045 («Esercizio»): si scrive dopo il deploy, quando `doctor` dice migrazione0045: true.");
    }
    const facts = await loadSeedFacts(reader, { workspaceId, code });
    if (!facts) throw new AdminStop("caso", `Use case ${code} non trovato nel workspace.`);
    const refusal = seedDossierRefusal(facts);
    if (refusal) throw new AdminStop(refusal.code, refusal.message, { caso: code, dossier: facts.dossier?.status ?? null });
    const verdict = seedVerdict(facts, to);
    const report = { caso: code, verso: to, adesso: seedStateReport(facts) };

    if (!ctx.apply) {
      return done({
        status: "DRY_RUN",
        message: DRY_RUN_NOTE,
        ...report,
        esito: verdict.kind,
        ...(verdict.kind === "fermo" ? { perche: verdict.message } : verdict.kind === "niente_da_cambiare" ? { perche: "Niente da cambiare: il caso è già a quel gradino." } : {}),
      });
    }
    if (verdict.kind === "niente_da_cambiare") return done({ status: "NOTHING_TO_DO", message: `Niente da cambiare: ${code} è già al gradino ${to.slice(0, 1)}.`, ...report });
    if (verdict.kind === "fermo") throw new AdminStop("gia_cambiato", verdict.message, report);

    ctx.print({ status: "PLAN", command: ctx.command, ...report, esito: "scrive" });
    const written = await seedStartingStep(executorFor(ctx, true), { workspaceId, useCaseId: facts.useCaseId, to, note: reason, actorUserId: actor! });
    if (!written.written) {
      // Nel frattempo il caso o il dossier sono cambiati (una persona, un altro operatore): niente scritto, e perché.
      const now = await loadSeedFacts(reader, { workspaceId, code });
      const late = now ? seedDossierRefusal(now) : { code: "caso", message: `Use case ${code} non trovato nel workspace.` };
      if (late) throw new AdminStop(late.code, `Nel frattempo è cambiato: niente è stato scritto. ${late.message}`, { caso: code, dossier: now?.dossier?.status ?? null });
      throw new AdminStop("gia_cambiato", "Nel frattempo il caso è cambiato: niente è stato scritto.", { caso: code, verso: to, adesso: now ? seedStateReport(now) : null });
    }
    return done({
      status: "APPLIED",
      message: `Fatto: ${code} parte dal gradino ${to.slice(0, 1)}, con la riga dello storico.`,
      caso: code,
      gradino: to,
      versione: written.version,
      // L'agente non ha mai letto lo stato (la 1.6.0): lo storico dice «registrato» finché non lo legge.
      registrato: written.unreadByAgent,
    });
  },
};
