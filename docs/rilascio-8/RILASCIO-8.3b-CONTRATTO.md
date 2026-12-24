# Rilascio 8.3b «Valore e ricette» · il contratto dei pacchetti

Il contratto tra i pacchetti B2-B5 della 8.3b, scritto con B1 (`RILASCIO-8.3-SPEC.md` §5.1: «Prima … il contratto scritto»).
La specifica resta la fonte: §2.6 (misure verso il «Programma»), §2.7 (proposte), §3 (ricette), §4.3 (8.3b), §5.2 (prove),
§5.3 (rilascio). Qui stanno chi possiede quali file, le firme da scrivere, le cuciture fra pacchetti, i dati finti e le scelte
che la specifica lasciava aperte. Nessun nome di cliente: i casi sono `XX-0049`.

## 0. In breve

| Pacchetto | Ramo (da `feat/rilascio-8-3b`, ultimo commit di B1) | Che cosa |
|---|---|---|
| B1 (fatto) | `feat/rilascio-8-3b` | 0046, sonda, self-heal, doctor, RUNBOOK §10.32 (la parte della migrazione), campanella (`misura`, `miglioramento`), questo contratto, gli stub, i dati finti |
| B2 «Misura del mese» | `feat/8-3b-misura` | calcolo, cron, richiesta al referente, `/rispondi`, e-mail, promemoria, «Esercizio» › «Misura del mese», `unbundle misura` |
| B3 «Valore misurato» | `feat/8-3b-valore` | card, Panoramica, «Programma» («di cui misurato», mantenimento, «Da rivedere», KPI, fotografie), il cambio scritto da Lateral Space |
| B4 «Ricette» | `feat/8-3b-ricette` | pannello «Ricette», misure per ricetta, coda «ricetta vecchia»; **integra** nell'Agent Factory le voci e la coda di B2, B3, B5 |
| B5 «Proposte» | `feat/8-3b-miglioramenti` | webhook, coda, percentuale, avvisi, `fallimenti` per la skill `migliora`, le API delle due skill |

I cinque rami sono già in `vercel.json` senza anteprime (le anteprime usano il database di produzione). Nessun pacchetto
pubblica, nessuno tocca la produzione. Le prove come per B1: `deploy/e.sh npm run check`; i database con
`tools/full-run.sh <worktree> <etichetta>`, l'etichetta con il trattino basso (`b2_1`: `db-clone.mjs` rifiuta il trattino).
Le prove pure stanno accanto ai moduli in `src/lib/use-cases/**` o `src/components/agent-factory/**` (le prende `npm run
check`); quelle sul database si chiamano `*.integration.test.ts` (le prende `run-db-tests.mjs`). Un `*.test.ts` qualunque in
`src/lib/db/queries/` non lo prende nessuno dei due.

**Ordine:** nessun vincolo fra B2, B3, B4 e B5: ognuno lavora sui propri file e chiama le cuciture degli altri, che con
gli stub di B1 rispondevano neutro (§2). Si uniscono in `feat/rilascio-8-3b` in qualunque ordine; consigliato B2, B3, B5, poi B4 (che
integra e vede tutto acceso). B6 (prove intere, revisioni, browser, RUNBOOK §10.32 «Che cosa cambia» e «Dopo il deploy»)
viene dopo tutti.

## 1. I dati (0046, `src/lib/db/use-case-hub-valore-ddl.ts`)

