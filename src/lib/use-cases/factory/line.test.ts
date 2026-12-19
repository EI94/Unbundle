// La linea dell'Agent Factory (rilascio 8.1a): la stazione di ogni caso da dossier, progetto e compiti; il prossimo
// passo; i conteggi; la coda della fabbrica con i repository indietro con il modello.
import test from "node:test";
import assert from "node:assert/strict";
import {
  AGENT_FACTORY_TEMPLATE_REPO,
  AGENT_FACTORY_TEMPLATE_VERSION,
  STATIONS,
  STATION_LABEL,
  benchFacts,
  compareVersions,
  evalsFact,
  evalsTodoText,
  exerciseNextStep,
  exerciseRowFact,
  factoryQueue,
  isTemplateRepo,
  lineCounts,
  nextStepOf,
  stationOf,
  type LineCase,
  type LineExercise,
} from "./line.ts";
import { analyzeBench, type BenchResult } from "./benchmark.ts";

const none = { total: 0, open: 0, inProgress: 0, inReview: 0, done: 0, cancelled: 0 };
const c = (over: Partial<LineCase>): LineCase => ({ dossierStatus: "pronto_sviluppo", projectStatus: null, tasks: none, ...over });

test("la stazione: dalla fase del dossier quando è avanti, poi da progetto e compiti", () => {
  assert.equal(stationOf(c({ dossierStatus: "bozza" })), "dossier");
  assert.equal(stationOf(c({ projectStatus: "in_corso" })), "impostazione");
  assert.equal(stationOf(c({ projectStatus: "da_approvare" })), "impostazione");
  assert.equal(stationOf(c({ projectStatus: "approvato" })), "approvato");
  assert.equal(stationOf(c({ projectStatus: "approvato", tasks: { ...none, total: 9, open: 2, inProgress: 1, done: 6 } })), "costruzione");
  assert.equal(stationOf(c({ projectStatus: "approvato", tasks: { ...none, total: 9, done: 8, cancelled: 1 } })), "collaudo", "fatti tutti, gli annullati non contano");
  assert.equal(stationOf(c({ dossierStatus: "collaudo", projectStatus: "approvato", tasks: { ...none, total: 3, open: 1 } })), "collaudo", "la fase del dossier vince");
  assert.equal(stationOf(c({ dossierStatus: "in_esercizio" })), "esercizio");
  assert.equal(stationOf(c({ dossierStatus: "misura_roi" })), "esercizio");
});

test("il prossimo passo, in una frase", () => {
  assert.equal(nextStepOf(c({})), "Imposta il progetto");
  assert.equal(nextStepOf(c({ projectStatus: "da_approvare" })), "Il progetto aspetta l'approvazione");
  assert.equal(nextStepOf(c({ projectStatus: "approvato" })), "Porta i compiti in Unbundle");
  assert.equal(nextStepOf(c({ projectStatus: "approvato", tasks: { ...none, total: 4, open: 3, done: 1 } })), "3 compiti da prendere");
  assert.equal(nextStepOf(c({ projectStatus: "approvato", tasks: { ...none, total: 4, open: 1, done: 3 } })), "1 compito da prendere");
  assert.equal(nextStepOf(c({ projectStatus: "approvato", tasks: { ...none, total: 2, inProgress: 1, done: 1 } })), "Compiti in corso");
  assert.equal(nextStepOf(c({ projectStatus: "approvato", tasks: { ...none, total: 2, done: 2 } })), "Compiti fatti: pronto per la prova");
});

test("i conteggi seguono l'ordine della linea; (rilascio 10) lo zero non si vede", () => {
  const counts = lineCounts([c({}), c({ projectStatus: "in_corso" }), c({ projectStatus: "approvato", tasks: { ...none, total: 2, open: 2 } }), c({ dossierStatus: "in_esercizio" })]);
  assert.deepEqual(counts.map((x) => [x.station, x.count]), [["dossier", 1], ["impostazione", 1], ["costruzione", 1], ["esercizio", 1]]);
  assert.deepEqual(lineCounts([]), []);
});

test("(rilascio 10, §4) le stazioni: «Da impostare · In impostazione · Da costruire · In costruzione · In prova · In uso»", () => {
  assert.deepEqual(STATIONS.map((s) => STATION_LABEL[s]), ["Da impostare", "In impostazione", "Da costruire", "In costruzione", "In prova", "In uso"]);
  assert.equal(nextStepOf(c({ dossierStatus: "in_esercizio" })), "Tutto in ordine");
  assert.equal(nextStepOf(c({ dossierStatus: "collaudo" })), "Prova con il cliente");
});

