import { ucLsDomains } from "@/lib/db/queries/uc-access";
import { loadAgentKeyRows } from "@/lib/db/queries/use-case-agent-keys";
import {
  approveStep,
  askStepChange,
  closeAlert,
  esercizioStoreReady,
  readExercise,
  requestStep,
  restartAgent,
  reviewJudgment,
  stepDown,
  stopAgent,
  switchJudges,
  type ExerciseActor,
} from "@/lib/db/queries/use-case-esercizio";
import { loadCaseFailures } from "@/lib/db/queries/use-case-failures";
import { cliFailureResponse, executeIdempotentWrite, resolveCliCase, runCliWrite } from "@/lib/use-cases/cli/case";
import { cliError, cliJson, openCli, readCliBody } from "@/lib/use-cases/cli/route-kit";
import { dispatchAfterResponse } from "@/lib/use-cases/esercizio/after";
import { exerciseCliPayload } from "@/lib/use-cases/esercizio/cli";
import { EXERCISE_DONE_TEXT, EXERCISE_REFUSALS } from "@/lib/use-cases/esercizio/text";
import { FAILURES_TEXT, failuresPayload, parseFailuresDays } from "@/lib/use-cases/factory/fallimenti";
import { canWriteFactory } from "@/lib/use-cases/factory/permissions";

/**
 * `unbundle esercizio` e i comandi dell'esercizio (rilascio 8.3a; docs/rilascio-8/RILASCIO-8.3a-CONTRATTO.md §6): le difese
 * di `/api/cli/*`, il token della persona, il caso con il predicato (`resolveCliCase`, anche per «Solo questo use case» che
 * lo costruisce).
 *
 * - GET `?caso=`: tutto quello che mostra «Esercizio», a chi legge il progetto, con il blocco di testo da stampare. Mai la
 *   chiave dell'agente: a chi costruisce solo il suo stato; la prova al 10 % e la chiave mai ai ruoli del cliente, come la
 *   pagina.
 * - (8.3b, B5) GET `?caso=&fallimenti=N` (`unbundle context <ID> --fallimenti`, per la skill `/agent-factory:migliora`): i
 *   conteggi degli ultimi N giorni (7, 30 o 90; senza numero 30), solo a chi costruisce il caso (403 agli altri ruoli), solo
 *   conteggi e codici, mai la domanda di un giudice, mai una persona (`CliFallimentiResponse`; gli esiti delle persone solo
 *   da 20 in su). Un numero sbagliato: 400 `fallimenti`. Senza il parametro la risposta della 8.3a, uguale.
 * - POST `azione`: `ferma`, `riaccendi`, `chiedi_gradino`, `ok_gradino`, `modifica_gradino`, `scendi`, `chiudi_allarme`,
 *   `giudica`, `giudici`. Le stesse regole della pagina (`rules.ts`), con `Idempotency-Key`. Le e-mail partono subito dopo
 *   la risposta. `impostazioni` risponde 403 `solo_ci`: le impostazioni arrivano solo dalla CI di main.
 */
export const runtime = "nodejs";

const ACTIONS = ["ferma", "riaccendi", "chiedi_gradino", "ok_gradino", "modifica_gradino", "scendi", "chiudi_allarme", "giudica", "giudici", "impostazioni"] as const;

export async function GET(request: Request): Promise<Response> {
  const opened = await openCli(request, { method: "GET", write: false });
  if (!opened.ok) return opened.response;
  const search = new URL(request.url).searchParams;
  const failuresDays = parseFailuresDays(search.get("fallimenti"));
  if (!failuresDays.ok) return cliError(400, "fallimenti", failuresDays.message);
  const resolved = await resolveCliCase(opened.value, search.get("caso"));
  if (!resolved.ok) return resolved.response;
  const c = resolved.value;
  const { executor } = opened.value;
  // (8.3b) I fallimenti per la skill `migliora`: solo a chi costruisce il caso, solo conteggi e codici.
  if (failuresDays.value !== null) {
    if (!canWriteFactory(c.factory.roles)) return cliError(403, "permesso_negato", FAILURES_TEXT.onlyBuilders);
    const facts = await loadCaseFailures(executor, c.target, failuresDays.value, new Date());
    if (!facts) return cliError(503, "non_disponibile", EXERCISE_DONE_TEXT.unavailable, { "Retry-After": "60" });
    return cliJson(failuresPayload(c.useCase.code, facts, failuresDays.value));
  }
  const read = await readExercise(executor, c.target, { roles: c.factory.roles, readOnly: c.factory.readOnly });
  if (!read) return cliError(503, "non_disponibile", EXERCISE_DONE_TEXT.unavailable, { "Retry-After": "60" });
  // Come la pagina: la prova al 10 % e la chiave dell'agente solo a chi costruisce (Lateral Space compreso).
  const details = canWriteFactory(c.factory.roles);
  const keys = details ? await loadAgentKeyRows(executor, c.target) : null;
  return cliJson(exerciseCliPayload(c.useCase.code, read, keys, new Date()));
}

