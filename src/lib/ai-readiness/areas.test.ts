import test from "node:test";
import assert from "node:assert/strict";
import * as XLSX from "xlsx";
import {
  AREAS_MAX,
  AREA_ERRORS,
  AREA_TRANSVERSAL,
  AREA_UNMATCHED,
  areaByChoice,
  areaChoice,
  areaSpellings,
  blockedMoveChoices,
  readingGroup,
  respondentMoveCheck,
  regroupingReveals,
  moveRevealsScore,
  areaThresholdWarning,
  areasActive,
  areasConfigOf,
  areasConfigValue,
  checkAreaRename,
  checkNewAreaNames,
  inviteArea,
  newAreaId,
  normalizeAreaName,
  openStartArea,
  parseAreaLines,
  placeArea,
  planAdd,
  planCopy,
  planDelete,
  planMove,
  planOptions,
  planRename,
  planResolve,
  planRespondentArea,
  summarizeAreas,
  THRESHOLD_FLOOR_KEY,
  nextThresholdFloor,
  regroupThreshold,
  thresholdFloorOf,
  type ReadinessAreasConfig,
} from "./areas.ts";
import { AI_READINESS_SYSTEM_TEMPLATE } from "./default-template.ts";
import { aggregateScores, scoreResponse } from "./scoring.ts";
import { personRowView } from "./dashboard-view.ts";
import { buildAiReadinessExcelBuffer, buildAiReadinessPdfBuffer, type AiReadinessExportPayload } from "./export.ts";
import { SURVEY_TEXT, keptStartChoice, openStartMenu } from "../public/survey.ts";
import { validateOpenSurveyStartFields } from "./form-validation.ts";

// (Aree predefinite, docs/ai-readiness/AREE-PREDEFINITE.md, Parte A) Le regole pure: elenco, posto di una persona, link
// per tutti, inviti, lettura per area, export. Nomi di aree generici, come nella specifica; nessun nome di cliente.

const FOUR = ["Sales", "Corporate Finance", "Operations & Administration", "Deal Flow"];
const cfg = (names: readonly string[], more: Partial<ReadinessAreasConfig> = {}): ReadinessAreasConfig => ({
  enabled: true,
  allowOther: false,
  list: names.map((name, i) => ({ id: `area${String(i).padStart(4, "0")}`, name })),
  transversal: [],
  ...more,
});

test("names: trimmed, inner spaces collapsed, compared without case (CA-11)", () => {
  assert.equal(normalizeAreaName("  Sales   Team "), "sales team");
  assert.equal(normalizeAreaName(null), "");
  assert.deepEqual(checkNewAreaNames(cfg(["sales"]).list, ["Sales"]), { ok: false, error: AREA_ERRORS.duplicate("Sales") }, "CA-11: «Sales» con «sales» esistente");
  assert.equal(AREA_ERRORS.duplicate("Sales"), "«Sales» c'è già (maiuscole e minuscole non contano).");
  assert.deepEqual(checkNewAreaNames([], ["Tecnica", "TECNICA"]), { ok: false, error: AREA_ERRORS.duplicate("TECNICA") }, "doppioni anche fra le righe incollate");
  assert.deepEqual(checkNewAreaNames([], ["  Deal   Flow "]), { ok: true, names: ["Deal Flow"] });
});

test("accented capitals: the app compares, the database moves the exact spellings the app matched", () => {
  assert.equal(normalizeAreaName("  QUALITÀ "), "qualità");
  const people = [
    { unit: "QUALITÀ", submitted: true, invited: false },
    { unit: "qualità", submitted: false, invited: true },
    { unit: "Qualità  ", submitted: true, invited: false },
    { unit: "QUALITÀ", submitted: true, invited: false },
    { unit: "Qualità totale", submitted: true, invited: false },
    { unit: null, submitted: true, invited: false },
  ];
  assert.deepEqual(areaSpellings(people, "qualità"), ["QUALITÀ", "qualità", "Qualità  "]);
  assert.deepEqual(areaSpellings(people, "nessuna"), []);
});

test("the list: at least one area (CA-2), at most 60 characters, at most 30 areas", () => {
  assert.equal(AREA_ERRORS.none, "Indica almeno un'area.");
  assert.deepEqual(checkNewAreaNames([], []), { ok: false, error: AREA_ERRORS.none });
  assert.deepEqual(checkNewAreaNames([], ["Vendite", " "]), { ok: false, error: AREA_ERRORS.empty });
  assert.equal(checkNewAreaNames([], ["x".repeat(60)]).ok, true);
  assert.deepEqual(checkNewAreaNames([], ["x".repeat(61)]), { ok: false, error: AREA_ERRORS.tooLong(60) });
  const twentyNine = cfg(Array.from({ length: 29 }, (_, i) => `Area ${i + 1}`)).list;
  assert.equal(checkNewAreaNames(twentyNine, ["Area 30"]).ok, true, "la trentesima entra");
  assert.deepEqual(checkNewAreaNames(twentyNine, ["Area 30", "Area 31"]), { ok: false, error: AREA_ERRORS.tooMany(AREAS_MAX) });
  assert.equal(AREAS_MAX, 30);
});

test("pasting several lines: one area per line, blank lines and spaces ignored", () => {
  assert.deepEqual(parseAreaLines("Sales\r\nCorporate Finance\n\n  Operations &  Administration  \nDeal Flow\n"), FOUR);
  assert.deepEqual(checkNewAreaNames([], parseAreaLines(FOUR.join("\n"))), { ok: true, names: FOUR });
});

test("renaming: the same rules, the area itself does not count; an unknown area is refused", () => {
  const list = cfg(["Vendite", "Finanza"]).list;
  assert.deepEqual(checkAreaRename(list, "area0000", "VENDITE"), { ok: true, names: ["VENDITE"] }, "solo maiuscole: si può");
  assert.deepEqual(checkAreaRename(list, "area0000", "finanza"), { ok: false, error: AREA_ERRORS.duplicate("finanza") });
  assert.deepEqual(checkAreaRename(list, "nessuna", "Altro"), { ok: false, error: AREA_ERRORS.unknown });
});

