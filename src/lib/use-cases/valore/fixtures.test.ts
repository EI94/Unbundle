import test from "node:test";
import assert from "node:assert/strict";
import { VALUE_TODO_KINDS, type MonthCode, type ValueMeasureRow } from "./contract.ts";
import {
  FIXTURE_CASES,
  FIXTURE_FACTORY,
  FIXTURE_FAMILY_REPO,
  FIXTURE_IMPROVEMENTS,
  FIXTURE_IMPROVEMENTS_VIEW,
  FIXTURE_MAINTENANCE,
  FIXTURE_MEASURED,
  FIXTURE_MEASURES,
  FIXTURE_MONTHLY_ESTIMATE_EUR,
  FIXTURE_RECIPES_VIEW,
  FIXTURE_RUN_COSTS_USD,
  FIXTURE_TODAY,
  FIXTURE_USD_EUR_RATE,
  FIXTURE_VALUE_TODOS,
} from "./fixtures.ts";
import { factoryFixtureStatements, fixtureApprovedAt, fixtureMonthShift, shiftDay, shiftInstant, shiftMonth, valueFixtureStatements } from "./fixtures-sql.ts";
import { ANSWERED_MEASURE_STATUSES, BENEFIT_KEY_RE, CONFIRMED_MEASURE_STATUSES, IMPROVEMENT_WINDOW_DAYS, MEASURE_LIMITS, MEASURE_MONTH_RE, RECIPES_PANEL } from "./vocab.ts";

// I dati finti della 8.3b (B1): coerenti con i vincoli della 0046 e con le regole del contratto, così le pagine di B3 e B4 si
// costruiscono su numeri che i loro conti ritroveranno. Le regole sono riscritte qui come riferimento (non sono i moduli dei
// pacchetti): se un pacchetto cambia una regola del contratto, cambia anche questa prova e i dati finti.

const hours = (m: ValueMeasureRow) => {
  const before = m.minutesBefore ?? 0;
  const now = m.answerMinutesNow ?? m.minutesNow ?? before;
  const total = (m.workAlone ?? 0) + (m.workChecked ?? 0);
  const scale = m.answerWork !== null && total > 0 ? m.answerWork / total : 1;
  return ((m.workAlone ?? 0) * scale * before + (m.workChecked ?? 0) * scale * Math.max(0, before - now)) / 60;
};

test("le misure finte rispettano i vincoli della 0046 e la formula del §2.6", () => {
  const keys = new Set<string>();
  for (const m of FIXTURE_MEASURES) {
    assert.ok(MEASURE_MONTH_RE.test(m.month) && BENEFIT_KEY_RE.test(m.benefitKey), m.id);
    const key = `${m.useCaseId}:${m.month}:${m.benefitKey}`;
    assert.ok(!keys.has(key), `una misura per use case, mese e beneficio: ${key}`);
    keys.add(key);
    assert.equal(ANSWERED_MEASURE_STATUSES.includes(m.status), m.answeredAt !== null, `${m.id}: la risposta con il suo istante`);
    if (!CONFIRMED_MEASURE_STATUSES.includes(m.status)) assert.ok(m.answerWork === null && m.answerMinutesNow === null && m.answerEur === null, m.id);
    if (m.kind === "euro") {
      assert.ok([m.workAlone, m.workChecked, m.minutesBefore, m.minutesBeforeOn, m.minutesNow, m.hourlyCostEur].every((v) => v === null), m.id);
      if (CONFIRMED_MEASURE_STATUSES.includes(m.status)) assert.equal(m.valueEur, m.answerEur, m.id);
      continue;
    }
    assert.equal(m.answerEur, null, m.id);
    assert.ok((m.workChecked ?? 0) <= MEASURE_LIMITS.workMax && (m.minutesBefore ?? 0) <= MEASURE_LIMITS.minutesMax, m.id);
    // Il valore del mese: ore × costo orario, a due decimali.
    if (m.valueEur !== null) assert.equal(m.valueEur, Math.round(hours(m) * (m.hourlyCostEur ?? 0) * 100) / 100, `${m.id}: ${m.month}`);
  }
  // L'esempio della specifica: marzo, 3.100 richieste, 42 minuti prima e 6 adesso, circa 1.860 ore.
  const march = FIXTURE_MEASURES.find((m) => m.month === "2027-03" && m.benefitKey === "preparare_risposta")!;
  assert.deepEqual([march.workChecked, march.minutesBefore, march.minutesNow, hours(march)], [3100, 42, 6, 1860]);
});

