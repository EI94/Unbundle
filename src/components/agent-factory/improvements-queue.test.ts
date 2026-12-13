// La coda delle proposte nel pannello «Ricette» dell'Agent Factory (B5, rilascio 8.3b; RILASCIO-8.3-SPEC.md §4.3 «Agent
// Factory › «Ricette»»; il contratto in docs/rilascio-8/RILASCIO-8.3b-CONTRATTO.md §B4, §B5): le voci con il link a GitHub che
// si apre in una nuova scheda e lo dice, la riga «Proposte degli ultimi 90 giorni», nessun pulsante. Dati finti di B1.
import test, { before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { findHubForbiddenIn } from "../../lib/use-cases/copy-guard.ts";
import type { FactoryImprovementsView } from "../../lib/use-cases/valore/contract.ts";
import { FIXTURE_IMPROVEMENTS_VIEW } from "../../lib/use-cases/valore/fixtures.ts";
import { enableTsxImports } from "../use-cases/detail/referent/tsx-test-loader.ts";

let render: (view: FactoryImprovementsView | null) => string;
before(async () => {
  await enableTsxImports();
  const { ImprovementsQueue } = await import("./improvements-queue.tsx");
  const react = await import("react");
  const { renderToStaticMarkup } = (await import("react-dom/server")) as unknown as { renderToStaticMarkup: (element: unknown) => string };
  render = (view) => renderToStaticMarkup(react.createElement(ImprovementsQueue, { view }));
});

const readable = (html: string) => html.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
/** Il testo visibile, un pezzo per elemento, senza le parti solo per i lettori di schermo. */
const visible = (html: string) =>
  readable(html.replace(/<span class="sr-only">[^<]*<\/span>/g, ""))
    .split(/<[^>]+>/)
    .map((s) => s.trim())
    .filter(Boolean);

test("senza la vista (la 0046 non pronta, niente da mostrare) o senza voci non c'è niente, nemmeno la riga dei 90 giorni", () => {
  assert.equal(render(null), "");
  assert.equal(render({ items: [], last90: null }), "");
  assert.equal(render({ items: [], last90: { proposed: 3, merged: 3 } }), "", "sotto «Da guardare» di B4 starebbe da sola");
});

test("le voci: il link alla PR su GitHub in una nuova scheda, detto ai lettori di schermo; poi la riga dei 90 giorni; nessun titolo, nessun pulsante", () => {
  const html = readable(render(FIXTURE_IMPROVEMENTS_VIEW));
  assert.doesNotMatch(html, /<h[1-6]/, "il titolo «Da guardare» è di B4");
  assert.deepEqual(visible(html), [
    "Ricetta nuova da approvare: «cerca-e-scrivi» (#43).",
    "Una proposta di miglioramento da rivedere: Voltaen/agent-factory-modello #41.",
    "Proposte degli ultimi 90 giorni: 6, approvate 4.",
  ]);
  for (const item of FIXTURE_IMPROVEMENTS_VIEW.items) {
    assert.ok(html.includes(`<a href="${item.href}" target="_blank" rel="noreferrer noopener"`), item.key);
    assert.ok(html.includes(`data-proposta="${item.key}"`), item.key);
  }
  assert.equal((html.match(/<span class="sr-only"> \(si apre su GitHub, in una nuova scheda\)<\/span>/g) ?? []).length, 2);
  assert.ok(!html.includes("<button"), "si approvano su GitHub");
  assert.deepEqual(findHubForbiddenIn(visible(html), "area"), [], "mai «fabbrica»");
});

test("il componente si può mettere in un componente client: i suoi import non portano `node:` (né `github.ts`)", () => {
  for (const file of ["./improvements-queue.tsx", "../../lib/use-cases/factory/miglioramenti-text.ts"]) {
    const source = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.doesNotMatch(source, /from "node:|factory\/github|\/miglioramenti"|server-only/, file);
  }
});

test("solo le voci quando la riga dei 90 giorni non c'è; un link che non è una PR su GitHub resta testo", () => {
  const onlyItems = render({ items: [FIXTURE_IMPROVEMENTS_VIEW.items[1]], last90: null });
  assert.deepEqual(visible(onlyItems), ["Una proposta di miglioramento da rivedere: Voltaen/agent-factory-modello #41."]);
  // Un link fuori da GitHub (non succede: la vista li fa da repository e numero) non diventa mai un link.
  const odd = render({ items: [{ key: "proposta:x#1", text: "Una proposta di miglioramento da rivedere: x #1.", href: "javascript:alert(1)", external: true }], last90: null });
  assert.ok(!odd.includes("href="), odd);
});