test("the stored value is read with care: a strange value means off; ids and names are checked", () => {
  assert.deepEqual(areasConfigOf(null), { enabled: false, allowOther: false, list: [], transversal: [] });
  assert.deepEqual(areasConfigOf({ areas: "sì" }), { enabled: false, allowOther: false, list: [], transversal: [] });
  const read = areasConfigOf({
    openLinkTokenHash: "h",
    areas: {
      enabled: true,
      allowOther: "yes",
      list: [{ id: "abc123", name: " Vendite " }, { id: "BAD ID", name: "Finanza" }, { id: "def456", name: "vendite" }, { id: "ghi789", name: "Finanza" }, null],
      transversal: [" Referenti  AI ", 4, "referenti ai"],
    },
  });
  assert.deepEqual(read, { enabled: true, allowOther: false, list: [{ id: "abc123", name: "Vendite" }, { id: "ghi789", name: "Finanza" }], transversal: ["referenti ai"] });
  assert.deepEqual(areasConfigOf({ areas: areasConfigValue(read) }), read, "si rilegge com'è stato scritto");
  const many = areasConfigOf({ areas: { enabled: true, list: Array.from({ length: 40 }, (_, i) => ({ id: `area${1000 + i}`, name: `Area ${i}` })) } });
  assert.equal(many.list.length, 30);
  assert.match(newAreaId(() => "0F1E2D3C-4B5A-6978-8796-A5B4C3D2E1F0"), /^[a-z0-9]{12}$/);
  assert.equal(areasActive(cfg([], { enabled: true })), false, "acceso senza aree vale spento");
  assert.equal(areasActive(cfg(["Vendite"], { enabled: false })), false);
});

test("where a person stands: off, null (as today, CA-1); on, an area, «Trasversale» (CA-7, CA-8) or «Da abbinare» (CA-5)", () => {
  const on = cfg(FOUR, { transversal: ["referenti segnati"] });
  assert.equal(placeArea("Sales", cfg(FOUR, { enabled: false })), null);
  assert.deepEqual(placeArea("  sales ", on), { kind: "area", id: "area0000", name: "Sales" });
  assert.deepEqual(placeArea(null, on), { kind: "trasversale" }, "CA-8: nessuna area");
  assert.deepEqual(placeArea("Referenti  Segnati", on), { kind: "trasversale" }, "CA-7: segnata «Trasversale»");
  assert.deepEqual(placeArea("Referenti interni", on), { kind: "da_abbinare", key: "referenti interni", label: "Referenti interni" });
  assert.equal(areaByChoice(areaChoice("area0003"), on)?.name, "Deal Flow");
  assert.equal(areaByChoice("DEAL FLOW", on)?.name, "Deal Flow");
  assert.equal(areaByChoice("area:nessuna", on), null);
});

test("the link for everyone: off as today (CA-1); on, only the list in its order (CA-3), «Un'altra area» only if allowed (CA-4), invite areas never (CA-5)", () => {
  const units = ["Referenti interni", "Vendite", null];
  const labels = (m: ReturnType<typeof openStartMenu>) => ({ areas: m.options.map((o) => o.label), other: m.other });
  assert.deepEqual(openStartMenu(cfg(FOUR, { enabled: false }), units).options, [{ value: "Referenti interni", label: "Referenti interni" }, { value: "Vendite", label: "Vendite" }], "CA-1: i nomi, come oggi");
  assert.equal(openStartMenu(cfg(FOUR, { enabled: false }), units).other, true);
  assert.deepEqual(labels(openStartMenu(cfg(FOUR), units)), { areas: FOUR, other: false }, "CA-3, CA-4, CA-5");
  assert.deepEqual(openStartMenu(cfg(FOUR), units).options[0], { value: "area:area0000", label: "Sales" }, "accese, ogni voce manda l'id");
  assert.deepEqual(labels(openStartMenu(cfg(FOUR, { allowOther: true }), units)), { areas: FOUR, other: true });
  // Il server: un'area dell'elenco con il suo nome; senza «Un'altra area» niente testo libero; con, arriva da abbinare.
  assert.equal(openStartArea("Sales", cfg(FOUR, { enabled: false })), null);
  assert.deepEqual(openStartArea("corporate finance", cfg(FOUR)), { ok: true, unit: "Corporate Finance" });
  assert.deepEqual(openStartArea("Referenti interni", cfg(FOUR)), { ok: false, error: "pick" });
  assert.deepEqual(openStartArea("", cfg(FOUR)), { ok: false, error: "pick" });
  assert.deepEqual(openStartArea(" Logistica ", cfg(FOUR, { allowOther: true })), { ok: true, unit: "Logistica" });
  assert.deepEqual(openStartArea("L", cfg(FOUR, { allowOther: true })), { ok: false, error: "other" });
  // Il controllo nel browser: una voce dell'elenco va bene anche di un carattere.
  assert.deepEqual(validateOpenSurveyStartFields({ named: false, firstName: "", lastName: "", organizationUnit: "R", areas: ["R", "Sales"] }), {});
  assert.deepEqual(validateOpenSurveyStartFields({ named: false, firstName: "", lastName: "", organizationUnit: "R" }), { organizationUnit: "Indica la tua area o team." });
});

test("a page opened before a change never strands anyone: ids survive a rename; a stale choice asks again with the menu of now", () => {
  const on = cfg(FOUR);
  // Dopo una rinomina la voce di prima (`area:<id>`) porta all'area con il nome nuovo, mai «Scegli…» né «Da abbinare».
  const renamed = cfg(["Vendite", ...FOUR.slice(1)], { allowOther: true });
  assert.deepEqual(openStartArea("area:area0000", renamed, true), { ok: true, unit: "Vendite" });
  // Un'area eliminata, o tutta la lista cambiata: `stale`, e la pagina rimanda il menu di adesso.
  assert.deepEqual(openStartArea("area:nessuna01", on, true), { ok: false, error: "stale" });
  // La prima accensione con la pagina aperta: le voci di prima sono nomi scritti; nell'elenco valgono, se no si sceglie
  // di nuovo, anche con «Un'altra area» consentita (mai «Da abbinare» per una voce del menu).
  assert.deepEqual(openStartArea("SALES", on, true), { ok: true, unit: "Sales" });
  assert.deepEqual(openStartArea("Referenti interni", on, true), { ok: false, error: "stale" });
  assert.deepEqual(openStartArea("Referenti interni", cfg(FOUR, { allowOther: true }), true), { ok: false, error: "stale" });
  assert.deepEqual(openStartArea("Referenti interni", cfg(FOUR, { allowOther: true }), false), { ok: true, unit: "Referenti interni" }, "scritta in «Un'altra area»: da abbinare");
  // Spente con la pagina di quando erano accese: l'id vale il nome salvato; un id sconosciuto chiede di nuovo.
  assert.deepEqual(openStartArea("area:area0001", cfg(FOUR, { enabled: false }), true), { ok: true, unit: "Corporate Finance" });
  assert.deepEqual(openStartArea("area:nessuna01", cfg(FOUR, { enabled: false }), true), { ok: false, error: "stale" });
  assert.equal(openStartArea("Vendite", cfg(FOUR, { enabled: false }), true), null, "spente e senza id: come oggi");
  // Nel browser: con il menu nuovo resta solo una scelta che c'è ancora.
  const fresh = openStartMenu(on, []);
  assert.equal(keptStartChoice("area:area0002", fresh, "__altra__"), "area:area0002");
  assert.equal(keptStartChoice("Referenti interni", fresh, "__altra__"), "", "una voce vecchia: si sceglie di nuovo");
  assert.equal(keptStartChoice("__altra__", fresh, "__altra__"), "", "«Un'altra area» non c'è più");
  assert.equal(keptStartChoice("__altra__", openStartMenu(cfg(FOUR, { allowOther: true }), []), "__altra__"), "__altra__");
  assert.equal(SURVEY_TEXT.start.areaChanged, "L'elenco delle aree è cambiato: scegli di nuovo la tua area.");
});

