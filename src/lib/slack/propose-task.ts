/**
 * «Proponi come compito» da Slack (rilascio 8.1b, docs/rilascio-8/RILASCIO-8.1-COSTRUZIONE.md §2, 8.1b punto 2, e la
 * scelta 5: solo l'azione sul messaggio). Gira dopo la risposta a Slack (`after()` della rotta di interattività, che ha
 * già controllato firma e ora) e finisce sempre con un messaggio effimero a chi ha usato l'azione.
 *
 * In ordine, e al primo no si risponde e basta (niente scritto):
 * 1. **L'installazione** del workspace Slack (`team.id`): il workspace di Unbundle è il suo, mai un altro.
 * 2. **Un'altra azienda:** chi usa l'azione deve essere del workspace Slack dell'installazione, con una prova: almeno uno
 *    tra `user.team_id` del payload e il `team_id` di `users.info`, e ognuno di quelli presenti uguale. In un canale
 *    condiviso con un'altra azienda le proposte non partono.
 * 3. **I dossier accesi** per il workspace (`UC_ENABLED`, `UC_WORKSPACE_IDS`) e le tabelle delle proposte pronte.
 * 4. **Chi propone:** l'e-mail di Slack di una persona di Unbundle nel team di uno use case aperto del workspace
 *    (`loadSlackProposer`). Gli use case che può scegliere sono i suoi. Un'e-mail che Slack dice non confermata non vale;
 *    se Slack non lo dice, vale, con il segno `email_confermata_assente` nel log.
 * 5. **Il testo** come lo legge una persona (`slackMessageText`), con il controllo delle proposte di GitHub
 *    (`proposalTitleAllowed`): prima di ogni modello, prima di scrivere.
 * 6. **Lo smistatore** (`slack-triage.ts`): le regole (il codice nel testo, l'unico use case), poi il modello piccolo, solo
 *    con l'ok del workspace ai sub-responsabili, l'interruttore acceso e la chiave. Senza modello la proposta nasce senza
 *    suggerimenti; se nessuna regola decide lo use case, «non è chiaro».
 * 7. **La proposta** (`recordSlackProposal`): la stessa delle proposte da GitHub, con l'avviso al team che costruisce
 *    (campanella ed e-mail); poi la risposta effimera con il link, poi le e-mail in coda (`dispatch`).
 *
 * Nei log solo esiti e id: mai il testo del messaggio, l'e-mail o la risposta del modello. Le dipendenze arrivano da chi
 * chiama (`propose-task-deps.ts` nell'app, finte nelle prove): qui nessun database e nessuna rete.
 */
import type { SlackProposalResult, SlackProposer } from "../db/queries/use-case-slack-proposals.ts";
import { proposalTitleAllowed } from "../use-cases/factory/proposal-text.ts";
import { NO_SUGGESTION, parseTriage, pickCase, triagePrompt, type SlackTriageGenerator, type TriageCase, type TriageSuggestion } from "../use-cases/factory/slack-triage.ts";
import { slackMessageText, slackPermalink, slackProposalKey, slackProposalTitle, type ProposeTaskAction } from "./propose-task-message.ts";
import { proposeReplyText, type ProposeOutcome, type TriageAi } from "./propose-task-replies.ts";
import type { SlackUserInfo } from "./propose-task-slack.ts";

