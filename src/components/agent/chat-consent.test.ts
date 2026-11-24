import test from "node:test";
import assert from "node:assert/strict";
import { installAppModules } from "../../lib/ai/claude-test-kit.ts";
import { CONTEXT_TEXT } from "../../lib/context/text.ts";
import type { AiConsentNoticeData } from "../../lib/db/queries/context-consent.ts";
import { enableTsxImports } from "../use-cases/detail/referent/tsx-test-loader.ts";
import { CONSENT_OK, chatConsentFrom, chatConsentPath, isConsentError, loadChatConsent } from "./chat-consent.ts";

// (Rilascio 9a, RILASCIO-9a-COSTRUZIONE.md §6.3) L'ok ai sub-responsabili nella chat di Discovery e di mappatura: la
// rotta che lo dice (`GET /api/context/<ws>/consent`), come la chat la chiede e legge la risposta, e l'avviso calmo dopo
// un caricamento senza l'ok. (Rilascio 10, ondata 8) La vecchia chat (`ChatInterface`) non c'è più: la chat che usa
// questi pezzi ha i suoi test (src/components/mappatura/companion/companion.test.ts).

type State = {
  actor: { ok: true; actor: Record<string, unknown> } | { ok: false; status: 401 | 404 };
  notice: AiConsentNoticeData | null;
  asked: unknown[];
};
const state: State = { actor: { ok: false, status: 401 }, notice: null, asked: [] };
(globalThis as { __consentProva?: State }).__consentProva = state;

await installAppModules({
  "@/lib/context/server/actor": `export async function contextActorFromSession() { return globalThis.__consentProva.actor; }`,
  "@/lib/db/queries/context-consent": `export async function loadAiConsentNotice(input) { globalThis.__consentProva.asked.push(input); return globalThis.__consentProva.notice; }`,
});
await enableTsxImports();
const { GET } = await import("../../app/api/context/[workspaceId]/consent/route.ts");
const { uploadedNotice } = await import("../dashboard/document-upload.tsx");

const WS = "8a6f3c2e-1b4d-4e5f-9a7b-0c1d2e3f4a5b";
const NOTICE: AiConsentNoticeData = {
  workspaceId: WS,
  companyName: "Cliente di prova",
  declarer: "lateral_space",
  listVersion: "2026-10",
  statement: "Lateral Space registra l'ok per conto del cliente di prova.",
  suppliers: ["Anthropic"],
  buttonLabel: "Registra l'ok di Cliente di prova",
  settingsHref: `/dashboard/${WS}/settings#sub-responsabili`,
};

// ─── La rotta ────────────────────────────────────────────────────────

async function ask() {
  const response = await GET(new Request(`http://localhost/api/context/${WS}/consent`), { params: Promise.resolve({ workspaceId: WS }) });
  return { status: response.status, body: (await response.json()) as Record<string, unknown>, cache: response.headers.get("cache-control") };
}

test("la rotta dell'ok: 401 senza sessione, 404 senza accesso o per chi segue solo un corso; mai in cache", async () => {
  state.actor = { ok: false, status: 401 };
  assert.deepEqual(await ask(), { status: 401, body: { error: "non_autorizzato", message: CONTEXT_TEXT.errors.denied }, cache: "no-store" });
  state.actor = { ok: false, status: 404 };
  assert.deepEqual(await ask(), { status: 404, body: { error: "non_trovato", message: CONTEXT_TEXT.errors.notFound }, cache: "no-store" });
  state.actor = { ok: true, actor: { workspaceId: WS, userId: "persona-1", role: "learner", isLateralSpace: false, channel: "web" } };
  assert.equal((await ask()).status, 404);
});

test("la rotta dell'ok: { ok: true } con l'ok; senza, l'avviso per chi guarda", async () => {
  state.actor = { ok: true, actor: { workspaceId: WS, userId: "persona-1", role: "contributor", isLateralSpace: false, channel: "web" } };
  state.asked = [];
  state.notice = null;
  assert.deepEqual(await ask(), { status: 200, body: { ok: true }, cache: "no-store" });
  state.notice = NOTICE;
  assert.deepEqual((await ask()).body, { ok: false, notice: NOTICE });
  assert.deepEqual(state.asked[0], { workspaceId: WS, userId: "persona-1", role: "contributor" });
});

// ─── La chat ─────────────────────────────────────────────────────────

test("dopo l'ok la chat richiede l'ok e passa dall'avviso al campo", async () => {
  const replies = [{ ok: false, notice: NOTICE }, { ok: true }];
  const asked: string[] = [];
  const fetchImpl = async (input: string) => {
    asked.push(input);
    return Response.json(replies.shift());
  };
  const before = await loadChatConsent(WS, fetchImpl);
  assert.equal(before.state, "missing");
  const after = await loadChatConsent(WS, fetchImpl);
  assert.deepEqual(after, CONSENT_OK);
  assert.deepEqual(asked, [chatConsentPath(WS), chatConsentPath(WS)]);
});

test("la risposta della rotta: solo un avviso ben fatto ferma il campo; errori e reti che non rispondono lasciano scrivere", async () => {
  assert.deepEqual(chatConsentFrom(200, { ok: false, notice: NOTICE }), { state: "missing", notice: NOTICE });
  assert.deepEqual(chatConsentFrom(200, { ok: true }), CONSENT_OK);
  assert.deepEqual(chatConsentFrom(200, { ok: false, notice: { workspaceId: WS } }), CONSENT_OK);
  assert.deepEqual(chatConsentFrom(404, { ok: false, notice: NOTICE }), CONSENT_OK);
  assert.deepEqual(await loadChatConsent(WS, async () => { throw new Error("rete"); }), CONSENT_OK);
  assert.equal(chatConsentPath("ws/1"), "/api/context/ws%2F1/consent");
});

test("un 403 della rotta della chat senza l'ok si riconosce; gli altri errori no", () => {
  assert.equal(isConsentError(new Error(JSON.stringify({ error: "ok_fornitori_mancante", message: "Serve l'ok ai fornitori di AI" }))), true);
  assert.equal(isConsentError(new Error("Failed to fetch")), false);
});

// ─── Dopo un caricamento ─────────────────────────────────────────────

test("un documento caricato senza l'ok: l'avviso calmo e «Apri» verso Impostazioni; con l'ok il messaggio di sempre", () => {
  assert.deepEqual(uploadedNotice({ fileName: "verbale.docx", ai: "ok_mancante" }, WS), {
    text: CONTEXT_TEXT.documents.savedNoConsent,
    action: { label: CONTEXT_TEXT.documents.openSettings, href: `/dashboard/${WS}/settings#sub-responsabili` },
  });
  assert.deepEqual(uploadedNotice({ fileName: "verbale.docx", ai: "ok" }, WS), { text: "verbale.docx caricato e analizzato", action: null });
});
