# Rilascio 8.3a «Esercizio» · il contratto

Il contratto tra Unbundle e il modello dell'Agent Factory (A8, la versione minore dopo la 1.8.0) per la 8.3a. Lo scrive il
lato Unbundle (`RILASCIO-8.3-SPEC.md` §4.2 e §5.1, «Prima, mezza giornata dentro A1: il contratto scritto»); il modello lo
implementa contro l'Unbundle finto. Nessun nome di cliente: i casi sono `XX-0049`.

Le scelte prese qui seguono i «Consiglio» del §7 della specifica. Dove la specifica lascia un dettaglio aperto, qui c'è la
scelta e il perché.

## 0. In breve

| Chi | Con che cosa | Dove |
|---|---|---|
| L'agente di un caso, in esercizio | la **chiave dell'agente** (`ub_run_…`), del caso, di sola scrittura | `/api/agente/*` |
| La CI di main della famiglia | la **chiave della CI** (`ub_ci_…`, 8.2b) e il **token OIDC di GitHub Actions** di un push su main (§4.3) | `/api/ci/impostazioni`; per le prove del G2, `/api/ci/evals` |
| Una persona, dal terminale | il **token della CLI** (`ub_cli_…`, 8.0b) | `/api/cli/esercizio`, `/api/cli/setup` |

Tutte le risposte d'errore sono `{ "errore": { "codice": "…", "messaggio": "…" } }`, con il messaggio in italiano da mostrare
com'è. Mai una persona nelle risposte all'agente e alla CI.

## 1. Quello che c'era già (8.2b) e quello che porta la 8.3a (A0)

La 8.2b ha portato la chiave della CI e le evals dalla CI. La sua D8 ha spostato più avanti la sintesi delle esecuzioni, la
chiave dell'agente, `report_run` e G2. La 8.3a li porta (WP0), con i campi della sintesi che la specifica chiedeva alla 8.2b:

| Pezzo | Nella 8.3a |
|---|---|
| Sintesi delle esecuzioni | `POST /api/agente/esecuzioni`, tabella `use_case_agent_runs`, 12 mesi |
| Chiave di sola scrittura per caso | `use_case_agent_keys`, prefisso `ub_run_`, lo stesso modulo della chiave della CI |
| I campi in più della sintesi | `id`, `rilascio`, `gradino`, `riserva`, `regole`, `unita`, `braccio`, `prova`, `costo_usd` |
| `report_run` per Cowork | strumento dell'MCP dell'agente, `POST /api/agente/mcp`, con la stessa chiave |
| G2 e G3 | un meccanismo per i gate della fabbrica (§7) |

## 2. La chiave dell'agente

- **Forma:** `ub_run_` e 32 byte casuali in base64url (43 caratteri). Si vede una volta, alla creazione. In Unbundle restano
  l'impronta SHA-256 e il prefisso da mostrare (`ub_run_ab12`), come per i token della CLI e la chiave della CI.
- **Ambito:** un caso (uno use case con la realizzazione) nel suo workspace. Legge solo lo stato dell'agente di quel caso e
  scrive solo sintesi, esiti, giudizi e battito di quel caso. Non entra in `/api/cli/*` né in `/api/ci/*`, e i loro segreti
  non entrano in `/api/agente/*`.
- **Dove sta:** nelle variabili del progetto Vercel dell'agente (team Pro), `UNBUNDLE_RUNS_KEY`, con
  `UNBUNDLE_RUNS_URL=https://<unbundle>/api/agente/esecuzioni` (i nomi di oggi del componente `telemetria`). Gli altri
  indirizzi il modello li ricava dallo stesso `UNBUNDLE_RUNS_URL` (stessa origine, `/api/agente/<cosa>`).
- **Chi la gestisce:** solo Lateral Space, con l'e-mail verificata: il responsabile del caso (`ls_lead`) o chi gestisce il
  workspace (`lsManager`), come la chiave della CI (8.2b D6). Chi costruisce, anche da fuori, vede lo stato, mai la chiave.
- **Durata:** 180 giorni; da 14 giorni prima della fine «Da fare per te» dice di ruotarla.
- **Rotazione:** la chiave nuova si vede una volta; la vecchia vale ancora al più 7 giorni e il primo uso della nuova la
  revoca (`ruotata`). Al massimo due chiavi vive per caso; una seconda rotazione con la nuova mai usata si rifiuta.
- **Revoca:** a mano, da subito (`a_mano`). Da sola: la chiave vista dentro un indirizzo di una rotta di Unbundle (`esposta`,
  la stessa difesa della chiave della CI); tutte, con lo use case o il workspace cancellati (cascade).
- **Limiti per chiave:** 1.200 letture e 3.600 scritture l'ora (429 `troppe_richieste`, con `Retry-After`).
- **Difese di ogni rotta:** mai la chiave nell'indirizzo (400 `chiave_nell_indirizzo`, e la chiave si revoca); niente
  `Origin` (403 `origine`); solo JSON (415 `json`); al massimo 64 KB (413 `troppo_grande`); 503 `non_disponibile` finché la
  migrazione 0045 non è pronta (durante il self-heal, o se è fallito).
