import test from "node:test";
import assert from "node:assert/strict";
import { RETENTION_BATCH, RETENTION_ROUNDS, deleteInBatches } from "../../db/queries/use-case-esercizio-check.ts";
import type { UcExecutor, UcRow } from "../../db/uc-executor.ts";
import { toStatement, ucSql } from "../../uc/sql/statement.ts";

// (Revisione) La conservazione dell'esercizio cancella a blocchi, con un tetto di giri: una tabella grande non tiene il cron
// oltre il suo tempo, il resto il giorno dopo. Esecutore finto, nessun database.

function fakeExecutor(sizes: number[]): { executor: UcExecutor; calls: () => number } {
  let calls = 0;
  return {
    executor: {
      async batch() {
        const size = sizes[calls] ?? 0;
        calls += 1;
        return [Array.from({ length: size }, (_, i): UcRow => ({ id: String(i) }))];
      },
    },
    calls: () => calls,
  };
}

const statement = (limit: number) => toStatement(ucSql`DELETE FROM prova WHERE id IN (SELECT id FROM prova LIMIT ${limit}) RETURNING id`);

test("a blocchi: si ferma al primo blocco non pieno", async () => {
  const f = fakeExecutor([RETENTION_BATCH, RETENTION_BATCH, 3]);
  assert.equal(await deleteInBatches(f.executor, statement), RETENTION_BATCH * 2 + 3);
  assert.equal(f.calls(), 3);
});

test("con un tetto di giri: il resto il giorno dopo", async () => {
  const f = fakeExecutor(Array(RETENTION_ROUNDS + 5).fill(RETENTION_BATCH));
  assert.equal(await deleteInBatches(f.executor, statement), RETENTION_BATCH * RETENTION_ROUNDS);
  assert.equal(f.calls(), RETENTION_ROUNDS);
  const small = fakeExecutor([10, 10, 10]);
  assert.equal(await deleteInBatches(small.executor, statement, 10, 2), 20, "blocco e giri dati da chi chiama");
});

test("niente da cancellare: un giro solo", async () => {
  const f = fakeExecutor([0]);
  assert.equal(await deleteInBatches(f.executor, statement), 0);
  assert.equal(f.calls(), 1);
});