| Che cosa | Scrive | Legge | Note |
|---|---|---|---|
| `use_case_value_measures` | **solo B2** | B2, B3 | una riga per use case, mese (`AAAA-MM`) e beneficio; stati `proposta`, `confermata`, `corretta`, `non_so`, `senza_risposta`; `request_id` verso la richiesta al referente (SET NULL); mai chi ha risposto |
| `factory_improvements` | **solo B5** | B5 (B4 riceve la vista) | una riga per PR: per workspace (caso, famiglia) o senza workspace (modello); `kind` `miglioramento` o `ricetta` (con `recipe_key`); `reminded_at` per l'avviso dei 5 giorni |
| `program_settings.usd_eur_rate` | **solo B3** (solo Lateral Space) | B3 (e l'allarme «Costa più del previsto» della 8.3a, che passa a B3) | null = `DEFAULT_USD_TO_EUR` (0,92); **mai** in `schema.ts` (§6, scelta 10) |
| campanella `misura` | B2 | — | testi, link e chi la vede: già in `notices.ts` e `bell.ts` (B1) |
| campanella `misura_non_so` | B2 (B6b) | — | il referente ha risposto «Non so»: le stesse persone di `misura`, porta a «Misura del mese» |
| campanella `miglioramento` | B5 | — | idem |

- Lettura comune: `valueMeasureColumns()` / `valueMeasureFromRow()` e `improvementColumns()` / `improvementFromRow()` in
  `src/lib/use-cases/valore/rows.ts`; la sonda `valoreStoreReady()` in `src/lib/db/queries/use-case-valore-ready.ts` (chi legge
  anche le sintesi chiede in più `esercizioStoreReady`). Con la sonda falsa: nessuna lettura delle cose nuove, niente errori.
- Il vocabolario (stati, tipi, ambiti, limiti, rami ed etichette, `RECIPES_PANEL`, `MEASURE_ANCHOR`): `src/lib/use-cases/valore/vocab.ts`.
- **Il ritorno indietro** (RUNBOOK §10.32): `VALORE_ROLLBACK_REVOKE_SQL` (le richieste vive con la sola misura: nessuna
  domanda, nessuna conferma della 5.1) e poi `VALORE_ROLLBACK_SWEEP_SQL`. Se B2 dà a queste richieste altro, aggiorna la
  SQL e la sua prova (`use-case-hub-valore.integration.test.ts`).

## 2. Le cuciture

I tipi stanno in `src/lib/use-cases/valore/contract.ts`. Una firma di cucitura non cambia senza dirlo qui.

| Cucitura | Scrive | Chiama | Firma (file) | Con lo stub di B1 |
|---|---|---|---|---|
| Le misure confermate → il valore misurato | B2 (righe) | B3 | `ValueMeasureRow`; `MeasuredValue` (`contract.ts`); `measuredYear` (`valore/misurato.ts`) | — |
| «Da fare per te» `valore_misura`, `valore_referente` | B2 | B4 | `measureTodos(executor, ValueTodoInput): Promise<ValueTodo[]>` (`db/queries/use-case-misura.ts`) | `[]` |
| «Da fare per te» `valore_costo` | B3 | B4 | `costTodos(…)` (`db/queries/use-case-valore.ts`) | `[]` |
| «Da fare per te» `valore_migliora` | B5 | B4 | `improvementTodos(…)` (`db/queries/factory-improvements.ts`) | `[]` |
| La coda delle proposte | B5 | B4 | `loadFactoryImprovements(…): Promise<FactoryImprovementsView \| null>`; il componente `<ImprovementsQueue view>` (`components/agent-factory/improvements-queue.tsx`) | `null`; il componente non mostra niente |
| Il pannello «Ricette» | B4 | B4 | `loadFactoryRecipes(…): Promise<FactoryRecipesView \| null>` (`db/queries/factory-recipes.ts`) | lancia |

`ValueTodo` porta già la frase (`text`, per il «?»), il verbo breve (`button`) e il link dentro Unbundle (`href`): B4 la mette
in `FactoryTodo` e in `factoryTodoView` senza sapere niente del tipo. Ogni produttore decide i suoi destinatari, controlla
la sonda e non mostra mai un caso fuori da `input.cases`; B4 avvolge ogni chiamata in `.catch(() => [])` (una lettura che
non riesce non fa cadere la pagina, come la 8.3a).

Le funzioni interne di un pacchetto erano stub che lanciavano `NotYetImplemented` (`valore/stub.ts`); il pacchetto le
poteva cambiare. B6 ha cancellato `valore/stub.ts` dopo l'unione di B2-B5 (`grep -rn "notYet(\|stubbed(\|NotYetImplemented" src`
non trova niente): ogni cucitura della tabella è quella vera.

## 3. I pacchetti

### B2 «Misura del mese»

