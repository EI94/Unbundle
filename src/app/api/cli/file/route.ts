import { namesToHide } from "@/lib/db/queries/use-case-factory";
import { listNeedFiles, openNeedFileDownload, type NeedFileReader } from "@/lib/db/queries/use-case-referent-files";
import { logSafeError } from "@/lib/log/safe-error";
import { attachmentHeader, servedMime } from "@/lib/uc/files/upload";
import { matchFileRef } from "@/lib/use-cases/factory/answer-files";
import { canWriteFactory } from "@/lib/use-cases/factory/permissions";
import { abilitiesForUseCase } from "@/lib/use-cases/permissions";
import { composeAnswerFiles } from "@/lib/use-cases/cli/brief";
import { resolveCliCase } from "@/lib/use-cases/cli/case";
import { cliError, cliJson, openCli } from "@/lib/use-cases/cli/route-kit";

/**
 * `unbundle file <ID> [<file>]`: i file delle risposte del referente (e del team) per chi costruisce il caso.
 *
 * - `GET /api/cli/file?caso=<ID>`: l'elenco, con il riferimento corto di ogni file e il comando per scaricarlo.
 * - `GET /api/cli/file?caso=<ID>&file=<id o inizio dell'id>`: il file, con il suo nome e il suo tipo.
 *
 * I controlli, in ordine: il token in sola lettura (`openCli`), il caso con il predicato (`resolveCliCase`: un token di un
 * caso solo, quello dell'MCP, apre solo quel caso), chi costruisce (`canWriteFactory`, come il pacchetto), poi il file con
 * le regole del sito (`openNeedFileDownload`): non cancellato, del team o del referente dopo l'invio, pulito. Un PDF in
 * revisione lo apre solo un revisore che modifica «Cosa serve» e non l'ha dato lui. Chi costruisce scarica anche senza
 * vedere «Cosa serve» sulla scheda (chi costruisce solo questo caso): le risposte le legge già nel pacchetto.
 *
 * Ogni rifiuto, un caso che non si vede compreso, è lo stesso «File non trovato.», come sul sito. Il sito non registra chi
 * scarica, e nemmeno questa rotta.
 */
export const runtime = "nodejs";

const NOT_FOUND = "File non trovato.";
const notFound = () => cliError(404, "file_non_trovato", NOT_FOUND);

/** Le intestazioni di un file: mai in cache, mai interpretato dal browser (come il download del sito). */
const FILE_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "sandbox; default-src 'none'",
} as const;

export async function GET(request: Request): Promise<Response> {
  const opened = await openCli(request, { method: "GET", write: false });
  if (!opened.ok) return opened.response;
  const params = new URL(request.url).searchParams;
  const resolved = await resolveCliCase(opened.value, params.get("caso"));
  // Un caso che non si vede (o di un altro token) è «File non trovato.»; il codice sbagliato e il guasto restano i loro.
  if (!resolved.ok) return resolved.response.status === 404 ? notFound() : resolved.response;
  const c = resolved.value;
  if (!canWriteFactory(c.factory.roles)) return notFound();
  const { executor, principal } = opened.value;
  const reader: NeedFileReader = { userId: principal.userId, teamReviewer: abilitiesForUseCase(c.viewer).canEditNeeds };
  const ref = params.get("file")?.trim() ?? "";
  try {
    const files = await listNeedFiles(executor, c.target, reader);
    if (!ref) {
      const list = composeAnswerFiles({ code: c.useCase.code, files, namesToHide: await namesToHide(executor, c.target) });
      return cliJson({ caso: c.useCase.code, testo: list.testo, file: list.file });
    }
    const fileId = matchFileRef(ref, files.map((f) => f.id));
    if (!fileId) return notFound();
    const file = await openNeedFileDownload({ workspaceId: c.target.workspaceId, useCaseId: c.target.useCaseId, fileId, reader }, process.env, executor);
    if (!file.ok) return notFound();
    const headers: Record<string, string> = {
      ...FILE_HEADERS,
      "Content-Type": servedMime(file.value.mime),
      "Content-Disposition": attachmentHeader(file.value.fileName),
    };
    if (file.value.size !== null) headers["Content-Length"] = String(file.value.size);
    return new Response(file.value.body, { status: 200, headers });
  } catch (error) {
    logSafeError("cli", "file", error);
    return cliError(503, "non_disponibile", "Download non disponibile: riprova tra poco.", { "Retry-After": "30" });
  }
}
