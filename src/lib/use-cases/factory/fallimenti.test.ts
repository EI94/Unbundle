// B5 «Proposte di miglioramento»: i fallimenti di un caso per la skill `/agent-factory:migliora` (rilascio 8.3b;
// RILASCIO-8.3-SPEC.md §2.7; il contratto in docs/rilascio-8/RILASCIO-8.3b-CONTRATTO.md §B5 e §6 scelta 16): il parametro
// `fallimenti`, il suggerimento (la soglia di B5), la risposta della CLI con soli conteggi e codici. Dati inventati.
import test from "node:test";
import assert from "node:assert/strict";
import { findHubForbiddenIn } from "../copy-guard.ts";
import { FAILURES_DEFAULT_DAYS, FAILURES_WINDOWS } from "../valore/vocab.ts";
import { AGREEMENT_MIN_OUTCOMES } from "../esercizio/vocab.ts";
import { FIXTURE_VALUE_TODOS } from "../valore/fixtures.ts";
import {
  FAILURES_TEXT,
  MIGLIORA_SUGGESTION_DAYS,
  MIGLIORA_SUGGESTION_MIN_FAILURES,
  MIGLIORA_TODO_BUTTON,
  failuresPayload,
  failuresWindow,
  miglioraSuggestion,
  parseFailuresDays,
  type CaseFailureFacts,
} from "./fallimenti.ts";

test("`fallimenti`: senza il parametro la risposta della 8.3a; vuoto 30 giorni; solo 7, 30 o 90; il resto è un errore", () => {
  assert.deepEqual([...FAILURES_WINDOWS], [7, 30, 90], "le finestre dell'esercizio (B6b)");
  assert.deepEqual(parseFailuresDays(null), { ok: true, value: null });
  assert.deepEqual(parseFailuresDays(""), { ok: true, value: FAILURES_DEFAULT_DAYS });
  assert.deepEqual(parseFailuresDays("  "), { ok: true, value: FAILURES_DEFAULT_DAYS });
  for (const [raw, days] of [["30", 30], ["7", 7], ["90", 90], [" 7 ", 7], ["030", 30]] as const) assert.deepEqual(parseFailuresDays(raw), { ok: true, value: days }, raw);
  for (const raw of ["0", "1", "14", "60", "89", "91", "-5", "3.5", "abc", "30giorni", "1e1", "9999", "0x10", "30 30"]) {
    const parsed = parseFailuresDays(raw);
    assert.equal(parsed.ok, false, raw);
    if (!parsed.ok) assert.equal(parsed.message, FAILURES_TEXT.badDays, raw);
  }
  assert.equal(FAILURES_TEXT.badDays, `fallimenti: 7, 30 o 90 giorni (senza numero, ${FAILURES_DEFAULT_DAYS}).`);
});

test("la finestra: gli ultimi N giorni fino a adesso, i giorni di Roma", () => {
  const w = failuresWindow(30, new Date("2026-12-13T23:30:00.000Z"));
  assert.deepEqual([w.from, w.to, w.since.toISOString()], ["2026-11-14", "2026-12-14", "2026-11-13T23:30:00.000Z"], "a Roma è già il 14/12");
});

