import test, { before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as nodeModule from "node:module";
import { enableTsxImports } from "../../use-cases/detail/referent/tsx-test-loader.ts";
import { MEMBER_BUILDS_LABEL, MEMBER_BUILDS_REMOVE_TEXT, type MemberView } from "../../../lib/uc/views/people.ts";

// (8.0c) Il team del dossier: la riga «Osservatore» di chi costruisce il caso da fuori Lateral Space (una concessione di
// «Chi costruisce» che lo copre) dice «Osservatore · costruisce»; quella di un osservatore qualunque no.
// RILASCIO-8.0c-ESTERNI.md §4.4 e §11.

type ResolveResult = { url: string; shortCircuit?: boolean };
const { registerHooks } = nodeModule as unknown as {
  registerHooks(hooks: { resolve?(specifier: string, context: object, nextResolve: (specifier: string, context: object) => ResolveResult): ResolveResult }): void;
};

let render: (members: MemberView[], builderIds: string[]) => string;

before(async () => {
  await enableTsxImports();
  // Le azioni del server non servono a disegnare il pannello.
  const actions = `data:text/javascript,${encodeURIComponent("export async function addMemberAction() {}\nexport async function removeMemberAction() {}")}`;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      return specifier === "@/lib/actions/uc-cases" ? { url: actions, shortCircuit: true } : nextResolve(specifier, context);
    },
  });
  const react = await import("react");
  const { renderToStaticMarkup } = (await import("react-dom/server")) as unknown as { renderToStaticMarkup: (element: unknown) => string };
  const { MembersPanel } = await import("./members-panel.tsx");
  render = (members, builderIds) =>
    renderToStaticMarkup(react.createElement(MembersPanel, { workspaceId: "ws", caseId: "caso", members, candidates: [], canManage: true, builderIds }));
});

const member = (userId: string, name: string, roles: MemberView["roles"]): MemberView => ({ userId, name, email: null, isLateralSpace: false, roles, personalZone: "no", grantProposedBy: null });
const E = "11111111-1111-4111-8111-111111111111";
const P = "22222222-2222-4222-8222-222222222222";

test("«Osservatore · costruisce» solo per chi ha una concessione che copre il caso", () => {
  const html = render([member(E, "Ettore Esterno", ["osservatore"]), member(P, "Paola Prova", ["osservatore"])], [E.toUpperCase()]);
  assert.equal(html.split(MEMBER_BUILDS_LABEL).length - 1, 1, "una riga sola");
  assert.match(html, /Ettore Esterno[\s\S]*Osservatore · costruisce/);
  assert.match(html, /Paola Prova[\s\S]*>Osservatore</);
  assert.ok(!render([member(E, "Ettore Esterno", ["osservatore"])], []).includes(MEMBER_BUILDS_LABEL), "senza concessione, osservatore e basta");
});

test("i testi del pannello sono quelli della specifica", () => {
  assert.equal(MEMBER_BUILDS_LABEL, "Osservatore · costruisce");
  // (Rilascio 10, §4) A schermo «realizzazione», mai «caso».
  assert.equal(MEMBER_BUILDS_REMOVE_TEXT, "Non costruirà più questa realizzazione: i compiti che ha qui tornano da prendere. Per tutte: Agent Factory › Chi costruisce.");
});

test("la conferma di «Togli» la sceglie removeRoleConfirmText, con i ruoli della persona: dice quando lascia i compiti", () => {
  const source = readFileSync(new URL("./members-panel.tsx", import.meta.url), "utf8");
  // (8.0d-2) Prima la riga di «Solo questo use case» (esce dal caso e, senza altri casi, dal workspace), poi la regola di prima.
  assert.match(
    source,
    /caseOnlyRow\(member, role\) \? caseOnlyRemoveRoleText\(caseOnlyOf\.get\(member\.userId\.toLowerCase\(\)\) \?\? false\) : removeRoleConfirmText\(member\.roles, role, builds\(member, role\)\)/,
  );
  assert.match(source, /<DialogDescription>\s*\{removeText\(removing\.member, removing\.role\)\}\s*<\/DialogDescription>/);
  assert.doesNotMatch(source, /Smette subito/, "nessun testo di conferma scritto nel pannello");
});

// ─── (8.0d-2) «Solo questo use case» nel team del dossier ─────────────

test("(8.0d-2) la riga di «Solo questo use case»: «Osservatore · costruisce · solo questo use case»; togliere la riga dice dove esce", async () => {
  const people = await import("../../../lib/uc/views/people.ts");
  const react = await import("react");
  const { renderToStaticMarkup } = (await import("react-dom/server")) as unknown as { renderToStaticMarkup: (element: unknown) => string };
  const { MembersPanel } = await import("./members-panel.tsx");
  const html = renderToStaticMarkup(
    react.createElement(MembersPanel, {
      workspaceId: "ws",
      caseId: "caso",
      members: [member(E, "Ettore Esterno", ["osservatore"]), member(P, "Paola Prova", ["osservatore"])],
      candidates: [],
      canManage: true,
      builderIds: [E, P],
      caseOnlyMembers: [{ userId: E.toUpperCase(), otherCases: false }],
    }),
  );
  assert.match(html, /Ettore Esterno[\s\S]*Osservatore · costruisce · solo questo use case/);
  assert.match(html, /Paola Prova[\s\S]*>Osservatore · costruisce</, "chi costruisce da fuori nella 8.0c come prima");
  assert.equal(people.MEMBER_CASE_ONLY_LABEL, "Osservatore · costruisce · solo questo use case");
  assert.equal(people.caseOnlyRemoveRoleText(false), "Esce anche dal workspace: lavorava solo a questo use case.");
  assert.match(people.caseOnlyRemoveRoleText(true), /^Esce da questo use case: i compiti che ha qui tornano da prendere\./);
  assert.equal(people.MEMBER_CASE_ONLY_ROLE_TEXT, "Lavora solo a questo use case: nel team resta osservatore.");
});

test("(8.0d-2) «Aggiungi una persona»: a «Solo questo use case» solo l'osservatore; `?aggiungi=` apre il dialogo solo su di lui e solo a chi gestisce", async () => {
  const people = await import("../../../lib/uc/views/people.ts");
  assert.deepEqual(people.caseOnlyRoleChoices(new Set()), [{ role: "osservatore", disabled: false }]);
  assert.deepEqual(people.caseOnlyRoleChoices(new Set(["osservatore"] as const)), []);
  const candidates = [
    { userId: E, name: "Ettore Esterno", isLateralSpace: false, caseOnly: true },
    { userId: P, name: "Paola Prova", isLateralSpace: false },
  ];
  assert.equal(people.caseOnlyAddStart(candidates, E.toUpperCase(), true)?.userId, E);
  assert.equal(people.caseOnlyAddStart(candidates, P, true), null, "un collaboratore non si apre dal parametro");
  assert.equal(people.caseOnlyAddStart(candidates, E, false), null, "chi non gestisce il team: niente");
  assert.equal(people.caseOnlyAddStart(candidates, "non-uno-uuid", true), null);
  const source = readFileSync(new URL("./members-panel.tsx", import.meta.url), "utf8");
  assert.match(source, /candidate\.caseOnly \? caseOnlyRoleChoices\(held\) : roleChoicesFor\(/);
  assert.match(source, /\{ label: CASE_ONLY_CANDIDATES_LABEL, options: sorted\.filter\(\(c\) => c\.caseOnly\)/);
});