test("il valore misurato finto è la media dei mesi confermati negli ultimi 3, per 12 (B3 lo ritrova con `measuredYear`)", () => {
  const today = FIXTURE_TODAY.slice(0, 7);
  const window = [shiftMonth(today, -3), shiftMonth(today, -2), shiftMonth(today, -1)];
  const byCase = new Map<string, Map<MonthCode, { value: number; answered: string }>>();
  for (const m of FIXTURE_MEASURES) {
    if (!CONFIRMED_MEASURE_STATUSES.includes(m.status) || !window.includes(m.month)) continue;
    const months = byCase.get(m.useCaseId) ?? new Map();
    const prev = months.get(m.month);
    months.set(m.month, { value: (prev?.value ?? 0) + (m.valueEur ?? 0), answered: [prev?.answered ?? "", m.answeredAt ?? ""].sort().at(-1)! });
    byCase.set(m.useCaseId, months);
  }
  const expected = [...byCase.entries()].map(([useCaseId, months]) => {
    const list = [...months.entries()].sort(([a], [b]) => a.localeCompare(b));
    return {
      useCaseId,
      eurYear: Math.round((list.reduce((sum, [, v]) => sum + v.value, 0) / list.length) * 12 * 100) / 100,
      months: list.map(([month]) => month),
      confirmedOn: list.map(([, v]) => v.answered).sort().at(-1)!.slice(0, 10),
    };
  });
  assert.deepEqual(
    [...FIXTURE_MEASURED].sort((a, b) => a.useCaseId.localeCompare(b.useCaseId)),
    expected.sort((a, b) => a.useCaseId.localeCompare(b.useCaseId)),
  );
});

test("il mantenimento finto è il più alto tra la stima e il costo misurato; il costo sopra la stima è quello della voce", () => {
  for (const [useCaseId, figure] of Object.entries(FIXTURE_MAINTENANCE)) {
    const costs = FIXTURE_RUN_COSTS_USD[useCaseId];
    const measured = Math.round(((costs.reduce((s, c) => s + c.usd, 0) / costs.length) * FIXTURE_USD_EUR_RATE * 12));
    assert.equal(figure.measuredEurYear, measured, useCaseId);
    assert.equal(figure.estimateEurYear, FIXTURE_MONTHLY_ESTIMATE_EUR[useCaseId] * 12, useCaseId);
    assert.equal(figure.eurYear, Math.max(figure.estimateEurYear ?? 0, measured), useCaseId);
    assert.equal(figure.source, (figure.estimateEurYear ?? 0) >= measured ? "stima" : "misurato", useCaseId);
  }
  const xx0012 = FIXTURE_CASES.find((c) => c.code === "XX-0012")!.useCaseId;
  const monthly = FIXTURE_RUN_COSTS_USD[xx0012].map((c) => c.usd * FIXTURE_USD_EUR_RATE);
  const pct = Math.round((monthly.at(-1)! / FIXTURE_MONTHLY_ESTIMATE_EUR[xx0012] - 1) * 100);
  assert.equal(pct, 40);
  const todo = FIXTURE_VALUE_TODOS.find((t) => t.kind === "valore_costo")!;
  assert.equal(todo.useCaseId, xx0012);
  assert.equal(todo.text, `Il costo vero è il ${pct} % sopra la stima da ${monthly.length} mesi: rivedi il costo al mese nel progetto.`);
});