**Nuovi (stub di B1):** `src/lib/use-cases/misura/calc.ts` (`monthWork`, `hoursSaved`, `monthValueEur`, `benefitsToMeasure`,
`previousMonth`, `firstWorkingDayOfMonth`, `monthToPrepare`, `answerFigures`), `misura/inputs.ts` (`parseMeasureAnswer`,
`parseMeasureMonth`), `misura/view.ts` (`measureBlockView`, `measurePanelView`, `cliMeasurePayload`), `misura/text.ts` (i testi
della specifica, già scritti: si usano così), `src/lib/db/queries/use-case-misura.ts` (`runMeasureCron`,
`readMeasuresForRequest`, `saveMeasureAnswer`, `loadMeasurePanel`, `askMeasureAgain`, `readCliMeasure`, `measureTodos`).
**Nuovi da creare:** `src/app/api/rispondi/[token]/misura/route.ts`, `src/app/api/cli/misura/route.ts`,
`src/lib/actions/use-case-misura.ts` («Chiedi di nuovo»), `src/components/agent-factory/misura-section.tsx`.
**Esistenti, solo B2:** `src/lib/db/queries/use-case-referents.ts` (`runReferentCron`: il passo `runMeasureCron`, le scadenze,
i promemoria che contano la misura come una domanda), `src/lib/db/queries/use-case-referent-public.ts` (il link con le
misure, i codici d'errore), `src/lib/use-cases/referent/{contract,email,preview,view,dispatch}.ts` (`REFERENT_API.misura`;
l'e-mail `richiesta` con `kind: "misura"`), la pagina `src/app/rispondi/[token]/` e i suoi componenti,
`src/app/(dashboard)/dashboard/[workspaceId]/casi-duso/[caseId]/costruzione/page.tsx` e
`src/components/agent-factory/esercizio-section.tsx` (la piega «Misura del mese», ancora `#misura`).

- `POST /api/rispondi/[token]/misura`: `RispondiMisuraBody` → `{ ok: true, value: RispondiMisuraValue }`, le difese di
  `handleReferentPublic` (`write: true`), errori `dati_non_validi` (400, con il campo), `misura_chiusa` (409),
  `link_non_valido` (404). Una risposta per beneficio, la si può cambiare finché la richiesta è aperta.
- `GET /api/cli/misura?caso=&mese=` → `CliMisuraResponse`, le difese di `/api/cli/*`, a chi legge il progetto
  (`canReadFactory`): ore e stati; gli euro solo a chi vede già gli euro dello use case.
- Le regole del volume e della formula sono scritte in testa a `calc.ts` (§6, scelte 5 e 6).
- La campanella `misura` all'arrivo di una risposta (`misura_non_so` per un «Non so», dalla B6b): al responsabile del caso e a
  chi può usare «Chiedi al referente» su quello use case. Nessuna e-mail al team.
- **Prove attese** (§5.2): la formula (ore, euro, «Non so», il tempo di controllo tolto), il volume dalle esecuzioni, il primo
  giorno lavorativo; sul database una misura per mese e beneficio, la misura dentro una richiesta viva e da sola, la scadenza
  che dà `senza_risposta`, i promemoria, «Chiedi di nuovo», la SQL del ritorno indietro; `/rispondi` a 390 px senza account,
  scadenza, «Non so»; i testi («caso d'uso» fuori, «use case» dentro; i dati finti di `fixtures.ts` danno gli esempi della
  specifica).

### B3 «Valore misurato»

**Nuovi (stub di B1):** `src/lib/use-cases/valore/misurato.ts` (`measuredYear`, `effectiveUsdEurRate`, `usdToEur`,
`maintenanceYear`, `costOverEstimate`), `src/lib/db/queries/use-case-valore.ts` (`readMeasuredValues`, `readProgramExercise`,
`readUsdEurRate`, `saveUsdEurRate`, `costTodos`).
**Esistenti, solo B3:** `src/lib/use-cases/{labels,format,valuation,views}.ts` (la fonte `misurato`, «misurato in esercizio»,
prima di `dossier` e `team` in `annualValue`), `src/lib/db/queries/use-case-hub.ts` (il valore misurato negli use case),
`src/lib/programma/*.ts` e `src/components/programma/*` («di cui misurato», il pannello dello use case, il mantenimento, «Da
rivedere», il KPI «Valore misurato in esercizio», la metrica nelle fotografie), `src/lib/db/queries/use-case-program.ts` (e
`runProgramCron`), l'azione del cambio (solo Lateral Space), `src/lib/db/queries/use-case-esercizio-check.ts` (il cambio per
«Costa più del previsto»), le card e la Panoramica che dicono la fonte.