test("personal invites: off, the free text (null); on, an area of the list; «Scheda per i referenti» without area is «Trasversale» (CA-8)", () => {
  assert.equal(inviteArea("Qualsiasi", "everyone", cfg(FOUR, { enabled: false })), null);
  assert.deepEqual(inviteArea(AREA_TRANSVERSAL, "internal", cfg(FOUR)), { ok: true, unit: null });
  assert.deepEqual(inviteArea("", "internal", cfg(FOUR)), { ok: true, unit: null });
  assert.deepEqual(inviteArea(AREA_TRANSVERSAL, "everyone", cfg(FOUR)), { ok: false }, "D6: per tutti l'area la sceglie il gestore");
  assert.deepEqual(inviteArea("", "use_case_expert", cfg(FOUR)), { ok: false });
  assert.deepEqual(inviteArea(areaChoice("area0001"), "use_case_expert", cfg(FOUR)), { ok: true, unit: "Corporate Finance" });
  assert.deepEqual(inviteArea("Referenti interni", "internal", cfg(FOUR)), { ok: false }, "un testo fuori elenco no");
});

test("the warning: expected answers ÷ areas below the threshold (RF-6), with the words of the spec", () => {
  assert.equal(areaThresholdWarning({ expected: 24, areas: 9, threshold: 5 }), "Con 24 risposte attese e 9 aree, è probabile che alcune aree restino sotto soglia.");
  assert.equal(areaThresholdWarning({ expected: 45, areas: 9, threshold: 5 }), null);
  assert.equal(areaThresholdWarning({ expected: null, areas: 9, threshold: 5 }), null);
  assert.equal(areaThresholdWarning({ expected: 4, areas: 1, threshold: 5 }), "Con 4 risposte attese e 1 area, è probabile che alcune aree restino sotto soglia.");
});

test("the counts for whoever manages: per area, the free areas to match grouped without case (CA-6), «Trasversale»", () => {
  const people = [
    { unit: "Sales", submitted: true, invited: false },
    { unit: "sales ", submitted: false, invited: true },
    { unit: "Referenti interni", submitted: true, invited: true },
    { unit: "Tecnica", submitted: true, invited: false },
    { unit: "TECNICA", submitted: true, invited: false },
    { unit: "Tecnica", submitted: false, invited: false },
    { unit: null, submitted: true, invited: true },
  ];
  const summary = summarizeAreas(people, cfg(FOUR));
  assert.deepEqual(summary.areas[0], { id: "area0000", name: "Sales", responses: 1, invites: 1, people: 2 });
  assert.deepEqual(summary.areas[3], { id: "area0003", name: "Deal Flow", responses: 0, invites: 0, people: 0 }, "un'area senza persone ha le sue cifre");
  assert.deepEqual(summary.unmatched, [
    { key: "tecnica", label: "Tecnica", responses: 2, invites: 0, people: 3 },
    { key: "referenti interni", label: "Referenti interni", responses: 1, invites: 1, people: 1 },
  ]);
  assert.deepEqual(summary.transversal, { responses: 1, invites: 1, people: 1 });
  // Spente, con un elenco: le cifre per area ci sono già, così chi accende vede che cosa resta da abbinare.
  assert.equal(summarizeAreas(people, cfg(FOUR, { enabled: false })).unmatched.length, 2);
  // Segnata «Trasversale»: esce da «Da abbinare».
  assert.deepEqual(summarizeAreas(people, cfg(FOUR, { transversal: ["referenti interni"] })).transversal, { responses: 2, invites: 2, people: 2 });
});

const scored = scoreResponse({
  template: AI_READINESS_SYSTEM_TEMPLATE,
  answers: AI_READINESS_SYSTEM_TEMPLATE.questions
    .filter((question) => question.answerType === "scale")
    .map((question) => ({ questionId: question.id, value: 3, answerType: question.answerType, pillarId: question.pillarId, sectionId: question.sectionId, answeredAt: "2026-11-29T10:00:00.000Z" })),
});

function dashboardWith(units: Array<string | null>, areas: ReadinessAreasConfig | null) {
  return aggregateScores({
    template: AI_READINESS_SYSTEM_TEMPLATE,
    aggregationThreshold: 5,
    respondents: units.map((organizationUnit, i) => ({ organizationUnit, pseudonymousId: `p${i}`, inviteStatus: "completed" })),
    responses: units.map((_, i) => ({ pseudonymousId: `p${i}`, derivedScores: scored })),
    areas,
  });
}