test("la coda della fabbrica: i repository indietro con il modello, o senza versione; mai quelli aggiornati", () => {
  assert.ok(compareVersions("1.2.0", "1.3.0") < 0);
  assert.ok(compareVersions("1.10.0", "1.9.9") > 0);
  assert.equal(compareVersions("1.3.0", "1.3.0"), 0);
  const queue = factoryQueue(
    [
      { repo: "Voltaen/rondine-rosa", templateVersion: "1.2.0" },
      { repo: "Voltaen/rondine-alcione", templateVersion: "1.3.0" },
      { repo: "Voltaen/rondine-merope", templateVersion: null },
    ],
    "1.3.0",
  );
  assert.deepEqual(queue.map((q) => q.repo), ["Voltaen/rondine-merope", "Voltaen/rondine-rosa"]);
  assert.match(queue[1].text, /Ha il modello 1\.2\.0, c'è il 1\.3\.0: «unbundle aggiorna»/);
});

test("(profili) il modello di oggi è la 1.13.0 (i profili LangGraph, Agent SDK e Cowork; la 1.12 le ricette): i repository con la 1.12.x o prima vanno in coda per «unbundle aggiorna»", () => {
  assert.equal(AGENT_FACTORY_TEMPLATE_VERSION, "1.13.0");
  const queue = factoryQueue([
    { repo: "Voltaen/beta-rosa", templateVersion: "1.6.0" },
    { repo: "Voltaen/alfa-esploso", templateVersion: "1.9.0" },
    { repo: "Voltaen/delta-esploso", templateVersion: "1.12.0" },
    { repo: "Voltaen/epsilon-esploso", templateVersion: "1.12.1" },
    { repo: "Voltaen/gamma-esploso", templateVersion: "1.13.0" },
  ]);
  assert.deepEqual(queue, [
    { repo: "Voltaen/alfa-esploso", text: "Ha il modello 1.9.0, c'è il 1.13.0: «unbundle aggiorna» apre la pull request." },
    { repo: "Voltaen/beta-rosa", text: "Ha il modello 1.6.0, c'è il 1.13.0: «unbundle aggiorna» apre la pull request." },
    { repo: "Voltaen/delta-esploso", text: "Ha il modello 1.12.0, c'è il 1.13.0: «unbundle aggiorna» apre la pull request." },
    { repo: "Voltaen/epsilon-esploso", text: "Ha il modello 1.12.1, c'è il 1.13.0: «unbundle aggiorna» apre la pull request." },
  ]);
});

test("(8.2a) le evals e il banco nella riga del caso: «evals 96%», «sotto soglia», «il banco consiglia …»", () => {
  assert.equal(evalsFact(null), null);
  assert.equal(evalsFact({ quality: 0.96, thresholdsMet: true, fakeModels: false, branch: "main" }), "evals 96%");
  assert.equal(evalsFact({ quality: 0.8, thresholdsMet: false, fakeModels: false, branch: "main" }), "evals 80%, sotto soglia");
  assert.equal(evalsFact({ quality: 27 / 28, thresholdsMet: true, fakeModels: true, branch: "main" }), "evals 96,4%, modelli finti");
  // Il ramo quando non è main: le evals di un ramo non si leggono come quelle del caso.
  assert.equal(evalsFact({ quality: 0.62, thresholdsMet: false, fakeModels: false, branch: "tj-0049/t-3" }), "evals 62% su tj-0049/t-3, sotto soglia");
  assert.equal(evalsFact({ quality: 0.9, thresholdsMet: true, fakeModels: true, branch: "tj-0049/t-3" }), "evals 90% su tj-0049/t-3, modelli finti");
  assert.equal(evalsFact({ quality: 0.9, thresholdsMet: true, fakeModels: false, branch: null }), "evals 90% senza ramo");
  const r = (model: string, quality: number, cost: number, current = false): BenchResult => ({
    model, current, quality, passed: Math.round(quality * 28), total: 28, thresholdsMet: true, groups: {}, costPer1000Usd: cost,
    latencyP50Ms: null, latencyP95Ms: null, tokensInAvg: null, tokensOutAvg: null, errors: 0,
  });
  const change = analyzeBench([r("anthropic/claude-sonnet-5-5", 0.96, 1.8, true), r("anthropic/claude-haiku-5-5", 0.95, 0.12)], { role: "lettura", fakeModels: false }).verdict;
  const stay = analyzeBench([r("anthropic/claude-haiku-5-5", 0.95, 0.12, true)], { role: "scrittura", fakeModels: false }).verdict;
  assert.deepEqual(benchFacts([{ role: "lettura", verdict: change }, { role: "scrittura", verdict: stay }]), ["il banco consiglia Claude Haiku 5.5 per «lettura»"]);
  assert.deepEqual(benchFacts([]), []);
  // Un banco superato (il consiglio seguito, o il ruolo non c'è più) non consiglia più niente.
  assert.deepEqual(benchFacts([{ role: "lettura", verdict: change, superseded: true }, { role: "scrittura", verdict: stay, superseded: false }]), []);
  assert.deepEqual(benchFacts([{ role: "lettura", verdict: change, superseded: false }]), ["il banco consiglia Claude Haiku 5.5 per «lettura»"]);
  assert.equal(evalsTodoText(0.8), "Le evals di main sono sotto soglia (80%): guarda quali gruppi non passano.");
  for (const text of [evalsFact({ quality: 0.8, thresholdsMet: false, fakeModels: false, branch: null }), evalsTodoText(0.8), ...benchFacts([{ role: "lettura", verdict: change }])]) {
    assert.doesNotMatch(String(text), /caso d'uso/, "nella dashboard si dice «use case»");
  }
});

test("(casi senza AI) la riga del caso: «evals 100%, senza AI», mai «modelli finti»; nessun consiglio dei banchi superati", () => {
  assert.equal(evalsFact({ quality: 1, thresholdsMet: true, fakeModels: false, branch: "main", withoutAi: true }), "evals 100%, senza AI");
  assert.equal(evalsFact({ quality: 0.8, thresholdsMet: false, fakeModels: false, branch: "main", withoutAi: true }), "evals 80%, sotto soglia, senza AI");
  assert.equal(evalsFact({ quality: 0.9, thresholdsMet: true, fakeModels: false, branch: "xx-0007/prova", withoutAi: true }), "evals 90% su xx-0007/prova, senza AI");
  assert.equal(evalsFact({ quality: 1, thresholdsMet: true, fakeModels: true, branch: "main", withoutAi: true }), "evals 100%, senza AI", "mai «modelli finti»");
  assert.equal(evalsFact({ quality: 1, thresholdsMet: true, fakeModels: false, branch: "main", withoutAi: false }), "evals 100%", "con i modelli: come prima");
  // Dopo le evals senza AI di main ogni banco del caso è superato: nessun consiglio nella riga.
  const r = (model: string, quality: number, cost: number, current = false): BenchResult => ({
    model, current, quality, passed: Math.round(quality * 28), total: 28, thresholdsMet: true, groups: {}, costPer1000Usd: cost,
    latencyP50Ms: null, latencyP95Ms: null, tokensInAvg: null, tokensOutAvg: null, errors: 0,
  });
  const change = analyzeBench([r("anthropic/claude-sonnet-5-5", 0.96, 1.8, true), r("anthropic/claude-haiku-5-5", 0.95, 0.12)], { role: "lettura", fakeModels: false }).verdict;
  assert.deepEqual(benchFacts([{ role: "lettura", verdict: change, superseded: true }]), []);
});

test("(8.0c) il repository modello si riconosce con ogni maiuscola e con .git; un repository di un cliente no", () => {
  assert.equal(AGENT_FACTORY_TEMPLATE_REPO, "Voltaen/agent-factory-modello");
  for (const repo of ["Voltaen/agent-factory-modello", "voltaen/AGENT-FACTORY-MODELLO", "Voltaen/agent-factory-modello.git", " Voltaen/agent-factory-modello "]) assert.equal(isTemplateRepo(repo), true, repo);
  for (const repo of ["Voltaen/agent-factory-modello-2", "Voltaen/alfa-esploso", "Altri/agent-factory-modello"]) assert.equal(isTemplateRepo(repo), false, repo);
});

test("(8.3a) il rodaggio sta in «Esercizio», non più in «Collaudo»: l'agente lavora sul lavoro vero", () => {
  assert.equal(stationOf(c({ dossierStatus: "stabilizzazione" })), "esercizio");
  assert.equal(stationOf(c({ dossierStatus: "collaudo" })), "collaudo");
  assert.equal(nextStepOf(c({ dossierStatus: "collaudo" })), "Prova con il cliente");
});

test("(8.3a) la riga e il prossimo passo di un caso con l'agente al lavoro (§4.2 «Testi: Agent Factory»)", () => {
  const e = (over: Partial<LineExercise> = {}): LineExercise => ({ active: true, step: "2_approva_una_persona", stoppedNote: null, quality: 0.93, qualityKind: "senza_correzioni", alerts: 1, critical: false, readyStep: null, atTarget: false, ...over });
  assert.equal(exerciseRowFact(e()), "gradino 2 · senza correzioni 93 % · 1 allarme");
  assert.equal(exerciseRowFact(e({ alerts: 0, quality: null })), "gradino 2");
  assert.equal(exerciseRowFact(e({ step: "3_da_solo_con_soglia", qualityKind: "da_solo", quality: 0.81, alerts: 2 })), "gradino 3 · fatte da solo 81 % · 2 allarmi");
  assert.equal(exerciseRowFact(e({ active: false })), "fermo");
  assert.equal(exerciseNextStep(e({ alerts: 0 })), "Al lavoro, gradino 2");
  assert.equal(exerciseNextStep(e({ active: false, stoppedNote: "Prezzi vecchi" })), "Fermo: «Prezzi vecchi»");
  assert.equal(exerciseNextStep(e({ active: false })), "Fermo");
  assert.equal(exerciseNextStep(e({ critical: true, readyStep: "3_da_solo_con_soglia" })), "Un allarme critico: guardalo", "l'allarme critico prima del gradino pronto");
  assert.equal(exerciseNextStep(e({ readyStep: "3_da_solo_con_soglia" })), "Pronto per il gradino 3");
  assert.equal(exerciseNextStep(e({ atTarget: true })), "Al gradino obiettivo da 14 giorni: si può portare «In uso»");
});
