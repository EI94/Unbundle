import test from "node:test";
import assert from "node:assert/strict";
import { VALORE_DDL } from "../../db/use-case-hub-valore-ddl.ts";
import { VALUE_TODO_KINDS } from "./contract.ts";
import { improvementColumns, improvementFromRow, valueMeasureColumns, valueMeasureFromRow } from "./rows.ts";
import { MEASURE_TEXT, fillMeasureText } from "../misura/text.ts";
import { measureTodos } from "../../db/queries/use-case-misura.ts";
import { costTodos } from "../../db/queries/use-case-valore.ts";
import { improvementTodos, loadFactoryImprovements } from "../../db/queries/factory-improvements.ts";
import type { UcExecutor } from "../../db/uc-executor.ts";

// Il contratto della 8.3b (B1, docs/rilascio-8/RILASCIO-8.3b-CONTRATTO.md): le righe lette in un modo solo, le cuciture che
// rispondono neutro senza casi o senza database, i testi della specifica per la misura del mese. Dati inventati.

const tableColumns = (name: string) => {
  const statement = VALORE_DDL.find((s) => s.startsWith(`CREATE TABLE IF NOT EXISTS ${name} (`)) ?? "";
  return statement
    .split("\n")
    .map((line) => line.trim().match(/^([a-z_][a-z0-9_]*) (uuid|varchar|integer|numeric|date|timestamptz|boolean)\b/)?.[1])
    .filter((n): n is string => Boolean(n));
};

test("le righe: la lista delle colonne è quella della 0046 (tranne le date di sistema) e la conversione dà numeri e date", () => {
  const listed = valueMeasureColumns("m")
    .split(", ")
    .map((c) => c.match(/ AS ([a-z_]+)$/)?.[1] ?? c.replace(/^m\./, ""));
  assert.deepEqual(listed, tableColumns("use_case_value_measures").filter((c) => c !== "created_at" && c !== "updated_at"));
  const improvements = improvementColumns("f")
    .split(", ")
    .map((c) => c.replace(/^f\./, ""));
  assert.deepEqual(improvements, tableColumns("factory_improvements").filter((c) => c !== "created_at" && c !== "updated_at"));
  assert.throws(() => valueMeasureColumns("m; DROP TABLE x"), /Alias non valido/);

  const row = valueMeasureFromRow({
    id: "0B5E0000-0000-4000-8000-000000000301",
    workspace_id: "0b5e0000-0000-4000-8000-000000000001",
    use_case_id: "0b5e0000-0000-4000-8000-000000000101",
    month: "2027-03",
    benefit_key: "preparare_risposta",
    kind: "ore",
    status: "confermata",
    work_alone: 0,
    work_checked: 3100,
    minutes_before: "42.00",
    minutes_before_on: "2027-01-12",
    minutes_now: "6.00",
    hourly_cost_eur: "35.00",
    value_eur: "65100.00",
    answer_work: null,
    answer_minutes_now: null,
    answer_eur: null,
    request_id: null,
    asked_at: "2027-04-01T09:00:00Z",
    answered_at: new Date("2027-04-03T08:30:00Z"),
  });
  assert.deepEqual(row && { id: row.id, before: row.minutesBefore, on: row.minutesBeforeOn, now: row.minutesNow, value: row.valueEur, asked: row.askedAt, answered: row.answeredAt }, {
    id: "0b5e0000-0000-4000-8000-000000000301",
    before: 42,
    on: "2027-01-12",
    now: 6,
    value: 65100,
    asked: "2027-04-01T09:00:00.000Z",
    answered: "2027-04-03T08:30:00.000Z",
  });
  assert.equal(valueMeasureFromRow({ id: "x", workspace_id: "w", use_case_id: "u", month: "2027-03", benefit_key: "b", kind: "qualitativo", status: "proposta" }), null, "mai un tipo inventato");
  assert.equal(valueMeasureFromRow({ id: "x", workspace_id: "w", use_case_id: "u", month: "2027-03", benefit_key: "b", kind: "ore", status: "chiusa" }), null, "mai uno stato inventato");

  const pr = improvementFromRow({ id: "I1", kind: "ricetta", scope: "modello", workspace_id: null, use_case_id: null, repo: "Voltaen/agent-factory-modello", number: "43", recipe_key: "cerca-e-scrivi", state: "aperta", draft: "f", opened_at: "2027-04-08T10:00:00Z", merged_at: null, closed_at: null, gh_updated_at: null, reminded_at: null });
  assert.deepEqual(pr && { id: pr.id, number: pr.number, draft: pr.draft, workspace: pr.workspaceId, opened: pr.openedAt }, { id: "i1", number: 43, draft: false, workspace: null, opened: "2027-04-08T10:00:00.000Z" });
  assert.equal(improvementFromRow({ id: "I1", kind: "idea", scope: "modello", repo: "a/b", number: 1, state: "aperta", opened_at: "2027-04-08T10:00:00Z" }), null);
});