export async function POST(request: Request): Promise<Response> {
  const opened = await openCli(request, { method: "POST", write: true });
  if (!opened.ok) return opened.response;
  const body = await readCliBody(request);
  if (!body.ok) return body.response;
  const resolved = await resolveCliCase(opened.value, body.body.caso);
  if (!resolved.ok) return resolved.response;
  const c = resolved.value;
  const { executor, principal } = opened.value;
  const b = body.body;
  const action = b.azione;
  if (typeof action !== "string" || !(ACTIONS as readonly string[]).includes(action)) return cliError(400, "azione", `azione: una tra ${ACTIONS.join(", ")}.`);
  if (!(await esercizioStoreReady(executor))) return cliError(503, "non_disponibile", EXERCISE_DONE_TEXT.unavailable, { "Retry-After": "60" });
  const actor: ExerciseActor = { userId: principal.userId, roles: c.factory.roles, readOnly: c.factory.readOnly };
  const ls = ucLsDomains();
  const t = c.target;
  // (Revisione, sicurezza) Le impostazioni dell'agente arrivano solo dalla CI di main, con la chiave della CI
  // (`/api/ci/impostazioni`): da qui nessuno le cambia, nemmeno chi costruisce il caso.
  if (action === "impostazioni") return cliError(403, "solo_ci", EXERCISE_REFUSALS.solo_ci);
  // (Revisione, privacy D9) Chi rivede un giudizio non si salva: nemmeno nel registro dell'idempotenza, che per questa azione
  // non ha la persona (solo il caso, la chiave e il corpo). La revisione è comunque una sola: la seconda risponde «già rivisto».
  const writer = action === "giudica" ? { workspaceId: principal.workspaceId, principalKey: `esercizio-giudica:${t.useCaseId.toLowerCase()}`, logScope: "cli" } : null;
  if (writer) {
    const idempotencyKey = request.headers.get("idempotency-key")?.trim() ?? "";
    const outcome = await executeIdempotentWrite(writer, idempotencyKey, "esercizio.giudica", b, async () => {
      const r = await reviewJudgment(executor, t, actor, { judgmentId: b.giudizio, right: b.ragione });
      return r.ok ? { ok: true, value: { fatto: true, azione: "giudica" } } : r;
    });
    if (!outcome.ok) return cliFailureResponse(outcome);
    return cliJson(outcome.repeated ? { ...outcome.value, ripetuta: true } : outcome.value);
  }
  return runCliWrite(request, opened.value, `esercizio.${action}`, b, async () => {
    const r =
      action === "ferma"
        ? await stopAgent(executor, t, actor, { why: b.perche }, ls)
        : action === "riaccendi"
          ? await restartAgent(executor, t, actor, { why: b.perche, boardOk: b.okAiBoard, version: b.versione }, ls)
          : action === "chiedi_gradino"
            ? await requestStep(executor, t, actor, { to: b.gradino, why: b.perche, version: b.versione }, ls)
            : action === "ok_gradino"
              ? await approveStep(executor, t, actor, { to: b.gradino, note: b.nota, version: b.versione }, ls)
              : action === "modifica_gradino"
                ? await askStepChange(executor, t, actor, { note: b.nota, version: b.versione }, ls)
                : action === "scendi"
                  ? await stepDown(executor, t, actor, { to: b.gradino, why: b.perche }, ls)
                  : action === "chiudi_allarme"
                    ? await closeAlert(executor, t, actor, { alertId: b.allarme, why: b.perche })
                    : await switchJudges(executor, t, actor, { on: b.accesi, capUsd: b.tettoUsd, sample: b.campione, ownerOk: b.okTitolare });
    if (!r.ok) return r;
    dispatchAfterResponse(r.value.dossierId);
    return { ok: true, value: { fatto: true, azione: action } };
  });
}
