/**
 * B5 «Proposte di miglioramento»: le PR delle proposte e delle ricette nuove, la coda, la percentuale, gli avvisi
 * (RILASCIO-8.3-SPEC.md §2.7, §3.3, §4.3; il contratto in docs/rilascio-8/RILASCIO-8.3b-CONTRATTO.md §B5).
 *
 * - {@link improvementPullRequestOf}: dal corpo di `pull_request` di GitHub solo repository, numero, ramo, etichette, stato,
 *   bozza e date (le legge `parseGithubEvent` della 8.1b; qui in più i nomi delle etichette, in minuscolo, che servono solo
 *   a classificare e non si salvano). Mai titolo, corpo, autore, chi rivede o chi approva. Le PR da un fork non contano.
 *   «Unita» solo nel ramo principale: unita in un altro ramo (una pila di PR) è «chiusa».
 * - {@link classifyImprovement}: che cosa è la PR per la fabbrica (`ImprovementClassification` del contratto):
 *   - **una ricetta nuova** solo sul repository modello: il ramo `ricetta/<chiave>` (con o senza l'etichetta «ricetta»); la
 *     chiave è il primo pezzo dopo `ricetta/`, in minuscolo, e deve essere una chiave (`RECIPE_KEY_RE`). L'etichetta
 *     «ricetta» senza una chiave nel ramo non basta: la coda dice la chiave, mai il titolo della PR;
 *   - **una proposta di miglioramento**: il ramo comincia con `migliora/` (maiuscole o minuscole), oppure c'è l'etichetta
 *     «miglioramento»;
 *   - **l'ambito**: `modello` sul repository modello; altrimenti `caso` se il ramo nomina un caso registrato su quel
 *     repository (`migliora/<codice>/…`, o il ramo di un compito `<codice>/…` con l'etichetta), se no `famiglia`. Che il
 *     repository sia di una famiglia lo dice chi chiama (registrato in un workspace); qui si guardano solo i suoi casi.
 * - {@link improvementQueueItems}: la coda (`FactoryQueueItem`): «Ricetta nuova da approvare: «cerca-e-scrivi» (#43).» ·
 *   «Una proposta di miglioramento da rivedere: Voltaen/agent-factory-modello #41.», con il link alla PR fatto da repository
 *   e numero. Solo le PR aperte e non in bozza che chi guarda può vedere ({@link improvementVisibleTo}): le proposte al
 *   modello e le ricette solo a Lateral Space, quelle di un caso a chi lo costruisce, quelle di una famiglia a chi costruisce
 *   un suo caso. Prima le ricette, poi chi aspetta da più tempo.
 * - {@link last90}: «Proposte degli ultimi 90 giorni: 6, approvate 4.»: le proposte di miglioramento (non le ricette) che chi
 *   guarda vede, aperte negli ultimi 90 giorni (anche in bozza); approvate = unite nel ramo principale. Null senza nessuna.
 * - {@link dueForReminder}: le proposte di un caso o di una famiglia aperte, non in bozza, mai avvisate, ferme da 5 giorni
 *   lavorativi di Roma (dall'apertura o dall'ultimo cambio arrivato da GitHub): la campanella `miglioramento` una volta, a chi
 *   lavora sui casi toccati, mai a «chi è di turno». Il modello solo nella coda.
 *
 * Una PR diventata proposta resta proposta: un'etichetta tolta dopo non la toglie (gli eventi dopo ne aggiornano stato e
 * date), così un evento vecchio che arriva in ritardo non fa mai tornare indietro niente.
 *
 * Modulo puro.
 */
import type { FactoryImprovementRow } from "../valore/rows.ts";
import type { FactoryQueueItem, ImprovementClassification, ImprovementPullRequest } from "../valore/contract.ts";
import {
  IMPROVEMENT_BRANCH_PREFIX,
  IMPROVEMENT_LABEL,
  IMPROVEMENT_STALE_WORKING_DAYS,
  IMPROVEMENT_WINDOW_DAYS,
  RECIPE_BRANCH_PREFIX,
  RECIPE_LABEL,
  type ImprovementState,
} from "../valore/vocab.ts";
import { RECIPE_KEY_RE } from "../../db/use-case-hub-esercizio-ddl.ts";
import { workingDaysBetween } from "../../uc/calendar.ts";
import { caseCodeFromBranch, parseGithubEvent, pullRequestUrl } from "./github.ts";
import { IMPROVEMENT_TEXT } from "./miglioramenti-text.ts";

