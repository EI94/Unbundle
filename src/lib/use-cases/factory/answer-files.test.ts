// Le risposte del referente con i loro file per chi costruisce: ogni file alla sua risposta, un'informazione con solo
// file del team come «risposta con file», una risposta senza testo né file fuori; il riferimento corto e la sua ricerca.
import test from "node:test";
import assert from "node:assert/strict";
import {
  answeredSummary,
  answersWithFiles,
  fileKindLabel,
  fileSizeLabel,
  matchFileRef,
  shortFileRefs,
  type AnswerSourceRow,
  type FileSourceRow,
} from "./answer-files.ts";

const NEED_A = "aaaaaaaa-0000-4000-8000-000000000001";
const NEED_B = "bbbbbbbb-0000-4000-8000-000000000002";
const NEED_C = "cccccccc-0000-4000-8000-000000000003";
const REQ_1 = "11111111-0000-4000-8000-000000000001";
const REQ_2 = "22222222-0000-4000-8000-000000000002";

const answer = (over: Partial<AnswerSourceRow>): AnswerSourceRow => ({
  needId: NEED_A,
  requestId: REQ_1,
  question: "Domanda",
  answer: "Testo",
  at: "2026-11-06T09:00:00.000Z",
  status: "da verificare",
  ...over,
});
const file = (id: string, over: Partial<FileSourceRow> = {}): FileSourceRow => ({
  id,
  needId: NEED_A,
  requestId: REQ_1,
  question: "Domanda",
  status: "da verificare",
  name: "roster.xlsx",
  kind: "xlsx",
  sizeBytes: 48_211,
  at: "2026-11-06T09:00:00.000Z",
  ...over,
});

test("una risposta solo file entra con il suo file; un testo senza file resta com'era", () => {
  const out = answersWithFiles(
    [answer({ needId: NEED_A, answer: null, question: "Il roster dei turni" }), answer({ needId: NEED_B, requestId: REQ_1, answer: "Circa 200 al mese", question: "Volumi" })],
    [file("3f9a2c1d-1111-4000-8000-000000000001", { needId: NEED_A })],
  );
  assert.deepEqual(out, [
    { question: "Il roster dei turni", answer: null, on: "2026-11-06", status: "da verificare", files: [{ ref: "3f9a2c1d", name: "roster.xlsx", kind: "xlsx", sizeBytes: 48_211 }] },
    { question: "Volumi", answer: "Circa 200 al mese", on: "2026-11-06", status: "da verificare" },
  ]);
  assert.deepEqual(answeredSummary(out), { total: 2, withFiles: 1 });
});

test("un file del referente va alla risposta della sua richiesta; uno del team alla prima risposta dell'informazione", () => {
  const out = answersWithFiles(
    [
      answer({ needId: NEED_A, requestId: REQ_1, answer: "Prima risposta", at: "2026-11-01T09:00:00.000Z" }),
      answer({ needId: NEED_A, requestId: REQ_2, answer: null, at: "2026-11-03T09:00:00.000Z" }),
    ],
    [
      file("aaaa0001-0000-4000-8000-000000000001", { requestId: REQ_2, name: "seconda.pdf", kind: "pdf" }),
      file("aaaa0002-0000-4000-8000-000000000002", { requestId: null, name: "del-team.docx", kind: "docx" }),
    ],
  );
  assert.deepEqual(
    out.map((a) => [a.answer, (a.files ?? []).map((f) => f.name)]),
    [
      ["Prima risposta", ["del-team.docx"]],
      [null, ["seconda.pdf"]],
    ],
  );
});

test("un'informazione con solo file del team entra al suo posto per data; una risposta senza testo né file resta fuori", () => {
  const out = answersWithFiles(
    [
      answer({ needId: NEED_A, answer: "Prima", at: "2026-11-01T09:00:00.000Z" }),
      // Il file rifiutato o cancellato non arriva qui: la risposta senza testo non porta niente.
      answer({ needId: NEED_B, answer: null, at: "2026-11-02T09:00:00.000Z" }),
      answer({ needId: NEED_A, requestId: REQ_2, answer: "Terza", at: "2026-11-09T09:00:00.000Z" }),
    ],
    [file("cccc0001-0000-4000-8000-000000000001", { needId: NEED_C, requestId: null, question: "L'elenco dei fornitori", status: "a posto", at: "2026-11-05T09:00:00.000Z" })],
  );
  assert.deepEqual(
    out.map((a) => [a.question, a.answer, a.on, a.files?.length ?? 0]),
    [
      ["Domanda", "Prima", "2026-11-01", 0],
      ["L'elenco dei fornitori", null, "2026-11-05", 1],
      ["Domanda", "Terza", "2026-11-09", 0],
    ],
  );
  assert.equal(answersWithFiles([answer({ answer: "x" })], [], 0).length, 0, "al massimo `max`");
});

test("il riferimento corto: 8 caratteri, di più solo se due file cominciano allo stesso modo", () => {
  const refs = shortFileRefs(["3F9A2C1D-1111-4000-8000-000000000001", "3f9a2c1d-2222-4000-8000-000000000002", "0badc0de-0000-4000-8000-000000000003"]);
  assert.deepEqual([...refs.values()], ["3f9a2c1d-1", "3f9a2c1d-2", "0badc0de"]);
});

test("la ricerca del file: l'id intero o un inizio di almeno 6 caratteri di un file solo", () => {
  const ids = ["3f9a2c1d-1111-4000-8000-000000000001", "3f9a2c1d-2222-4000-8000-000000000002", "0badc0de-0000-4000-8000-000000000003"];
  assert.equal(matchFileRef("0badc0", ids), ids[2]);
  assert.equal(matchFileRef("0BADC0DE", ids), ids[2]);
  assert.equal(matchFileRef(ids[1].toUpperCase(), ids), ids[1]);
  assert.equal(matchFileRef("3f9a2c1d1", ids), ids[0], "anche senza trattini");
  assert.equal(matchFileRef("3f9a2c1d", ids), null, "di due file: nessuno");
  assert.equal(matchFileRef("0badc", ids), null, "troppo corto");
  assert.equal(matchFileRef("ffffff", ids), null);
  assert.equal(matchFileRef("0badc0'; drop", ids), null);
  assert.equal(matchFileRef(undefined, ids), null);
});

test("tipo e dimensione in parole", () => {
  assert.deepEqual([fileKindLabel("xlsx"), fileKindLabel("pdf"), fileKindLabel(null, "nota.MD"), fileKindLabel(null, "senza")], ["Excel", "PDF", "Markdown", "file"]);
  assert.deepEqual([fileSizeLabel(820), fileSizeLabel(48_211), fileSizeLabel(2_516_582), fileSizeLabel(null), fileSizeLabel(0)], ["820 byte", "47 KB", "2,4 MB", null, null]);
});