test("the reading by area: the list in its order, every area even without answers; under the threshold no scores (CA-3, CA-13)", () => {
  const units = ["Sales", "sales", "SALES", "Sales ", "Sales", "Corporate Finance", "corporate finance", "Referenti interni", null];
  const on = dashboardWith(units, cfg(FOUR));
  assert.deepEqual(on.units.map((u) => [u.unit, u.respondentCount, u.aggregationThresholdMet]), [
    ["Sales", 5, true],
    ["Corporate Finance", 2, false],
    ["Operations & Administration", 0, false],
    ["Deal Flow", 0, false],
  ]);
  assert.equal(typeof on.units[0].overallScore, "number");
  assert.deepEqual([on.units[1].overallScore, on.units[1].bottleneckPillar, on.units[1].pillarScores], [null, null, {}], "CA-13: sotto soglia, nessun punteggio");
  // CA-7, CA-8: «Trasversale» e «Da abbinare» restano nei risultati generali, mai come un'area.
  assert.equal(on.responseCount, 9);
  assert.deepEqual(on.areaSummary, { transversal: 1, unmatched: 1 });
  // CA-1: spente, i team di prima, dal testo scritto com'è.
  const off = dashboardWith(units, cfg(FOUR, { enabled: false }));
  assert.equal(off.areaSummary, null);
  assert.deepEqual(off.units.map((u) => u.unit), ["Corporate Finance", "Non specificata", "Referenti interni", "SALES", "Sales", "corporate finance", "sales"]);
  assert.deepEqual(dashboardWith(units, null).units, off.units);
});

test("a person in «Raccolta»: on, the area of the list, «Trasversale» or «da abbinare», and the starting choice of «Cambia area»", () => {
  const person = { name: "Prova", surname: null, email: null, role: null, surveyTrack: "everyone", inviteStatus: "completed" };
  const on = cfg(FOUR);
  assert.deepEqual(
    [personRowView({ ...person, organizationUnit: "deal flow" }, on).fact, personRowView({ ...person, organizationUnit: "deal flow" }, on).area],
    ["Questionario per tutti · Deal Flow", { choice: "area:area0003" }],
  );
  assert.deepEqual(personRowView({ ...person, organizationUnit: null }, on).area, { choice: AREA_TRANSVERSAL });
  assert.equal(personRowView({ ...person, organizationUnit: null }, on).fact, "Questionario per tutti · Trasversale");
  assert.equal(personRowView({ ...person, organizationUnit: "Altro" }, on).fact, "Questionario per tutti · da abbinare: Altro");
  assert.deepEqual(personRowView({ ...person, organizationUnit: "Altro" }, on).area, { choice: "" });
  assert.deepEqual(personRowView({ ...person, organizationUnit: " Altro " }).area, { choice: "Altro" }, "spente: il testo di sempre");
});

test("exports: the predefined area, «Trasversale» and «Da abbinare» apart and never an area (RF-6)", () => {
  const units = ["Sales", "sales", "SALES", "Sales ", "Sales", "Referenti interni", null];
  const on = cfg(FOUR);
  const respondents = units.map((organizationUnit, i) => ({ id: `r${i}`, pseudonymousId: `p${i}`, organizationUnit, role: null, inviteStatus: "completed", completedAt: null, email: null, name: null, surname: null }));
  const payload: AiReadinessExportPayload = {
    assessment: { id: "a1", name: "Rilevazione di prova", status: "open", aggregationThreshold: 5, anonymousMode: true, privacyConfig: { allowIndividualView: true } },
    dashboard: dashboardWith(units, on),
    template: AI_READINESS_SYSTEM_TEMPLATE,
    respondents,
    responses: respondents.map((r) => ({ respondentId: r.id, pseudonymousId: r.pseudonymousId, status: "submitted", answers: [{ questionId: AI_READINESS_SYSTEM_TEMPLATE.questions[0].id, value: 3 }], derivedScores: scored, submittedAt: null })),
    useCases: [],
    includeRawResponses: true,
    generatedAt: new Date("2026-11-29T10:00:00.000Z"),
    areas: on,
  };
  const book = XLSX.read(buildAiReadinessExcelBuffer(payload), { type: "buffer" });
  const aggregated = XLSX.utils.sheet_to_json<Record<string, unknown>>(book.Sheets["Risposte per team"]);
  assert.deepEqual(aggregated.map((row) => [row.Team, row.Risposte]), [["Sales", 5], ["Corporate Finance", 0], ["Operations & Administration", 0], ["Deal Flow", 0], ["Trasversale", 1], ["Da abbinare", 1]]);
  assert.deepEqual(aggregated.slice(4).map((row) => row.Punteggio), ["Non è un'area", "Non è un'area"], "mai un punteggio fuori dalle aree");
  const raw = XLSX.utils.sheet_to_json<Record<string, unknown>>(book.Sheets["Risposte singole"]);
  assert.deepEqual([...new Set(raw.map((row) => row.Team))], ["Sales", "Da abbinare: Referenti interni", "Trasversale"]);
  const pdf = buildAiReadinessPdfBuffer(payload).toString("latin1");
  assert.ok(pdf.includes("Trasversale: 1 risposta, non è un'area") && pdf.includes("Da abbinare: 1 risposta, non è un'area"));
  // Spente: come prima, nessuna riga in più.
  const off = XLSX.read(buildAiReadinessExcelBuffer({ ...payload, dashboard: dashboardWith(units, null), areas: cfg(FOUR, { enabled: false }) }), { type: "buffer" });
  const offRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(off.Sheets["Risposte per team"]);
  assert.ok(!offRows.some((row) => row.Team === "Trasversale" || row.Team === "Da abbinare"));
  assert.ok(XLSX.utils.sheet_to_json<Record<string, unknown>>(off.Sheets["Risposte singole"]).some((row) => row.Team === "Referenti interni"));
});

// ── I cambi dell'elenco (le azioni li scrivono così come sono) ──────────────────────────────────────────────────────

let n = 0;
const nextId = () => `nuova${String(++n).padStart(4, "0")}`;
const okPlan = <P extends { ok: boolean }>(plan: P) => {
  assert.ok(plan.ok, JSON.stringify(plan));
  return plan as Extract<P, { ok: true }>;
};

test("switching on needs at least one area (CA-2); off keeps the list; «Un'altra area» is saved", () => {
  assert.deepEqual(planOptions(cfg([], { enabled: false }), { enabled: true, allowOther: false }), { ok: false, error: "Indica almeno un'area.", field: "areas" });
  const off = okPlan(planOptions(cfg(FOUR), { enabled: false, allowOther: true }));
  assert.deepEqual([off.after.enabled, off.after.allowOther, off.after.list.length, off.move], [false, true, 4, null], "spegnendo l'elenco resta");
});

