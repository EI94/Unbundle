import test from "node:test";
import assert from "node:assert/strict";
import { newCiKey } from "../ci/keys.ts";
import { CLI_TOKEN_PREFIX } from "../cli/codes.ts";
import {
  AGENT_KEY_DAYS,
  AGENT_KEY_PREFIX,
  agentKeyCandidates,
  agentKeyDisplayPrefix,
  agentKeyFromAuthorization,
  agentKeyState,
  agentKeyTodo,
  agentRotateRefusal,
  agentRotationPending,
  agentRunsUrl,
  hashAgentKey,
  isAgentKey,
  newAgentKey,
  type AgentKeyRow,
} from "./keys.ts";

// La chiave dell'agente (rilascio 8.3a, A0; RILASCIO-8.3a-CONTRATTO.md §2): del caso, di sola scrittura, come la chiave della
// CI (8.2b): 180 giorni, rotazione con la vecchia al più 7 giorni, al massimo due vive, revoca a mano o se esposta. Mai la
// chiave in chiaro fuori dalla creazione: le prove la generano e non la stampano.

const NOW = new Date("2027-03-12T10:00:00.000Z");
const days = (n: number) => new Date(NOW.getTime() + n * 86_400_000);
let seq = 0;
function key(o: Partial<AgentKeyRow> = {}): AgentKeyRow {
  seq += 1;
  return { id: `k${String(seq).padStart(3, "0")}`, prefix: "ub_run_ab12", createdAt: days(-10), expiresAt: days(170), lastUsedAt: null, revokedAt: null, revokedReason: null, replacesKeyId: null, ...o };
}

test("la chiave: `ub_run_` e 32 byte casuali; l'impronta SHA-256; il prefisso da mostrare; solo dall'intestazione", () => {
  const k = newAgentKey();
  assert.ok(k.startsWith(AGENT_KEY_PREFIX) && isAgentKey(k));
  assert.notEqual(newAgentKey(), k, "mai la stessa");
  assert.match(hashAgentKey(k), /^[0-9a-f]{64}$/);
  assert.notEqual(hashAgentKey(k), k);
  assert.equal(agentKeyDisplayPrefix(k), k.slice(0, 11));
  assert.equal(agentKeyFromAuthorization(`Bearer ${k}`), k);
  // Un token della CLI o una chiave della CI non entrano: prefisso e tabella suoi.
  assert.equal(agentKeyFromAuthorization(`Bearer ${newCiKey()}`), null);
  assert.equal(agentKeyFromAuthorization(`Bearer ${CLI_TOKEN_PREFIX}${"a".repeat(43)}`), null);
  assert.equal(agentKeyFromAuthorization(null), null);
  assert.equal(agentKeyFromAuthorization(`Basic ${k}`), null);
  assert.equal(isAgentKey(`${AGENT_KEY_PREFIX}corta`), false);
  assert.deepEqual(agentKeyCandidates([k, k, newCiKey()]), [k]);
  assert.equal(AGENT_KEY_DAYS, 180);
  assert.equal(agentRunsUrl("https://app.test/"), "https://app.test/api/agente/esecuzioni");
});

test("lo stato: non collegata, mai usata, usata, in scadenza, rotazione, scaduta, bloccata", () => {
  assert.deepEqual(agentKeyState([], NOW), { kind: "non_collegata" });
  assert.deepEqual(agentKeyState([], NOW, false), { kind: "non_disponibile" });
  const fresh = key();
  assert.equal(agentKeyState([fresh], NOW).kind, "mai_usata");
  assert.equal(agentKeyState([key({ lastUsedAt: days(-1) })], NOW).kind, "usata");
  assert.equal(agentKeyState([key({ expiresAt: days(10), lastUsedAt: days(-1) })], NOW).kind, "in_scadenza");
  const old = key({ createdAt: days(-170), expiresAt: days(10), lastUsedAt: days(-1) });
  const next = key({ createdAt: days(-1), replacesKeyId: old.id });
  const rotation = agentKeyState([old, next], NOW);
  assert.ok(rotation.kind === "rotazione" && rotation.fresh.id === next.id && rotation.old.id === old.id);
  assert.equal(agentKeyState([key({ expiresAt: days(-1) })], NOW).kind, "scaduta");
  assert.equal(agentKeyState([key({ revokedAt: days(-1), revokedReason: "esposta" })], NOW).kind, "bloccata");
  assert.equal(agentKeyState([key({ revokedAt: days(-1), revokedReason: "a_mano" })], NOW).kind, "non_collegata", "revocata a mano: da collegare di nuovo");
});

test("la rotazione: una sola alla volta; la vecchia resta finché la nuova non si usa", () => {
  const live = key({ lastUsedAt: days(-1) });
  assert.equal(agentRotateRefusal([live], NOW), null);
  assert.equal(agentRotateRefusal([], NOW), "nessuna_chiave");
  assert.equal(agentRotateRefusal([key({ revokedAt: days(-2), revokedReason: "a_mano" })], NOW), "nessuna_chiave");
  const next = key({ replacesKeyId: live.id, createdAt: days(0) });
  assert.equal(agentRotationPending([live, next], NOW), true);
  assert.equal(agentRotateRefusal([live, next], NOW), "rotazione_in_corso");
  // La nuova usata: la vecchia è revocata `ruotata` (dall'SQL) e la rotazione è finita.
  const used = { ...next, lastUsedAt: days(0) };
  const rotated = { ...live, revokedAt: days(0), revokedReason: "ruotata" as const };
  assert.equal(agentRotationPending([rotated, used], NOW), false);
  assert.equal(agentRotateRefusal([rotated, used], NOW), null);
});

test("«Da fare per te» della chiave: collegarla dal collaudo in poi, ruotarla entro 14 giorni, rinnovarla scaduta o bloccata", () => {
  assert.equal(agentKeyTodo({ kind: "non_collegata" }, { inTrial: true }), "collega");
  assert.equal(agentKeyTodo({ kind: "non_collegata" }, { inTrial: false }), null, "prima del collaudo non serve");
  assert.equal(agentKeyTodo(agentKeyState([key({ expiresAt: days(5) })], NOW), { inTrial: true }), "ruota");
  assert.equal(agentKeyTodo(agentKeyState([key({ expiresAt: days(-1) })], NOW), { inTrial: false }), "rinnova");
  assert.equal(agentKeyTodo(agentKeyState([key({ revokedAt: days(-1), revokedReason: "esposta" })], NOW), { inTrial: true }), "rinnova");
  assert.equal(agentKeyTodo(agentKeyState([key({ lastUsedAt: days(-1) })], NOW), { inTrial: true }), null);
  assert.equal(agentKeyTodo({ kind: "non_disponibile" }, { inTrial: true }), null);
});
