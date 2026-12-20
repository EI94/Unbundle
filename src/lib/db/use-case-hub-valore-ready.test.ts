import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { UcStatement } from "../uc/sql/statement.ts";
import type { IsoDate } from "../use-cases/types.ts";
import type { UcExecutor } from "./uc-executor.ts";
import { ESERCIZIO_PROBE_SQL } from "./use-case-hub-esercizio-ddl.ts";
import { VALORE_PROBE_SQL } from "./use-case-hub-valore-ddl.ts";
import { forgetValoreStoreReadyForTests, valoreStoreReady } from "./queries/use-case-valore-ready.ts";
import { costTodos, readProgramExercise } from "./queries/use-case-valore.ts";

// (B6b) Le sonde della 0046 e della 0045 nelle letture del valore misurato: la 0046 si ricorda quando è vera (le tabelle non
// spariscono: un ritorno indietro rimette il codice di prima), le due sonde partono insieme, chi non costruisce nessun caso
// della pagina non legge niente per `valore_costo`, e chi non usa le cifre (la board della mappatura, il pacchetto,
// `cardState` del MCP) non chiede il valore misurato. Esecutori finti: nessun database.

const WS = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const UC1 = "33333333-3333-4333-8333-333333333331";
const UC2 = "33333333-3333-4333-8333-333333333332";
const TODAY = "2027-04-10" as IsoDate;

type Kind = "valore" | "esercizio" | "lettura";
const kindOf = (text: string): Kind => (text.includes(VALORE_PROBE_SQL) ? "valore" : text.includes(ESERCIZIO_PROBE_SQL) ? "esercizio" : "lettura");

/** Un esecutore finto: risponde alle sonde, registra le istruzioni, per le letture righe vuote. */
function fakeExecutor(answer: { valore: boolean | Error; esercizio?: boolean }) {
  const seen: UcStatement[] = [];
  const executor: UcExecutor = {
    async batch(statements) {
      return statements.map((s) => {
        seen.push(s);
        const kind = kindOf(s.text);
        if (kind === "valore") {
          if (answer.valore instanceof Error) throw answer.valore;
          return [{ ready: answer.valore }];
        }
        if (kind === "esercizio") return [{ ready: answer.esercizio ?? true }];
        return [];
      });
    },
  };
  return { executor, seen, probes: () => seen.filter((s) => kindOf(s.text) === "valore").length };
}

test("la sonda della 0046 si ricorda quando è vera, per ogni esecutore; falsa o guasta si chiede di nuovo", async () => {
  forgetValoreStoreReadyForTests();
  const yes = fakeExecutor({ valore: true });
  assert.equal(await valoreStoreReady(yes.executor), true);
  assert.equal(await valoreStoreReady(yes.executor), true);
  assert.equal(yes.probes(), 1, "una sonda sola: la 0046 non sparisce");
  const no = fakeExecutor({ valore: false });
  assert.equal(await valoreStoreReady(no.executor), false);
  assert.equal(await valoreStoreReady(no.executor), false);
  assert.equal(no.probes(), 2, "falsa: il self-heal può arrivare, si chiede di nuovo");
  const broken = fakeExecutor({ valore: new Error("connessione persa") });
  assert.equal(await valoreStoreReady(broken.executor), false);
  assert.equal(await valoreStoreReady(broken.executor), false);
  assert.equal(broken.seen.length, 2);
  // Un altro esecutore è un altro database: la sua sonda è sua.
  const other = fakeExecutor({ valore: true });
  assert.equal(await valoreStoreReady(other.executor), true);
  assert.equal(other.probes(), 1);
  // Come un processo nuovo: le prove la fanno dimenticare.
  forgetValoreStoreReadyForTests();
  assert.equal(await valoreStoreReady(yes.executor), true);
  assert.equal(yes.probes(), 2);
});

test("il «Programma» chiede la 0046 e la 0045 insieme: la seconda sonda non aspetta la prima", async () => {
  forgetValoreStoreReadyForTests();
  const order: string[] = [];
  let open!: () => void;
  const gate = new Promise<void>((resolve) => (open = resolve));
  const executor: UcExecutor = {
    async batch(statements) {
      const kind = kindOf(statements[0].text);
      order.push(kind);
      if (kind !== "lettura") await gate;
      return statements.map((s) => (kindOf(s.text) === "lettura" ? [] : [{ ready: true }]));
    },
  };
  const read = readProgramExercise(executor, WS, [UC1], TODAY);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual([...order].sort(), ["esercizio", "valore"], "le due sonde sono partite");
  open();
  assert.ok(await read);
  assert.deepEqual(order.slice(2), ["lettura"], "poi una lettura sola");
});

test("`valore_costo`: chi non costruisce nessun caso della pagina non ne è responsabile, e non si legge niente", async () => {
  forgetValoreStoreReadyForTests();
  const input = { workspaceId: WS, userId: USER, cases: [{ useCaseId: UC1, caseId: UC1, code: "XX-0001" }, { useCaseId: UC2, caseId: UC2, code: "XX-0002" }], lsDomains: [], now: new Date("2027-04-10T10:00:00Z") };
  const none = fakeExecutor({ valore: true });
  assert.deepEqual(await costTodos(none.executor, { ...input, builderOf: new Set() }), []);
  assert.deepEqual(none.seen, [], "né le sonde né la lettura dei responsabili");
  // Chi costruisce: la lettura dei responsabili solo sui casi che costruisce (il responsabile del caso costruisce sempre).
  const builder = fakeExecutor({ valore: true });
  assert.deepEqual(await costTodos(builder.executor, { ...input, builderOf: new Set([UC2.toUpperCase()]) }), []);
  const lead = builder.seen.find((s) => /m\.role = 'ls_lead'/.test(s.text));
  assert.ok(lead, "la lettura dei responsabili");
  assert.deepEqual(lead.params.find(Array.isArray), [UC2]);
});

test("chi non usa le cifre non chiede il valore misurato: la board della mappatura, il pacchetto, `cardState` del MCP", () => {
  const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");
  assert.match(read("src/lib/mappatura/use-case-links.ts"), /listHubItems\(workspaceId, viewer, \{ measured: false \}\)/);
  assert.match(read("src/lib/actions/use-case-factory.ts"), /getUseCaseDetail\(target\.workspaceId, target\.useCaseId, viewer, \{ measured: false \}\)/);
  const mcp = read("src/lib/use-cases/mcp/app-deps.ts");
  const cardState = mcp.slice(mcp.indexOf("async cardState("), mcp.indexOf("async cardState(") + 400);
  assert.match(cardState, /getUseCaseDetail\(workspaceId, useCaseId, viewer, \{ measured: false \}\)/);
  // Le letture che mostrano le cifre restano con il valore misurato.
  assert.match(mcp, /detail: \(workspaceId, useCaseId, viewer\) => getUseCaseDetail\(workspaceId, useCaseId, viewer\),/);
  assert.match(mcp, /listItems: \(workspaceId, viewer\) => listHubItems\(workspaceId, viewer\),/);
});