test("adding: pasted lines go to the end in order; a name marked «Trasversale» becomes an area and leaves the marks", () => {
  const plan = okPlan(planAdd(cfg(["Sales"], { transversal: ["deal flow"] }), "Corporate Finance\r\n\nDeal Flow\n", nextId));
  assert.deepEqual(plan.after.list.map((a) => a.name), ["Sales", "Corporate Finance", "Deal Flow"]);
  assert.deepEqual(plan.after.transversal, []);
  assert.deepEqual(planAdd(cfg(["Sales"]), "sales", nextId), { ok: false, error: AREA_ERRORS.duplicate("sales"), field: "areas" }, "CA-11");
  assert.equal(planAdd(cfg(Array.from({ length: 30 }, (_, i) => `Area ${i}`)), "Altra", nextId).ok, false, "oltre 30 no");
});

test("renaming moves the linked people in the same write (RF-7); reordering swaps one place", () => {
  const plan = okPlan(planRename(cfg(FOUR), "area0000", "  Vendite "));
  assert.deepEqual([plan.after.list[0], plan.move], [{ id: "area0000", name: "Vendite" }, { fromKey: "sales", toName: "Vendite" }]);
  assert.deepEqual(okPlan(planMove(cfg(FOUR), "area0001", "su")).after.list.map((a) => a.name), ["Corporate Finance", "Sales", "Operations & Administration", "Deal Flow"]);
  assert.deepEqual(okPlan(planMove(cfg(FOUR), "area0003", "giu")).after.list.map((a) => a.name), FOUR, "l'ultima resta ultima");
});

test("deleting (CA-10): no people, at once; with people, first the destination: an area (they move) or «Da abbinare» (they keep their name)", () => {
  const summary = summarizeAreas([{ unit: "Sales", submitted: true, invited: false }, { unit: "sales", submitted: true, invited: false }, { unit: "SALES", submitted: true, invited: true }], cfg(FOUR));
  assert.deepEqual(okPlan(planDelete(cfg(FOUR), summary, "area0003", null)).after.list.map((a) => a.id), ["area0000", "area0001", "area0002"], "senza persone: subito");
  assert.deepEqual(planDelete(cfg(FOUR), summary, "area0000", null), { ok: false, error: AREA_ERRORS.destination, field: "destination" }, "con 3 risposte: prima la destinazione");
  assert.deepEqual(okPlan(planDelete(cfg(FOUR), summary, "area0000", "area0003")).move, { fromKey: "sales", toName: "Deal Flow" });
  const unmatched = okPlan(planDelete(cfg(FOUR), summary, "area0000", AREA_UNMATCHED));
  assert.deepEqual([unmatched.op, unmatched.move], ["delete_unmatched", null]);
  assert.deepEqual(planDelete(cfg(["Sales"]), summarizeAreas([], cfg(["Sales"])), "area0000", null), { ok: false, error: AREA_ERRORS.last, field: undefined }, "l'ultima area accesa resta");
  assert.equal(planDelete(cfg(["Sales"], { enabled: false }), summarizeAreas([], cfg(["Sales"])), "area0000", null).ok, true, "spente si può");
});

test("matching a free area (RF-7): to an area (people move), as a new area, or «Trasversale» (CA-7)", () => {
  const people = [{ unit: "Referenti interni", submitted: true, invited: true }, { unit: "commerciale", submitted: true, invited: false }];
  const summary = summarizeAreas(people, cfg(FOUR));
  assert.deepEqual(okPlan(planResolve(cfg(FOUR), summary, "commerciale", "area:area0000", nextId)).move, { fromKey: "commerciale", toName: "Sales" });
  const made = okPlan(planResolve(cfg(FOUR), summary, "commerciale", "nuova", nextId));
  assert.deepEqual([made.after.list.at(-1)?.name, made.move], ["commerciale", null], "l'area nuova prende il testo, le persone ci sono già");
  const marked = okPlan(planResolve(cfg(FOUR), summary, "Referenti interni", AREA_TRANSVERSAL, nextId));
  assert.deepEqual(marked.after.transversal, ["referenti interni"]);
  assert.deepEqual(planResolve(cfg(FOUR), summary, "nessuna", AREA_TRANSVERSAL, nextId), { ok: false, error: AREA_ERRORS.changed, field: undefined });
});

test("copying from another assessment (D4): missing areas at the end, in order; existing ones skipped without case", () => {
  const plan = okPlan(planCopy(cfg(["sales"]), cfg(FOUR, { enabled: false }).list, nextId));
  assert.deepEqual(plan.after.list.map((a) => a.name), ["sales", "Corporate Finance", "Operations & Administration", "Deal Flow"]);
  assert.equal(planCopy(cfg(Array.from({ length: 29 }, (_, i) => `Area ${i}`)), cfg(FOUR).list, nextId).ok, false, "oltre 30 no");
});

test("the area of an existing invite (RF-5): off, the written text; on, an area of the list or «Trasversale»", () => {
  assert.deepEqual(planRespondentArea(cfg(FOUR, { enabled: false }), "  Logistica "), { ok: true, unit: "Logistica" });
  assert.deepEqual(planRespondentArea(cfg(FOUR, { enabled: false }), "L"), { ok: false, error: AREA_ERRORS.freeText });
  assert.deepEqual(planRespondentArea(cfg(FOUR), "area:area0002"), { ok: true, unit: "Operations & Administration" });
  assert.deepEqual(planRespondentArea(cfg(FOUR), AREA_TRANSVERSAL), { ok: true, unit: null });
  assert.deepEqual(planRespondentArea(cfg(FOUR), "Logistica"), { ok: false, error: AREA_ERRORS.pick });
});

