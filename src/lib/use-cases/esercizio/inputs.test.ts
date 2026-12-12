import test from "node:test";
import assert from "node:assert/strict";
import { RUN_SUMMARY_FIELDS, hasLink, parseAgentSettings, parseHeartbeat, parseJudgments, parseOutcome, parseRecipe, parseRunSummary, recipeFromRow, traceHostOk } from "./inputs.ts";

// I corpi dell'esercizio (rilascio 8.3a, RILASCIO-8.3a-CONTRATTO.md §3, §4, §6.3): il corpo del modello di oggi (1.6.0) vale
// così com'è, quello del modello 1.N aggiunge i suoi campi; un campo fuori elenco si rifiuta, così un testo non entra mai.

const NOW = new Date("2027-03-12T10:45:00.000Z");
/** La sintesi che manda oggi il modello 1.6.0 (`componenti/telemetria`, `sintesiDi`), campo per campo. */
const TODAY_BODY = {
  caso: "XX-0049",
  versione: "1.0.0",
  esito: "fatto",
  durata_ms: 1840,
  costo_eur: null,
  modelli: { lettura: "anthropic/claude-haiku-5-5" },
  token: { ingresso: 1200, uscita: 340 },
  traccia: "4bf92f3577b34da6a3ce929d0e0e4736",
  quando: "2027-03-12T10:42:00.000Z",
};
const NEXT_BODY = {
  ...TODAY_BODY,
  id: "run_7f3a2b19c4d5",
  rilascio: "abcdef0123",
  gradino: "2_approva_una_persona",
  riserva: false,
  regole: 1,
  unita: 3,
  braccio: "prova",
  prova: { ruolo: "lettura", modello: "anthropic/claude-haiku-5-5" },
  costo_usd: 0.0123,
};

const message = (r: { ok: boolean; message?: string }) => (r.ok ? "ok" : r.message ?? "");

test("la sintesi del modello 1.6.0 vale così com'è: niente campi nuovi obbligatori", () => {
  const r = parseRunSummary(TODAY_BODY, NOW);
  assert.ok(r.ok, message(r));
  assert.deepEqual(r.value, {
    caseCode: "XX-0049",
    caseVersion: "1.0.0",
    outcome: "fatto",
    durationMs: 1840,
    costEur: null,
    costUsd: null,
    models: { lettura: "anthropic/claude-haiku-5-5" },
    tokensIn: 1200,
    tokensOut: 340,
    traceRef: "4bf92f3577b34da6a3ce929d0e0e4736",
    occurredAt: new Date("2027-03-12T10:42:00.000Z"),
    runRef: null,
    release: null,
    step: null,
    fallbackUsed: null,
    rulesFired: null,
    units: null,
    arm: null,
    trial: null,
  });
  // Un errore, una durata con i decimali, senza traccia: come li manda il modello.
  const failed = parseRunSummary({ ...TODAY_BODY, esito: "errore", durata_ms: 12.6, traccia: null }, NOW);
  assert.ok(failed.ok && failed.value.durationMs === 13 && failed.value.traceRef === null);
});

test("la sintesi del modello 1.N: id, rilascio, gradino, riserva, regole, unità, braccio, prova, costo in dollari", () => {
  const r = parseRunSummary(NEXT_BODY, NOW);
  assert.ok(r.ok, message(r));
  assert.equal(r.value.runRef, "run_7f3a2b19c4d5");
  assert.equal(r.value.release, "abcdef0123");
  assert.equal(r.value.step, "2_approva_una_persona");
  assert.equal(r.value.fallbackUsed, false);
  assert.equal(r.value.rulesFired, 1);
  assert.equal(r.value.units, 3);
  assert.equal(r.value.arm, "prova");
  assert.deepEqual(r.value.trial, { role: "lettura", model: "anthropic/claude-haiku-5-5" });
  assert.equal(r.value.costUsd, 0.0123);
  // La prova senza braccio è il braccio di base; il braccio senza la prova no.
  const base = parseRunSummary({ ...NEXT_BODY, braccio: undefined }, NOW);
  assert.ok(base.ok && base.value.arm === "base");
  assert.match(message(parseRunSummary({ ...NEXT_BODY, prova: undefined }, NOW)), /^braccio:/);
});

test("mai testi: un campo fuori elenco si rifiuta, anche dentro token e prova", () => {
  assert.equal(RUN_SUMMARY_FIELDS.length, 18);
  for (const extra of [{ testo: "la risposta del cliente" }, { email: "x@y.it" }, { utente: "u1" }, { domanda: "?" }]) {
    assert.match(message(parseRunSummary({ ...TODAY_BODY, ...extra }, NOW)), /non è un campo della sintesi/, Object.keys(extra)[0]);
  }
  assert.match(message(parseRunSummary({ ...TODAY_BODY, token: { ingresso: 1, uscita: 2, prompt: "ciao" } }, NOW)), /^token:/);
  assert.match(message(parseRunSummary({ ...NEXT_BODY, prova: { ruolo: "lettura", modello: "anthropic/claude-haiku-5-5", nota: "x" } }, NOW)), /^prova:/);
});