test("il suggerimento: almeno 20 giudizi bocciati dello stesso giudice in 14 giorni, il giudice con più bocciati", () => {
  assert.equal(MIGLIORA_SUGGESTION_MIN_FAILURES, 20);
  assert.equal(MIGLIORA_SUGGESTION_DAYS, 14);
  assert.equal(miglioraSuggestion({ recentJudgeFailures: [] }), null);
  assert.equal(miglioraSuggestion({ recentJudgeFailures: [{ judge: "fonte_prezzo", failed: 19 }] }), null);
  assert.deepEqual(miglioraSuggestion({ recentJudgeFailures: [{ judge: "fonte_prezzo", failed: 20 }] }), {
    judge: "fonte_prezzo",
    failures: 20,
    days: 14,
    text: "20 fallimenti dello stesso giudice in 2 settimane: lancia /agent-factory:migliora.",
  });
  assert.equal(miglioraSuggestion({ recentJudgeFailures: [{ judge: "lingua_cliente", failed: 25 }, { judge: "fonte_prezzo", failed: 37 }] })?.judge, "fonte_prezzo");
  assert.equal(miglioraSuggestion({ recentJudgeFailures: [{ judge: "zeta", failed: 30 }, { judge: "alfa", failed: 30 }] })?.judge, "alfa", "a pari: il primo per chiave");
  assert.equal(miglioraSuggestion({ recentJudgeFailures: [{ judge: "fonte_prezzo", failed: 1234 }] })?.text, "1.234 fallimenti dello stesso giudice in 2 settimane: lancia /agent-factory:migliora.");
  // La voce dei dati finti di «Da fare per te» è la stessa frase.
  const todo = FIXTURE_VALUE_TODOS.find((t) => t.kind === "valore_migliora")!;
  assert.equal(miglioraSuggestion({ recentJudgeFailures: [{ judge: "fonte_prezzo", failed: todo.count! }] })?.text, todo.text);
  assert.equal(MIGLIORA_TODO_BUTTON, todo.button);
});

const FACTS: CaseFailureFacts = {
  from: "2026-11-13",
  to: "2026-12-13",
  runs: { total: 1240, errors: 12, toPerson: 30 },
  outcomes: { total: 300, corrected: 25, rejected: 4, different: 0 },
  judges: [
    { judge: "lingua_cliente", judgments: 50, failed: 2, critical: false, criteria: [] },
    {
      judge: "fonte_prezzo",
      judgments: 60,
      failed: 37,
      critical: true,
      criteria: [
        { criterion: "valuta", failed: 7 },
        { criterion: "prezzo_listino", failed: 30 },
      ],
    },
  ],
  rules: { runs: 12, fired: 14 },
  alerts: [
    { kind: "giudice", severity: "da_guardare", judge: "fonte_prezzo", open: false, occurrences: 1 },
    { kind: "errori", severity: "critico", judge: null, open: true, occurrences: 3 },
  ],
  evals: {
    commit: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
    groups: [
      { group: "regole", quality: 1, threshold: 1, below: false },
      { group: "avversari", quality: 0.8, threshold: 1, below: true },
    ],
  },
  recentJudgeFailures: [
    { judge: "fonte_prezzo", failed: 37 },
    { judge: "lingua_cliente", failed: 2 },
  ],
};

test("la risposta della CLI: solo conteggi e codici, in ordine dal più bocciato; il suggerimento con lo stesso testo della voce", () => {
  const r = failuresPayload("XX-0049", FACTS, 30);
  assert.deepEqual(
    { ...r, testo: undefined },
    {
      caso: "XX-0049",
      giorni: 30,
      dal: "2026-11-13",
      al: "2026-12-13",
      esecuzioni: { totale: 1240, errori: 12, aUnaPersona: 30 },
      esiti: { totale: 300, corrette: 25, rifiutate: 4, diverse: 0 },
      giudici: [
        {
          giudice: "fonte_prezzo",
          giudizi: 60,
          bocciati: 37,
          critico: true,
          criteri: [
            { criterio: "prezzo_listino", bocciati: 30 },
            { criterio: "valuta", bocciati: 7 },
          ],
        },
        { giudice: "lingua_cliente", giudizi: 50, bocciati: 2, critico: false, criteri: [] },
      ],
      regole: { esecuzioni: 12, scattate: 14 },
      allarmi: [
        { tipo: "errori", gravita: "critico", giudice: null, aperto: true, volte: 3 },
        { tipo: "giudice", gravita: "da_guardare", giudice: "fonte_prezzo", aperto: false, volte: 1 },
      ],
      evals: {
        commit: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
        gruppi: [
          { gruppo: "avversari", qualita: 0.8, soglia: 1, sotto: true },
          { gruppo: "regole", qualita: 1, soglia: 1, sotto: false },
        ],
      },
      suggerimento: { giudice: "fonte_prezzo", bocciati: 37, giorni: 14, testo: "37 fallimenti dello stesso giudice in 2 settimane: lancia /agent-factory:migliora." },
      testo: undefined,
    },
  );
  assert.equal(
    r.testo,
    [
      "XX-0049 · i fallimenti degli ultimi 30 giorni (dal 13/11 al 13/12)",
      "Esecuzioni: 1.240 · in errore 12 · passate a una persona 30",
      "Esiti delle persone: 300 · corrette 25 · rifiutate 4 · diverse 0",
      "Giudice fonte_prezzo (critico): 37 bocciati su 60 · prezzo_listino 30 · valuta 7",
      "Giudice lingua_cliente: 2 bocciati su 50",
      "Regole «decide una persona»: scattate 14 volte in 12 esecuzioni",
      "Allarme: Errori in aumento · critico · aperto · 3 volte",
      "Allarme: Un giudice trova più errori (fonte_prezzo) · da guardare · chiuso · 1 volta",
      "Evals di main (a1b2c3d): avversari 80 % sotto la soglia del 100 % · regole 100 %",
      "Suggerimento: 37 fallimenti dello stesso giudice in 2 settimane: lancia /agent-factory:migliora.",
    ].join("\n"),
  );
  // La CLI dice «caso», mai «use case» né «caso d'uso»; e la risposta non porta testi che non siano codici o conteggi.
  assert.deepEqual(findHubForbiddenIn([r.testo, FAILURES_TEXT.badDays, FAILURES_TEXT.onlyBuilders, FAILURES_TEXT.suggestion(37)], "cli"), []);
});