test("(owner's rule: block when it reveals) «Cambia area» after the answer: refused when an area would show a score both before and after", () => {
  const on = cfg(["Vendite", "Finanza", "Logistica", "Acquisti", "Grande"]);
  const many = (prefix: string, unit: string | null, n: number, answered = true) => Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, unit, answered }));
  // Soglia 5: Vendite 6 risposte (p e altre 5), Finanza 5, Logistica 4, Acquisti 3, Grande 10; Ufficio è da abbinare (2);
  // q in Vendite non ha risposto.
  const people = [
    { id: "p", unit: "Vendite", answered: true },
    ...many("v", "vendite ", 5),
    { id: "q", unit: "Vendite", answered: false },
    ...many("f", "Finanza", 5),
    ...many("l", "Logistica", 4),
    ...many("a", "Acquisti", 3),
    ...many("g", "Grande", 10),
    ...many("u", "Ufficio", 2),
  ];
  const check = (id: string, toUnit: string | null, config = on, threshold = 5) => respondentMoveCheck({ people, respondentId: id, toUnit, config, threshold });
  assert.deepEqual(check("p", "Finanza"), { ok: false, reason: "reveals" }, "il caso della revisione: Vendite 6 → 5 e Finanza 5 → 6");
  assert.deepEqual(check("g0", null), { ok: false, reason: "reveals" }, "Grande 10 → 9 verso «Trasversale»: la differenza è il suo punteggio");
  assert.deepEqual(check("p", "Acquisti"), { ok: false, reason: "reveals" }, "Vendite 6 → 5 si vede prima e dopo, anche se Acquisti resta sotto soglia");
  assert.deepEqual(check("u0", "Finanza"), { ok: false, reason: "reveals" }, "«Da abbinare» verso un'area che ha già la soglia");
  assert.deepEqual(check("u0", "Acquisti"), { ok: true }, "«Da abbinare» verso un'area sotto soglia");
  assert.deepEqual(check("u0", "Logistica"), { ok: true }, "anche quando la raggiunge (4 → 5)");
  assert.deepEqual(check("f0", "Acquisti"), { ok: true }, "la partenza scende sotto la soglia (5 → 4) e l'arrivo era sotto");
  assert.deepEqual(check("f0", null), { ok: true }, "5 → 4 verso «Trasversale»");
  assert.deepEqual(check("l0", "Acquisti"), { ok: true }, "nessuna delle due si vede prima e dopo (4 → 3, 3 → 4)");
  assert.deepEqual(check("q", "Finanza"), { ok: true }, "prima della risposta, sempre");
  assert.deepEqual(check("p", "VENDITE"), { ok: true }, "la stessa area: niente cambia");
  assert.deepEqual(check("nessuno", "Finanza"), { ok: false, reason: "missing" });
  // Le sei persone della revisione con soglia 3: A 3 → 2, B 3 → 4; B si vede prima e dopo: rifiutato.
  const six = [...many("a", "Vendite", 3), ...many("b", "Finanza", 3)];
  assert.deepEqual(respondentMoveCheck({ people: six, respondentId: "a0", toUnit: "Finanza", config: on, threshold: 3 }), { ok: false, reason: "reveals" });
  // Prima era rifiutato anche 5 → 4 con 4 → 5: nessuna delle due si vede prima e dopo, adesso va.
  const fives = [...many("x", "Vendite", 5), ...many("y", "Finanza", 4)];
  assert.deepEqual(respondentMoveCheck({ people: fives, respondentId: "x0", toUnit: "Finanza", config: on, threshold: 5 }), { ok: true });
  // La formula: moved = 0 va; almeno la soglia va; 1 ≤ moved < soglia verso un gruppo che si vede no.
  const counts = new Map([["area:x", 10], ["area:y", 6]]);
  assert.equal(moveRevealsScore({ moved: 0, from: "area:x", to: "area:y", counts, threshold: 5 }), false);
  assert.equal(moveRevealsScore({ moved: 5, from: "area:x", to: "area:y", counts, threshold: 5 }), false);
  assert.equal(moveRevealsScore({ moved: 2, from: null, to: "area:y", counts, threshold: 5 }), true);
  assert.equal(moveRevealsScore({ moved: 2, from: "area:x", to: null, counts, threshold: 5 }), true);
  assert.equal(moveRevealsScore({ moved: 2, from: null, to: null, counts, threshold: 5 }), false);
  // Spente: i team di prima si vedono anch'essi sopra la soglia.
  const off = cfg(["Vendite", "Finanza"], { enabled: false });
  assert.equal(readingGroup(" Finanza ", off), "team:Finanza");
  assert.equal(readingGroup(null, off), "team:Non specificata");
  assert.equal(readingGroup("Ufficio senza area", on), null);
  assert.deepEqual(respondentMoveCheck({ people: [...many("x", "Sales", 6), ...many("y", "Finance", 3)], respondentId: "x0", toUnit: "Team nuovo", config: off, threshold: 5 }), { ok: false, reason: "reveals" }, "spente: il team Sales 6 → 5");
  assert.deepEqual(respondentMoveCheck({ people: [...many("x", "Sales", 5), ...many("y", "Finance", 3)], respondentId: "x0", toUnit: "Team nuovo", config: off, threshold: 5 }), { ok: true });
  // Il menu: per chi ha risposto anche «Trasversale» può essere spenta; niente per chi non ha risposto.
  const blocked = blockedMoveChoices(people, on, 5);
  assert.deepEqual(blocked.get("p"), ["trasversale", "area:area0001", "area:area0002", "area:area0003", "area:area0004"], "da Vendite 6 → 5: niente, tranne restare");
  assert.deepEqual(blocked.get("u0"), ["area:area0000", "area:area0001", "area:area0004"], "da «Da abbinare»: solo le aree che hanno già la soglia");
  assert.deepEqual(blocked.get("f0"), ["area:area0000", "area:area0004"], "da Finanza 5 → 4: «Trasversale» e le aree sotto soglia sì; Vendite e Grande, che si vedono prima e dopo, no");
  assert.equal(blocked.has("q"), false);
  assert.equal(blockedMoveChoices(people, off, 5).size, 0, "spente si scrive: decide il server");
  // (Privacy) I rifiuti: un testo solo, qualunque sia il gruppo che rivelerebbe, senza dire quante persone (prima «queste
  // 3 persone»: un numero di risposte in un gruppo che non si vede). Che cosa si può fare invece resta, per ogni cambio.
  assert.equal(AREA_ERRORS.reveals, "Ora non si può: si capirebbero le risposte di una persona. Si può spostare chi non ha ancora risposto.");
  assert.equal(AREA_ERRORS.revealsChange("match"), "Ora non si può: si capirebbero le risposte di singole persone. Si può farne una nuova area o segnarla «Trasversale».");
  assert.equal(AREA_ERRORS.revealsChange("options"), "Ora non si può: si capirebbero le risposte di singole persone. Questa rilevazione tiene la lettura di adesso; le aree predefinite si possono usare dalla prossima, anche copiando questo elenco con «Copia da un'altra rilevazione».");
  assert.equal(AREA_ERRORS.revealsChange("delete_move"), "Ora non si può: si capirebbero le risposte di singole persone. Si può eliminarla verso «Da abbinare».");
  assert.ok(AREA_ERRORS.revealsChange("options", false).endsWith("Le aree predefinite restano accese per questa rilevazione."));
  assert.ok(AREA_ERRORS.revealsChange("rename", false).endsWith("L'area tiene il nome di adesso; quello nuovo si può usare dalla prossima rilevazione."));
  assert.ok(AREA_ERRORS.revealsChange("rename", true).endsWith("Si può scegliere un altro nome."));
  assert.ok(AREA_ERRORS.revealsChange("question").endsWith("Le aree della domanda restano quelle di adesso."));
  for (const op of ["match", "options", "delete_move", "rename", "question", "add"]) assert.doesNotMatch(AREA_ERRORS.revealsChange(op), /\d|punteggio|conteggi/, op);
});