test("i controlli della sintesi: esito, durata, quando negli ultimi 7 giorni, id, rilascio, gradino, modelli", () => {
  const checks: [Record<string, unknown>, RegExp][] = [
    [{ esito: "ok" }, /^esito:/],
    [{ durata_ms: -1 }, /^durata_ms:/],
    [{ durata_ms: 86_400_001 }, /^durata_ms:/],
    [{ quando: "2027-03-01T10:00:00.000Z" }, /^quando:/],
    [{ quando: "2027-03-12T11:00:00.000Z" }, /^quando:/],
    [{ quando: "ieri" }, /^quando:/],
    [{ id: "corto" }, /^id:/],
    [{ rilascio: "ABCDEF0" }, /^rilascio:/],
    [{ gradino: "5_oltre" }, /^gradino:/],
    [{ modelli: { Lettura: "anthropic/claude-haiku-5-5" } }, /^modelli:/],
    [{ caso: "x" }, /^caso:/],
    [{ costo_eur: -2 }, /^costo_eur:/],
    [{ traccia: "con spazi dentro" }, /^traccia:/],
    [{ versione: "una versione troppo lunga per il campo" }, /^versione:/],
  ];
  for (const [patch, re] of checks) assert.match(message(parseRunSummary({ ...TODAY_BODY, ...patch }, NOW)), re, JSON.stringify(patch));
  assert.match(message(parseRunSummary([], NOW)), /oggetto JSON/);
});

test("dall'MCP (`report_run`) il caso lo dà la chiave: `caso` nel corpo è un campo in più", () => {
  const { caso: _caso, ...noCase } = TODAY_BODY;
  void _caso;
  const r = parseRunSummary(noCase, NOW, { caseFromKey: "XX-0049" });
  assert.ok(r.ok && r.value.caseCode === "XX-0049");
  assert.match(message(parseRunSummary(TODAY_BODY, NOW, { caseFromKey: "XX-0049" })), /^caso: non è un campo/);
  assert.ok(parseOutcome({ esecuzione: "run_7f3a2b19c4d5", esito: "uguale" }, { caseFromKey: "XX-0049" }).ok);
});