- Le regole del valore misurato e del mantenimento sono in testa a `misurato.ts` e in `MeasuredValue` (§6, scelta 6).
- **Prove attese:** la media per 12, la precedenza «misurato», il mantenimento (il più alto), il cambio (scritto o
  predefinito); le cifre uguali tra card, Panoramica e «Programma» (le prove di oggi, estese); «Da rivedere» con il
  misurato; nessuna «quota» o «fee»; il cambio scritto solo da Lateral Space; la pagina con la 0046 non pronta.

### B4 «Ricette» (e l'Agent Factory)

**Nuovi (stub di B1):** `src/lib/use-cases/factory/ricette.ts` (`recipeRows`, `recipeMeasures`, `oldRecipeQueue`),
`src/lib/db/queries/factory-recipes.ts` (`loadFactoryRecipes`). **Da creare:** `src/components/agent-factory/recipes-panel.tsx`.
**Esistenti, solo B4:** `src/components/agent-factory/{factory-view.ts,factory-screen.tsx,factory-text.ts}`,
`src/app/(dashboard)/dashboard/[workspaceId]/agent-factory/page.tsx`, `src/lib/db/queries/use-case-factory-line.ts`.

- Il pannello si apre con `?apri=ricette` (`RECIPES_PANEL`; ci porta la campanella `miglioramento`): «Ricette», la
  descrizione della specifica, una riga per ricetta, il pannello della ricetta (passi con «fisso: l'agente non lo salta»,
  use case con la stazione, misure), la coda: prima `oldRecipeQueue`, poi `<ImprovementsQueue view>` di B5.
- Solo i casi che la pagina mostra a chi guarda: ricette, codici e misure di altri casi mai.
- **Integra** le voci `valore_*` (§2) in `loadFactoryOverview` e in `factoryTodoView`/`factoryTodoHref`, e
  `loadFactoryImprovements` nella pagina.
- **Prove attese:** le righe, le misure (mediana, medie, «senza correzioni» solo da 20 esiti), la coda «ricetta vecchia»; la
  lettura sul database solo sui casi visibili; la pagina con le voci `valore_*` (con i dati finti); il browser a 390 px.

### B5 «Proposte di miglioramento»

**Nuovi (stub di B1):** `src/lib/use-cases/factory/miglioramenti.ts` (`improvementPullRequestOf`, `classifyImprovement`,
`improvementQueueItems`, `last90`, `dueForReminder`), `src/lib/use-cases/factory/fallimenti.ts` (`parseFailuresDays`,
`miglioraSuggestion`, `failuresPayload`), `src/lib/db/queries/factory-improvements.ts` (`applyImprovementEvent`,
`loadFactoryImprovements`, `runImprovementReminders`, `improvementTodos`), `src/lib/db/queries/use-case-failures.ts`
(`loadCaseFailures`), `src/components/agent-factory/improvements-queue.tsx`.
**Esistenti, solo B5:** `src/app/api/github/webhook/route.ts` (per ogni `pull_request` firmato, anche quando
`applyGithubEvent` risponde «ignorato»: il repository modello non è una famiglia di nessun workspace),
`src/app/api/cli/esercizio/route.ts` (il GET con `fallimenti`), `src/app/api/cron/esercizio/route.ts` (il passo
`runImprovementReminders`).

- Le regole di rami ed etichette (`migliora/…`, «miglioramento»; sul modello `ricetta/<chiave>`, «ricetta»), dell'ambito e
  della visibilità sono in `ImprovementClassification` e in testa a `miglioramenti.ts`. Mai titolo, corpo, autore.
- `GET /api/cli/esercizio?caso=&fallimenti=N` → `CliFallimentiResponse`: solo a chi costruisce il caso, solo conteggi e
  codici; N è 7, 30 o 90; (B6b) gli esiti delle persone solo da 20 in su, sotto `esiti` è null; senza `fallimenti` la
  risposta della 8.3a, uguale.
- La campanella `miglioramento`: all'apertura (non in bozza) e una volta dopo 5 giorni lavorativi, a chi costruisce i casi
  toccati (per una famiglia: i casi del repository). Le proposte al modello solo nella coda, solo a Lateral Space.
