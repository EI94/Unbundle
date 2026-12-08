/**
 * Le risposte del referente con i loro file, per chi costruisce (`PACCHETTO.md`, `unbundle file`, lo strato `domande`).
 *
 * - **Quali file:** quelli di «Cosa serve» che si scaricano dal sito (`needFilesSql` in `use-case-referent-files.ts`):
 *   non cancellati, con l'oggetto nell'archivio, del team o del referente dopo l'invio, puliti. Nel pacchetto mai un PDF
 *   in revisione: lo apre solo un altro revisore.
 * - **A quale risposta:** un file del referente va alla risposta della sua richiesta; un file del team, o uno senza la
 *   sua risposta, alla prima risposta della stessa informazione. Un'informazione che ha solo file (il team li ha
 *   caricati dalla scheda con «Allega un file») entra come «risposta con file». Una risposta senza testo e senza file da
 *   scaricare (il file rifiutato, cancellato, ancora in controllo) non porta niente e resta fuori.
 * - **Il riferimento corto** (`unbundle file TJ-0028 3f9a2c1d`): l'inizio dell'id, 8 caratteri, di più solo se due file
 *   del caso cominciano allo stesso modo. La rotta accetta l'id intero o un inizio di almeno 6 caratteri, se è di un
 *   file solo.
 *
 * Modulo puro: import relativi `.ts`.
 */

/** Un file di una risposta, come lo scrive il pacchetto. */
export interface AnswerFile {
  /** L'inizio dell'id che `unbundle file <ID> <ref>` accetta. */
  ref: string;
  name: string;
  /** Il tipo dal contenuto (`pdf`, `xlsx`…), come lo salva il controllo dei file. */
  kind: string | null;
  sizeBytes: number | null;
}

/** Una risposta del pacchetto: la domanda, il testo (null: «risposta con file»), il giorno, lo stato, i file. */
export interface PackageAnswer {
  question: string;
  answer: string | null;
  on: string | null;
  status: string;
  files?: readonly AnswerFile[];
}

/** Una risposta inviata, dal database. `at`: l'invio (ISO). */
export interface AnswerSourceRow {
  needId: string;
  requestId: string | null;
  question: string;
  answer: string | null;
  at: string | null;
  status: string;
}

/** Un file che si scarica, dal database. `at`: l'invio del referente o il caricamento del team (ISO). */
export interface FileSourceRow {
  id: string;
  needId: string;
  requestId: string | null;
  question: string;
  status: string;
  name: string;
  kind: string | null;
  sizeBytes: number | null;
  at: string | null;
}

export const ANSWER_FILE_LIMITS = Object.freeze({
  /** I caratteri dell'inizio dell'id nel pacchetto. */
  refChars: 8,
  /** Il minimo che la rotta accetta. */
  refMin: 6,
  /** Il nome di un file nel pacchetto. */
  nameChars: 120,
  /** I file di una risposta nel pacchetto (5 per domanda e richiesta, più quelli del team). */
  filesPerAnswer: 12,
});

/** Il giorno di un istante, come la riga della risposta lo ha sempre scritto (UTC, `AAAA-MM-GG`). */
function dayOf(at: string | null): string | null {
  if (!at) return null;
  const t = new Date(at);
  return Number.isNaN(t.getTime()) ? null : t.toISOString().slice(0, 10);
}

function timeOf(at: string | null): number {
  if (!at) return Number.POSITIVE_INFINITY;
  const t = new Date(at).getTime();
  return Number.isNaN(t) ? Number.POSITIVE_INFINITY : t;
}

/**
 * Il riferimento corto di ogni file: i primi 8 caratteri dell'id, di più finché nessun altro file dell'elenco comincia
 * allo stesso modo.
 */
export function shortFileRefs(ids: readonly string[]): Map<string, string> {
  const all = [...new Set(ids.map((id) => id.toLowerCase()))];
  const out = new Map<string, string>();
  for (const id of all) {
    let n = Math.min(ANSWER_FILE_LIMITS.refChars, id.length);
    while (n < id.length && all.some((other) => other !== id && other.startsWith(id.slice(0, n)))) n++;
    out.set(id, id.slice(0, n));
  }
  return out;
}

/**
 * Il file che un riferimento indica: l'id intero, o un inizio di almeno 6 caratteri (con o senza trattini) che è di
 * un file solo. null se non è di nessuno o se è di più file.
 */