test("senza fallimenti la risposta lo dice, senza suggerimento; le evals mancanti sono null", () => {
  const empty: CaseFailureFacts = {
    from: "2026-12-06",
    to: "2026-12-13",
    runs: { total: 0, errors: 0, toPerson: 0 },
    outcomes: { total: 0, corrected: 0, rejected: 0, different: 0 },
    judges: [],
    rules: { runs: 0, fired: 0 },
    alerts: [],
    evals: null,
    recentJudgeFailures: [],
  };
  const r = failuresPayload("XX-0012", empty, 7);
  assert.deepEqual([r.evals, r.suggerimento, r.giudici, r.allarmi, r.esiti], [null, null, [], [], null]);
  assert.equal(
    r.testo,
    [
      "XX-0012 · i fallimenti degli ultimi 7 giorni (dal 06/12 al 13/12)",
      "Esecuzioni: 0",
      "Esiti delle persone: si dicono da 20 in su (misura l'agente, non chi lo usa).",
      "Giudici: nessun giudizio",
      "Regole «decide una persona»: mai scattate",
      "Allarmi: nessuno",
      "Evals di main: nessuna",
    ].join("\n"),
  );
});

test("(B6b) gli esiti delle persone solo da 20 in su, come la 8.3a: sotto, `esiti` è null e una riga dice perché", () => {
  assert.equal(AGREEMENT_MIN_OUTCOMES, 20);
  const few = { ...FACTS, outcomes: { total: 19, corrected: 3, rejected: 1, different: 0 } };
  const r = failuresPayload("XX-0049", few, 30);
  assert.equal(r.esiti, null, "con 19 esiti nessun conteggio: sarebbe il voto di poche persone");
  assert.equal(FAILURES_TEXT.fewOutcomes, "Esiti delle persone: si dicono da 20 in su (misura l'agente, non chi lo usa).");
  assert.equal(r.testo.split("\n")[2], FAILURES_TEXT.fewOutcomes);
  assert.ok(!r.testo.includes("corrette") && !r.testo.includes("rifiutate"), r.testo);
  // Il resto della risposta resta: conta l'agente, non le persone.
  assert.deepEqual([r.esecuzioni, r.giudici.length, r.suggerimento?.bocciati], [{ totale: 1240, errori: 12, aUnaPersona: 30 }, 2, 37]);
  // Da 20 in su i conteggi.
  assert.deepEqual(failuresPayload("XX-0049", { ...few, outcomes: { ...few.outcomes, total: 20 } }, 30).esiti, { totale: 20, corrette: 3, rifiutate: 1, diverse: 0 });
  assert.deepEqual(findHubForbiddenIn([FAILURES_TEXT.fewOutcomes], "cli"), []);
});