- **Idempotenza:** per chiave naturale, non con l'intestazione `Idempotency-Key` (il volume di un agente riempirebbe il
  registro della CLI): una sintesi con `id` una volta per caso; un esito il primo; un giudizio uno per esecuzione e giudice;
  il battito si ripete senza danni. Una ripetizione risponde come la prima, con `ripetuta: true`.

### 2.1 Gli errori comuni di `/api/agente/*`

| Codice | Stato | Messaggio |
|---|---|---|
| `chiave` | 401 | «Chiave dell'agente mancante, scaduta o revocata: chiedine una nuova a Lateral Space.» |
| `chiave_nell_indirizzo` | 400 | «La chiave non va mai nell'indirizzo: è stata bloccata. Serve una chiave nuova.» |
| `non_trovato` | 404 | «Questo caso non è quello della chiave.» (anche per un caso di un altro workspace) |
| `dati_non_validi` | 400 | il campo e la regola, per esempio «esito: fatto, passato_a_una_persona, fermo o errore.» |
| `esecuzione_sconosciuta` | 409 | «Questa esecuzione non è ancora arrivata a Unbundle: manda prima la sintesi.» |
| `troppe_richieste` | 429 | «Troppe richieste: riprova tra poco.» |
| `non_disponibile` | 503 | «Unbundle non riceve ancora l'esercizio: riprova tra qualche minuto.» |
| `area_spenta` | 503 | «Unbundle non è attivo per questo workspace: riprova più tardi.», con `Retry-After: 300`: l'area spenta (o esclusa) per il workspace della chiave |

Per il modello 1.9.0 (revisione del modello, decisione del titolare): 401 `chiave` (una chiave revocata, scaduta o sbagliata) e
404 `non_trovato` fermano l'agente; 503 (`non_disponibile`, `area_spenta`), 429 e la rete che non risponde valgono «Unbundle
non risponde» (§3.2: il gradino di riserva, al più il 2). Fino alla revisione l'area spenta rispondeva 404 `non_trovato`.

Un caso chiuso o sospeso non è un errore: lo stato risponde «fermo» con il motivo, e le sintesi si ricevono ancora (l'agente
può aver lavorato prima di leggerlo).

## 3. L'API dell'agente

### 3.1 `POST /api/agente/esecuzioni` · la sintesi di un'esecuzione (contratto 5)

Il corpo di oggi (modello 1.6.0, `componenti/telemetria`) vale ancora, così com'è:

```json
{ "caso": "XX-0049", "versione": "3", "esito": "fatto", "durata_ms": 1840, "costo_eur": null,
  "modelli": { "lettura": "anthropic/claude-haiku-5-5" }, "token": { "ingresso": 1200, "uscita": 340 },
  "traccia": "4bf92f3577b34da6a3ce929d0e0e4736", "quando": "2027-03-12T10:42:00.000Z" }
```

Il modello 1.N aggiunge (tutti facoltativi, una sintesi senza è quella di prima):

| Campo | Tipo | Che cosa |
|---|---|---|
| `id` | testo, 8-64 caratteri `[A-Za-z0-9_-]` | l'id dell'esecuzione: lo stesso per `esiti` e `giudizi`; con `id` la sintesi si riceve una volta sola |
| `rilascio` | 7-40 cifre esadecimali | il commit del deploy (`VERCEL_GIT_COMMIT_SHA`) |
| `gradino` | uno dei cinque gradini | il gradino con cui l'esecuzione ha lavorato |
| `riserva` | booleano | ha risposto il modello di riserva, almeno una volta |
| `regole` | intero 0-100 | quante regole «decide una persona» sono scattate |
| `unita` | intero 0-1.000.000 | le unità di lavoro (le richieste lavorate, per la misura del mese della 8.3b) |
| `braccio` | `base` o `prova` | il braccio della prova al 10 % (solo con una prova in corso) |
| `prova` | `{ "ruolo": "lettura", "modello": "anthropic/claude-haiku-5-5" }` | la prova in corso, in tutti e due i bracci |
| `costo_usd` | numero ≥ 0 o null | il costo dell'esecuzione in dollari, dal listino (come il banco) |

