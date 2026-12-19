import test, { before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as nodeModule from "node:module";
import type { ValueFigure } from "../../lib/use-cases/valuation.ts";
import { enableTsxImports } from "./detail/referent/tsx-test-loader.ts";

// (Rilascio 10, §3.4) Il pannello laterale (`?apri=`) è già il modello e resta: cambiano due cose (tag e titolo senza
// prefisso; le stime non ufficiali in una riga grigia), la fonte del costo sta qui (D7) e lo stato del referente si
// legge qui per tutti. Il pannello si apre in un portale, che la resa sul server non disegna: qui il sorgente, e i suoi
// pezzi resi da soli (la riga del Valore); la pagina vera la provano hub-page.integration.test.ts e il harness delle
// schermate (use-cases-pannello).
const PANEL = readFileSync(new URL("./use-case-panel.tsx", import.meta.url), "utf8");
let renderKind: (kind: string) => string;
let renderValue: (value: ValueFigure) => string;

/** `module.registerHooks` di Node 24 (i tipi di @types/node del progetto non lo hanno ancora). */
type ResolveResult = { url: string; shortCircuit?: boolean };
const { registerHooks } = nodeModule as unknown as {
  registerHooks(hooks: { resolve?(specifier: string, context: object, nextResolve: (specifier: string, context: object) => ResolveResult): ResolveResult }): void;
};

before(async () => {
  await enableTsxImports();
  // Il pannello importa le server action, che leggono la sessione e il database: qui al loro posto funzioni con gli stessi
  // nomi, che non si chiamano (come in `detail/scheda.test.ts`); nessuna sessione, nessun database.
  const stub = (source: string) => `data:text/javascript,${encodeURIComponent(source)}`;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "@/lib/auth") return { url: stub("export async function auth() { return null; }"), shortCircuit: true };
      const action = /^@\/lib\/actions\/([\w-]+)$/.exec(specifier);
      if (!action) return nextResolve(specifier, context);
      const source = readFileSync(new URL(`../../lib/actions/${action[1]}.ts`, import.meta.url), "utf8");
      const names = [...source.matchAll(/^export (?:async )?function (\w+)/gm)].map((match) => match[1]);
      return { url: stub(names.map((name) => `export async function ${name}() { throw new Error("non in questa prova"); }`).join("\n")), shortCircuit: true };
    },
  });
  const { KindLabel } = await import("./kind-label.tsx");
  const { PanelValueLine } = await import("./use-case-panel.tsx");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = (await import("react-dom/server")) as unknown as { renderToStaticMarkup: (element: unknown) => string };
  renderKind = (kind) => renderToStaticMarkup(createElement(KindLabel as never, { kind } as never));
  renderValue = (value) => renderToStaticMarkup(createElement(PanelValueLine as never, { value } as never));
});

/** Il testo che si legge: senza tag, con gli spazi che non vanno a capo come spazi. */
const textOf = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
const HUB = readFileSync(new URL("./hub.tsx", import.meta.url), "utf8").replace(/\s+/g, " ");