test("(owner's rule) one check for every regrouping: the switch, renames and group moves compare any group seen before with any group seen after", () => {
  const many = (prefix: string, unit: string | null, n: number, answered = true) => Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, unit, answered }));
  const same = (p: { unit: string | null }) => p.unit;
  const check = (people: ReturnType<typeof many>, before: ReadinessAreasConfig, after: ReadinessAreasConfig, unitAfter: (p: { id: string; unit: string | null }) => string | null = same, threshold = 5) =>
    regroupingReveals({ people, unitAfter, before, after, threshold });
  const sales = (more: Partial<ReadinessAreasConfig> = {}) => cfg(["Sales"], more);
  const variants = [...many("s", "Sales", 10), ...many("x", "SALES", 1)];
  // C. Accendere: il team «Sales» (10, la grafia esatta) prima, l'area «Sales» (11) dopo: la differenza è una persona.
  assert.deepEqual(check(variants, sales({ enabled: false }), sales()), { ok: false, people: 1 });
  assert.deepEqual(check(variants, sales(), sales({ enabled: false })), { ok: false, people: 1 }, "spegnere: l'area «Sales» (11) prima, il team «Sales» (10) dopo");
  assert.deepEqual(check(many("s", "Sales", 10), sales({ enabled: false }), sales()), { ok: true }, "con le grafie esatte: lo stesso gruppo");
  // A. Rinominare con le aree spente: «Sales» (10) e «SALES» (1) diventano «Vendite» (11).
  const off = sales({ enabled: false });
  const renamedOff = { ...off, list: [{ id: "area0000", name: "Vendite" }] };
  assert.deepEqual(check(variants, off, renamedOff, (p) => (normalizeAreaName(p.unit) === "sales" ? "Vendite" : p.unit)), { ok: false, people: 1 });
  assert.deepEqual(check(many("s", "Sales", 10), off, renamedOff, (p) => (p.unit === "Sales" ? "Vendite" : p.unit)), { ok: true }, "senza grafie diverse: lo stesso gruppo con un altro nome");
  // B. Rinominare con le aree accese con un nome che qualcuno ha scritto: l'area resta, ma chi ha scritto «Vendite» entra.
  const typed = [...many("s", "Sales", 10), ...many("t", "Vendite", 1)];
  const renamedOn = { ...sales(), list: [{ id: "area0000", name: "Vendite" }] };
  assert.deepEqual(check(typed, sales(), renamedOn, (p) => (p.unit === "Sales" ? "Vendite" : p.unit)), { ok: false, people: 1 });
  assert.deepEqual(check(typed, sales({ transversal: [] }), { ...renamedOn, list: [{ id: "area0000", name: "Commerciale" }] }, (p) => (p.unit === "Sales" ? "Commerciale" : p.unit)), { ok: true }, "un altro nome: nessuno entra");
  const marked = [...many("s", "Sales", 10), ...many("t", "Vendite", 2)];
  assert.deepEqual(check(marked, sales({ transversal: ["vendite"] }), { ...renamedOn, transversal: ["vendite"] }, (p) => (p.unit === "Sales" ? "Vendite" : p.unit)), { ok: false, people: 2 }, "anche un nome segnato «Trasversale»");
  // L'unione: «Sales» 5 + «SALES» 5 + «sales» 1 prima, l'area «Sales» 11 dopo: sommando i due team si legge l'undicesima.
  const union = [...many("s", "Sales", 5), ...many("x", "SALES", 5), ...many("l", "sales", 1)];
  assert.deepEqual(check(union, sales({ enabled: false }), sales()), { ok: false, people: 1 });
  assert.deepEqual(check(union, sales(), sales({ enabled: false })), { ok: false, people: 1 }, "spegnendo, nell'altro verso");
  assert.deepEqual(check([...many("s", "Sales", 5), ...many("x", "SALES", 5), ...many("l", "sales", 5)], sales({ enabled: false }), sales()), { ok: true }, "con «sales» alla soglia: va");
  // Un team grande diviso in due aree che si vedono, senza nessuno fuori: va; con una persona fuori, no.
  const two = cfg(["Reparto A", "Reparto B"]);
  const split = (n: number) => (p: { id: string; unit: string | null }) => (Number(p.id.slice(1)) < 5 ? "Reparto A" : Number(p.id.slice(1)) < 10 ? "Reparto B" : n ? null : p.unit);
  assert.deepEqual(check(many("r", "Reparto", 10), cfg(["Reparto A", "Reparto B"], { enabled: false }), two, split(0)), { ok: true });
  assert.deepEqual(check(many("r", "Reparto", 11), cfg(["Reparto A", "Reparto B"], { enabled: false }), two, split(1)), { ok: false, people: 1 }, "il team 11, le aree 5 + 5: l'undicesima");
  // Il §7: accendere quando i gruppi sono sotto la soglia va.
  assert.deepEqual(check([...many("s", "Sales", 3), ...many("x", "SALES", 1), ...many("r", "Referenti interni", 1)], sales({ enabled: false }), sales()), { ok: true });
  // Due gruppi diversi che differiscono per almeno la soglia: va (5 entrano in un'area di 10 con un altro nome).
  const crowd = [...many("s", "Sales", 10), ...many("f", "Folla", 5)];
  const merged = { ...sales(), list: [{ id: "area0000", name: "Vendite" }] };
  assert.deepEqual(check(crowd, sales(), merged, (p) => (p.unit === "Folla" || p.unit === "Sales" ? "Vendite" : p.unit)), { ok: true }, "«Sales» 10 prima, «Vendite» 15 dopo");
  assert.deepEqual(check(crowd, sales(), merged, (p) => (p.unit === "Folla" || p.unit === "Sales" ? "Vendite" : p.unit), 6), { ok: false, people: 5 }, "con soglia 6 la stessa differenza rivela");
  assert.deepEqual(check(variants, sales({ enabled: false }), sales(), same, 1), { ok: true }, "soglia 1: niente si rifiuta");
  // Per una persona sola il controllo unico è la regola del menu: le stesse risposte per ogni persona e ogni scelta.
  const on = cfg(["Vendite", "Finanza", "Logistica"]);
  const people = [...many("v", "Vendite", 6), ...many("f", "Finanza", 5), ...many("l", "Logistica", 4), ...many("u", "Ufficio", 2), ...many("q", "Vendite", 1, false)];
  const blocked = blockedMoveChoices(people, on, 5);
  for (const person of people) {
    for (const target of [null, ...on.list.map((a) => a.name)]) {
      const value = target === null ? AREA_TRANSVERSAL : areaChoice(on.list.find((a) => a.name === target)!.id);
      const refused = !regroupingReveals({ people, unitAfter: (p) => (p.id === person.id ? target : p.unit), before: on, after: on, threshold: 5 }).ok;
      const sameArea = target !== null && normalizeAreaName(person.unit) === normalizeAreaName(target);
      assert.equal(refused, !sameArea && (blocked.get(person.id) ?? []).includes(value), `${person.id} → ${target}`);
    }
  }
});