export { IMPROVEMENT_TEXT } from "./miglioramenti-text.ts";

/**
 * Lo stato di una PR aperta (`IMPROVEMENT_STATES`). Le query di B5 lo scrivono da qui e non in linea: per
 * `open-task.source.test.ts` lo stato «aperta» scritto in linea nell'SQL è una domanda del referente aperta, e qui è una PR.
 */
export const IMPROVEMENT_OPEN: ImprovementState = "aperta";

// ─── Dal corpo di GitHub ─────────────────────────────────────────────

/** Le etichette lette al massimo (GitHub ne permette di più; qui servono solo due nomi). */
const LABELS_MAX = 50;
const LABEL_MAX = 50;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function labelsOf(payload: unknown): string[] {
  const pr = isRecord(payload) && isRecord(payload.pull_request) ? payload.pull_request : null;
  const raw = pr && Array.isArray(pr.labels) ? pr.labels : [];
  const out = new Set<string>();
  for (const label of raw.slice(0, LABELS_MAX * 2)) {
    const name = isRecord(label) && typeof label.name === "string" ? label.name.trim().toLowerCase() : "";
    if (name && name.length <= LABEL_MAX) out.add(name);
    if (out.size >= LABELS_MAX) break;
  }
  return [...out];
}

export function improvementPullRequestOf(event: string, payload: unknown): ImprovementPullRequest | null {
  if (event !== "pull_request") return null;
  const e = parseGithubEvent(event, payload);
  if (e.kind !== "pr") return null;
  return {
    repo: e.repo,
    number: e.number,
    branch: e.branch,
    labels: labelsOf(payload),
    state: e.state,
    draft: e.draft,
    openedAt: e.openedAt,
    mergedAt: e.mergedAt,
    closedAt: e.closedAt,
    updatedAt: e.updatedAt,
  };
}

// ─── Rami ed etichette ───────────────────────────────────────────────

const startsWith = (branch: string, prefix: string) => branch.toLowerCase().startsWith(prefix);

/** La chiave della ricetta dal ramo `ricetta/<chiave>[/…]`, in minuscolo; null se il ramo non ne ha una valida. */
export function recipeKeyFromBranch(branch: string): string | null {
  if (!startsWith(branch, RECIPE_BRANCH_PREFIX)) return null;
  const key = branch.slice(RECIPE_BRANCH_PREFIX.length).split("/")[0].toLowerCase();
  return RECIPE_KEY_RE.test(key) ? key : null;
}

/** Il caso che il ramo nomina, fra quelli registrati sul repository (il codice come registrato), o null. */
function caseCodeOf(branch: string, caseCodes: readonly string[]): string | null {
  const named = startsWith(branch, IMPROVEMENT_BRANCH_PREFIX) ? branch.slice(IMPROVEMENT_BRANCH_PREFIX.length).split("/")[0] : (caseCodeFromBranch(branch) ?? "");
  if (!named) return null;
  return caseCodes.find((code) => code.toLowerCase() === named.toLowerCase()) ?? null;
}

const isProposalShape = (pr: Pick<ImprovementPullRequest, "branch" | "labels">) => startsWith(pr.branch, IMPROVEMENT_BRANCH_PREFIX) || pr.labels.includes(IMPROVEMENT_LABEL);

/**
 * Prima di leggere il database: la PR ha la forma di una proposta (o, sul modello, di una ricetta)? Serve a rispondere
 * «riprova» (la 0046 non pronta) solo quando potrebbe servire, e a non cercare niente per le PR di ogni giorno.
 */
export function looksLikeImprovement(pr: Pick<ImprovementPullRequest, "branch" | "labels">, template: boolean): boolean {
  return isProposalShape(pr) || (template && recipeKeyFromBranch(pr.branch) !== null);
}

