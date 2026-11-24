import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SCHEMA_BLOCKERS_SHOWN, SCHEMA_CHANGE_TEXT as S, schemaBlockReasons, schemaBlockersShown } from "./case-settings.ts";
import { findForbiddenIn } from "./copy-guard.ts";
import { fromUseCaseDefinition } from "../template/from-use-case.ts";
import { canonicalDefinition, templateDefinitionHash } from "../template/load.ts";
import { validateTemplate } from "../template/schema.ts";
import { MAP_EMPTY } from "./map.ts";
import { RULES_EMPTY } from "./model.ts";

// R3 of docs/dossier/SCHEMA-DI-PARTENZA.md: «Cambia schema di partenza…» in Impostazioni › «La realizzazione», only in
// «Bozza» and for whoever edits the settings today; blocked questions are listed; R1: map and rules «Da disegnare».

const root = new URL("../../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");
const strip = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/^\s*\/\/.*$/gm, "");
const SETTINGS = "src/app/(dashboard)/dashboard/[workspaceId]/casi-duso/[caseId]/impostazioni/";

function allTexts(): string[] {
  const out: string[] = [];
  for (const value of Object.values(S)) {
    if (typeof value === "string") out.push(value);
    else if (typeof value === "function") out.push((value as (n: number) => string)(1), (value as (n: number) => string)(3), (value as (n: number) => string)(1234));
    else out.push(...Object.values(value as Record<string, string>));
  }
  return out;
}