test("(owner's rule) moving the threshold never gets round the check: it keeps the lowest threshold in effect since the first submitted questionnaire", () => {
  const many = (prefix: string, unit: string | null, n: number, answered = true) => Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, unit, answered }));
  // Dove sta: `scoringConfig.thresholdFloor`, un intero da 1 in su; un valore strano non vale.
  assert.equal(THRESHOLD_FLOOR_KEY, "thresholdFloor");
  assert.equal(thresholdFloorOf({ thresholdFloor: 3, areas: {} }), 3);
  for (const odd of [0, -2, 2.5, "3", null, undefined, true, [3], { n: 3 }, Number.MAX_VALUE]) assert.equal(thresholdFloorOf({ thresholdFloor: odd }), null, String(odd));
  assert.equal(thresholdFloorOf(null), null);
  assert.equal(thresholdFloorOf([3]), null);
  // La soglia del controllo: la più bassa fra quella di adesso e quella salvata.
  assert.equal(regroupThreshold(50, 3), 3);
  assert.equal(regroupThreshold(3, null), 3, "nessuna salvata: quella di adesso");
  assert.equal(regroupThreshold(5, 8), 5, "una salvata più alta di adesso non conta");
  // Che cosa si salva cambiando la soglia: prima della prima risposta inviata niente (la soglia si sposta libera).
  assert.equal(nextThresholdFloor({ submitted: false, stored: null, current: 3, next: 50 }), null);
  assert.equal(nextThresholdFloor({ submitted: false, stored: 4, current: 4, next: 50 }), 4, "una già salvata resta");
  // Con una risposta inviata: la più bassa fra quella salvata (se no la soglia di prima), quella di prima e la nuova.
  assert.equal(nextThresholdFloor({ submitted: true, stored: null, current: 3, next: 50 }), 3, "si alza: resta quella di prima");
  assert.equal(nextThresholdFloor({ submitted: true, stored: 3, current: 50, next: 3 }), 3, "si riabbassa: resta 3");
  assert.equal(nextThresholdFloor({ submitted: true, stored: 3, current: 3, next: 2 }), 2, "più bassa che mai (nominativa): scende");
  assert.equal(nextThresholdFloor({ submitted: true, stored: null, current: 5, next: 5 }), 5);
  assert.equal(nextThresholdFloor({ submitted: true, stored: 5, current: 3, next: 50 }), 3, "il codice di prima l'ha abbassata senza scriverlo: conta anche quella di prima");

  // Il caso della revisione: k = 3, Vendite si vede con 4 persone (p e altre 3), Finanza con 3. Si alza k a 50: con la
  // soglia di adesso sola lo spostamento di p passava (a 50 nessun gruppo si vede); riabbassata a 3, Vendite direbbe 3 e
  // la differenza sarebbe p. Con la soglia del controllo, 3: rifiutato, anche nel menu.
  const on = cfg(["Vendite", "Finanza"]);
  const people = [{ id: "p", unit: "Vendite", answered: true }, ...many("v", "Vendite", 3), ...many("f", "Finanza", 3), { id: "q", unit: "Vendite", answered: false }];
  assert.deepEqual(respondentMoveCheck({ people, respondentId: "p", toUnit: "Finanza", config: on, threshold: 50 }), { ok: true }, "con la soglia di adesso sola passava");
  const floor = nextThresholdFloor({ submitted: true, stored: null, current: 3, next: 50 });
  const k = regroupThreshold(50, floor);
  assert.equal(k, 3);
  assert.deepEqual(respondentMoveCheck({ people, respondentId: "p", toUnit: "Finanza", config: on, threshold: k }), { ok: false, reason: "reveals" });
  assert.deepEqual(respondentMoveCheck({ people, respondentId: "p", toUnit: null, config: on, threshold: k }), { ok: false, reason: "reveals" }, "anche verso «Trasversale»");
  assert.deepEqual(blockedMoveChoices(people, on, k).get("p"), [AREA_TRANSVERSAL, areaChoice("area0001")]);
  assert.deepEqual(respondentMoveCheck({ people, respondentId: "q", toUnit: "Finanza", config: on, threshold: k }), { ok: true }, "chi non ha risposto si sposta sempre");
  // Anche i gruppi spostati insieme: accendere le aree con «VENDITE» scritto da una persona sola, a k = 50 dopo k = 3.
  const variants = [...many("s", "Vendite", 4), ...many("x", "VENDITE", 1)];
  const off = cfg(["Vendite"], { enabled: false });
  assert.deepEqual(regroupingReveals({ people: variants, unitAfter: (p) => p.unit, before: off, after: cfg(["Vendite"]), threshold: 50 }), { ok: true });
  assert.deepEqual(regroupingReveals({ people: variants, unitAfter: (p) => p.unit, before: off, after: cfg(["Vendite"]), threshold: k }), { ok: false, people: 1 });
});