test("tag e titolo senza prefisso: il tag nel colore dell'agente, il prefisso solo per i lettori di schermo", () => {
  assert.match(PANEL, /const agent = titleAgent\(item\.title\);/);
  assert.match(PANEL, /\{agent \? <AgentTag label=\{agent\.label\} tone=\{agentToneOf\(agents, agent\.agent\)\} decorative \/> : null\}/);
  assert.match(PANEL, /<SheetTitle className="text-base leading-snug font-semibold">\s*\{agent \? \(\s*<>\s*<span className="sr-only">\{agent\.prefix\}<\/span>\s*\{agent\.rest\}/);
  // I colori sono quelli del workspace, gli stessi delle card.
  const panel = HUB.slice(HUB.indexOf("<UseCasePanel "), HUB.indexOf("/>", HUB.indexOf("<UseCasePanel ")));
  assert.match(panel, /\bagents=\{agents\}/);
});

test("le stime non ufficiali in una riga grigia, non più un riquadro che attira l'occhio più del passo", () => {
  const block = PANEL.slice(PANEL.indexOf('data-slot="claude-estimate"') - 40, PANEL.indexOf("<RiskChips"));
  assert.match(block, /<p data-slot="claude-estimate" className="text-xs break-words text-muted-foreground">/);
  assert.ok(!block.includes("rounded-lg bg-muted"), "niente riquadro");
  assert.match(block, /\{ESTIMATES_TEXT\.title\}<\/span>\s*\{FIGURE_SEPARATOR\}/);
});

test("lo stato del referente nel pannello per tutti, accanto alla fase; la fonte del costo resta (D7)", () => {
  const reviewer = PANEL.slice(PANEL.indexOf("function ReviewerBody("), PANEL.indexOf("function PanelValueLine("));
  assert.match(reviewer, /<PhasePill label=\{shownPhaseLabel\(item, dossierDown\)\} tone=\{item\.tone\} \/>[\s\S]{0,240}?<ReferentChip state=\{referentState\} \/>/);
  assert.match(PANEL, /<ReviewerBody[\s\S]*?referentState=\{referentState\}[\s\S]*?\/>/);
  const contributor = PANEL.slice(PANEL.indexOf("function ContributorBody("));
  assert.match(contributor, /<ReferentChip state=\{referentState\} \/>/);
  // La fonte del costo («team», «stimato»): nel pannello, non più nelle card e nelle righe.
  assert.match(PANEL, /<SourceTag figure="costo" source=\{cost\.source\} \/>/);
  assert.match(PANEL, /<PanelCostLine cost=\{item\.cost\} bands=\{bands\} \/>/);
});

test("(rilascio 10, §3.4) una best practice: «Da diffondere» accanto alla fase nel pannello dei revisori, mai per i contributori", () => {
  const reviewer = PANEL.slice(PANEL.indexOf("function ReviewerBody("), PANEL.indexOf("function PanelValueLine("));
  const row = reviewer.slice(reviewer.indexOf("<PhasePill "), reviewer.indexOf("<ReferentChip "));
  assert.match(row, /^<PhasePill label=\{shownPhaseLabel\(item, dossierDown\)\} tone=\{item\.tone\} \/>\s*(?:\{\/\*[^*]*\*\/\}\s*)?\{item\.kind === "da_diffondere" \? <KindLabel kind="da_diffondere" \/> : null\}\s*$/);
  assert.equal((PANEL.match(/<KindLabel\b/g) ?? []).length, 1, "solo nel pannello dei revisori");
  assert.ok(!PANEL.slice(PANEL.indexOf("function ContributorBody(")).includes("KindLabel"), "il tipo è solo per i revisori");
  // La parola e l'icona del tipo, mai l'icona sola.
  const html = renderKind("da_diffondere");
  assert.match(html, /^<span data-slot="kind-label" data-kind="da_diffondere" class="[^"]*text-muted-foreground[^"]*"><svg\b[\s\S]*<\/svg><span class="truncate">Da diffondere<\/span><\/span>$/);
  const icon = /<svg\b[^>]*>/.exec(html)?.[0] ?? "";
  assert.ok(icon.includes("lucide-megaphone") && icon.includes('aria-hidden="true"'), icon);
});

test("(rilascio 10, §3.4) gli use case di altri del contributore: la frase della scheda (`othersDetailsNote`), scritta una volta sola", () => {
  const contributor = PANEL.slice(PANEL.indexOf("function ContributorBody("));
  assert.match(contributor, /\{item\.own \? null : <p className="text-xs text-muted-foreground">\{othersDetailsNote\(teamName\)\}<\/p>\}/);
  assert.match(PANEL, /import \{ needsRowOf, othersDetailsNote, type NextStep \} from "@\/lib\/use-cases\/guided";/);
  assert.ok(!PANEL.includes("Dettagli visibili"), "il testo sta in guided.ts");
});

test("il resto resta: il passo con il «?», «Cosa serve · N», «Quando» e «Apri la scheda»", () => {
  for (const piece of ["<NextStepRow", "<PanelNeedsBlock needs={needs} unanswered={unanswered} href={needsHref} />", "<WhenControl", "{PANEL_TEXT.openDetail}", "focusPanelStart("]) assert.ok(PANEL.includes(piece), piece);
});

test("(rilascio 10, §3.4) «Cosa serve · N»: la riga della scheda (`needsRowOf`), con le richieste senza risposta della pagina", () => {
  const block = PANEL.slice(PANEL.indexOf("export function PanelNeedsBlock("), PANEL.indexOf("function ContributorBody("));
  assert.match(block, /const row = needsRowOf\(needs\.summary, unanswered\);/);
  assert.match(block, /\{keepTogether\(row\.title\)\}/);
  assert.ok(!PANEL.includes("needsCountPieces") && !PANEL.includes("needsCountTitle"), "una riga sola, quella della scheda");
  // La pagina passa le senza risposta di «Raccolta informazioni», la stessa lettura dei chip e del passo del pannello.
  assert.ok(HUB.includes("unanswered: data.info?.[panelItem.id.toLowerCase()]?.counts.unanswered ?? 0,"), "hub.tsx");
});

const MEASURED: NonNullable<ValueFigure["measured"]> = { months: ["2027-01", "2027-02", "2027-03"], confirmedOn: "2027-04-03" };

test("(8.3b) il pannello: con il valore misurato in esercizio, sotto la cifra da dove viene (i mesi e la conferma)", () => {
  const html = renderValue({ score: null, word: null, source: null, perYear: { amount: 739_200, source: "misurato" }, measured: MEASURED });
  assert.match(html, /^<p data-figure="valore" data-source="misurato" class="text-sm">/);
  assert.equal(textOf(html), "Valore 739.200 € l'anno Misurato in esercizio · media di gennaio–marzo × 12 · confermato il 03/04");
  assert.match(html, /<p data-slot="value-measured" class="text-xs text-muted-foreground">Misurato in esercizio/);
  assert.match(html, /<span class="font-medium tabular-nums">739\.200/, "la cifra in evidenza");
  // Le cifre del team: la cifra, nessuna riga sotto.
  const team = renderValue({ score: null, word: null, source: null, perYear: { amount: 40_000, source: "team" } });
  assert.equal(textOf(team), "Valore 40.000 € l'anno");
  assert.match(team, /data-source="team"/);
  assert.doesNotMatch(team, /value-measured/);
});

test("(B6b) il pannello: una misura di 0 € è una cifra, anche con «Benefici e costi» da misurare; mai «fino a …» sopra la misura", () => {
  const html = renderValue({ score: null, word: null, source: "team", perYear: { amount: 0, source: "misurato" }, benefits: { state: "da_misurare", benefitEur: 0, pendingEur: 5_840, hours: 0 }, measured: MEASURED });
  assert.equal(textOf(html), "Valore 0 € l'anno Misurato in esercizio · media di gennaio–marzo × 12 · confermato il 03/04");
  assert.ok(!textOf(html).includes("fino a"), textOf(html));
  assert.match(html, /<span class="font-medium tabular-nums">0/, "in evidenza come ogni cifra");
});
