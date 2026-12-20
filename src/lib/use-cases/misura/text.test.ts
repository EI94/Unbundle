import test from "node:test";
import assert from "node:assert/strict";
import { MEASURE_TEXT, fillMeasureText } from "./text.ts";
import { FIXTURE_VALUE_TODOS } from "../valore/fixtures.ts";

// I testi della misura del mese che la revisione B6b ha cambiato: la dashboard dice «use case», mai «indicalo dalla scheda»
// (dopo la realizzazione la scheda non sceglie più il referente: lo si sceglie in «Misura del mese»).

const fake = (kind: string) => FIXTURE_VALUE_TODOS.find((t) => t.kind === kind)!;

test("«Da fare per te»: due mesi senza risposta, «chiedila di nuovo, o cambia referente»; i dati finti dicono lo stesso", () => {
  assert.equal(fillMeasureText(MEASURE_TEXT.todo.noAnswer, { mese: "febbraio" }), "La misura di febbraio non ha risposta da 2 mesi: chiedila di nuovo, o cambia referente.");
  assert.equal(fake("valore_misura").text, fillMeasureText(MEASURE_TEXT.todo.noAnswer, { mese: "febbraio" }));
  assert.equal(fake("valore_misura").button, MEASURE_TEXT.todo.noAnswerButton);
});

test("a se stessi la misura non si chiede: il testo dice dove si conferma (il link dell'e-mail), mai «dalla scheda»", () => {
  const self = MEASURE_TEXT.refusals.referente_sei_tu;
  assert.doesNotMatch(self, /scheda|Cosa serve/);
  assert.match(self, /dal link dell'e-mail/);
  assert.equal(self, "Non puoi chiedere la misura a te: il referente la conferma dal link dell'e-mail. Scegli un'altra persona.");
});