/** Quello che serve, da fuori: database, Slack, il modello, le e-mail. */
export interface ProposeTaskDeps {
  /** L'installazione del workspace Slack: il workspace di Unbundle e il token del bot. */
  installation(teamId: string): Promise<{ workspaceId: string; botToken: string } | null>;
  /** `users.info` con il token del bot. */
  slackUser(botToken: string, userId: string): Promise<SlackUserInfo | null>;
  /** I dossier sono accesi per il workspace. */
  casesOn(workspaceId: string): boolean;
  /** Le tabelle delle proposte ci sono (la 0034). */
  proposalsReady(): Promise<boolean>;
  /** Chi propone, con i suoi use case, nel workspace. */
  proposer(workspaceId: string, email: string): Promise<SlackProposer | null>;
  /** Gli use case della persona con i loro compiti, per lo smistatore. */
  triageCases(workspaceId: string, cases: SlackProposer["cases"]): Promise<TriageCase[]>;
  /** L'ok del workspace ai sub-responsabili per la lista di oggi: senza, il modello non si chiama. */
  aiConsent(workspaceId: string): Promise<boolean>;
  /** Il modello, o null se è spento o non c'è la chiave del fornitore. */
  generate: SlackTriageGenerator | null;
  /** Il modello dello smistatore (`resolveSlackTriageModel`). */
  model: string;
  /** La proposta. */
  record(i: {
    target: { workspaceId: string; useCaseId: string };
    externalKey: string;
    title: string;
    area: string | null;
    link: string | null;
    existingTaskId: string | null;
    actorUserId: string;
  }): Promise<SlackProposalResult>;
  /** Il link ai compiti dello use case in Unbundle, o null senza l'indirizzo pubblico dell'app. */
  linkFor(workspaceId: string, useCaseId: string): string | null;
  /** Il messaggio effimero. */
  reply(responseUrl: string, text: string): Promise<void>;
  /** Le e-mail in coda del dossier, dopo la risposta. */
  dispatch(caseId: string): Promise<void>;
  /** Una riga di log senza testi: l'evento e i soli id. */
  logError(event: string, error: unknown, extra?: Record<string, string | number | boolean | null>): void;
  /** Un segno nel log, senza dati personali (solo id): per contare un caso da tenere d'occhio. */
  logMarker(event: string, extra: Record<string, string | number | boolean | null>): void;
}

/** L'esito e, per una proposta nuova, il dossier (per le e-mail in coda). */
export interface ProposeResult {
  outcome: ProposeOutcome;
  caseId: string | null;
}

