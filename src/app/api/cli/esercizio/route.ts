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
  saveAgentSettings,
  stepDown,
  stopAgent,
  switchJudges,
  type ExerciseActor,
} from "@/lib/db/queries/use-case-esercizio";
import { requireCliWrite, resolveCliCase, runCliWrite } from "@/lib/use-cases/cli/case";
import { cliError, cliJson, openCli, readCliBody } from "@/lib/use-cases/cli/route-kit";
import { dispatchAfterResponse } from "@/lib/use-cases/esercizio/after";
import { exerciseCliPayload } from "@/lib/use-cases/esercizio/cli";
import { parseAgentSettings } from "@/lib/use-cases/esercizio/inputs";
import { canWriteFactory } from "@/lib/use-cases/factory/permissions";

/**
 * `unbundle esercizio` e i comandi dell'esercizio (rilascio 8.3a; docs/rilascio-8/RILASCIO-8.3a-CONTRATTO.md §6): le difese
 * di `/api/cli/*`, il token della persona, il caso con il predicato (`resolveCliCase`, anche per «Solo questo use case» che
 * lo costruisce).
 *
 * - GET `?caso=`: tutto quello che mostra «Esercizio», a chi legge il progetto, con il blocco di testo da stampare. Mai la
 *   chiave dell'agente: solo il suo stato. (`&fallimenti=` arriva con la 8.3b: qui si ignora.)
 * - POST `azione`: `ferma`, `riaccendi`, `chiedi_gradino`, `ok_gradino`, `modifica_gradino`, `scendi`, `chiudi_allarme`,
 *   `giudica`, `giudici`, `impostazioni`. Le stesse regole della pagina (`rules.ts`), con `Idempotency-Key`. Le e-mail
 *   partono subito dopo la risposta.
 */
export const runtime = "nodejs";

const ACTIONS = ["ferma", "riaccendi", "chiedi_gradino", "ok_gradino", "modifica_gradino", "scendi", "chiudi_allarme", "giudica", "giudici", "impostazioni"] as const;

export async function GET(request: Request): Promise<Response> {
  const opened = await openCli(request, { method: "GET", write: false });
  if (!opened.ok) return opened.response;
  const resolved = await resolveCliCase(opened.value, new URL(request.url).searchParams.get("caso"));
  if (!resolved.ok) return resolved.response;
  const c = resolved.value;
  const { executor } = opened.value;
  const read = await readExercise(executor, c.target, { roles: c.factory.roles, readOnly: c.factory.readOnly });
  if (!read) return cliError(503, "non_disponibile", "L'esercizio non è ancora disponibile: riprova tra qualche minuto.", { "Retry-After": "60" });
  const keys = await loadAgentKeyRows(executor, c.target);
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
  if (!(await esercizioStoreReady(executor))) return cliError(503, "non_disponibile", "L'esercizio non è ancora disponibile: riprova tra qualche minuto.", { "Retry-After": "60" });
  const actor: ExerciseActor = { userId: principal.userId, roles: c.factory.roles, readOnly: c.factory.readOnly };
  const ls = ucLsDomains();
  const t = c.target;
  if (action === "impostazioni") {
    // Le impostazioni da main pulito: chi costruisce il caso (la CLI controlla che sia main pulito; qui il commit intero e `ramo`).
    const denied = requireCliWrite(c);
    if (denied) return denied;
    if (!canWriteFactory(c.factory.roles)) return cliError(403, "permesso_negato", "Le impostazioni le manda chi costruisce il caso.");
    const parsed = parseAgentSettings(b, { withBranch: true });
    if (!parsed.ok) return cliError(400, "dati_non_validi", parsed.message);
    return runCliWrite(request, opened.value, "esercizio.impostazioni", b, async () => {
      const r = await saveAgentSettings(executor, t, parsed.value, "cli");
      return r.ok ? { ok: true, value: { ricevute: true } } : r;
    });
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
                    : action === "giudica"
                      ? await reviewJudgment(executor, t, actor, { judgmentId: b.giudizio, right: b.ragione })
                      : await switchJudges(executor, t, actor, { on: b.accesi, capUsd: b.tettoUsd, sample: b.campione, ownerOk: b.okTitolare });
    if (!r.ok) return r;
    dispatchAfterResponse(r.value.dossierId);
    return { ok: true, value: { fatto: true, azione: action } };
  });
}