test("l'esito della persona: uno dei cinque, mai chi l'ha dato né il testo", () => {
  for (const esito of ["accettata", "corretta", "rifiutata", "uguale", "diversa"]) {
    assert.deepEqual(parseOutcome({ caso: "XX-0049", esecuzione: "run_7f3a2b19c4d5", esito }), { ok: true, value: { caseCode: "XX-0049", runRef: "run_7f3a2b19c4d5", outcome: esito } });
  }
  assert.match(message(parseOutcome({ caso: "XX-0049", esecuzione: "run_7f3a2b19c4d5", esito: "accettata", da: "Giulia" })), /Mai chi l'ha dato/);
  assert.match(message(parseOutcome({ caso: "XX-0049", esecuzione: "run_7f3a2b19c4d5", esito: "bene" })), /^esito:/);
  assert.match(message(parseOutcome({ caso: "XX-0049", esecuzione: "x", esito: "uguale" })), /^esecuzione:/);
});

test("i giudizi: da 1 a 10, uno per giudice, senza testo", () => {
  const one = { giudice: "fonte_prezzo", passa: false, criterio: "senza_fonte", modello: "anthropic/claude-haiku-5-5", costoUsd: 0.002 };
  const r = parseJudgments({ caso: "XX-0049", esecuzione: "run_7f3a2b19c4d5", giudizi: [one, { ...one, giudice: "tono", passa: true, criterio: null, costoUsd: undefined }] });
  assert.ok(r.ok, message(r));
  assert.deepEqual(r.value.judgments[1], { judge: "tono", passed: true, criterion: null, model: "anthropic/claude-haiku-5-5", costUsd: 0 });
  assert.match(message(parseJudgments({ caso: "XX-0049", esecuzione: "run_7f3a2b19c4d5", giudizi: [one, one] })), /un giudizio per giudice/);
  assert.match(message(parseJudgments({ caso: "XX-0049", esecuzione: "run_7f3a2b19c4d5", giudizi: Array.from({ length: 11 }, (_, i) => ({ ...one, giudice: `g_${i}` })) })), /^giudizi: da 1 a 10/);
  assert.match(message(parseJudgments({ caso: "XX-0049", esecuzione: "run_7f3a2b19c4d5", giudizi: [{ ...one, motivo: "il prezzo non ha fonte" }] })), /Mai il testo del giudizio/);
  assert.match(message(parseJudgments({ caso: "XX-0049", esecuzione: "run_7f3a2b19c4d5", giudizi: [] })), /^giudizi:/);
});

test("il battito: solo caso e rilascio", () => {
  assert.deepEqual(parseHeartbeat({ caso: "XX-0049", rilascio: "abcdef0" }), { ok: true, value: { caseCode: "XX-0049", release: "abcdef0" } });
  assert.deepEqual(parseHeartbeat({ caso: "XX-0049" }), { ok: true, value: { caseCode: "XX-0049", release: null } });
  assert.match(message(parseHeartbeat({ caso: "XX-0049", stato: "ok" })), /solo caso e rilascio/);
});

test("le impostazioni di agent.yaml: soglie, allarmi, giudici, benefici, tracce; dalla CLI solo da main", () => {
  const body = {
    caso: "XX-0049",
    commit: "a".repeat(40),
    versioneModello: "1.9.0",
    ricetta: "rispondi@2",
    profilo: "codice",
    gradini: { riserva: "1_propone", obiettivo: "3_da_solo_con_soglia", limiti: "risposte sotto i 500 €", soglie: { "2_approva_una_persona": { senzaCorrezioni: 0.92, settimane: 3 }, "4_da_solo": { giudici: 0.98 } } },
    allarmi: { errori: 0.08, silenzioMinuti: 60 },
    giudici: [{ chiave: "fonte_prezzo", domanda: "Il prezzo ha la sua fonte?", soglia: 0.95, critico: true, tuttaLUscita: false }],
    misure: { benefici: ["ore_risparmiate", "ore_risparmiate"] },
    tracce: "https://tracce.example.test/progetto",
  };
  const r = parseAgentSettings(body);
  assert.ok(r.ok, message(r));
  assert.deepEqual(r.value.stepThresholds, { "2_approva_una_persona": { ratio: 0.92, weeks: 3 }, "4_da_solo": { ratio: 0.98 } });
  assert.deepEqual(r.value.alertThresholds, { errori: 0.08, silenzioMinuti: 60 });
  assert.deepEqual(r.value.judges, [{ key: "fonte_prezzo", question: "Il prezzo ha la sua fonte?", threshold: 0.95, critical: true, wholeOutput: false }]);
  assert.deepEqual(r.value.benefits, ["ore_risparmiate"]);
  assert.equal(r.value.fallbackStep, "1_propone");
  assert.equal(r.value.targetStep, "3_da_solo_con_soglia");
  const checks: [Record<string, unknown>, RegExp][] = [
    [{ commit: "abc" }, /^commit:/],
    [{ allarmi: { erroriMinimo: 1 } }, /^allarmi\.erroriMinimo:/],
    [{ allarmi: { silenzioMinuti: 5 } }, /^allarmi\.silenzioMinuti: da 15/],
    [{ gradini: { soglie: { "0_ombra": { senzaCorrezioni: 0.9 } } } }, /^gradini\.soglie:/],
    [{ gradini: { soglie: { "1_propone": { senzaCorrezioni: 0.3 } } } }, /0,5 a 1/],
    [{ gradini: { limiti: "vedi https://esempio.test" } }, /niente indirizzi/],
    [{ giudici: [{ chiave: "a1", domanda: "scrivi a chi@esempio.test", soglia: 0.9 }] }, /niente indirizzi né e-mail/],
    [{ tracce: "http://tracce.example.test" }, /^tracce:/],
    [{ profilo: "zapier" }, /^profilo:/],
    [{ ricetta: "Rispondi" }, /^ricetta:/],
  ];
  for (const [patch, re] of checks) assert.match(message(parseAgentSettings({ ...body, ...patch })), re, JSON.stringify(patch));
  assert.match(message(parseAgentSettings({ ...body, ramo: "main" })), /^ramo: non è un campo/, "dalla CI il ramo non c'è");
  // (Revisione) Le tracce: solo https verso il nome dello strumento, mai un indirizzo IP o un nome locale.
  for (const tracce of ["https://10.0.0.7/t/", "https://localhost/t/", "https://tracce.local/t/", "https://tracce/t/", "http://tracce.example.com/t/"]) {
    assert.match(message(parseAgentSettings({ ...body, tracce })), /^tracce:/, tracce);
  }
  assert.ok(parseAgentSettings({ ...body, tracce: "https://cloud.langfuse.com/project/abc/traces/" }).ok);
});

test("la ricetta del progetto: chiave, versione, nome, passi; null per nessuna; dal database tollerante", () => {
  const recipe = { chiave: "rispondi", versione: 2, nome: "Rispondi a una richiesta", passi: [{ titolo: "Leggi la richiesta", fisso: true }, { titolo: "Prepara la risposta", fisso: false }] };
  assert.deepEqual(parseRecipe(recipe), { ok: true, value: { key: "rispondi", version: 2, name: "Rispondi a una richiesta", steps: [{ titolo: "Leggi la richiesta", fisso: true }, { titolo: "Prepara la risposta", fisso: false }] } });
  assert.deepEqual(parseRecipe(null), { ok: true, value: null });
  assert.match(message(parseRecipe({ ...recipe, chiave: "Rispondi!" })), /^ricetta\.chiave:/);
  assert.match(message(parseRecipe({ ...recipe, passi: [] })), /^ricetta\.passi:/);
  assert.match(message(parseRecipe({ ...recipe, extra: 1 })), /^ricetta:/);
  // (Ricette, modello 1.12.0) Le regole del modello: niente «*/» né i caratteri che la shell legge tra le virgolette doppie.
  const SHELL = /: niente `, \$, " e \\ \(per le parole tra virgolette, «…»\)\.$/;
  const CLOSES = /: niente «\*\/»\.$/;
  for (const [text, re] of [["Leggi la $(richiesta)", SHELL], ["Leggi la `richiesta`", SHELL], ['Leggi la "richiesta"', SHELL], ["Leggi la richiesta\\", SHELL], ["Leggi */ la richiesta", CLOSES]] as const) {
    assert.match(message(parseRecipe({ ...recipe, nome: text })), new RegExp(`^ricetta\\.nome${re.source}`), text);
    assert.match(message(parseRecipe({ ...recipe, passi: [{ titolo: text, fisso: true }] })), new RegExp(`^ricetta\\.passi\\[0\\]\\.titolo${re.source}`), text);
  }
  // Un asterisco o una barra da soli vanno bene, come le virgolette «…» e l'apostrofo.
  assert.ok(parseRecipe({ ...recipe, nome: "Rispondi alla «richiesta» del cliente", passi: [{ titolo: "Leggi l'allegato (PDF) * 2 / 3", fisso: true }] }).ok);
  assert.deepEqual(recipeFromRow({ key: "rispondi", version: "2", name: "Rispondi", steps: [{ titolo: "Leggi", fisso: true }, { titolo: "" }, "x"] }), { key: "rispondi", version: 2, name: "Rispondi", steps: [{ titolo: "Leggi", fisso: true }] });
  assert.equal(recipeFromRow({ key: null, version: null, name: null, steps: null }), null);
});

test("(revisione) niente link nelle frasi del team, anche senza https: www, e-mail, IPv4, percorsi, ogni nome.dominio", () => {
  for (const text of [
    "vedi www.esempio.it",
    "scrivi a esempio.it/modulo",
    "apri bit.ly",
    "chiedi a mario@esempio.it",
    "https://x.y",
    // La regola generale: un'etichetta di almeno 2 caratteri, un punto, un dominio di almeno 2 lettere, qualunque sia.
    "Riattiva su unbundle-login.nl subito",
    "Riattiva su UNBUNDLE-LOGIN.NL subito",
    "vai su accesso.unbundle-login.nl.",
    "scrivi a unbundle.es",
    "il nuovo login.page",
    "chiedi ad aiuto.support",
    "il listino su prezzi.museum",
    "README.md",
    // Il punto largo (NFKC) e un indirizzo IPv4, con o senza percorso o porta.
    "Riattiva su unbundle-login．nl",
    "1.2.3.4/login",
    "apri 10.0.0.1:8080",
    "server 192.168.1.20",
    "t.co/abc",
  ]) {
    assert.equal(hasLink(text), true, text);
  }
  for (const text of [
    "Prezzi vecchi del listino",
    "0.5 per cento",
    "risposte sotto i 500 €",
    "gradino 2/4",
    "p.es. il listino",
    "ore 10.30/11",
    "Prezzi vecchi, ecc.",
    "es. il cliente con l'IVA",
    "La sig.ra Bianchi ha chiesto di fermarlo",
    "Gent.mo cliente, Spett.le ditta, dott.ssa Rossi",
    "Ditta S.p.A. e Rossi S.r.l.",
    "N.B. il listino è del 2025",
    "D.Lgs. 231/2001, art. 5",
    "c.so Italia, v.le Roma, p.zza Duomo",
    "versione 1.6.0 del modello",
    "agent.yaml sistemato, listino.xlsx aggiornato",
    "il 30.11.2026 alle 10.30",
    "€ 1.250.000 e 1.200.300.400 pezzi",
    "Fatto. Poi riprova",
    "l'agente ha risposto al 95 %",
  ]) {
    assert.equal(hasLink(text), false, text);
  }
  assert.equal(traceHostOk("cloud.langfuse.com"), true);
  for (const host of ["10.0.0.7", "localhost", "tracce.local", "tracce", "x.internal"]) assert.equal(traceHostOk(host), false, host);
});
