import test from "node:test";
import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { pathToFileURL } from "node:url";
import { installAppModules } from "../ai/claude-test-kit.ts";
import { enableTsxImports } from "../../components/use-cases/detail/referent/tsx-test-loader.ts";
import { LEARNING_TEXT } from "./text.ts";
import { filledButtons, textOf } from "./render-test-kit.ts";

// (24/11) «Dal corso al tuo lavoro» resa in HTML, con le letture finte. Un account che non segue il corso (chi lo tiene,
// chi amministra il workspace, un'iscrizione tolta, un corso sospeso): `requireLearningEnrollment` lancia `forbidden`, e
// prima la pagina cadeva su «Questa pagina non si è caricata» (in produzione il 09/10 e il 23/11). Ora la spiegazione,
// nella cornice della Formazione, come Risultati e Gestisci (ondata 7a). Id inventati.

type ResolveResult = { url: string; shortCircuit?: boolean };
const { registerHooks } = nodeModule as unknown as {
  registerHooks(hooks: { resolve?(specifier: string, context: { parentURL?: string }, nextResolve: (specifier: string, context: object) => ResolveResult): ResolveResult }): void;
};

type Fake = { error: unknown; status: string; form: Array<Record<string, unknown>> };
const fake: Fake = { error: null, status: "published", form: [] };
(globalThis as { __ideasFake?: Fake }).__ideasFake = fake;

await installAppModules({
  "@/lib/learning/server": `export class LearningError extends Error { constructor(code, message) { super(message); this.code = code; } }
  export async function requireLearningEnrollment() { const f = globalThis.__ideasFake; if (f.error) throw f.error; return { userId: "u1", program: { status: f.status }, enrollment: { id: "e1" } }; }`,
  "@/lib/learning/ideas": "export async function getMyLearningIdea() { return null; }",
});
await enableTsxImports();
// Il modulo dell'idea ha le sue prove: qui conta solo che la pagina lo apra, con che cosa.
const formStub = `data:text/javascript,${encodeURIComponent("export function IdeaForm(props) { globalThis.__ideasFake.form.push(props); return null; }")}`;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/components/learning/idea-form") return { url: formStub, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

const ROOT = new URL("../../../", import.meta.url);
const ideasPage = (await import(pathToFileURL(new URL("src/app/(dashboard)/dashboard/[workspaceId]/learning/[programId]/ideas/page.tsx", ROOT).pathname).href)) as { default: (props: unknown) => Promise<unknown> };
const { LearningError } = (await import("@/lib/learning/server")) as unknown as { LearningError: new (code: string, message: string) => Error };
const { renderToStaticMarkup } = (await import("react-dom/server")) as unknown as { renderToStaticMarkup: (element: unknown) => string };

const WS = "00000000-0000-4000-8000-0000000000f1";
const PROGRAM = "00000000-0000-4000-8000-0000000000a1";
const open = () => ideasPage.default({ params: Promise.resolve({ workspaceId: WS, programId: PROGRAM }) });

test("an account that does not follow the course opens «Dal corso al tuo lavoro»: the explanation in the Formazione frame, never the error page", async () => {
  Object.assign(fake, { error: new LearningError("forbidden", "Contenuto non disponibile per questo account."), form: [] });
  try {
    const html = renderToStaticMarkup(await open());
    const text = textOf(html);
    assert.match(html, /<h1 [^>]*>Dal corso al tuo lavoro<\/h1>/);
    assert.match(html, /data-slot="empty-state"/);
    assert.ok(text.includes(LEARNING_TEXT.forbidden.ideas), text);
    assert.match(html, new RegExp(`<a [^>]*href="/dashboard/${WS}/learning"[^>]*>.*${LEARNING_TEXT.backToLearning}</a>`), "il ritorno alla Formazione");
    assert.doesNotMatch(text, /Riprova|non si è caricata|Contenuto non disponibile/);
    assert.equal(filledButtons(html).length, 0);
    assert.equal(fake.form.length, 0, "niente modulo per chi non segue il corso");
    // Gli errori veri non si nascondono: restano a learning/error.tsx.
    for (const error of [new LearningError("technical", "Errore tecnico."), new LearningError("unavailable", "Spenta."), new Error("rete")]) {
      fake.error = error;
      await assert.rejects(open(), (thrown) => thrown === error);
    }
  } finally {
    fake.error = null;
  }
});

test("whoever follows the course still gets the form under the same title, read-only once the course is closed", async () => {
  for (const [status, readOnly] of [["published", false], ["closed", true]] as const) {
    Object.assign(fake, { status, form: [] });
    const html = renderToStaticMarkup(await open());
    assert.match(html, /<h1 [^>]*>Dal corso al tuo lavoro<\/h1>/);
    assert.match(html, new RegExp(`href="/dashboard/${WS}/learning/${PROGRAM}"`), "il ritorno al corso");
    assert.equal(fake.form.length, 1);
    assert.deepEqual(fake.form[0], { workspaceId: WS, programId: PROGRAM, userId: "u1", initial: null, readOnly });
  }
  assert.equal(LEARNING_TEXT.course.exercises.idea, "Dal corso al tuo lavoro", "il titolo è la riga del corso che porta qui");
});