test("the schema-change texts say «realizzazione» and «use case», never «caso», and no jargon", () => {
  const texts = allTexts();
  assert.ok(texts.length > 20);
  for (const t of texts) assert.doesNotMatch(t, /\bcaso\b/i, `«${t}»`);
  assert.deepEqual(findForbiddenIn(texts, "cliente"), []);
  assert.equal(S.open, "Cambia schema di partenza…");
  assert.equal(S.same, "È già lo schema di partenza.");
  assert.match(S.rebuilt, /domande, regole, mappa ed entità/);
  // (Rilascio 10, ondata 5b) The agent's project is the «Costruzione»: the line names the page as the dashboard does.
  assert.match(S.kept, /codice, nome, persone, Costruzione, pacchetti, compiti, collegamento al repository e storico/);
  assert.doesNotMatch(S.kept, /Progetto dell'agente/);
});

test("the blocked line counts in Italian and every reason is plain", () => {
  assert.equal(S.blockedLine(1), "Non si può cambiare: 1 domanda ha già risposte, file, richieste, assegnazioni, decisioni o modifiche.");
  assert.equal(S.blockedLine(1234), "Non si può cambiare: 1.234 domande hanno già risposte, file, richieste, assegnazioni, decisioni o modifiche.");
  assert.equal(S.blockedMore(1), "e un'altra");
  assert.equal(S.blockedMore(5), "e altre 5");
  assert.equal(schemaBlockReasons(["risposte", "file", "risposte"]), "ha risposte, ha file");
  assert.equal(schemaBlockReasons(["richieste", "assegnazione", "commenti"]), "è in una richiesta al referente, è assegnata, ha commenti");
});

test("the dialog lists at most 20 blocking questions, then «e altre N»", () => {
  const rows = Array.from({ length: 23 }, (_, i) => ({ itemId: String(i) }));
  const { shown, more } = schemaBlockersShown(rows);
  assert.equal(SCHEMA_BLOCKERS_SHOWN, 20);
  assert.equal(shown.length, 20);
  assert.equal(more, 3);
  assert.deepEqual(schemaBlockersShown(rows.slice(0, 2)), { shown: rows.slice(0, 2), more: 0 });
});

test("the page offers the change only in «Bozza» and only when it can write; the form opens an outline button", () => {
  const page = strip(read(`${SETTINGS}page.tsx`));
  assert.match(page, /const schemaChange = editable && current === "bozza" \? await loadSchemaChange\(/);
  assert.equal(page.match(/<ChangeStartingSchema\b/g)?.length, 1);
  assert.match(page, /\{SCHEMA_CHANGE_TEXT\.label\}: <\/span>\s*\{settings\.templateName\}/, "the starting schema is always in view");
  const forms = strip(read(`${SETTINGS}settings-forms.tsx`));
  assert.match(forms, /<Button variant="outline" className="min-h-11 sm:min-h-8" onClick=\{\(\) => setOpen\(true\)\}>\s*\{S\.open\}/);
  assert.match(forms, /\{blocked && <p className="text-sm text-muted-foreground">\{S\.blockedLine\(blockers\.length\)\}<\/p>\}/, "blocked is visible without opening the dialog");
  assert.doesNotMatch(forms, /window\.(confirm|prompt|alert)/);
});

test("the action checks the same role as the other settings and goes through reschemaCase", () => {
  const action = strip(read("src/lib/actions/uc-reschema.ts"));
  const cases = strip(read("src/lib/actions/uc-cases.ts"));
  assert.match(cases, /updateCaseSettingsAction[\s\S]*?onCase\(\{ session, access \}, workspaceId, caseId, \["ls_lead"\]/);
  assert.match(action, /openUcCase\(\{ session, access, workspaceId, caseId, allow: \["ls_lead"\] \}\)/);
  assert.match(action, /await reschemaCase\(opened\.value\.executor, \{ workspaceId, caseId, actorUserId: opened\.value\.caseAccess\.user\.userId, to \}\)/);
  // Nothing changed, nothing to revalidate.
  assert.match(action, /if \(!result\.value\.changed\) return \{ ok: true, data: \{ changed: false \}, message: T\.unchanged \};\s*finishUcCommand\(/);
});

test("(R1) map and rules without content read «Da disegnare», from the text modules", () => {
  assert.equal(MAP_EMPTY.title, "Da disegnare");
  assert.equal(RULES_EMPTY.title, "Da disegnare");
  // (Rilascio 10) The agent's project is the «Costruzione»: the dashboard never names the old page.
  assert.equal(MAP_EMPTY.hint, "La mappa si disegna dalla Costruzione, quando c'è.");
  assert.equal(RULES_EMPTY.hint, "Le regole si scrivono dalla Costruzione, quando c'è.");
  for (const hint of [MAP_EMPTY.hint, RULES_EMPTY.hint]) assert.doesNotMatch(hint, /Progetto dell'agente/);
  const map = strip(read("src/app/(dashboard)/dashboard/[workspaceId]/casi-duso/[caseId]/soluzione/mappa/page.tsx"));
  // (Rilascio 10) The rules are the Soluzione's «Regole» panel (`?apri=regole`): `/soluzione/regole` answers 308 to it.
  const rules = strip(read("src/components/uc/catalog/rules-panel.tsx"));
  assert.match(map, /title=\{MAP_EMPTY\.title\}/);
  assert.doesNotMatch(map, /non ha ancora una mappa/);
  assert.equal(rules.match(/RULES_EMPTY\.title/g)?.length, 2);
  assert.equal(rules.match(/RULES_EMPTY\.hint/g)?.length, 2);
  assert.doesNotMatch(rules, /non ha regole|RULES_TEXT\.none/);
  assert.doesNotMatch(read("src/lib/uc/views/solution.ts"), /non ha regole/);
});

test("«Cambia schema di partenza»: above 50 questions the dialog asks the wizard's question before changing", async () => {
  const { schemaChangeLargeConfirm } = await import("./case-settings.ts");
  assert.equal(schemaChangeLargeConfirm(null), null);
  assert.equal(schemaChangeLargeConfirm({ questions: 50 }), null, "50 or fewer: no extra question");
  const ask = schemaChangeLargeConfirm({ questions: 1234 });
  assert.ok(ask);
  assert.equal(ask.title, "Questo schema porta 1.234 domande: è quello giusto per questo caso?");
  assert.ok(ask.confirm.length > 0 && ask.cancel.length > 0);
  // The dialog uses it: the first click on «Cambia schema» asks, the second (the confirm label) changes.
  const source = strip(read(`${SETTINGS}settings-forms.tsx`));
  assert.match(source, /schemaChangeLargeConfirm\(chosen\)/);
  assert.match(source, /if \(large && !asking\) \{\s*setAsking\(true\);\s*return;/);
  assert.match(source, /asking && large \? large\.confirm : S\.confirm/);
});

test("every reason that stops «Cambia schema di partenza» has a plain label, the new ones included", async () => {
  const { schemaBlockReasons } = await import("./case-settings.ts");
  assert.equal(
    schemaBlockReasons(["non_applicabile", "eccezione", "scadenza", "aggiunta", "modifiche"]),
    "ha un «non si applica» proposto o firmato, ha una deroga o una soluzione provvisoria, ha una scadenza, è stata aggiunta a mano, è stata modificata",
  );
});

test("(R1) the Soluzione reading page says «Da disegnare» where the map and the rules would be: muted lines, never links", () => {
  const page = strip(read("src/app/(dashboard)/dashboard/[workspaceId]/casi-duso/[caseId]/soluzione/page.tsx"));
  // The map when who can open it has nothing to draw; the rules when «Regole ›» is not there.
  assert.match(page, /const toDraw = solutionPartsToDraw\(\{ mapMissing: maps !== null && views\.length === 0, rulesMissing: rulesCount !== null && !rulesShown \}\);/);
  assert.match(page, /\{\(bottom\.length > 0 \|\| toDraw\.length > 0\) && \(\s*<ul aria-label=\{T\.partsLabel\}/);
  const line = /\{toDraw\.map\(\(p\) => \(\s*(<li key=\{p\.key\} data-slot="da-disegnare" className="[^"]*text-muted-foreground[^"]*">[\s\S]*?<\/li>)/.exec(page);
  assert.ok(line, "one muted line per missing part");
  assert.match(line[1], /<span className="font-medium">\{p\.label\}\.<\/span> \{p\.hint\}/);
  assert.doesNotMatch(line[1], /<Link|<Button|href=/, "no link to an empty page, no button");
  // The hidden links stay hidden: «Regole ›» only with rules (or constraints for Lateral Space), «Vista di analisi ›» only with a map.
  assert.match(page, /const rulesShown = rulesCount !== null && \(rulesCount\.rules > 0 \|\| \(ls && rulesCount\.constraints > 0\)\);/);
  assert.match(page, /const analysisShown = links\.analysis && \(maps\?\.solution\?\.nodes\.length \?\? 0\) > 0;/);
});

test("the stored «Dal caso d'uso» definition is never edited: its hash identifies the row in uc_templates", () => {
  // `ensureFromUseCaseTemplate` refuses a row with the same key and another hash (`stessa_versione_diversa`): a new text
  // here (the description still says «Progetto dell'agente») would need a new version, never an edit.
  const validation = validateTemplate(fromUseCaseDefinition());
  assert.ok(validation.ok);
  assert.equal(templateDefinitionHash(canonicalDefinition(validation.template)), "682b7ac41049e3729a6edb16a4cd9482541b4109bd76a009f5aeee05c9cd995f");
  assert.match(String(fromUseCaseDefinition().description), /dal Progetto dell'agente quando c'è\.$/);
});
