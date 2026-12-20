// «Da fare per te» della pagina «Agent Factory» con le voci della 8.3b (il contratto in RILASCIO-8.3b-CONTRATTO.md §2 e §B4),
// sui dati finti della 8.3b (`valore/fixtures.ts`): le voci `valore_*` di B2 (la misura, il referente), B3 (il costo) e B5
// («migliora») arrivano già scritte; la pagina mette il loro verbo breve nella riga e nel pulsante pieno, la frase della
// specifica nel «?» e il codice del caso in grigio, e tiene il loro link dentro il workspace. Router e azioni finti; dati
// inventati.
import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { installAppModules } from "../../lib/ai/claude-test-kit.ts";
import type { FactoryCaseRow, FactoryTodo } from "../../lib/db/queries/use-case-factory-line.ts";
import { findHubForbiddenIn } from "../../lib/use-cases/copy-guard.ts";
import type { Station } from "../../lib/use-cases/factory/line.ts";
import type { ValueTodo } from "../../lib/use-cases/valore/contract.ts";
import { FIXTURE_CASES, FIXTURE_FAMILY_REPO, FIXTURE_VALUE_TODOS, FIXTURE_WORKSPACE_ID } from "../../lib/use-cases/valore/fixtures.ts";
import { enableTsxImports } from "../use-cases/detail/referent/tsx-test-loader.ts";
import { factoryScreenModel, factoryTodoView, type FactoryScreenModel } from "./factory-view.ts";

const stubAction = (name: string) => `export async function ${name}() { return { ok: false, code: "permesso_negato", message: "no" }; }`;
await installAppModules({
  "next/navigation": `export function useRouter() { return { push() {}, refresh() {}, replace() {} }; }
    export function usePathname() { return "/"; }
    export function useSearchParams() { return new URLSearchParams(); }`,
  sonner: `export const toast = Object.assign(() => {}, { success() {}, error() {} });`,
  "@/lib/actions/ci-keys": ["createCiKeyAction", "rotateCiKeyAction", "revokeCiKeyAction"].map(stubAction).join("\n"),
  "@/lib/actions/use-case-workspace-team": ["addBuilderAction", "removeBuilderAction", "inviteCaseOnlyAction", "resendCaseOnlyInviteAction", "revokeCaseOnlyInviteAction"].map(stubAction).join("\n"),
  "@/lib/actions/workspace-collaboration": ["createWorkspaceInvitationAction"].map(stubAction).join("\n"),
});
await enableTsxImports();
const { FactoryScreen } = await import("./factory-screen.tsx");

const WS = FIXTURE_WORKSPACE_ID;
const NOW = new Date("2027-04-10T10:00:00.000Z");

const readable = (html: string) => html.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
const visible = (html: string) =>
  html
    .replace(/<span [^>]*class="sr-only"[^>]*>[\s\S]*?<\/span>/g, " ")
    .split(/<[^>]+>/)
    .map((p) => p.trim())
    .filter(Boolean);
function filledButtons(html: string): string[] {
  return [...html.matchAll(/<(?:a|button)\b[^>]*>/g)]
    .map(([tag]) => tag)
    .filter((tag) => tag.includes('data-slot="button"') && (/class="([^"]*)"/.exec(tag)?.[1].split(/\s+/) ?? []).includes("bg-primary"));
}

/** I casi dei dati finti come righe della pagina, tutti nella stessa famiglia. */
const CASES: FactoryCaseRow[] = FIXTURE_CASES.map((c) => ({
  useCaseId: c.useCaseId,
  caseId: c.caseId,
  code: c.code,
  title: c.title,
  station: c.station as Station,
  nextStep: "Tutto in ordine",
  tasks: { total: 0, open: 0, inProgress: 0, inReview: 0, done: 0, cancelled: 0 },
  sessions: { count: 0, tokens: 0, costUsd: 0, lastAt: null },
  prs: { open: 0, merged: 0, medianDays: null, costPerPrUsd: null, tokensPerPr: null },
  repo: FIXTURE_FAMILY_REPO,
  mine: true,
  evals: null,
  benches: [],
}));

/** Una voce `valore_*` come la mette `loadFactoryOverview` in «Da fare per te»: il verbo e il link del produttore. */
const valueTodo = (t: ValueTodo): FactoryTodo => {
  const c = CASES.find((x) => x.useCaseId === t.useCaseId)!;
  return { kind: t.kind, useCaseId: c.useCaseId, caseId: c.caseId, code: c.code, text: t.text, button: t.button, path: t.href, ...(t.count ? { count: t.count } : {}) };
};