/** `repo.template`: è il repository modello (`isTemplateRepo`); `repo.caseCodes`: i casi registrati su quel repository. */
export function classifyImprovement(pr: ImprovementPullRequest, repo: { template: boolean; caseCodes: readonly string[] }): ImprovementClassification | null {
  if (repo.template) {
    const key = recipeKeyFromBranch(pr.branch);
    // Il ramo `ricetta/<chiave>` basta; l'etichetta «ricetta» da sola no (la chiave viene dal ramo).
    if (key && (startsWith(pr.branch, RECIPE_BRANCH_PREFIX) || pr.labels.includes(RECIPE_LABEL))) return { kind: "ricetta", scope: "modello", caseCode: null, recipeKey: key };
  }
  if (!isProposalShape(pr)) return null;
  if (repo.template) return { kind: "miglioramento", scope: "modello", caseCode: null, recipeKey: null };
  const caseCode = caseCodeOf(pr.branch, repo.caseCodes);
  return caseCode ? { kind: "miglioramento", scope: "caso", caseCode, recipeKey: null } : { kind: "miglioramento", scope: "famiglia", caseCode: null, recipeKey: null };
}

// ─── Chi vede che cosa ───────────────────────────────────────────────

/** Chi guarda la coda: Lateral Space o no, e gli use case che costruisce. */
export interface ImprovementViewer {
  isLateralSpace: boolean;
  builderOf: ReadonlySet<string>;
  /** Per una proposta di famiglia: i repository dei casi che chi guarda costruisce (in minuscolo). */
  builderRepos: ReadonlySet<string>;
}

/**
 * Il modello (proposte e ricette) solo a Lateral Space; un caso a chi lo costruisce; una famiglia a chi costruisce un caso
 * di quel repository. Chi chiama dà già solo le righe del workspace (e quelle del modello).
 */
export function improvementVisibleTo(row: FactoryImprovementRow, viewer: ImprovementViewer): boolean {
  if (row.scope === "modello") return viewer.isLateralSpace;
  if (row.scope === "caso") return row.useCaseId !== null && viewer.builderOf.has(row.useCaseId.toLowerCase());
  return viewer.builderRepos.has(row.repo.toLowerCase());
}

const time = (iso: string) => Date.parse(iso);

/** Prima le ricette, poi chi aspetta da più tempo; a pari istante il repository e il numero. */
function queueOrder(a: FactoryImprovementRow, b: FactoryImprovementRow): number {
  if (a.kind !== b.kind) return a.kind === "ricetta" ? -1 : 1;
  return time(a.openedAt) - time(b.openedAt) || a.repo.toLowerCase().localeCompare(b.repo.toLowerCase()) || a.number - b.number;
}

export function improvementQueueItems(rows: readonly FactoryImprovementRow[], viewer: ImprovementViewer): FactoryQueueItem[] {
  return rows
    .filter((r) => r.state === "aperta" && !r.draft && improvementVisibleTo(r, viewer))
    .sort(queueOrder)
    .map((r) => ({
      key: `proposta:${r.repo}#${r.number}`,
      text: r.kind === "ricetta" && r.recipeKey ? IMPROVEMENT_TEXT.recipe(r.recipeKey, r.number) : IMPROVEMENT_TEXT.proposal(r.repo, r.number),
      href: pullRequestUrl(r.repo, r.number),
      external: true,
    }));
}

const DAY_MS = 86_400_000;

export function last90(rows: readonly FactoryImprovementRow[], viewer: ImprovementViewer, now: Date): { proposed: number; merged: number } | null {
  const from = now.getTime() - IMPROVEMENT_WINDOW_DAYS * DAY_MS;
  const counted = rows.filter((r) => r.kind === "miglioramento" && time(r.openedAt) >= from && time(r.openedAt) <= now.getTime() && improvementVisibleTo(r, viewer));
  if (counted.length === 0) return null;
  return { proposed: counted.length, merged: counted.filter((r) => r.state === "unita").length };
}

// ─── L'avviso dei 5 giorni lavorativi ────────────────────────────────

/** Da quando la proposta è ferma: l'apertura, o l'ultimo cambio arrivato da GitHub se è dopo. */
export function improvementStillSince(row: Pick<FactoryImprovementRow, "openedAt" | "ghUpdatedAt">): Date {
  const opened = time(row.openedAt);
  const updated = row.ghUpdatedAt ? time(row.ghUpdatedAt) : Number.NaN;
  return new Date(Number.isFinite(updated) && updated > opened ? updated : opened);
}

export function dueForReminder(rows: readonly FactoryImprovementRow[], now: Date): FactoryImprovementRow[] {
  return rows.filter(
    (r) =>
      r.state === "aperta" &&
      !r.draft &&
      r.remindedAt === null &&
      r.kind === "miglioramento" &&
      r.scope !== "modello" &&
      workingDaysBetween(improvementStillSince(r), now) >= IMPROVEMENT_STALE_WORKING_DAYS,
  );
}