test("le ricette e la coda finte vengono dai casi: «2 use case hanno … v1, c'è la v2»; le proposte: 6 in 90 giorni, 4 unite", () => {
  const rispondi = FIXTURE_RECIPES_VIEW.recipes.find((r) => r.key === "rispondi")!;
  const cases = FIXTURE_CASES.filter((c) => c.recipe?.key === "rispondi");
  assert.deepEqual(rispondi.useCases.map((c) => c.code).sort(), cases.map((c) => c.code).sort());
  assert.equal(rispondi.latestVersion, Math.max(...cases.map((c) => c.recipe!.version)));
  const behind = cases.filter((c) => c.recipe!.version < rispondi.latestVersion).length;
  assert.equal(FIXTURE_RECIPES_VIEW.oldRecipeQueue[0].text, `${behind} use case hanno «${rispondi.name}» v1, c'è la v${rispondi.latestVersion}: guarda che cosa cambia e decidi nel caso.`);
  assert.ok(FIXTURE_RECIPES_VIEW.oldRecipeQueue.every((q) => q.href?.endsWith(`?apri=${RECIPES_PANEL}`) && !q.external));
  assert.deepEqual(rispondi.steps.filter((s) => s.fisso).map((s) => s.titolo), ["Regole «decide una persona»", "Evals del caso e soglie della ricetta", "Approvazione o invio, secondo il gradino"]);
  const proposals = FIXTURE_IMPROVEMENTS.filter((p) => p.kind === "miglioramento" && p.daysAgo <= IMPROVEMENT_WINDOW_DAYS);
  assert.deepEqual(FIXTURE_IMPROVEMENTS_VIEW.last90, { proposed: proposals.length, merged: proposals.filter((p) => p.state === "unita").length });
  const open = FIXTURE_IMPROVEMENTS.filter((p) => p.state === "aperta");
  assert.equal(FIXTURE_IMPROVEMENTS_VIEW.items.length, open.length);
  for (const item of FIXTURE_IMPROVEMENTS_VIEW.items) {
    assert.ok(item.external && item.href?.startsWith("https://github.com/Voltaen/agent-factory-modello/pull/"), item.key);
  }
});

test("(B6) i fatti dell'Agent Factory finti danno le misure del pannello «Ricette» e «6, approvate 4»", () => {
  const median = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
  };
  for (const recipe of FIXTURE_RECIPES_VIEW.recipes) {
    const codes = recipe.useCases.map((u) => u.code);
    // I giorni all'esercizio: la mediana delle firme del G3 dei casi della ricetta (nessuna firma, nessun numero).
    const days = FIXTURE_FACTORY.g3.filter((g) => codes.includes(g.code)).map((g) => g.days);
    assert.equal(days.length ? Math.round(median(days)) : null, recipe.measures.daysToExercise, recipe.key);
    // Il costo per modifica unita: la spesa delle sessioni legate sulle modifiche unite, da 3 in su.
    const merged = FIXTURE_FACTORY.merged.filter((m) => codes.includes(m.code));
    const prs = merged.reduce((n, m) => n + m.numbers.length, 0);
    const cost = merged.reduce((sum, m) => sum + m.numbers.length * m.costUsd, 0);
    assert.equal(prs >= 3 ? Math.round((cost / prs) * 100) / 100 : null, recipe.measures.costPerMergedPrUsd, recipe.key);
  }
  // «6, approvate 4»: il modello, la proposta del caso XX-0049 e quella della famiglia, che conta solo con XX-0049 registrato.
  assert.deepEqual([...FIXTURE_FACTORY.familyCases], ["XX-0049"]);
  const counted = FIXTURE_IMPROVEMENTS.filter((p) => p.kind === "miglioramento" && (p.scope !== "caso" || p.useCase === "XX-0049"));
  assert.ok(counted.some((p) => p.scope === "famiglia" && p.repo === FIXTURE_FAMILY_REPO));
  assert.deepEqual({ proposed: counted.length, merged: counted.filter((p) => p.state === "unita").length }, FIXTURE_IMPROVEMENTS_VIEW.last90);
  // Le modifiche unite non prendono i numeri delle proposte della famiglia, e non si ripetono.
  const numbers = FIXTURE_FACTORY.merged.flatMap((m) => [...m.numbers]);
  assert.equal(new Set(numbers).size, numbers.length);
  for (const p of FIXTURE_IMPROVEMENTS.filter((x) => x.repo === FIXTURE_FAMILY_REPO)) assert.ok(!numbers.includes(p.number), String(p.number));
  // Gli statement: il repository, le firme, le modifiche e le sessioni; senza i casi che mancano; nessun segnaposto.
  const now = new Date("2026-12-13T10:00:00Z");
  const ws = "0b5e0000-0000-4000-8000-000000000001";
  const all = factoryFixtureStatements({ workspaceId: ws, useCaseIds: FIXTURE_CASES.map((c) => c.useCaseId), now });
  assert.equal(all.length, FIXTURE_FACTORY.familyCases.length + FIXTURE_FACTORY.g3.length + FIXTURE_FACTORY.merged.length * 2);
  assert.ok(all.every((s) => !/\$\{|undefined/.test(s.text)));
  const first = factoryFixtureStatements({ workspaceId: ws, useCaseIds: [FIXTURE_CASES[0].useCaseId], now });
  assert.deepEqual(first.map((s) => /^INSERT INTO (\w+)/.exec(s.text)?.[1]), ["use_case_repos", "uc_gate_reviews", "use_case_pull_requests", "use_case_build_sessions"], "solo XX-0049");
  assert.ok(first[1].params.includes(fixtureApprovedAt(fixtureMonthShift(now))), "la firma dopo l'approvazione dei progetti finti");
  assert.equal(fixtureApprovedAt(0), "2026-11-20T10:00:00.000Z");
  assert.deepEqual(factoryFixtureStatements({ workspaceId: ws, useCaseIds: [], now }), []);
});