export function matchFileRef(ref: unknown, ids: readonly string[]): string | null {
  if (typeof ref !== "string") return null;
  const wanted = ref.trim().toLowerCase();
  if (!/^[0-9a-f-]+$/.test(wanted)) return null;
  const bare = wanted.replace(/-/g, "");
  if (bare.length < ANSWER_FILE_LIMITS.refMin || bare.length > 32) return null;
  const found = ids.filter((id) => id.toLowerCase().replace(/-/g, "").startsWith(bare));
  return found.length === 1 ? found[0].toLowerCase() : null;
}

const KIND_LABEL: Readonly<Record<string, string>> = Object.freeze({
  pdf: "PDF",
  docx: "Word",
  xlsx: "Excel",
  pptx: "PowerPoint",
  csv: "CSV",
  tsv: "TSV",
  txt: "testo",
  md: "Markdown",
});

/** «Excel», «PDF»…; dal nome del file se il tipo non c'è; «file» se non si sa. */
export function fileKindLabel(kind: string | null, name = ""): string {
  const key = (kind ?? /\.([A-Za-z0-9]{2,5})$/.exec(name)?.[1] ?? "").toLowerCase();
  return KIND_LABEL[key] ?? "file";
}

const DECIMAL = new Intl.NumberFormat("it-IT", { maximumFractionDigits: 1, minimumFractionDigits: 1 });

/** «820 byte», «48 KB», «2,4 MB»; null se non si sa. */
export function fileSizeLabel(bytes: number | null): string | null {
  if (bytes === null || !Number.isFinite(bytes) || bytes <= 0) return null;
  if (bytes < 1024) return `${Math.round(bytes)} byte`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${DECIMAL.format(bytes / (1024 * 1024))} MB`;
}

/**
 * Le risposte con i loro file, nell'ordine dell'invio: quelle del database (già in ordine), più le informazioni che hanno
 * solo file, al loro posto per data. Al massimo `max`. Una risposta senza testo né file non entra.
 */
export function answersWithFiles(answers: readonly AnswerSourceRow[], files: readonly FileSourceRow[], max = 30): PackageAnswer[] {
  const refs = shortFileRefs(files.map((f) => f.id));
  type Entry = { row: AnswerSourceRow; files: FileSourceRow[]; at: number; order: number };
  const entries: Entry[] = answers.map((row, order) => ({ row, files: [], at: timeOf(row.at), order }));
  const fileOnly = new Map<string, Entry>();
  for (const file of files) {
    const sameNeed = entries.filter((e) => e.row.needId === file.needId);
    const own = file.requestId === null ? undefined : sameNeed.find((e) => e.row.requestId === file.requestId);
    const target = own ?? sameNeed[0] ?? fileOnly.get(file.needId);
    if (target) {
      target.files.push(file);
      continue;
    }
    const entry: Entry = {
      row: { needId: file.needId, requestId: null, question: file.question, answer: null, at: file.at, status: file.status },
      files: [file],
      at: timeOf(file.at),
      order: answers.length + fileOnly.size,
    };
    fileOnly.set(file.needId, entry);
  }
  const all = [...entries, ...fileOnly.values()]
    .filter((e) => e.row.answer !== null || e.files.length > 0)
    // Per data: è anche l'ordine del database (invio, poi id), e le informazioni con solo file entrano al loro posto.
    .sort((a, b) => a.at - b.at || a.order - b.order);
  return all.slice(0, max).map((e) => {
    const out: PackageAnswer = { question: e.row.question, answer: e.row.answer, on: dayOf(e.row.at), status: e.row.status };
    if (e.files.length) {
      out.files = e.files
        .sort((a, b) => timeOf(a.at) - timeOf(b.at) || (a.id < b.id ? -1 : 1))
        .slice(0, ANSWER_FILE_LIMITS.filesPerAnswer)
        .map((f) => ({ ref: refs.get(f.id.toLowerCase()) ?? f.id.toLowerCase(), name: f.name, kind: f.kind, sizeBytes: f.sizeBytes }));
    }
    return out;
  });
}

/** Quante risposte ci sono nel pacchetto e quante con file: la riga dello strato `domande`. */
export function answeredSummary(answers: readonly PackageAnswer[]): { total: number; withFiles: number } {
  return { total: answers.length, withFiles: answers.filter((a) => (a.files?.length ?? 0) > 0).length };
}