- `caso` è il codice del caso della chiave (un altro: 404). `esito` è uno tra `fatto`, `passato_a_una_persona`, `fermo`,
  `errore`. `durata_ms` da 0 a 86.400.000. `modelli` al massimo 20 ruoli (`[a-z][a-z0-9_-]{0,39}` → l'id di un modello).
  `traccia` null o 1-64 caratteri `[A-Za-z0-9_-]`. `quando` un istante ISO tra 7 giorni fa e 5 minuti da adesso.
- Mai testi, mai dati personali: un campo che non è in questo elenco si rifiuta (400), così un testo non entra per sbaglio.
- La risposta: `{ "ricevuta": true }` (con `ripetuta: true` per un `id` già arrivato). La telemetria non legge la risposta:
  una sintesi che non arriva non ferma mai l'agente.
- A ogni sintesi Unbundle controlla gli allarmi del caso, al massimo una volta al minuto (§5).
- (Revisione del modello 1.9.0) Dal modello 1.9.0 ogni sintesi manda `gradino`. Quando le impostazioni di main (§4.1,
  `versioneModello`) dicono 1.9.0 o dopo, le sintesi degli ultimi 7 giorni con i campi del modello 1.N (`id` o `rilascio`) ma
  senza `gradino` si contano e «Esercizio» lo dice a chi costruisce, nella pagina e nella CLI: «N sintesi degli ultimi 7 giorni
  non dicono il gradino: con il modello 1.9 ogni sintesi lo manda…». Non passano più in silenzio come quelle della 1.6.0, che
  invece non contano (nemmeno nei giorni subito dopo il passaggio alla 1.9.0). È una riga dello stato, non un allarme (nessun
  tipo nuovo); al cliente non si mostra.

### 3.2 `GET /api/agente/stato?caso=XX-0049` · acceso o fermo, gradino, giudici

```json
{ "caso": "XX-0049", "acceso": true, "motivo": null, "gradino": "2_approva_una_persona", "versione": 7,
  "giudici": { "attivi": true, "campione": 0.05 }, "aggiornato": "2027-03-12T10:42:00.000Z" }
```

- `Cache-Control: private, max-age=30`: l'agente lo rilegge al massimo ogni 30 secondi.
- `acceso: false` con `motivo`: `fermato` (una persona l'ha fermato), `caso_sospeso`, `caso_chiuso`. Un caso sospeso o chiuso
  risponde «fermo» subito, prima ancora che il controllo lo scriva nello storico.
- `gradino`: uno di `0_ombra`, `1_propone`, `2_approva_una_persona`, `3_da_solo_con_soglia`, `4_da_solo`. Uno use case senza
  stato ancora (mai fermato né salito) risponde `0_ombra`, acceso, giudici spenti: il gradino della prudenza.
- `giudici.attivi` è falso finché il responsabile non li accende con l'ok del titolare al tetto, e da quando la spesa del
  mese arriva al tetto. `campione`: la parte delle esecuzioni da giudicare (0,05 se non si dice altro).
- `versione` cresce a ogni cambio: l'agente può dire nei log con quale stato ha agito.
- **La riserva prudente (modello):** se lo stato non risponde per 10 minuti, l'agente usa `gradini.riserva` di `agent.yaml`,
  al più il gradino 2 e mai più alto dell'ultimo letto; se l'ultimo letto era «fermo», resta fermo. «Non risponde»: la rete,
  un 5xx, 503 `non_disponibile` o `area_spenta` (l'area spenta per il workspace della chiave, con `Retry-After: 300`), 429.
  Invece 401 `chiave` (una chiave revocata, scaduta o sbagliata) e 404 `non_trovato` (un caso che non è quello della chiave)
  **fermano** l'agente (modello 1.9.0, decisione del titolare). L'URL dell'interruttore di oggi
  (`AGENT_FACTORY_INTERRUTTORE_URL`) resta: vince il più prudente dei due.
- Unbundle segna l'ultima lettura (al massimo una scrittura al minuto) e dice in pagina quando l'agente non legge lo stato.
- **Finché l'agente non ha mai letto lo stato** (il modello 1.6.0 non lo legge), «Ferma» e i gradini restano registrati ma
  l'agente non li vede: la pagina, le finestre, lo storico, la campanella e le e-mail lo dicono («registrato; l'agente non lo
  legge ancora»), senza promettere tempi, e dicono come fermarlo oggi: l'interruttore del contratto 10
  (`AGENT_FACTORY_INTERRUTTORE_URL` che risponde `{"acceso": false}`, in 30 secondi) o `AGENT_FACTORY_SPENTO=1` nelle
  variabili del progetto Vercel dell'agente, con un deploy nuovo. La prima lettura toglie l'avviso.

### 3.3 `POST /api/agente/esiti` · l'esito della persona su un'esecuzione

```json
{ "caso": "XX-0049", "esecuzione": "3f2b9c1e-5d6a-4f0b-9c1e-0a1b2c3d4e5f", "esito": "accettata" }
```

- `esito`: `accettata`, `corretta`, `rifiutata`; in ombra (gradino 0) `uguale` o `diversa` (uguale o diversa da quello che ha
  fatto la persona). «Senza correzioni» vuol dire `accettata` più `uguale` sul totale degli esiti.
- Il primo vale: ripetuto, anche con un altro esito, risponde `{ "registrato": false, "ripetuto": true }`. Mai chi l'ha dato.
- L'esecuzione deve essere arrivata prima con la sua sintesi (con `id`): se no 409 `esecuzione_sconosciuta`, da riprovare.

### 3.4 `POST /api/agente/giudizi` · i giudizi a campione di un'esecuzione

```json
{ "caso": "XX-0049", "esecuzione": "3f2b9c1e-…",
  "giudizi": [ { "giudice": "fonte_prezzo", "passa": false, "criterio": "senza_fonte",
                 "modello": "anthropic/claude-haiku-5-5", "costoUsd": 0.0004 } ] }
```

- Al massimo 10 giudizi. `giudice` è la chiave della rubrica (`[a-z][a-z0-9_]{0,39}`), `criterio` il codice di un criterio
  della rubrica (facoltativo, `[a-z][a-z0-9_]{0,59}`), `modello` l'id del modello del ruolo `giudizio`, `costoUsd` ≥ 0.
- Mai il testo del giudizio: un campo in più si rifiuta. Un giudizio per esecuzione e giudice: ripetuto non cambia niente.
- I giudizi non chiedono la sintesi prima (girano subito dopo l'esecuzione): il rilascio lo prendono dalla sintesi quando c'è.
- Risposta: `{ "registrati": 1, "ripetuti": 0 }`.

### 3.5 `POST /api/agente/battito` · «sono vivo»

```json
{ "caso": "XX-0049", "rilascio": "a1b2c3d" }
```

Ogni 15 minuti, dal cron del progetto Vercel dell'agente (n8n: un workflow a orario). Solo per gli agenti che girano da soli:
il primo battito accende l'allarme «L'agente non dà segni» (45 minuti senza battito). Risposta: `{ "ricevuto": true }`. A ogni
battito Unbundle controlla gli allarmi del caso, al massimo una volta al minuto.

### 3.6 `POST /api/agente/mcp` · l'MCP dell'agente, per Cowork

Streamable HTTP senza stato, risposte JSON, con la chiave dell'agente in `Authorization`. Tre strumenti, con il caso della
chiave (nessun argomento `caso`):

| Strumento | Argomenti | Come |
|---|---|---|
| `stato` | nessuno | come `GET /api/agente/stato` |
| `esito` | `{ esecuzione, esito }` | come `POST /api/agente/esiti` |
| `report_run` | i campi della sintesi senza `caso` | come `POST /api/agente/esecuzioni` |

Cowork lavora solo ai gradini 0-2 (lo lancia sempre una persona) e non manda il battito. Una richiesta JSON-RPC alla volta:
un batch risponde 400 `batch` (il limite della chiave conta le richieste).

## 4. Le impostazioni da `agent.yaml`

### 4.1 `POST /api/ci/impostazioni` (la CI di main, chiave della CI e token OIDC)

Con `Idempotency-Key: gh-<esecuzione>-<caso>-impostazioni`, a ogni unione su main che tocca un caso, e con il token OIDC di
GitHub Actions in `X-Unbundle-Oidc` (§4.3): senza, o con un token che non è di un push su `main` del repository della chiave
sul `commit` del corpo, 403 `solo_da_main` («Le impostazioni arrivano solo da un push su main: serve il token OIDC di GitHub
Actions (il modello 1.9.0 lo manda da solo, con id-token: write).»); con le chiavi di GitHub che non si leggono, 503
`oidc_non_disponibile` con `Retry-After: 60`. Il caso è uno di quelli registrati sul repository della chiave (404 altrimenti),
aperto.

```json
{ "caso": "XX-0049", "commit": "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678", "versioneModello": "1.9.0",
  "ricetta": "rispondi@2", "profilo": "codice",
  "gradini": { "riserva": "1_propone", "obiettivo": "3_da_solo_con_soglia", "limiti": "richieste semplici",
               "soglie": { "3_da_solo_con_soglia": { "senzaCorrezioni": 0.95, "settimane": 4, "minimo": 200 } } },
  "allarmi": { "errori": 0.05 },
  "giudici": [ { "chiave": "fonte_prezzo", "domanda": "Il prezzo ha la sua fonte?", "soglia": 0.95,
                 "critico": false, "tuttaLUscita": false } ],
  "misure": { "benefici": ["preparare_risposta"] },
  "tracce": "https://cloud.langfuse.com/project/abc/traces/" }
```

- `commit` le 40 cifre di main. `gradini.soglie` per gradino: `senzaCorrezioni` (0-1), `settimane` (1-8, le settimane che
  Unbundle legge), `minimo` (1-100.000),
  `giudici` (0-1, solo per il gradino 4). Le soglie che mancano sono quelle del catalogo (§5.2), poi della ricetta.
- `allarmi`: le soglie di §5.3 per chiave (`errori`, `erroriRientro`, `silenzioMinuti`, `pocoLavoroOre`, `costoStima`,
  `costoMedia`, `lentezza`, `riserva`, `riservaRientro`, `giudiceCalo`), tutte facoltative.
- `giudici`: al massimo 20. `domanda` la scrive il team (al massimo 200 caratteri): è la domanda della rubrica, mai testo del
  cliente.
- `misure.benefici`: le chiavi dei benefici «ore» dello use case da misurare (8.3b); al massimo 20.
- `tracce`: dove si aprono le tracce del caso, solo `https://` verso il nome dello strumento (mai un indirizzo IP, `localhost`
  o un nome locale); il link di un giudizio è `tracce` più l'id della traccia, e la pagina scrive l'host accanto a «Apri la
  traccia». La specifica non dà un elenco di strumenti: la revisione della PR su main lo protegge.
- `profilo`: `codice`, `langgraph`, `agent_sdk`, `cowork` o `n8n`. Con `cowork` Unbundle non chiede né approva gradini oltre il 2.
- Risposta: `{ "ricevute": true }`, con `ripetuta: true` per lo stesso invio (anche dal job rilanciato, con un token nuovo).
- Le impostazioni si scrivono con il segno «da main» (§4.3) e valgono solo con il segno: quelle ricevute prima di questo
  rilascio restano nella tabella, ma non si leggono, e Unbundle misura con le soglie del catalogo (§5.2, §5.3; i giudici con
  la domanda presa dalla chiave, la soglia 0,95 e senza «critico») finché main non le manda di nuovo, con il token.

### 4.2 `POST /api/cli/esercizio`, `azione: "impostazioni"` (una persona): no

(Revisione di sicurezza) Le impostazioni arrivano **solo** dalla CI di main, con la chiave della CI (§4.1): un `«main»`
dichiarato da una persona non si può verificare, e le impostazioni allentano soglie, giudici critici, profilo, limiti e
tracce. La CLI risponde 403 `solo_ci` con il testo «Le impostazioni dell'agente arrivano solo dalla CI di main, con la chiave
della CI: unisci la modifica di agent.yaml su main.»

### 4.3 Solo da main: il token OIDC di GitHub Actions (impostazioni e prove del G2)

(Decisione del titolare: «le impostazioni e le prove G2 solo dalla CI di main».) La chiave della CI (`UNBUNDLE_CI_TOKEN`) è
un segreto del repository: ogni workflow di ogni ramo di chi ha il push lo legge, e la chiave da sola non dice da quale ramo
arriva un invio. Il token OIDC di GitHub Actions sì: lo firma GitHub e dice repository, ramo, evento e commit.

**Il modello (1.9.0).** Il job che parla con Unbundle ha `permissions: id-token: write`, chiede il token con l'audience
`unbundle` (`core.getIDToken("unbundle")`) e lo manda nell'intestazione `X-Unbundle-Oidc` (mai nell'indirizzo, mai nel corpo),
insieme alla chiave della CI, a `POST /api/ci/impostazioni` e a `POST /api/ci/evals` (evals e banco). Il workflow gira sul
push su `main`.

**Che cosa controlla Unbundle** (`src/lib/use-cases/ci/oidc.ts`, modulo puro):

- un JWT `RS256` firmato con una chiave di GitHub: il `kid` nell'insieme di
  `https://token.actions.githubusercontent.com/.well-known/jwks`, letto con un tempo massimo di 3 secondi e tenuto in memoria
  un'ora; un `kid` nuovo (GitHub ruota le chiavi) lo fa rileggere, al più una volta al minuto; se GitHub non risponde valgono
  le chiavi già lette, ma al più un giorno dall'ultima lettura riuscita (poi come senza chiavi: 503);
- `iss` = `https://token.actions.githubusercontent.com`, `aud` = (o contiene) `unbundle`, non scaduto e non di domani (un
  minuto di margine sull'orologio);
- `repository` = il repository della chiave della CI (senza badare alle maiuscole), con il suo `repository_id` (senza: non è
  un token di GitHub); `ref` = `refs/heads/main`, `event_name` = `push`, `sha` = il `commit` del corpo;
- **la chiave legata al repository**: il nome non basta (un repository cancellato, o passato ad altri, e ricreato con lo
  stesso nome ha un altro `repository_id`). Il primo token verificato con una chiave della CI la lega al suo
  `repository_id`; dopo, un token con un altro id non vale: per le impostazioni 403 `altro_repository` («Questa chiave della CI
  è legata a un altro repository GitHub con lo stesso nome: se il repository è stato ricreato, crea una chiave nuova.»), per
  le evals «non verificate». Il legame sta nel segno «da main» (sotto), con la chiave che l'ha scritto: la chiave della CI e i
  repository della famiglia non hanno un campo JSON, e il segno è il solo posto senza migrazione. Una chiave nuova, anche
  dopo una rotazione, parte libera.

Unbundle non conosce il ramo predefinito dei repository: accetta solo `main` (un repository con il ramo predefinito `master`
non passa). Il motivo di un rifiuto va nel log come codice (`ramo`, `evento`, `commit`, `repository_id`, `firma`…); mai il
token.

**Dove vale:**

| Invio | Senza token, o con un token che non vale | Con il token di un push su main |
|---|---|---|
| `/api/ci/impostazioni` | 403 `solo_da_main`, niente scritto | scritte, con il segno |
| `/api/ci/evals` (evals e banco) | ricevute come prima (la CI del modello 1.8.0 continua a funzionare), **non verificate**; così anche quando le chiavi di GitHub non si leggono | ricevute, con il segno |

Le evals non verificate valgono per «Qualità», che lo dice («dalla CI, non verificate da main»); la lettura della CLI ha
`daMain: false`; l'e-mail delle evals in calo non dice «di main». Il **G2** conta solo le evals con il segno (§7).

**Il segno «da main»** sta in un campo JSON che c'era già, sotto la chiave riservata `_da_main` (nessuna migrazione): in
`use_case_agent_settings.step_thresholds` per le impostazioni, in `use_case_eval_runs.models` per evals e banco. Dice il
commit, il repository, `repository_id`, il ramo, l'esecuzione e il tentativo di GitHub, la chiave della CI (`keyId`) e quando
è stato verificato; mai chi ha unito (`actor` non si legge). Nessun corpo lo può scrivere: le chiavi delle soglie sono gradini e quelle dei modelli ruoli che
cominciano con una lettera (`_da_main` è 400), e chi legge i modelli tiene solo i valori di testo.

**Che cosa serve al repository del cliente.** Il token prova «un push su `main`», non «una modifica rivista». **Senza la
protezione di `main`, chiunque abbia il push su `main` può ancora mandare le impostazioni e le prove del G2**: basta un commit
su main con un `agent.yaml` (o un workflow) cambiato. Su `main` ci vuole la protezione del ramo (o un ruleset) con:

- la pull request obbligatoria, con almeno una revisione approvata, e niente push diretti;
- «Dismiss stale pull request approvals when new commits are pushed» oppure «Require approval of the most recent reviewable
  push»: un'approvazione non vale per i commit aggiunti dopo;
- nessuna eccezione: nessuno nell'elenco di chi può aggirare le regole (il «bypass list» del ruleset vuoto; nella protezione
  classica «Do not allow bypassing the above settings»), amministratori compresi;
- in Settings › Actions › General, «Allow GitHub Actions to create and approve pull requests» spento: un workflow non apre e
  non approva da sé la propria pull request.

Consigliato: `CODEOWNERS` per `.github/workflows/` e per gli `agent.yaml`, con «Require review from Code Owners», così il
workflow che chiede il token e le impostazioni dei casi li rivede chi ne risponde. Con la protezione anche il workflow stesso
passa dalla revisione.

**Più avanti**, quando tutti i repository saranno alla 1.9: chiedere il segno anche per la versione del modello che la CI
dice del repository. Oggi la aggiornano anche le evals non verificate (`repoVersionFromCiSql` in
`src/lib/db/queries/use-case-evals.ts`), e la riga della famiglia la tiene per buona (`CI_VERSION_FROM_MAIN_SQL` in
`src/lib/db/queries/use-case-factory-line.ts`): basterà la condizione del segno in tutte e due.

## 5. Che cosa calcola Unbundle

### 5.1 I numeri di «Esercizio» (ultimi 7 giorni)

«Esecuzioni»; «Senza correzioni» (gradini 0-2: `accettata` + `uguale` sugli esiti) oppure «Fatte da solo» (gradini 3-4:
`fatto` sulle esecuzioni); «A una persona» (`passato_a_una_persona` sulle esecuzioni); «Costo per esecuzione» (media di
`costo_usd`).

### 5.2 Le soglie per salire (catalogo)

| Verso | Misura | Soglia | Per | Minimo |
|---|---|---|---|---|
| `1_propone` | in ombra, uguale alle persone | 85 % | — | 100 esiti |
| `2_approva_una_persona` | senza correzioni | 90 % | 2 settimane | 100 esiti |
| `3_da_solo_con_soglia` | senza correzioni | 95 % | 4 settimane | 200 esiti; nessun allarme critico in 2 settimane; i giudici del caso tarati |
| `4_da_solo` | giudici sul lavoro fatto da solo | 97 % | 4 settimane | nessun allarme critico in 4 settimane |

«Per N settimane»: ognuna delle ultime N settimane (finestre di 7 giorni) sopra la soglia. Le soglie si adattano con la
ricetta e con `gradini.soglie` di `agent.yaml`. Contano solo gli esiti del gradino di adesso (da `step_since`, se il gradino è
mai cambiato). «Adesso X %» si dice solo da 20 esiti (o giudizi) in su, nella pagina, nella CLI e nell'e-mail all'AI Board.
«Nessun allarme critico in N settimane» conta dalla chiusura dell'ultimo critico; uno aperto conta adesso. «Pronto», il
pulsante «Chiedi» e la campanella solo con l'agente acceso, nessuna richiesta aperta e il dossier dal collaudo in poi.

### 5.3 Gli allarmi

Quelli di `RILASCIO-8.3-SPEC.md` §2.3, con le soglie predefinite. Un allarme aperto per caso e tipo (per i giudici, per
giudice). Si controllano a ogni sintesi, a ogni battito e a ogni lettura dello stato (al massimo una volta al minuto per caso)
e ogni giorno dal cron di Unbundle (`/api/cron/esercizio`). Ai gradini 3-4 un allarme critico aperto riporta l'agente al
gradino 2: a ogni controllo, sullo stato e sugli allarmi di adesso (anche un allarme diventato critico, o un ok arrivato insieme
al controllo). «Accordo sotto la soglia» usa la soglia del gradino di adesso, anche quella di `gradini.soglie`.

### 5.4 I giudici e la taratura

«nuovo» sotto i 20 confronti con le persone; «tarato» con almeno il 90 % d'accordo sugli ultimi 20; «da tarare» sotto. Per i
giudici con `tuttaLUscita` l'accordo viene dagli esiti (ai gradini 0-2); per gli altri dalla coda di revisione (5 giudizi per
giudice a settimana, «Ha ragione» o «Ha torto»). Mai chi rivede.

### 5.5 La prova al 10 %

Da 200 esecuzioni per braccio: «Conviene» se il braccio `prova` rende almeno come `base` (al massimo 2 punti sotto, errori non
più di 1 punto sopra) e costa almeno il 10 % in meno, oppure rende più di 2 punti sopra senza costare di più; altrimenti «Non
conviene: togli la prova». Mai un modello non approvato: lo controlla il componente `modelli`.

## 6. L'API delle persone (CLI)

Le difese di `/api/cli/*` (8.0b), il token della persona, il caso con il predicato (`resolveCliCase`).

### 6.1 `GET /api/cli/esercizio?caso=XX-0049`

Tutto quello che mostra «Esercizio», a chi legge il progetto: `stato`, `numeri`, `allarmi`, `gradini` (quello di adesso, il
prossimo con la sua misura, la richiesta aperta), `giudici`, `prova`, `storico` (le ultime 20 righe, mai chi), `chiave`
(lo stato della chiave dell'agente, mai la chiave), e `testo`: il blocco da stampare, come nella specifica. Come la pagina,
`prova` e `chiave` solo a chi costruisce (Lateral Space compreso): ai ruoli del cliente `null`.

```
XX-0049 · acceso · gradino 2 di 4 (una persona approva) · nessun allarme
Ultimi 7 giorni: 1.240 esecuzioni · senza correzioni 93 % · a una persona 18 % · 0,004 USD l'una
Gradino 3: senza correzioni ≥ 95 % per 4 settimane (adesso 96 %, da 3)
Giudici: fonte del prezzo 98 % (tarato) · lingua del cliente 100 % (nuovo)
```

Con `&fallimenti=30` (8.3b) arriveranno i conteggi per la skill «migliora»: nella 8.3a il parametro si ignora.

### 6.2 `POST /api/cli/esercizio`

Con `Idempotency-Key`. Le stesse regole della pagina, dagli stessi moduli puri.

| `azione` | Campi | Chi |
|---|---|---|
| `ferma` | `perche` | chi costruisce (anche da fuori), il responsabile, l'AI Board, il responsabile del cliente |
| `riaccendi` | `perche`, `versione`, `okAiBoard` (se l'ha fermato il cliente) | il responsabile del caso |
| `chiedi_gradino` | `gradino` (il successivo), `perche`, `versione` | il responsabile del caso |
| `ok_gradino` | `gradino`, `versione`, `nota` (obbligatoria per il responsabile senza AI Board nel team) | l'AI Board; il responsabile con la nota |
| `modifica_gradino` | `nota`, `versione` | l'AI Board |
| `scendi` | `gradino` (più basso), `perche` | chi costruisce, il responsabile, l'AI Board |
| `chiudi_allarme` | `allarme` (l'id), `perche` | chi costruisce |
| `giudica` | `giudizio` (l'id), `ragione` (`true` o `false`) | chi costruisce; nel registro dell'idempotenza mai chi (D9) |
| `impostazioni` | — | nessuno: 403 `solo_ci` (§4.2) |

- `versione` è la versione dello stato letta con il GET: «ferma» non la vuole e vince sempre; «riaccendi» con una versione
  vecchia si rifiuta (409 `conflitto`). Due «ok» insieme: ne vince uno. «Ferma» su un agente già fermo risponde 409
  `gia_fermo` e la versione sale comunque: un «riaccendi» partito prima non passa.
- Chi costruisce da fuori Lateral Space non chiede, non approva e non riaccende (403 `esterno`).
- I rifiuti: `permesso_negato` (403), `conflitto` (409), `allarme_critico` (409, «C'è un allarme critico aperto: prima si
  chiude, poi si sale.»), `un_gradino_alla_volta` (409), `gradino_non_valido` (400), `prima_il_collaudo` (409), `cowork` (409),
  `nota_con_link` (400: niente indirizzi web né e-mail nelle note, anche senza `https://`).
- Finché l'agente non legge lo stato, «ferma», «riaccendi» e i gradini restano registrati (§3.2).
- Con un Unbundle di prima (404) la CLI dice che la funzione non c'è ancora.

### 6.3 `POST /api/cli/setup`, `azione: "dettagli"`, con la ricetta

```json
{ "caso": "XX-0049", "azione": "dettagli",
  "ricetta": { "chiave": "rispondi", "versione": 2, "nome": "Rispondi alle richieste in arrivo",
               "passi": [ { "titolo": "Legge la richiesta", "fisso": false },
                          { "titolo": "Regole «decide una persona»", "fisso": true } ] } }
```

`ricetta: null` toglie la ricetta («nessuna»). Al massimo 20 passi, titolo di 120 caratteri. Il resto di `dettagli` non
cambia. Il GET di `/api/cli/setup` dice la ricetta del progetto (`progetto.ricetta`).

### 6.4 Il brief

`unbundle context` (al massimo 300 token) ha una riga in più per un caso con l'agente al lavoro:
«In esercizio: gradino 2 · 1 allarme aperto (errori)», oppure «In esercizio: fermo».

## 7. I gate G2 e G3 (il meccanismo della fabbrica)

Il dossier non cambia (nessuna modifica al DDL uc). Un gate della fabbrica si approva con una riga in `uc_gate_reviews`
(`decision = 'approvato'`, le firme in `approvals`, i fatti in `computed`) e il cambio di stato del caso, nella stessa
transazione, con l'attore «sistema» (`checkCaseTransition`). G1 resta quello del catalogo, con proposta e firme.

- **G2** (da «In sviluppo» a «Prova sul passato»): lo approva il responsabile del caso quando le evals di main, al livello
  completo, **dalla CI, verificate da main e con i modelli veri** (`source = 'ci'`, `NOT fake_models`, il segno «da main» di
  §4.3 con il commit della riga), rispettano le soglie. I fatti: commit, qualità, soglie. Le evals di una persona dalla CLI,
  quelle della CI senza il token di main (la 1.8.0, o un ramo che legge il segreto) e quelle con i modelli finti non aprono
  G2.
- **G3** (da «In prova» a «In rodaggio», D7): l'ok dell'AI Board al primo gradino in più (dal gradino 0) vale come firma del
  cliente sul G3. Se nel team non c'è l'AI Board, il responsabile registra l'ok con la nota «chi l'ha dato e quando». I fatti:
  il gradino, le misure fotografate. Il rodaggio dura almeno 14 giorni (regola di oggi); poi il responsabile porta il caso
  «In uso» da sé, come oggi. G4 resta chiuso.
- Prima del collaudo non si sale oltre il gradino 0 (`prima_il_collaudo`).

## 8. Le firme dei moduli puri (Unbundle)

- `src/lib/use-cases/esercizio/vocab.ts`: i gradini, i loro nomi, gli esiti, i lati, gli eventi, gli allarmi, le soglie del
  catalogo.
- `src/lib/use-cases/esercizio/rules.ts`: `exerciseAbilities(roles, facts)`, `checkStop`, `checkRestart`, `checkStepRequest`,
  `checkStepApproval`, `checkStepChange`, `checkStepDown`, `checkAlertClose`, `checkJudgeReview`, `checkJudgesSwitch`.
- `src/lib/use-cases/esercizio/measures.ts`: `windowNumbers`, `weeklyStreak`, `stepReadiness`, `judgeCalibration`,
  `trialVerdict`, `releaseRegression`.
- `src/lib/use-cases/esercizio/alerts.ts`: `evaluateAlerts(facts, thresholds)` → gli allarmi da aprire, rinnovare e chiudere.
- `src/lib/use-cases/esercizio/inputs.ts`: `parseRunSummary`, `parseOutcome`, `parseJudgments`, `parseHeartbeat`,
  `parseAgentSettings`, `parseRecipe`.
- `src/lib/use-cases/esercizio/keys.ts`: la chiave dell'agente (forma, impronta, prefisso, stati, «Da fare per te»).

## 9. Che cosa manca al modello (A8, fuori dalla 8.3a di Unbundle)

`componenti/gradino`, `esiti`, `giudici`, `battito`; `telemetria` con i campi di §3.1; `modelli` con `prova`; `agent.yaml`
(`ricetta`, `gradini`, `giudici`, `allarmi`, `misure`, `tracce`); i nodi n8n; `doctor` C11-C13 e N5; la CI che manda le
impostazioni, e con loro e con le evals il token OIDC (`id-token: write`, audience `unbundle`, `X-Unbundle-Oidc`, §4.3); la
palestra a ogni gradino; lo standard 1.2; la CLI (`esercizio`, `ferma`, `riaccendi`, `gradino`, `allarmi`, `allarme chiudi`,
`giudizi`, `correzioni`). `AGENT_FACTORY_TEMPLATE_VERSION` in Unbundle sale nello stesso rilascio del
modello, mai prima: la 8.3a lascia la 1.6.0.

Con il modello di oggi (1.6.0, e le 1.7.0 e 1.8.0 ancora da unire) Unbundle funziona com'è: le sintesi senza i campi nuovi si
ricevono, e senza esiti, giudizi e battito «Esercizio» mostra quello che c'è.

**Il gradino di partenza dei casi già al lavoro (prima del modello 1.9.0).** Un caso che oggi, con la 1.6.0, lavora al
gradino 1 o 2 di `agent.yaml` in Unbundle è ancora a `0_ombra`: senza la riga dello stato, oppure con una riga nata da una
sintesi mandata con la chiave, da un battito, da una lettura dello stato o da «Ferma» (tutte al gradino 0). Alla prima
lettura con la 1.9.0 lo stato risponderebbe `0_ombra` e l'agente tornerebbe in ombra. Prima di passare un caso così alla
1.9.0 l'operatore scrive il gradino di partenza con il comando, mai con SQL a mano:

```
node --no-warnings scripts/use-case-admin.ts esercizio-gradino --workspace <id> --case XX-0049 --to 2 \
  --reason "Al gradino 2 in agent.yaml dal modello 1.6.0" --actor <userId>
# a secco: lo stato di adesso e che cosa farebbe; poi lo stesso con
#   --apply --confirm-authorized --confirm-database <host/database> --environment production --production-approved
```

Scrive solo se il caso è ancora a `0_ombra`, il suo gradino non è mai cambiato (nello storico nessun «approvato», «sceso»,
«sceso da solo») e il dossier è prima del collaudo: da «In prova» in poi il primo gradino in più vuole l'ok dell'AI Board e
firma il G3 (D7), e si chiede come sempre («Chiedi il gradino»). Tutto ricontrollato dopo il lock: un upsert della riga dello
stato che fa salire la versione e chiude una richiesta di gradino aperta, più la riga «approvato» dello storico con chi
(`--actor`, una persona di Lateral Space con l'e-mail verificata, `UC_LS_EMAIL_DOMAINS`) e perché (`--reason`), in una
transazione sotto il lock dello stato del caso, lo stesso delle azioni dell'esercizio. Già a quel gradino: «niente da cambiare» (si può
rilanciare). Un caso già salito o sceso: si ferma e dice lo stato di adesso. Con la riga dello storico le misure per salire
contano dal gradino di partenza (`step_since`). Poi il deploy della 1.9.0.