test("le cuciture fra pacchetti rispondono neutro senza casi, e con un database che non risponde non fanno cadere la pagina", async () => {
  const reads: string[] = [];
  const executor: UcExecutor = {
    batch: async (statements) => {
      reads.push(...statements.map((s) => s.text.slice(0, 40)));
      throw new Error("il database di prova non risponde");
    },
  };
  // Senza casi: niente da chiedere, e B2 e B3 non leggono nemmeno.
  const input = { workspaceId: "w", userId: "u", cases: [], builderOf: new Set<string>(), lsDomains: [], now: new Date("2027-04-10T08:00:00Z") };
  assert.deepEqual(await measureTodos(executor, input), []);
  assert.deepEqual(await costTodos(executor, input), []);
  assert.deepEqual(reads, []);
  assert.deepEqual(await improvementTodos(executor, input), []);
  assert.equal(await loadFactoryImprovements(executor, { workspaceId: "w", userId: "u", isLateralSpace: true, cases: [], builderOf: new Set(), now: new Date() }), null);
  // Con un caso e la sonda della 0046 che non risponde: le voci e la coda rispondono neutro (la sonda vale «no»).
  const one = {
    ...input,
    workspaceId: "0b5e0000-0000-4000-8000-000000000001",
    userId: "0b5e0000-0000-4000-8000-000000000002",
    cases: [{ useCaseId: "0b5e0000-0000-4000-8000-000000000101", caseId: "0b5e0000-0000-4000-8000-000000000201", code: "XX-0049" }],
    builderOf: new Set(["0b5e0000-0000-4000-8000-000000000101"]),
  };
  assert.deepEqual(await measureTodos(executor, one), []);
  assert.deepEqual(await costTodos(executor, one), []);
  assert.deepEqual(await improvementTodos(executor, one), []);
  assert.equal(await loadFactoryImprovements(executor, { ...one, isLateralSpace: true, cases: one.cases.map((c) => ({ ...c, repo: null })) }), null);
  assert.ok(reads.length > 0, "con un caso le cuciture chiedono la sonda");
  assert.deepEqual([...VALUE_TODO_KINDS], ["valore_misura", "valore_referente", "valore_costo", "valore_migliora"]);
});