/** Decide l'esito, e scrive la proposta se tutto torna. Non risponde a Slack. */
export async function proposeTaskFromSlack(action: ProposeTaskAction, deps: ProposeTaskDeps): Promise<ProposeResult> {
  const done = (outcome: ProposeOutcome, caseId: string | null = null): ProposeResult => ({ outcome, caseId });

  // 1-2. L'installazione e la stessa azienda.
  if (action.userTeamId !== null && action.userTeamId !== action.teamId) return done({ kind: "esterno" });
  const installation = await deps.installation(action.teamId);
  if (!installation) return done({ kind: "non_collegato" });
  const { workspaceId } = installation;

  // 3. I dossier accesi e le tabelle pronte.
  if (!deps.casesOn(workspaceId)) return done({ kind: "non_attive" });
  if (!(await deps.proposalsReady())) return done({ kind: "non_disponibile" });

  // 4. Chi propone: una persona di Slack del workspace, con l'e-mail confermata, nel team di uno use case aperto.
  const slackUser = await deps.slackUser(installation.botToken, action.userId);
  if (!slackUser) return done({ kind: "non_nel_team" });
  // Della stessa azienda solo con una prova: almeno un id del workspace Slack della persona (`user.team_id` del payload o
  // `team_id` di users.info), e ogni id presente uguale a quello dell'installazione. Senza nessuno dei due, «un'altra
  // azienda»: non si dà per buono quello che manca.
  const teamIds = [action.userTeamId, slackUser.teamId].filter((teamId): teamId is string => teamId !== null);
  if (teamIds.length === 0 || teamIds.some((teamId) => teamId !== action.teamId)) return done({ kind: "esterno" });
  if (slackUser.deleted || slackUser.bot || !slackUser.email || slackUser.emailConfirmed === false) return done({ kind: "non_nel_team" });
  // `is_email_confirmed` che manca: Slack lo documenta, ma l'oggetto della persona cambia con l'API e il contesto. Si
  // accetta, con un segno nel log (solo il workspace) per sapere se succede davvero; se non compare mai, la regola
  // diventa stretta (RUNBOOK §10.31).
  if (slackUser.emailConfirmed === null) deps.logMarker("email_confermata_assente", { workspaceId });
  const proposer = await deps.proposer(workspaceId, slackUser.email);
  if (!proposer || proposer.cases.length === 0) return done({ kind: "non_nel_team" });

  // 5. Il testo: quello che legge una persona, con il controllo delle proposte, prima del modello e del database.
  const text = slackMessageText(action.text);
  if (!text) return done({ kind: "testo_vuoto" });
  const title = slackProposalTitle(text);
  if (!proposalTitleAllowed(text) || !proposalTitleAllowed(title)) return done({ kind: "testo_non_ammesso" });

  // 6. Lo smistatore: prima le regole, poi il modello, solo se permesso (l'ok del workspace ai sub-responsabili, letto
  // adesso) e acceso. Senza, la proposta nasce senza suggerimenti, se una regola ha deciso lo use case.
  const pick = pickCase(text, proposer.cases);
  let ai: TriageAi = "spenta";
  let suggestion: TriageSuggestion = NO_SUGGESTION;
  if (deps.generate && (await deps.aiConsent(workspaceId))) {
    try {
      const cases = await deps.triageCases(workspaceId, "fixed" in pick ? [pick.fixed] : pick.among);
      const fixed = "fixed" in pick ? (cases.find((c) => c.useCaseId === pick.fixed.useCaseId) ?? null) : null;
      const raw = await deps.generate({ prompt: triagePrompt({ message: text, cases }), model: deps.model });
      suggestion = parseTriage(raw, cases, fixed);
      ai = "usata";
    } catch (error) {
      ai = "non_riuscita";
      suggestion = NO_SUGGESTION;
      deps.logError("smistamento_non_riuscito", error, { workspaceId });
    }
  }
  const chosenId = "fixed" in pick ? pick.fixed.useCaseId : (suggestion.useCase?.useCaseId ?? null);
  const target = chosenId ? proposer.cases.find((c) => c.useCaseId === chosenId) : undefined;
  if (!target) return done({ kind: "non_chiaro", example: proposer.cases[0]?.code ?? null });

  // 7. La proposta.
  const result = await deps.record({
    target: { workspaceId, useCaseId: target.useCaseId },
    externalKey: slackProposalKey(action),
    title,
    area: suggestion.area,
    link: slackPermalink(action),
    existingTaskId: suggestion.existing?.id ?? null,
    actorUserId: proposer.userId,
  });
  if (result.esito === "troppe") return done({ kind: "troppe", code: target.code, max: result.max });
  if (result.esito === "gia_proposta") {
    // Lo use case della proposta di prima si dice solo se è uno di quelli della persona.
    const where = proposer.cases.find((c) => c.useCaseId === result.useCaseId) ?? null;
    return done({ kind: "gia_proposta", code: where?.code ?? null, link: where ? deps.linkFor(workspaceId, where.useCaseId) : null });
  }
  return done(
    {
      kind: "creata",
      code: target.code,
      caseTitle: target.title,
      area: suggestion.area,
      existing: suggestion.existing ? { ref: suggestion.existing.ref, title: suggestion.existing.title } : null,
      ai,
      link: deps.linkFor(workspaceId, target.useCaseId),
    },
    target.caseId,
  );
}

/**
 * Tutto il giro: l'esito, il messaggio effimero, poi le e-mail in coda. Non lancia: un errore diventa «riprova tra
 * qualche minuto», con una riga di log senza testi.
 */
export async function handleProposeTaskAction(action: ProposeTaskAction, deps: ProposeTaskDeps): Promise<ProposeResult> {
  let result: ProposeResult;
  try {
    result = await proposeTaskFromSlack(action, deps);
  } catch (error) {
    deps.logError("proposta_non_riuscita", error);
    result = { outcome: { kind: "non_disponibile" }, caseId: null };
  }
  try {
    await deps.reply(action.responseUrl, proposeReplyText(result.outcome));
  } catch (error) {
    deps.logError("risposta_non_riuscita", error, { esito: result.outcome.kind });
  }
  if (result.caseId) {
    try {
      await deps.dispatch(result.caseId);
    } catch (error) {
      deps.logError("email_non_riuscite", error);
    }
  }
  return result;
}