function model(todos: FactoryTodo[] = FIXTURE_VALUE_TODOS.map(valueTodo), manager = true): FactoryScreenModel {
  return factoryScreenModel({
    workspaceId: WS,
    manager,
    overview: { cases: CASES, families: [{ repo: FIXTURE_FAMILY_REPO, templateVersion: "1.13.0", commonVersion: null, cases: CASES }], todos, queue: [] },
    ciTodos: [],
    palette: null,
    station: null,
    clientName: "Cliente di prova",
    now: NOW,
  });
}

test("«Da fare per te» con le voci della 8.3b: il verbo breve del produttore, il codice in grigio, la frase della specifica nel «?»", () => {
  const views = FIXTURE_VALUE_TODOS.map((t, i) => factoryTodoView(WS, valueTodo(t), i, "Cliente di prova"));
  assert.deepEqual(
    views.map((v) => [v.kind, v.row, v.button, v.code]),
    [
      ["valore_misura", "Chiedi di nuovo la misura", "Chiedi di nuovo la misura", "XX-0014"],
      ["valore_referente", "Indica il referente", "Indica il referente", "XX-0013"],
      ["valore_costo", "Rivedi il progetto", "Rivedi il progetto", "XX-0012"],
      ["valore_migliora", "Lancia «migliora»", "Lancia «migliora»", "XX-0014"],
    ],
  );
  // La frase della specifica, senza il codice del caso (sta in grigio), va nel «?»; il link è quello del produttore.
  assert.deepEqual(views.map((v) => v.why), FIXTURE_VALUE_TODOS.map((t) => t.text));
  assert.deepEqual(views.map((v) => v.href), FIXTURE_VALUE_TODOS.map((t) => t.href));
  assert.ok(views.every((v) => !v.external && !v.samePage && v.panel === null), "dentro Unbundle, in un'altra pagina");
  // Senza il verbo, la frase intera.
  const bare = factoryTodoView(WS, { ...valueTodo(FIXTURE_VALUE_TODOS[1]), button: undefined }, 0, "");
  assert.deepEqual([bare.row, bare.button], [FIXTURE_VALUE_TODOS[1].text, FIXTURE_VALUE_TODOS[1].text]);
  // L'ordine: la misura, il referente e il costo da decidere; «migliora» da migliorare, dopo.
  assert.deepEqual(model().todos.map((t) => t.kind), ["valore_misura", "valore_referente", "valore_costo", "valore_migliora"]);
  assert.deepEqual(model([...FIXTURE_VALUE_TODOS].reverse().map(valueTodo)).todos.map((t) => t.kind), ["valore_costo", "valore_referente", "valore_misura", "valore_migliora"]);
});

test("un link di una voce `valore_*` fuori dal workspace non passa: la voce porta alla costruzione del suo caso", () => {
  const misura = valueTodo(FIXTURE_VALUE_TODOS[0]);
  const fallback = `/dashboard/${WS}/casi-duso/${misura.caseId}/costruzione`;
  for (const path of [
    "https://esempio.test/fuori",
    "//esempio.test/fuori",
    `/dashboard/00000000-0000-4000-8000-000000000999/use-cases/${misura.useCaseId}`,
    `/dashboard/${WS}/../altro/use-cases`,
    `/dashboard/${WS}/%2e%2e/altro`,
    `/dashboard/${WS}/use-cases/x y`,
    `/dashboard/${WS}`,
    "",
  ]) {
    assert.equal(factoryTodoView(WS, { ...misura, path }, 0, "").href, fallback, path);
  }
  assert.equal(factoryTodoView(WS, misura, 0, "").href, FIXTURE_VALUE_TODOS[0].href);
});

test("la pagina: la prima voce `valore_*` è il pulsante pieno, con il link del produttore", () => {
  const html = readable(renderToStaticMarkup(createElement(FactoryScreen, { model: model(undefined, false), initialPanel: null, builders: null, ciRows: {} })));
  const filled = filledButtons(html);
  assert.equal(filled.length, 1);
  assert.ok(filled[0].includes(`href="${FIXTURE_VALUE_TODOS[0].href}"`), filled[0]);
  assert.match(html, /data-action="next-step"[^>]*>[\s\S]*?Chiedi di nuovo la misura</);
  assert.match(html, /<p data-slot="next-step-code"[^>]*>XX-0014<\/p>/);
  // Sotto, le altre tre voci con il loro verbo.
  const perTe = /<section aria-labelledby="per-te"[\s\S]*?<\/section>/.exec(html)?.[0] ?? "";
  assert.deepEqual([...perTe.matchAll(/data-todo="([^"]+)"/g)].map((m) => m[1]), ["valore_referente", "valore_costo", "valore_migliora"]);
  assert.doesNotMatch(html, /fabbrica/i);
  assert.deepEqual(findHubForbiddenIn(visible(html), "area"), []);
});