test("le voci finte di «Da fare per te»: una per tipo, dentro Unbundle, mai un nome", () => {
  assert.deepEqual(FIXTURE_VALUE_TODOS.map((t) => t.kind), [...VALUE_TODO_KINDS]);
  for (const t of FIXTURE_VALUE_TODOS) {
    assert.ok(t.href.startsWith("/dashboard/"), t.kind);
    assert.ok(FIXTURE_CASES.some((c) => c.useCaseId === t.useCaseId), t.kind);
    assert.ok(t.button.length > 0 && t.text.endsWith("."), t.kind);
  }
  for (const c of FIXTURE_CASES) assert.match(c.code, /^XX-00\d\d$/);
});

test("i mesi dei dati finti si spostano verso oggi: marzo 2027 diventa il mese prima di oggi", () => {
  const now = new Date("2026-12-13T10:00:00Z");
  const shift = fixtureMonthShift(now);
  assert.equal(shift, -4);
  assert.equal(shiftMonth("2027-03", shift), "2026-11");
  assert.equal(shiftMonth("2027-01", shift), "2026-09");
  assert.equal(shiftDay("2027-01-31", -2), "2026-11-30", "il giorno resta, al più l'ultimo del mese");
  assert.equal(shiftDay("2027-04-03", shift), "2026-12-03");
  assert.equal(shiftInstant("2027-04-03T08:30:00.000Z", shift), "2026-12-03T08:30:00.000Z");
  assert.equal(fixtureMonthShift(new Date("2027-04-10T10:00:00Z")), 0);
  // Gli statement: misure, sintesi, progetti, PR e cambio; con meno use case quelli che mancano restano fuori.
  const all = valueFixtureStatements({ workspaceId: "0b5e0000-0000-4000-8000-000000000001", useCaseIds: FIXTURE_CASES.map((c) => c.useCaseId), now });
  const one = valueFixtureStatements({ workspaceId: "0b5e0000-0000-4000-8000-000000000001", useCaseIds: [FIXTURE_CASES[0].useCaseId], now });
  assert.ok(all.length > one.length && one.length > 0);
  assert.ok(all.every((s) => !/\$\{|undefined/.test(s.text)), "nessun segnaposto rimasto");
  assert.ok(one.every((s) => !s.params.includes(FIXTURE_CASES[1].useCaseId)), "il secondo caso non c'è");
});