test("i testi della misura del mese sono quelli della specifica: «caso d'uso» fuori dalla dashboard, «use case» dentro", () => {
  const page = MEASURE_TEXT.page;
  const t = (template: string, values: Record<string, string>) => fillMeasureText(template, values);
  assert.equal(t(page.title, { mese: "marzo" }), "La misura di marzo");
  assert.equal(t(page.worked, { mese: "marzo", n: "3.100", unita: "richieste" }), "A marzo l'agente ha lavorato 3.100 richieste.");
  assert.equal(t(page.before, { minuti: "42", unita_una: "richiesta", giorno: "12/01" }), "Prima ci volevano 42 minuti per richiesta: lo avevi confermato il 12/01.");
  assert.equal(t(page.now, { minuti: "6" }), "Adesso, per controllare quello che prepara l'agente, ce ne vogliono 6.");
  assert.equal(page.nowAsk, "Adesso, quanti minuti servono per controllare quello che prepara l'agente?");
  assert.equal(t(page.hours, { ore: "1.860" }), "Vuol dire circa 1.860 ore in meno nel mese.");
  assert.deepEqual([page.question, page.yes, page.less, page.more, page.dontKnow], ["Ti torna?", "Sì", "Di meno", "Di più", "Non so"]);
  assert.equal(t(page.howMany, { unita: "richieste" }), "Quante richieste, più o meno?");
  assert.equal(t(page.minutesNow, { unita_una: "richiesta" }), "Quanti minuti per richiesta, adesso?");
  assert.equal(page.euro, "Quanto ha portato questo mese, in euro?");
  assert.equal(page.footer, "Le tue risposte servono solo a misurare questo caso d'uso.");
  const email = MEASURE_TEXT.email;
  assert.equal(t(email.subject, { azienda: "Azienda di prova", mese: "marzo", caso: "XX-0049 · Risposte ai preventivi" }), "Azienda di prova: la misura di marzo per il caso d'uso «XX-0049 · Risposte ai preventivi»");
  assert.equal(
    t(email.body, { nome: "Alex", mese: "marzo", caso: "XX-0049 · Risposte ai preventivi", n: "3.100", unita: "richieste" }),
    "Ciao Alex, a marzo l'agente del caso d'uso «XX-0049 · Risposte ai preventivi» ha lavorato 3.100 richieste. Ti chiediamo di confermare quanto tempo ha fatto risparmiare: bastano due tocchi.",
  );
  assert.deepEqual([email.button, email.link], ["Conferma la misura", "Il link vale 14 giorni."]);
  assert.equal(t(MEASURE_TEXT.panel.confirmed, { Mese: "Marzo", ore: "1.860", giorno: "03/04" }), "Marzo: 1.860 ore in meno, confermate il 03/04");
  assert.equal(t(MEASURE_TEXT.panel.waiting, { Mese: "Febbraio" }), "Febbraio: aspetta la risposta");
  assert.equal(MEASURE_TEXT.panel.again, "Chiedi di nuovo");
  assert.equal(t(MEASURE_TEXT.todo.noAnswer, { mese: "marzo" }), "La misura di marzo non ha risposta da 2 mesi: chiedila di nuovo, o cambia referente.");
  assert.equal(MEASURE_TEXT.todo.noReferent, "Nessun referente per la misura: indicalo in «Misura del mese».");
  // Fuori dalla dashboard «caso d'uso», dentro mai; nessun testo dice «use case» al referente.
  for (const text of [...Object.values(MEASURE_TEXT.page), ...Object.values(MEASURE_TEXT.email)]) assert.doesNotMatch(text, /use case/i, text);
  for (const text of [...Object.values(MEASURE_TEXT.panel), ...Object.values(MEASURE_TEXT.todo)]) assert.doesNotMatch(text, /caso d'uso/, text);
  assert.equal(fillMeasureText("{mese} {altro}", { mese: "marzo" }), "marzo {altro}", "un segnaposto senza valore resta com'è");
});

test("(B6b) la voce `valore_costo` porta al progetto in «Costruzione»: l'ancora è l'id del titolo del progetto, la stima il suo «Costo al mese»", async () => {
  const { PROJECT_ANCHOR } = await import("./vocab.ts");
  const { CONSTRUCTION_TEXT } = await import("../../uc/views/construction.ts");
  const { FIXTURE_VALUE_TODOS } = await import("./fixtures.ts");
  const { COST_TODO_BUTTON } = await import("../../db/queries/use-case-valore.ts");
  const { costTodoText } = await import("./misurato.ts");
  assert.equal(PROJECT_ANCHOR, CONSTRUCTION_TEXT.projectHeadingId);
  // Il verbo è quello del pulsante del dossier su un progetto approvato («Rivedi il progetto»).
  assert.equal(COST_TODO_BUTTON, CONSTRUCTION_TEXT.primary.rivedi);
  const todo = FIXTURE_VALUE_TODOS.find((t) => t.kind === "valore_costo")!;
  assert.match(todo.href, new RegExp(`/casi-duso/[0-9a-f-]{36}/costruzione#${PROJECT_ANCHOR}$`));
  assert.equal(todo.button, COST_TODO_BUTTON);
  assert.equal(costTodoText({ pct: 40, months: 2 }), "Il costo vero è il 40 % sopra la stima da 2 mesi: rivedi il costo al mese nel progetto.");
  assert.doesNotMatch(costTodoText({ pct: 40, months: 2 }), /Benefici e costi/);
});
