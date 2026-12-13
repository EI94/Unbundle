import test from "node:test";
import assert from "node:assert/strict";
import { parseMeasureAnswer, parseMeasureMonth } from "./inputs.ts";

// I corpi della misura del mese (B2, il contratto §B2): solo tocchi e numeri, un oggetto stretto, il campo e la regola nel
// rifiuto (in italiano, da mostrare com'è).

const base = { mese: "2027-03", beneficio: "preparare_risposta" };
const refusal = (body: unknown) => {
  const r = parseMeasureAnswer(body);
  assert.equal(r.ok, false, JSON.stringify(body));
  return r.ok ? null : { field: r.field, message: r.message };
};

test("le risposte: «Sì» (con i minuti la prima volta), «Di meno», «Di più», «Non so», la cifra in euro", () => {
  assert.deepEqual(parseMeasureAnswer({ ...base, risposta: "si" }), { ok: true, value: { ...base, risposta: "si" } });
  assert.deepEqual(parseMeasureAnswer({ ...base, risposta: "si", minutiAdesso: 6 }), { ok: true, value: { ...base, risposta: "si", minutiAdesso: 6 } });
  assert.deepEqual(parseMeasureAnswer({ ...base, risposta: "si", minutiAdesso: null }), { ok: true, value: { ...base, risposta: "si" } });
  assert.deepEqual(parseMeasureAnswer({ ...base, risposta: "meno", lavoro: 2800 }), { ok: true, value: { ...base, risposta: "meno", lavoro: 2800 } });
  assert.deepEqual(parseMeasureAnswer({ ...base, risposta: "piu", minutiAdesso: 4.256 }), { ok: true, value: { ...base, risposta: "piu", minutiAdesso: 4.26 } }, "due decimali, come la colonna");
  assert.deepEqual(parseMeasureAnswer({ ...base, risposta: "meno", lavoro: 0, minutiAdesso: 0 }), { ok: true, value: { ...base, risposta: "meno", lavoro: 0, minutiAdesso: 0 } });
  assert.deepEqual(parseMeasureAnswer({ ...base, risposta: "non_so" }), { ok: true, value: { ...base, risposta: "non_so" } });
  assert.deepEqual(parseMeasureAnswer({ mese: "2027-03", beneficio: "margine", risposta: "euro", euro: 1200.005 }), { ok: true, value: { mese: "2027-03", beneficio: "margine", risposta: "euro", euro: 1200.01 } });
});

test("i rifiuti dicono il campo e la regola: un oggetto stretto, il mese, la voce, i numeri nei limiti", () => {
  assert.deepEqual(refusal(null)?.field, "risposta");
  assert.deepEqual(refusal([])?.field, "risposta");
  assert.deepEqual(refusal({ ...base, risposta: "forse" })?.field, "risposta");
  assert.deepEqual(refusal({ ...base })?.field, "risposta");
  // Un campo fuori elenco, o che non serve con quella risposta, è un errore: mai testo libero.
  assert.deepEqual(refusal({ ...base, risposta: "si", nota: "va bene" }), { field: "nota", message: "nota: questo campo non serve con questa risposta." });
  assert.deepEqual(refusal({ ...base, risposta: "non_so", lavoro: 3 })?.field, "lavoro");
  assert.deepEqual(refusal({ ...base, risposta: "si", lavoro: 3 })?.field, "lavoro");
  assert.deepEqual(refusal({ ...base, risposta: "euro", euro: 3, minutiAdesso: 1 })?.field, "minutiAdesso");
  assert.deepEqual(refusal({ ...base, risposta: "si", "<script>": 1 })?.field, "risposta", "il nome di un campo strano non torna com'è");
  assert.deepEqual(refusal({ ...base, mese: "2027-3", risposta: "si" }), { field: "mese", message: "mese: il mese della misura, AAAA-MM." });
  assert.deepEqual(refusal({ ...base, mese: "2027-13", risposta: "si" })?.field, "mese");
  assert.deepEqual(refusal({ mese: "2027-03", beneficio: "-x", risposta: "si" })?.field, "beneficio");
  assert.deepEqual(refusal({ mese: "2027-03", beneficio: 7, risposta: "si" })?.field, "beneficio");
  // I numeri: il lavoro intero, i minuti e gli euro nei limiti; mai stringhe.
  assert.deepEqual(refusal({ ...base, risposta: "meno", lavoro: 2.5 }), { field: "lavoro", message: "lavoro: un numero intero, da 0 a 100.000.000." });
  assert.deepEqual(refusal({ ...base, risposta: "meno", lavoro: 100_000_001 })?.field, "lavoro");
  assert.deepEqual(refusal({ ...base, risposta: "meno", lavoro: "2800" })?.field, "lavoro");
  assert.deepEqual(refusal({ ...base, risposta: "meno", minutiAdesso: -1 }), { field: "minutiAdesso", message: "minutiAdesso: i minuti, da 0 a 100.000." });
  assert.deepEqual(refusal({ ...base, risposta: "si", minutiAdesso: 100_001 })?.field, "minutiAdesso");
  assert.deepEqual(refusal({ ...base, risposta: "si", minutiAdesso: Number.POSITIVE_INFINITY })?.field, "minutiAdesso");
  assert.deepEqual(refusal({ ...base, risposta: "euro" }), { field: "euro", message: "euro: la cifra in euro, da 0 a 1.000.000.000." });
  assert.deepEqual(refusal({ ...base, risposta: "euro", euro: 1_000_000_001 })?.field, "euro");
  // «Di meno» o «Di più» senza numeri.
  assert.deepEqual(refusal({ ...base, risposta: "piu" }), { field: "lavoro", message: "lavoro: con «Di meno» o «Di più» servono il lavoro o i minuti di adesso." });
  assert.deepEqual(refusal({ ...base, risposta: "piu", lavoro: null, minutiAdesso: null })?.field, "lavoro");
});

test("il mese della CLI: facoltativo, AAAA-MM, mai nel futuro né il mese di oggi (a Roma)", () => {
  const now = new Date("2027-04-10T10:00:00+02:00");
  assert.deepEqual(parseMeasureMonth(null, now), { ok: true, value: null });
  assert.deepEqual(parseMeasureMonth("  ", now), { ok: true, value: null });
  assert.deepEqual(parseMeasureMonth("2027-03", now), { ok: true, value: "2027-03" });
  assert.deepEqual(parseMeasureMonth("2026-12", now), { ok: true, value: "2026-12" });
  assert.deepEqual(parseMeasureMonth("2027-04", now), { ok: false, field: "mese", message: "mese: un mese passato: l'ultimo che si misura è 2027-03." });
  assert.equal(parseMeasureMonth("2028-01", now).ok, false);
  assert.deepEqual(parseMeasureMonth("marzo", now), { ok: false, field: "mese", message: "mese: il mese come AAAA-MM, per esempio 2027-03." });
  // A Roma il 1° aprile è già cominciato: marzo è passato.
  assert.equal(parseMeasureMonth("2027-03", new Date("2027-03-31T22:30:00Z")).ok, true);
});