- (S5, la verifica della 1.14.0) Un limite noto: una proposta del caso in bozza contava come aperta, quindi nascondeva
  `valore_migliora` (`recentJudgeFailuresSql`); una bozza dimenticata lo nascondeva finché non si chiudeva o non diventava
  pronta. Corretto dopo la 1.14.0 (RUNBOOK §10.33): una bozza non conta, né aperta né chiusa.
- **Prove attese** (§5.2): PR `migliora/…` del modello e di una famiglia, la ricetta, il fork, la firma, gli eventi ripetuti e
  vecchi; la coda per chi guarda; la percentuale; l'avviso una volta; `fallimenti` (solo conteggi, solo chi costruisce).

## 4. I dati finti

- `src/lib/use-cases/valore/fixtures.ts`: sei casi (`XX-0049` … `XX-0052`), le misure (gli esempi della specifica: 3.100
  richieste, 42 e 6 minuti, 1.860 ore, «confermate il 03/04»), il valore misurato atteso, i costi delle esecuzioni, il
  mantenimento («1.200 € … 840 €»), il pannello «Ricette» («2 use case hanno … v1, c'è la v2», 34 giorni, 4,20 USD, 94 %), la
  coda («#43», «#41», «6, approvate 4») e una voce di «Da fare per te» per tipo. `fixtures.test.ts` li tiene coerenti con
  i vincoli e con le regole del contratto: se un pacchetto cambia una regola, cambia la vista finta e la prova.
- `src/lib/use-cases/valore/fixtures-sql.ts`: gli stessi nel database, con i mesi spostati verso oggi (provati da
  `fixtures.integration.test.ts`). Per vedere le pagine su un database di prova:

```
E=<harness>/deploy/e.sh   # il wrapper che toglie gli URL dei database e le chiavi
$E env UC_TEST_PG_PORT=55479 UC_TEST_PG_DB=hub_<id> node --no-warnings scripts/use-case-test/seed-valore.mjs \
  --workspace <uuid> --use-cases <uuid>,<uuid>,... [--apply]
```

  Da 1 a 6 use case del workspace, nell'ordine dei casi finti; senza `--apply` dice solo che cosa scriverebbe; si può
  rilanciare. Su `hub_ui10` (l'harness della UI) solo d'accordo con chi lo tiene: è condiviso.

## 5. Il modello e il plugin

- **`/agent-factory:migliora`** (plugin): legge `GET /api/cli/esercizio?caso=&fallimenti=30` (`unbundle context <ID>
  --fallimenti`), il repository e le tracce se chi la lancia le vede; apre la PR sul ramo `migliora/<codice del caso, in
  minuscolo>/<breve>`, `migliora/famiglia/<breve>` o `migliora/modello/<breve>`, con l'etichetta «miglioramento». Mai unita da
  sola. (1.14.0) Prima della PR `doctor`, le prove e le evals del caso; sul modello `npm run check`, con `doctor` R9 «nessun
  dato vero» (solo nel repository modello, mai in una famiglia), e la skill guarda «nessun dato vero» anche sul titolo, sul
  corpo, sul messaggio e sul nome del ramo. La sessione si conta come le altre.
- **`/agent-factory:ricetta <ID>`** (plugin): legge il progetto (`GET /api/cli/setup?caso=`, che dice già `progetto.ricetta`)
  e il codice del caso; apre la PR sul repository modello, ramo `ricetta/<chiave>`, etichetta «ricetta», senza dati del
  cliente. Nessuna scrittura in Unbundle.
- **`unbundle misura [<ID>] [--mese 2027-03]`**: `GET /api/cli/misura`; con un Unbundle di prima (404) la CLI dice che la
  funzione non c'è ancora.
- `agent.yaml`: `misure.benefici` c'è già dalla 8.3a (le impostazioni di main, `use_case_agent_settings.benefits`).
- `AGENT_FACTORY_TEMPLATE_VERSION` sale nello stesso rilascio del modello che porta questi comandi, mai prima. (B6) La 8.3b serve
  già la 1.13.0, i profili (sul main del modello dal 13/12/2026): non porta questi comandi, che arrivano con una versione dopo.
  (24/12/2026) Arrivano con la 1.14.0 (sul main del modello dal 20/12/2026, PR #20): Unbundle la serve dal rilascio del 24/12.

## 6. Le scelte prese qui (dove la specifica lasciava aperto)

1. **0046 e `ENSURE_VERSION` 40**: main di produzione è alla 0045 con il 39.
2. **I mesi come testo `AAAA-MM`** (come i periodi del «Programma» e `MonthCode`), non `date`.
3. **Nessun modello nuovo nella coda delle e-mail del referente**: `misura_del_mese` è il modello `richiesta` con il testo
   della misura (`kind: "misura"`) quando la richiesta porta solo la misura; i promemoria sono quelli di oggi. Le tabelle del
   referente non cambiano, come dice la specifica.
4. **Lo stato dice la risposta** (niente colonna `answer`): `confermata` «Sì», `corretta` «Di meno»/«Di più» con i numeri in
   `answer_*`, `non_so`; i numeri della proposta restano.
5. **Il volume, prudente:** controllato = esiti `accettata` e `corretta`; da solo = `fatto` senza esito ai gradini 3-4; una
   sintesi senza gradino e senza esito non conta. Unità = `units`, o 1.
6. **Il valore misurato:** i 3 mesi prima del mese di oggi (Roma); un mese conta con almeno un beneficio confermato; il suo
   valore è la somma dei benefici confermati.
7. **Le ricette nuove nella stessa tabella delle proposte** (`kind` `ricetta`, `recipe_key` dal ramo): la coda dice la chiave
   («cerca-e-scrivi»), non il titolo della PR, perché da GitHub non si salva testo libero.
8. **Le PR del modello senza workspace**, viste solo da Lateral Space in ogni workspace; una riga per PR (per workspace per i
   repository dei clienti).
9. **«c'è la v2»** rispetto alla versione più nuova usata da un progetto dello stesso workspace (D12: la libreria non si
   copia).
10. **Il cambio** è una colonna sola di `program_settings`, letta in SQL con la sonda: non va in `schema.ts`, perché
    `db.select().from(programSettings)` la chiederebbe anche senza la 0046.
11. **Le tabelle nuove non stanno in `schema.ts`** (come la 0045): le query sono SQL con l'esecutore.
12. **La campanella:** `misura` porta al capitolo «Valore» della scheda, `misura_non_so` (B6b) a «Misura del mese»,
    `miglioramento` al pannello «Ricette»; tutte per il ruolo nel caso, nessuna a «Solo questo use case».
13. **L'avviso dei 5 giorni lavorativi** è una seconda riga `miglioramento`, una volta, dal cron di ogni giorno
    dell'esercizio; il modello solo nella coda.
14. **«Da fare per te» della 8.3b**: quattro tipi `valore_*` con una firma sola; li integra B4, il solo pacchetto che tocca
    la pagina dell'Agent Factory e la sua lettura.
15. **`unbundle misura` ha la sua rotta** (`/api/cli/misura`, B2) invece di un parametro di `/api/cli/esercizio` (di B5):
    i file restano separati.
16. **`fallimenti` solo a chi costruisce il caso**, solo codici (nemmeno la domanda di un giudice). La soglia del
    suggerimento la fissa B5 (proposta: 20 giudizi bocciati dello stesso giudice in 14 giorni).
17. **Il pannello «Ricette» e le sue misure** solo sui casi che chi guarda vede nell'Agent Factory.
18. **Il ritorno indietro** revoca con il motivo `revisore` e segna `senza_risposta` le misure aperte delle richieste revocate.
19. **La campanella `miglioramento`** dice «… È nelle «Ricette» dell'Agent Factory.» invece di «È nella coda della fabbrica.»:
    «fabbrica» è fra le parole ritirate dalla dashboard (rilascio 10, §4.2, `copy-guard.ts`). La stessa regola vale per i
    testi di B4 e B5 nella pagina («coda della fabbrica» della specifica: la coda, nelle «Ricette»).
20. **Le tabelle del referente e la campanella** si nominano solo nei moduli dell'elenco `TABLE_FILES` di
    `referent.source.test.ts` (senza commenti: un modulo va in elenco quando le nomina nel codice). Per unire senza conflitti
    ognuno aggiunge la sua riga in un punto suo: B2 `use-case-misura.ts` subito dopo `use-case-referent-dispatch.ts`, B5
    `factory-improvements.ts` subito dopo `use-case-tasks-notices.ts`.
