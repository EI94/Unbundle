# Casi d'uso · Runbook di produzione

Cosa fa Pierpaolo, in che ordine, per accendere i dossier dei Casi d'uso in produzione, tornare indietro e gestire gli incidenti. Riferimenti: `docs/casi-duso/DESIGN.md` §7.1 (P0), `docs/use-case/PIANO-LAVORI.md` §7 e `docs/casi-duso/AMBIENTE.md` (variabili e harness).

Regole di questo documento:
- **Niente valori.** Qui ci sono solo nomi di variabili, comandi e controlli. I segreti si generano sul proprio computer e si scrivono solo nella dashboard di Vercel o nella shell del momento.
- **Nessun nome di cliente.** Workspace e casi si indicano con il loro UUID o con un codice inventato (XX-0012).
- **Ogni passo in produzione lo esegue Pierpaolo.** Gli agenti lavorano solo sul harness locale (`127.0.0.1`).

| § | Contenuto |
|---|---|
| 1 | Prima del go-live: decisioni e controlli |
| 2 | Variabili per ambiente |
| 3 | Migrazione 0018 (ramo Neon, poi produzione) |
| 4 | Go-live per workspace |
| 5 | Ritorno indietro |
| 6 | Incidenti |
| 7 | Richieste sui dati, conservazione e cancellazione |
| 8 | Schema, seed e template |
| 9 | Controlli: `uc-doctor`, `perf-smoke`, CI, log |
| 10 | Use case: «Chiedi al referente», la campanella per persona, gli avvisi a chi ha chiesto |

---

## 1. Prima del go-live

**Decisioni di Pierpaolo** (`docs/use-case/PIANO-LAVORI.md` §7.1):
1. **Regione delle funzioni Vercel** (domanda 3 di `DESIGN.md` §9.2). Vale per tutto Unbundle. Se la scelta è Francoforte, in `vercel.json` si aggiunge una riga e si fa un deploy:
   ```json
   "regions": ["fra1"]
   ```
   Il pacchetto C11 **non** l'ha aggiunta: senza la decisione la regione resta quella di oggi. Dopo la scelta, controllare che anche gli store Blob (standard e zona personale) siano in Europa: dashboard Vercel › Storage › store › Settings › Region.
2. **Workspace e data del go-live** (domanda 4). Ogni workspace dei dossier deve avere **già** la pagina Use case accesa (`USE_CASE_HUB_WORKSPACES`, §4): con `*` lo è ogni workspace che non sta in `USE_CASE_HUB_EXCLUDE`.
3. **Testi legali** (domanda 2) e **scheda privacy A.8** prima di qualunque dato reale nella zona personale.

**Prerequisiti tecnici**
- `feat/casi-duso` unito in `main` con il sì di Pierpaolo (`PIANO-LAVORI.md` §2.4, unione 1), con `UC_ENABLED` spento in produzione.
- La pagina Use case (hub) unita e accesa per i workspace che riceveranno i dossier: **la pagina Use case si accende prima dei dossier**.
- P0-16 fatto prima di togliere la voce «Casi d'uso» e di reindirizzare `/casi-duso`: `use-case-admin dossier-dups` a zero doppioni (righe complete e incomplete) **prima della 0020**, poi `use-case-admin dossier-links` dopo la 0020. `uc-doctor` (§9.1) mostra zero doppioni. Finché `dossierLinksReady` non è vero (o la lettura non riesce) il layout tiene la voce «Casi d'uso» sotto «Use case» e non reindirizza `/casi-duso`: un dossier senza scheda resta raggiungibile dalla barra.
- La 0020 si applica **prima** del deploy del codice della pagina Use case: senza, la prima richiesta esegue nella funzione tutto il DDL di recupero (idempotente, una transazione, advisory lock), con lock ALTER durante una richiesta vera, e un errore DDL fa rispondere 500 a ogni pagina use_cases finché non riesce.

**Cosa cambia anche nei workspace con la pagina Use case spenta** (fuori da `USE_CASE_HUB_WORKSPACES`, o in `USE_CASE_HUB_EXCLUDE`) (accettato: stringe la privacy come il commit di produzione 2ae98a7, art. 15.4; D4, D13, D14 valgono per tutti i workspace, non solo per quello dell'AI lab):
- i contributori non vedono più matrice, punteggi e testi in `/portfolio`, `/portfolio/review/<id>`, `/use-cases`, `/use-cases/<id>` e `/plan`; il link di condivisione mostra a chi non è membro solo titolo, fase e «Quando»;
- i segnali «nuova proposta» della campanella vanno ai soli revisori; i testi dei ruoli cambiano per tutti;
- le scritture REST scrivono una riga di Storia e fanno salire `version`; il flusso di invio da Slack è idempotente e svuota i testi della bozza;
- il cron `weekly-pulse` rifiuta un `CRON_SECRET` assente o vuoto (§2);
- l'avvio di un dossier da una scheda arrivata dal connettore porta nel dossier, in sola lettura, problema, soluzione, area e strumenti (decisione del 19/10/2026), anche con l'area spenta: mai il proponente, e solo dove la sezione Casi d'uso è accesa.
Per tenere uno di questi workspace come oggi servirebbe legare D4 a `isUseCaseHubWorkspace`: non si fa, perché riaprirebbe ai contributori dati che la produzione ha già chiuso.

## 2. Variabili per ambiente

Si impostano **a mano** nella dashboard di Vercel, ambiente per ambiente. `scripts/sync-vercel-env.mjs` non copia più gli interruttori né la chiave della zona personale.

| Variabile | Produzione | Anteprima (ramo Neon di sviluppo) | Note |
|---|---|---|---|
| `UC_ENABLED` | `true` solo al go-live | `true` per le prove | interruttore generale |
| `UC_WORKSPACE_IDS` | UUID separati da virgole; vuota = sezione spenta ovunque | UUID, oppure `*` | `*` non vale in produzione; ogni UUID deve avere anche la pagina Use case accesa (`USE_CASE_HUB_WORKSPACES`, `*` compreso, e fuori da `USE_CASE_HUB_EXCLUDE`) |
| `USE_CASE_HUB_WORKSPACES` | `*`: pagina Use case accesa per ogni workspace, anche per quelli creati dopo; oppure UUID separati da virgole | come in produzione | `*` vale anche in produzione (a differenza di `UC_WORKSPACE_IDS`). I prerequisiti di un workspace nuovo li scrive l'app alla creazione (`docs/use-case/DESIGN.md` §12.1): riga di config spenta (slug dal nome più 8 caratteri dell'id: lo slug «pulito» lo dà l'operatore) e modello v2 solo se il workspace non ha né modello né use case. Un modello che c'è non lo tocca mai: un workspace di prima ancora in v1 (o riportato in v1 con `scoring-v2 --revert`) resta com'è, `use-case-admin doctor` lo segnala (`scoring_v2`) e si passa con `scoring-v2 --apply --workspace` |
| `USE_CASE_HUB_EXCLUDE` | facoltativa: UUID separati da virgole con la pagina Use case spenta anche con `*` | come in produzione | il ritorno indietro per un cliente senza togliere `*`; un `*` qui non spegne nulla |
| `UC_SCHEMA_SELF_HEAL` | assente oppure `off`; mai `on` | facoltativa (assente = self-heal acceso) | in produzione (`VERCEL_ENV=production`) il self-heal è spento se la variabile non dice `on`: l'app esegue solo la sonda e risponde 503 se lo schema non è aggiornato |
| `UC_LS_EMAIL_DOMAINS` | domini di Lateral Space | come in produzione | serve anche con i dossier spenti (pagina Use case) |
| `UC_SECRET` | obbligatoria | consigliata | `openssl rand -base64 32`; senza, le scritture dei link rispondono 503 |
| `CRON_SECRET` | obbligatoria | consigliata | senza, i cron uc e `weekly-pulse` rispondono 401 |
| `NEXT_PUBLIC_APP_URL` | `https://…` del dominio pubblico | mai l'URL della singola anteprima | origine dei link nelle email |
| `RESEND_API_KEY`, `UC_EMAIL_FROM` | sì | facoltative | tracciamento di aperture e clic **spento** sul dominio del mittente |
| `UC_EMAIL_REPLY_TO` | sì, se il mittente non riceve posta | facoltativa | un solo indirizzo semplice; reply-to di email dei dossier, riepiloghi e avvisi a chi ha chiesto (e delle email ai referenti quando chi ha chiesto non è più revisore). Assente: nessun reply-to, `uc-doctor` avvisa |
| `BLOB_READ_WRITE_TOKEN` | store standard | store di prova | file della zona standard e quarantena |
| `UC_PERSONAL_ZONE_KEY`, `UC_PERSONAL_BLOB_READ_WRITE_TOKEN` | solo dopo la scheda A.8 | solo per le prove | store Blob **separato**; la chiave non si ruota (perderla = dati personali illeggibili, §6.2) |

Mai su Vercel: `UC_ADMIN_DATABASE_URL`, `UC_LOCAL_STORAGE_DIR`, `UC_TEST_*`.

**Anteprime solo verso un ramo Neon di sviluppo**: un'anteprima collegata al database di produzione ne cambierebbe lo schema al primo avvio (self-heal dell'app).

## 3. Migrazione 0018

Il DDL uc non parte da una richiesta in produzione: lì il self-heal uc è spento, salvo un `UC_SCHEMA_SELF_HEAL=on` scritto a mano (da non fare). La 0018 si applica a mano, prima del deploy che la usa.

1. **Ramo Neon dalla produzione** (console Neon › Branches › Create branch, dal punto di adesso). Copiare l'URL del ramo solo nella shell.
2. **Applicare la 0018 sul ramo**, dalla checkout del commit da rilasciare:
   ```sh
   psql "$URL_DEL_RAMO" --no-psqlrc --single-transaction --set=ON_ERROR_STOP=1 -f drizzle/0018_uc_casi_duso.sql
   ```
   È idempotente: una seconda esecuzione non cambia nulla (i `NOTICE … already exists, skipping` sono normali).
3. **Sonda e controlli** sul ramo, in sola lettura:
   ```sh
   UC_ADMIN_DATABASE_URL="$URL_DEL_RAMO" UC_ENABLED=true UC_SCHEMA_SELF_HEAL=off \
     node --no-warnings scripts/uc-doctor.ts --environment preview
   ```
   Le righe `sonda` e `doppioni` devono essere `OK`.
4. **Prova a vuoto del seed e del template** (nessun accesso al database senza `--apply`): `scripts/uc-load-template.ts --file …` e `scripts/uc-seed-case.ts --file …` (§8).
5. **Tempi sul ramo**: un'anteprima collegata al ramo, poi `perf-smoke` (§9.2) contro l'anteprima solo se Pierpaolo lo decide; altrimenti i tempi del harness.
6. **Produzione**: punto di ripristino Neon (console › Branches › main › Restore point, o un ramo di backup), poi lo stesso `psql` del punto 2 sull'URL di produzione, poi `uc-doctor --environment production` (§9.1).
7. **Solo dopo**, deploy con `UC_ENABLED` ancora spento. L'accensione è il §4.

drizzle-kit non vede le tabelle `uc_*` da nessuno dei due lati: dal codice legge `src/lib/db/schema.drizzle-kit.cjs` (gli schemi senza le tabelle uc) e dal database le toglie con `tablesFilter`. Una prova sicura, senza database: `npx drizzle-kit export --dialect postgresql --schema ./src/lib/db/schema.drizzle-kit.cjs` non contiene nessun `uc_`. Sul database di produzione la regola resta comunque: mai `npm run db:push`, `db:generate` o `db:migrate` senza il sì di Pierpaolo.

## 4. Go-live per workspace

Ordine: prima il workspace di Lateral Space, poi un cliente alla volta. **La pagina Use case prima dei dossier.**

1. Il workspace ha già la pagina Use case accesa (`USE_CASE_HUB_WORKSPACES=*`, o il suo UUID nell'elenco, e non in `USE_CASE_HUB_EXCLUDE`) e la pagina funziona.
2. `uc-doctor --environment production` senza errori (§9.1), con il nuovo UUID già nella variabile che si sta per salvare (si prova nella shell prima di toccare Vercel).
3. Vercel › Settings › Environment Variables › Production: aggiungere l'UUID a `UC_WORKSPACE_IDS` (virgola come separatore). Al primo go-live anche `UC_ENABLED=true`.
4. Redeploy della produzione (le variabili valgono dal deploy successivo).
5. Controlli a mano: il dossier si apre per chi è membro; un workspace fuori elenco riceve 404 su `/dashboard/<ws>/casi-duso/<caso>`; `GET /api/cron/uc-freshness` con il `CRON_SECRET` risponde con `"workspaces": <n>`; le intestazioni di `/r/<token>` hanno la `Content-Security-Policy` (§9.4).
6. **Regole del Vercel Firewall** (una volta, prima del primo link a un cliente), in Vercel › Firewall › Custom Rules, azione «Rate limit», chiave l'IP:
   | Regola | Condizione | Limite indicativo |
   |---|---|---|
   | link personali | `GET` e percorso che inizia con `/r/` | 60 richieste al minuto per IP |
   | API dei link | percorso che inizia con `/api/r/` | 120 richieste al minuto per IP |
   | MCP dei dossier | percorso che inizia con `/api/mcp/casi` | 60 richieste al minuto per IP |
   I limiti dell'app (`uc_rate_limits`) restano: il firewall ferma prima le raffiche.
7. **Log drain e avviso** (P0-6): Vercel › Settings › Log Drains verso lo strumento di log scelto; un avviso quando le righe JSON con `"level":"error"` e `"area":"uc…"` superano, per esempio, 20 in 10 minuti (§9.5).

## 5. Ritorno indietro

- **Un workspace**: togliere il suo UUID da `UC_WORKSPACE_IDS` e fare redeploy. Le pagine del caso e le loro rotte (file, esporta, registro), l'elenco `/casi-duso` e `/casi-duso/nuovo`, le azioni sul caso, il MCP dei dossier e i cron di quel workspace rispondono come a sezione spenta (404); i link `/r` e `/api/r` dei suoi casi rispondono «link non valido», come un link scaduto; la campanella non mostra più i suoi casi; i dati restano. Ogni azione sul caso porta il suo workspace e nessuna parte senza: il vecchio «Nuovo caso» (`createCaseAction`), che poteva, non c'è più.
- **La pagina Use case di un cliente** (con `USE_CASE_HUB_WORKSPACES=*`): se il workspace è in `UC_WORKSPACE_IDS`, prima toglierlo da lì (un workspace dei dossier escluso è un errore di `uc-doctor`). Poi aggiungere il suo UUID a `USE_CASE_HUB_EXCLUDE` (UUID intero, virgola come separatore) e fare redeploy. **Controllo obbligatorio**: nella shell, con gli stessi valori di Vercel per `USE_CASE_HUB_WORKSPACES` e `USE_CASE_HUB_EXCLUDE`, `use-case-admin doctor --workspace <uuid>` (sola lettura) deve dire `areaAccesa: false`. Una voce con un errore di battitura, un UUID tagliato o due UUID separati da spazi invece che da virgola si ignorano in silenzio, e l'area resta accesa. I dati restano; togliendo l'UUID dall'esclusione l'area torna com'era.
- **Tutta la sezione**: `UC_ENABLED` a qualunque valore diverso da `true`, redeploy. Nessuna tabella si cancella. **Attenzione**: con la sezione spenta i cron uc rispondono 404, quindi si ferma anche la conservazione notturna dei file (§7.1), che è un obbligo. Se la sezione resta spenta più di qualche giorno, i casi chiusi oltre i 30 giorni si cancellano a mano con `purge-case` (§7.3); alla riaccensione il cron riprende da solo i file arretrati (fino a 500 per notte).
- **Codice**: redeploy del deploy precedente (Vercel › Deployments › Promote). La 0018 resta ed è solo additiva. I dossier sono in uso: anche il codice precedente legge le tabelle uc, e le trova come le ha lasciate. Le migrazioni dopo la 0018 sono anch'esse solo additive e il codice di prima ignora le tabelle che non conosce; prima di premere il ritorno si guarda la sezione 10.x del rilascio (alcuni chiedono di togliere a mano le righe della campanella di tipi nuovi).
- **Schema rotto in produzione**: con il self-heal spento (il default in produzione) le rotte uc rispondono 503 e il resto dell'app funziona. Riapplicare la 0018 (§3, punto 2); la richiesta dopo riparte senza redeploy.

## 6. Incidenti

### 6.1 Link personale trapelato

1. Il Responsabile del caso apre il caso › Persone › **«Revoca tutti i link»**. Nuova epoca dei link: tutte le richieste aperte e i token MCP del caso si revocano, le voci «Chiesta» tornano da chiedere.
2. Si rimandano i link ai referenti giusti (Persone › Invia).
3. Nei log cercare le righe con `"area":"uc.r"`: il token non c'è mai (`/r/[token]`), si guardano orari e codici d'errore.
4. Se il link è finito in un sito pubblico: il percorso del token è già `noindex` e `no-store`; chiedere comunque la rimozione.

### 6.2 Chiave della zona personale persa

La chiave (`UC_PERSONAL_ZONE_KEY`) non si ruota e non ha copia nell'app. Senza la chiave i valori e i file della zona personale sono illeggibili (sono cifrati), ma il resto del caso funziona.
1. Non generare una chiave nuova sopra la vecchia: i dati vecchi diventerebbero illeggibili per sempre e i nuovi si mescolerebbero.
2. Cercare la chiave nel gestore delle password e nella cronologia delle variabili di Vercel.
3. Se è persa: chiudere la zona personale (togliere `UC_PERSONAL_ZONE_KEY` e `UC_PERSONAL_BLOB_READ_WRITE_TOKEN`), informare il titolare del trattamento, chiedere di nuovo i dati personali necessari dopo una nuova chiave e un nuovo store, e cancellare il vecchio store dalla dashboard di Vercel.
4. **Righe dei file rimaste senza store.** Dopo la cancellazione del vecchio store le righe dei file personali puntano a oggetti che non esistono più: la pulizia notturna le salta e le conta (`retention.unreachable` nella risposta di `uc-freshness`, un avviso nel log), e `purge-case` di un caso con file personali si fermerebbe (`Archivio personale non configurato`). Prima di configurare il nuovo store, con le variabili dello store **non** impostate nella shell:
   ```sh
   UC_ADMIN_DATABASE_URL=… node --no-warnings scripts/uc-case-admin.ts forget-personal-files \
     --apply --confirm-authorized --confirm-database <host>/<db> --environment production --production-approved   # piano: numero di file
   … forget-personal-files --confirm-files <n> --apply …                                                               # le chiude
   ```
   Le righe restano senza percorso, cancellate con il motivo `archivio_rimosso` e l'evento `file.cancellato`. Il comando si rifiuta se lo store della zona personale è ancora configurato.

### 6.3 Cron fallito

- `uc-reminders` (giorni feriali, 08:00 UTC) e `uc-freshness` (ogni notte, 03:00 UTC). Vercel › Cron Jobs mostra l'esito; la risposta contiene solo conteggi (`errors`, `deferred`, `workspaces`).
- 401: `CRON_SECRET` mancante o diverso. 404: `UC_ENABLED` spento. 503: schema uc non aggiornato (§3).
- `errors > 0`: nei log, righe `"area":"uc.cron"` con il passo e il codice. Ogni passo si riprova da solo al giro dopo; `deferred: true` vuol dire tempo finito, il resto parte al giro dopo.
- Per rilanciarlo a mano: `curl -H "Authorization: Bearer $CRON_SECRET" https://<dominio>/api/cron/uc-freshness` (il segreto solo nella shell).

### 6.4 Rimbalzi di Resend

- Resend › Emails mostra le email rimbalzate (`bounced`) o segnate come spam. L'app non riceve webhook: la notifica risulta inviata.
- Il Responsabile del caso corregge l'email del referente in Persone e rimanda la richiesta; se il referente non ha un'email valida, Lateral Space copia il link e lo manda a mano.
- Molti rimbalzi dallo stesso dominio: controllare SPF, DKIM e DMARC del dominio di `UC_EMAIL_FROM` in Resend › Domains.
- Coda ferma con «email non configurata»: mancano `RESEND_API_KEY`, `UC_EMAIL_FROM` o `NEXT_PUBLIC_APP_URL` (`uc-doctor` lo dice).

### 6.5 Errori in aumento

Le righe JSON hanno `{level, area, op, code, pgCode, digest, workspaceId, caseId, durationMs}`. `digest` lega la riga all'errore mostrato all'utente; `pgCode` è lo SQLSTATE di Postgres (per esempio `42P01` tabella mancante: schema da migrare). Mai token, email o valori.

## 7. Richieste sui dati, conservazione e cancellazione

### 7.1 Conservazione (automatica)

Il cron `uc-freshness` toglie ogni notte i file dei casi **chiusi da oltre 30 giorni** (o dopo `retention_until`, se registrata) dai due archivi, e lascia la riga senza percorsi con l'evento `file.cancellato` motivo `conservazione_scaduta`. Restano le prove scritte usate dal caso (designazione dei firmatari, blocchi, gate) fino alla cancellazione del caso. Gira su tutti i workspace, anche spenti: è un obbligo, non una funzione. Non gira se tutta la sezione è spenta (`UC_ENABLED`, §5). I file di uno store non configurato si saltano e si contano a parte (`retention.unreachable`, §6.2).

### 7.2 Richiesta dell'interessato (accesso, rettifica, cancellazione)

1. **Identificare** la persona: referente (`uc_contacts`, per workspace) o utente di Unbundle. Annotare la data della richiesta (risposta entro 30 giorni).
2. **Accesso**: dal caso, menu «⋯» › Esporta (dati del caso) e Persone (dati del referente). Mai mandare dati di altre persone.
3. **Rettifica**: Persone › modifica del referente.
4. **Cancellazione del referente**: su un caso aperto, Persone › **«Anonimizza»** (nome sostituito dall'etichetta del ruolo, email, telefono e account tolti; si rifiuta se ha richieste aperte: prima «Revoca» o «Revoca tutti i link»). Se i suoi casi sono chiusi la pagina non lo permette: si usa `uc-case-admin anonymize-contact` con le stesse regole (sotto). Un referente usato solo da un caso cancellato con `purge-case` lo anonimizza la purge stessa (§7.3). Le risposte già date restano come dato del caso, senza il nome.
   ```sh
   node --no-warnings scripts/uc-case-admin.ts anonymize-contact --case <uuid di un suo caso> --contact <uuid del referente>   # prova a vuoto
   UC_ADMIN_DATABASE_URL=… node --no-warnings scripts/uc-case-admin.ts anonymize-contact --case <uuid> --contact <uuid> \
     --apply --confirm-authorized --confirm-database <host>/<db> --environment production --production-approved
   ```
   Rifiuti: `richieste_aperte` (revocare prima i link), `firmatario_designato` (firmatario di un caso non chiuso: cambiare prima la designazione), `conflitto` (referente di un altro workspace o già anonimizzato).
5. **Cancellazione di tutto il caso** (fine del rapporto, richiesta del titolare): §7.3.
6. **Contesto**: «Contesto» › «Appunti» › «Cerca una persona», con il nome e con l'e-mail; «Togli … da tutto»; i documenti trovati si tolgono uno per uno; i messaggi della chat di Discovery che la citano si trovano con l'SQL di sola lettura su `conversations` e `messages` del workspace e si cancellano solo su richiesta esplicita. Dopo «Togli … da tutto», per ogni use case con un dossier i cui fatti sono cambiati, premere «Aggiorna il pacchetto» in «Progetto dell'agente»: `CONTESTO.md` nel repository del caso tiene il testo vecchio fino al pacchetto successivo. Le versioni di prima del pacchetto (le righe k1…kn-1 di `use_case_packages`) tengono il loro `CONTESTO.md` com'era: si serve solo l'ultima («Progetto dell'agente», `unbundle start`), ma le righe vecchie restano nel database. Se un nome può essere arrivato in `CONTESTO.md` (il pacchetto toglie solo i nomi che Unbundle conosce), chiedere al proprietario prima di cancellare a mano le righe vecchie (mai un agente).
7. Registrare la risposta data (data, cosa si è fatto) fuori dall'app, senza copiare i dati.

### 7.3 Cancellazione di un caso (`uc-case-admin purge-case`)

Cancella il caso in cascata (tutte le tabelle uc del caso), toglie i suoi file dai due archivi (percorsi registrati e prefissi `uc/q|s|p/<workspace>/<caso>/`), revoca i token MCP del caso e anonimizza i referenti del caso che nessun altro caso del workspace usa (nel piano `contactsToAnonymize`, nell'esito `contactsAnonymized`; la loro coda di email si annulla). Restano gli eventi di audit e i referenti usati da altri casi (§7.2 punto 4).

```sh
# 1. prova a vuoto: nessun accesso al database
node --no-warnings scripts/uc-case-admin.ts purge-case --case <uuid>

# 2. piano: legge righe per tabella, oggetti e token, non cancella (manca --confirm-code)
UC_ADMIN_DATABASE_URL=… BLOB_READ_WRITE_TOKEN=… UC_PERSONAL_BLOB_READ_WRITE_TOKEN=… \
node --no-warnings scripts/uc-case-admin.ts purge-case --case <uuid> \
  --apply --confirm-authorized --confirm-database <host>/<db> --environment production --production-approved

# 3. cancellazione: con il codice del caso letto nel piano (e --allow-open se il caso non è chiuso)
… purge-case --case <uuid> --confirm-code XX-0012 --apply --confirm-authorized \
  --confirm-database <host>/<db> --environment production --production-approved
```

- Se un archivio non risponde, il comando si ferma **prima** di toccare il database: si rilancia.
- Esito `APPLIED`: `remaining` vuoto, `objectsDeleted`, `tokensRevoked` e `contactsAnonymized` contati. `APPLIED_WITH_LEFTOVERS` (uscita 1): una tabella ha ancora righe del caso, da guardare prima di chiudere la richiesta. `referenti_cambiati`: un referente del piano è stato legato a un altro caso nel frattempo; nessuna riga cancellata, si rilancia.
- **Decisione aperta di Pierpaolo (P0-8).** L'accettazione di P0-8 chiede «0 righe uc» dopo la purge, ma le righe di `uc_events` del caso restano: la tabella è a sola aggiunta (trigger `uc_guard_append_only`) e l'audit sopravvive al caso per scelta. Non hanno valori, ma hanno gli id degli attori (`actor_user_id`, `actor_contact_id`), `ip_hash` e `user_agent`. Le strade: (a) tenere l'audit così e riscrivere l'accettazione in «0 righe uc del caso tranne `uc_events`»; (b) far pseudonimizzare alla purge gli eventi del caso (vuotare `actor_contact_id`, `ip_hash` e `user_agent`), che richiede un'eccezione al trigger nel DDL uc (pacchetto C11b, `ddl.ts`). Finché Pierpaolo non sceglie vale (a).
- Prima della produzione, la stessa cosa sul ramo Neon (con `--environment preview`).

## 8. Schema, seed e template

- **Template**: `scripts/uc-load-template.ts --file templates/uc/<key>/<version>.json [--publish] [--restrict-workspace <uuid>]`, prima a vuoto, poi con `--apply` sul ramo Neon e infine in produzione. Un template pubblicato è immutabile: si pubblica una nuova versione.
- **Seed di un caso reale**: `scripts/uc-seed-case.ts --file <seed privato> …`. Il seed e il template del cliente non entrano mai in git (`docs/casi-duso/.gitignore`). Prima a vuoto (piano, conteggi, report di scansione), poi `--apply` sul ramo, poi in produzione. Idempotente sul codice del caso.
- **Regola del gate e ambiente AI**: `scripts/uc-case-admin.ts confirm-gate-policy | set-ai-environment | set-ai-processing`, sempre con una prova scritta del caso.
- Ordine al primo cliente: 0018 (§3) › template › seed › `uc-doctor` › go-live del workspace (§4).

## 9. Controlli

### 9.1 `uc-doctor`

Sola lettura: variabili (presenza e forma, mai i valori), poi, con `UC_ADMIN_DATABASE_URL`, il database in una transazione `READ ONLY`: tabelle uc, sonda dello schema, dossier doppi sulla stessa scheda (righe complete e incomplete, la stessa condizione della 0020), indice unico, dossier senza scheda madre, workspace accesi presenti.

```sh
# variabili dell'ambiente nella shell (mai un file .env nella checkout), poi:
UC_ADMIN_DATABASE_URL=… node --no-warnings scripts/uc-doctor.ts --environment production
node --no-warnings scripts/uc-doctor.ts --environment preview --no-db --json
```

Esce con 1 se c'è un errore. In produzione sono errori: `*` in `UC_WORKSPACE_IDS`, un workspace dei dossier senza pagina Use case, `UC_SCHEMA_SELF_HEAL=on`, segreti o store mancanti a sezione accesa, `NEXT_PUBLIC_APP_URL` non https, sonda falsa, doppioni.

### 9.2 `perf-smoke`

Budget di P0-5: TTFB p95 < 800 ms al primo caricamento e < 500 ms nella navigazione, HTML < 300 KB, payload RSC < 200 KB, al massimo 4 round-trip per navigazione. Sul harness (`docs/casi-duso/AMBIENTE.md` §4.4), con l'app avviata in modalità produzione:

```sh
node scripts/uc-test/start-app.mjs --build && node scripts/uc-test/start-app.mjs --production &
node --no-warnings scripts/uc-test/perf-smoke.mjs --as ls-lead,owner-cliente --runs 10 --round-trips
```

La misura su un ramo Neon (WP13) si fa con un'anteprima collegata al ramo, solo con il sì di Pierpaolo.

### 9.3 CI

`.github/workflows/uc.yml` gira su GitHub dopo un push approvato: `uc-write-migration.ts --check`, `npm run check`, migrazioni su un Postgres 16 (dalla 0018 due volte), suite di integrazione uc una alla volta, `database.integration.test.ts` per ultima. Nessun segreto.

### 9.4 Intestazioni dei link

`curl -sI https://<dominio>/r/qualcosa` deve mostrare `content-security-policy: frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'; connect-src 'self' https://vercel.com https://*.blob.vercel-storage.com; img-src 'self' data: blob:`, più `x-robots-tag: noindex, nofollow`, `cache-control: no-store` e `referrer-policy: no-referrer`. Lo stesso su `/api/r/…`.

### 9.5 Log

Ogni errore del server (`src/instrumentation.ts`) e ogni lettura MCP, cron e self-heal uc scrive una riga JSON (`src/lib/uc/log.ts`). La durata dei caricatori (`durationMs`) c'è per l'accesso al caso (`"op":"accesso_caso"`, una volta per richiesta), le letture MCP e i cron; i caricatori delle pagine (`uc-views`, `uc-shell`, `uc-header`) li misura WP13 con lo stesso `timeUc`. Il percorso dei link personali è sempre `/r/[token]`. Per l'avviso sul tasso d'errore si filtra `"level":"error"` e `"area":"uc"`, `"uc.r"`, `"uc.mcp"`, `"uc.cron"` o `"uc.schema"`.

### 9.6 MCP dei dossier

Il server `unbundle-casi` resta in sola lettura. Lo strumento `list_use_cases` si chiama ora `list_cases`; il vecchio nome resta come alias per una release e poi si toglie (solo nel server stdio `mcp/unbundle-casi-server.mjs`, che per l'alias chiama la stessa rotta). Chi ha installato il server lo riscarica dal pannello «Sviluppo con Claude» del caso.

## 10. Use case: «Chiedi al referente», la campanella per persona, gli avvisi a chi ha chiesto

Riferimento: la SPEC del pacchetto (parti 1 e 2). La funzione vive nell'area «Use case» e **non dipende da `UC_ENABLED` né da `UC_WORKSPACE_IDS`**: spegnere i dossier non la spegne. Per spegnerla: `USE_CASE_REFERENTS=off`.

### 10.1 Variabili

| Variabile | Produzione | Note |
|---|---|---|
| `USE_CASE_REFERENTS` | assente (accesa) oppure `off` | `off`: niente pannello, i link rispondono «non valido», il cron risponde 404, nessuna email ai referenti né a chi ha chiesto. La campanella per persona continua a funzionare. |
| `USE_CASE_REFERENTS_PRIVACY_EMAIL` | facoltativa | L'indirizzo dell'informativa per accesso, rettifica e cancellazione. Assente: `UC_EMAIL_REPLY_TO`, poi l'indirizzo dentro `UC_EMAIL_FROM`. |
| `RESEND_API_KEY` | **solo Produzione** | Mai in Preview: le anteprime usano il database di produzione. Il codice spegne comunque la funzione con `VERCEL_ENV=preview`. |
| `UC_EMAIL_FROM` | `Lateral Space via Unbundle <indirizzo@dominio-verificato>` | In Resend: dominio verificato (SPF, DKIM) e **tracciamento di aperture e clic spento** (riscriverebbe i link `/rispondi/` e aggiungerebbe un pixel). |
| `UC_EMAIL_REPLY_TO` | un indirizzo che riceve posta (es. `persona@lateralspace.ai`) | Il mittente sta su un sottodominio che non riceve posta. Email al referente: reply-to = l'email verificata di chi ha chiesto finché è revisore del workspace; altrimenti questa. Avvisi a chi ha chiesto e email dei dossier: sempre questa. Assente o non valida: nessun reply-to. |
| `UC_SECRET` | già impostata | Obbligatoria per le scritture della pagina pubblica su ogni ambiente Vercel (limite per IP). Senza, «Chiedi al referente» resta fermo con l'avviso «Le risposte dal link non sono attive…» e richieste e promemoria aspettano in coda (`risposte_non_attive`): nessun link da cui non si può rispondere. |
| `BLOB_READ_WRITE_TOKEN` | già impostata | Store privato: caricamenti diretti fino a 20 MB. Senza, solo fino a 4 MB passando dal server. |
| `CRON_SECRET` | già impostata | `/api/cron/use-case-referents` (lun–ven alle 09:00 UTC) risponde 401 se manca o è diversa. |
| `UC_ENABLED` | non letta qui | `UC_ENABLED=false` ferma solo i dossier. |
| `USE_CASE_CLIENT_NOTICES` | **assente (spenta ovunque)**; a mano, un workspace alla volta | Gli avvisi alle persone del cliente (oggi solo «Autorizza i fornitori», §10.8): UUID di workspace separati da virgole. `*` non accende niente, una voce che non è un UUID intero si ignora. Vale solo dove vale anche «Chiedi al referente» (area accesa, `USE_CASE_REFERENTS` non `off`, mai in anteprima). |

### 10.2 Migrazione 0024 (a mano, prima del deploy)

**Prima del merge su `main`**: Vercel pubblica in produzione a ogni push su `main`, quindi il merge è già il deploy. La 0024 va applicata (passi 1–5) prima di unire il ramo, non dopo.

Se il deploy arriva lo stesso prima della 0024: il self-heal dell'app prova la 0024 al primo avvio a freddo, dentro una richiesta. Un suo errore (per esempio `lock timeout` dietro una transazione lunga) non ferma le pagine: si registra (`[db/ensure-schema] 0024 self-heal failed`), l'app serve senza «Chiedi al referente» (le scritture di «Cosa serve» saltano il segno «Informazioni complete»), e ogni processo riprova al massimo ogni 5 minuti. Applicare la 0024 a mano come qui sotto.

1. Restore point su Neon.
2. Controllo di sola lettura: `SHOW TimeZone;` deve dare `GMT`, `UTC` o `Etc/UTC` (la campanella legge `weekly_signals.created_at`, un `timestamp` senza fuso, come UTC). Se no, fermarsi.
3. In un momento tranquillo: `psql --no-psqlrc --single-transaction --set=ON_ERROR_STOP=1 -f drizzle/0024_use_case_referents.sql`.
4. `SELECT <USE_CASE_REFERENTS_PROBE_SQL>` (da `src/lib/db/use-case-hub-referents-ddl.ts`) deve dare `true`. Il DDL è solo additivo: il codice di prima ignora le tabelle nuove e il CHECK più largo.
5. Mai drizzle-kit, mai `db:push`. Il self-heal dell'app (`ENSURE_VERSION` 18) trova lo schema aggiornato e non fa niente.

Prima della migrazione: `node scripts/use-case-test/schema-check.mjs` sul cluster locale (casi 18–20: due applicazioni, self-heal, produzione di oggi, TimeZone).

Il ramo `feat/chiedi-al-referente` ha i deploy spenti (`vercel.json`, `git.deploymentEnabled`): un'anteprima applicherebbe la 0024 al database di produzione prima della revisione.

### 10.3 Accensione

1. Deploy (dopo 10.2). `GET /api/cron/use-case-referents` con `CRON_SECRET`: soli conteggi, tutti a zero.
2. Un responsabile del cliente (function_lead, exec_sponsor o transformation_lead, email non di Lateral Space) autorizza i sub-responsabili in Impostazioni › Sub-responsabili. La scheda c'è anche senza dossier. Senza autorizzazione «Chiedi al referente» resta fermo con il suo avviso e nessuna email parte (righe in attesa, `sub_responsabili_mancanti`).
3. `RESEND_API_KEY` e `UC_EMAIL_FROM` in Produzione, poi un nuovo deploy. Prima decidere cosa fare delle righe dei dossier in attesa: il dispatcher dei dossier le manderebbe in ritardo. Le righe della coda dei referenti e degli avvisi più vecchie di 2 giorni lavorativi si annullano da sole (`troppo_vecchia`).
4. Prima richiesta a una casella di prova fuori dai domini di Lateral Space, poi ai referenti veri.

Regole del Firewall di Vercel (chiave: IP), accanto a quelle di `/r/`: `GET /rispondi/*` 60 al minuto; `/api/rispondi/*` 120 al minuto; facoltativa `/api/workspaces/*/bell` 120 al minuto.

### 10.4 Dati, conservazione e cancellazione

- Conservazione automatica (cron, passo 8): 12 mesi dopo la fine di una richiesta, se le sue esigenze non sono più «da verificare», risposte svuotate e file cancellati (codici e date restano). Bozze e file non inviati si cancellano appena la richiesta finisce.
- «Cancella i dati di questa persona» dalla scheda, oppure l'operatore:
  `node --no-warnings scripts/use-case-admin.ts erase-referent --workspace <uuid> --contact <uuid>` (a secco), poi con `--apply --confirm-authorized --confirm-database host[:porta]/database --environment production --production-approved`. Una transazione: richieste revocate («cancellazione»), link revocati, email in coda annullate, risposte svuotate, file segnati cancellati, messaggi tolti; la riga del referente si anonimizza solo se la usa soltanto l'hub. Lo script non ha accesso all'archivio: gli oggetti dei file li cancella il prossimo giro del cron (passo 7). Se il referente è anche in un dossier: `uc-case-admin anonymize-contact` (§7.2).
- Link trapelato: «Revoca il link» dalla scheda (oppure la cancellazione qui sopra). Un cambio d'indirizzo del referente («Correggi l'email») revoca da solo i link partiti al vecchio indirizzo.

### 10.5 La campanella per persona

- Il numero rosso conta le righe **non lette da quella persona** e **più nuove della sua ultima apertura** della campanella; senza una riga di stato, dall'inizio della sua iscrizione. Aprire la campanella azzera il numero; le righe restano evidenziate finché non si aprono o «Segna tutte come lette».
- Dove sta lo stato: `weekly_signal_reads` (segnali letti per persona; `weekly_signals.is_read = true` vuol dire «letto per tutti», solo per le righe di prima o ritirate dal riepilogo), `workspace_bell_state` (`seen_at`, la scelta sulle email), `use_case_notifications` (una riga per revisore, use case, tipo e giorno di Roma), `uc_notifications` per le righe dei dossier.
- Controllo di una persona, in sola lettura (UUID inventati):
  ```sql
  SELECT seen_at, referent_emails FROM workspace_bell_state WHERE workspace_id = '<ws>' AND user_id = '<utente>';
  SELECT kind, rome_day, answers, unknowns, documents, read_at FROM use_case_notifications
   WHERE workspace_id = '<ws>' AND recipient_user_id = '<utente>' ORDER BY last_event_at DESC LIMIT 20;
  ```
- Dove portano le righe degli use case: «Risposte arrivate», «Nuovi documenti» e «Informazioni complete» a «Cosa serve» della scheda (`?capitolo=cosa-serve`); «Nessuna risposta» a «Richieste inviate» (`?capitolo=richieste`), la piega delle richieste dentro «Cosa serve», aperta, con il fuoco sul suo riassunto e «Chiedi di nuovo» accanto alla richiesta (senza richieste a vista la scheda arriva a «Cosa serve»); «Pronto da avviare» e «Autorizza i fornitori» come in §10.8. Indietro e Avanti del browser tra due di questi indirizzi della stessa scheda (per esempio «Cosa serve» e poi «Nessuna risposta») arrivano dove dice l'indirizzo a cui si torna: Indietro a `?capitolo=cosa-serve` dà il fuoco al titolo di «Cosa serve» con «Richieste inviate» chiusa, Avanti a `?capitolo=richieste` la riapre con il fuoco sul suo riassunto; lo stesso vale per le pieghe («Dettagli», «Storia»).
- Le notifiche e gli avvisi più vecchi di 90 giorni si cancellano (cron, passo 12).

### 10.6 Avvisi per email a chi ha chiesto

- Coda: `use_case_requester_emails` (una riga per persona, workspace e giorno di Roma) con le voci in `use_case_requester_email_items`. Al massimo un'email al giorno per persona, lun–ven 9–18 di Roma, festivi esclusi.
- Le risposte del referente partono subito (prima email del giorno); documenti e «Nessuna risposta» vanno nell'email del giorno lavorativo dopo, alle 9 (o si uniscono a quella di oggi se non è ancora partita).
- In attesa (`hold_reason`): `email_non_configurata`, `sub_responsabili_mancanti`, `funzione_spenta`. Annullate (`cancel_reason`): `destinatario_non_valido` (email non verificata, non più revisore), `avvisi_spenti` (la persona ha tolto la spunta nella campanella), `nessuna_voce`, `troppo_vecchia` (più di 2 giorni lavorativi dopo `due_at`, che i nuovi tentativi non spostano).
- Il link di ogni voce porta alla scheda: a «Cosa serve» quando ci sono risposte, documenti o «Non lo so» da guardare; a «Richieste inviate» (`?capitolo=richieste`, aperta) quando la voce è solo «Nessuna risposta» (ultimo promemoria o link scaduto), dove si chiede di nuovo. Con il codice di prima (ritorno indietro) un link `?capitolo=richieste` apre la scheda in cima.
- Mai nel testo: risposte, nomi di file, nome o email del referente.


### 10.7 Referente che ha già un account Unbundle

Il referente risponde sempre dal link personale, senza entrare: essere referente non dà accesso a niente e la pagina `/rispondi/` non legge la sessione. Può però avere già un account (per esempio ha partecipato a una formazione, oppure lavora nel workspace).

- **«A chi chiedi?»**: dopo i referenti, le persone del workspace con un account e l'email verificata, in ordine alfabetico, con nome ed email coperta (più «Fa parte del team» per i revisori). Sono le stesse persone di Impostazioni › Persone («Chi ha accesso»): mai i partecipanti ai corsi, mai Lateral Space, mai chi guarda, mai una seconda voce per chi è già un referente. Scegliendo una persona il server ricontrolla tutto e crea il referente collegato al suo account (`uc_contacts.user_id`), oppure usa quello che c'è già.
- **«+ Nuovo referente»** con l'email di un referente che c'è già: si usa quel referente, con il nome che ha (niente «email già in uso»); un referente disattivato dà «Questo referente non è più attivo». Con l'email verificata di una persona del workspace (anche un partecipante ai corsi) il referente nuovo nasce collegato al suo account. I referenti già esistenti, condivisi con i dossier, non si modificano mai dall'hub.
- **Email**: (rilascio 5.1) oggetto «{Azienda}: sei il referente per il caso d'uso «{codice · titolo}»», prima riga «{Nome} ti ha indicato come referente per il caso d'uso «{codice · titolo}».», poi la riga che dice che cos'è un caso d'uso (§10.11). A chi, al momento dell'invio, è membro del workspace senza essere revisore (corsista, contributore) con la stessa email verificata, richiesta e promemoria aggiungono «Hai già un account Unbundle: per rispondere non serve entrare, basta questo link.», senza link alla dashboard. I revisori hanno la riga del team con il link alla scheda (§10, Parte 3). Si ricalcola a ogni invio: chi si iscrive dopo la richiesta riceve la riga nei promemoria.
- **«Correggi l'email»** (solo referenti dell'hub): il collegamento all'account segue l'indirizzo nuovo (l'account con quell'email verificata se è del workspace, altrimenti nessuno).
- Controllo di sola lettura di un referente (UUID inventati): `SELECT user_id IS NOT NULL AS collegato, is_active FROM uc_contacts WHERE workspace_id = '<ws>' AND id = '<referente>';`

### 10.8 «Pronto da avviare» e «Autorizza i fornitori» (0025)

Due avvisi nella campanella, con l'email del giorno lavorativo dopo (stesso trasporto, mittente `UC_EMAIL_FROM` sul sottodominio delle notifiche, reply-to `UC_EMAIL_REPLY_TO`; le email partono solo dal cron dei referenti, lun–ven alle 09:00 UTC, dentro la finestra di Roma). La fase di uno use case resta una decisione di una persona: niente si avvia da solo.

- **«Pronto da avviare»**, solo ai revisori di Lateral Space del workspace (ruolo da revisore, email verificata di `UC_LS_EMAIL_DOMAINS`), mai a chi ha agito: uno use case «Da costruire» approvato per questo trimestre o dopo, senza dossier, con ogni informazione del cliente «A posto» o «Non si applica» (o nessuna). Una volta per passaggio (`use_case_ready_state`); la riga (e il link dell'email, `?capitolo=realizzazione`) porta alla scheda: finché lo use case è pronto, al riquadro «Prossimo passo» con «Avvia la realizzazione» (o «Segna come in realizzazione» con la sezione Casi d'uso spenta) e il fuoco lì, perché la piega «Realizzazione» non ripete il pulsante; quando non lo è più (avviato, trimestre finito, un'informazione di nuovo da chiedere) lo stesso link, anche di un'email già partita, apre la piega «Realizzazione» (o il riquadro «Prossimo passo», se la piega non c'è: per esempio uno use case segnato con «Segna come in realizzazione», senza dossier). Un vecchio link con «#realizzazione» al posto di `?capitolo=` segue la stessa regola. L'arrivo vale una volta per apertura del link: le riletture della pagina dopo un'azione sulla stessa scheda (una scelta in «Quando», un requisito aggiunto in «Cosa serve») non aprono né chiudono pieghe e non spostano il fuoco, anche quando intanto lo use case diventa o smette di essere pronto. La riga sparisce appena lo use case non è più pronto. L'email resta in attesa senza l'ok sui sub-responsabili (`sub_responsabili_mancanti`, come ogni email dell'area) e si annulla da sola dopo 2 giorni lavorativi. Non dipende da `USE_CASE_CLIENT_NOTICES`. Lo stesso giorno un revisore di Lateral Space non riceve anche «Informazioni complete» per lo stesso use case.
- **«Autorizza i fornitori»**, solo con `USE_CASE_CLIENT_NOTICES` acceso per il workspace, solo a chi può dare l'ok (Sponsor esecutivo, Responsabile della trasformazione, Responsabile di funzione, email verificata fuori da Lateral Space): quando una persona di Lateral Space approva o pianifica uno use case con informazioni da chiedere, prepara le domande o prova a chiedere al referente mentre l'ok manca, e dal cron. Al massimo una volta ogni 7 giorni per workspace. La riga porta a Impostazioni › Sub-responsabili; l'email non porta dati degli use case. Con l'ok le righe spariscono, le email in coda si annullano (`autorizzazione_data`) e non si scrive più niente.

**Prima di accendere `USE_CASE_CLIENT_NOTICES`**: l'email di «Autorizza i fornitori» passa da Resend, che è uno dei sub-responsabili da autorizzare. La decisione è del proprietario (o del legale); senza, si lascia spenta.

**Migrazione 0025 (a mano, prima del deploy)**, come la 0024 (§10.2):

1. Restore point su Neon.
2. `psql --no-psqlrc --single-transaction --set=ON_ERROR_STOP=1 -f drizzle/0025_use_case_alerts.sql` (allarga il CHECK dei tipi di `use_case_notifications` con `pronto` e `fornitori`, crea `use_case_ready_state`, `use_case_alert_emails`, `use_case_alert_email_items`, e segna subito come già pronti gli use case pronti oggi: nessuno riceve notizie vecchie).
3. `SELECT <USE_CASE_ALERTS_PROBE_SQL>` (da `src/lib/db/use-case-hub-alerts-ddl.ts`) deve dare `true`; oppure `use-case-admin doctor` (con `USE_CASE_ADMIN_DATABASE_URL` nel comando, come nel controllo di «Accendere gli avvisi al cliente» qui sotto) deve dire `migrazione0025: true`.
4. Mai drizzle-kit, mai `db:push`. Il self-heal (`ENSURE_VERSION` 19) trova lo schema aggiornato e non fa niente. Senza la 0025 l'app funziona come prima e non scrive nessuno dei due avvisi.

Il ramo non si pubblica prima della revisione: le anteprime usano il database di produzione e il self-heal applicherebbe la 0025 lì.

**Accendere gli avvisi al cliente per un workspace**:

1. Vercel › Settings › Environment Variables › Production: `USE_CASE_CLIENT_NOTICES=<uuid del workspace>` (più workspace: `<uuid>,<uuid>`).
2. Redeploy: una variabile nuova vale solo dal deploy dopo.
3. Controllo, di sola lettura: `USE_CASE_ADMIN_DATABASE_URL=<URL di produzione, solo nel comando> USE_CASE_CLIENT_NOTICES=<uuid> USE_CASE_HUB_WORKSPACES=<come su Vercel> UC_LS_EMAIL_DOMAINS=<come su Vercel> node --no-warnings scripts/use-case-admin.ts doctor --workspace <uuid>` (lo script non legge file d'ambiente: senza l'URL non trova il database) deve dire `avvisiCliente: true`; `chiPuòAutorizzare: false` vuol dire che nel workspace nessuno può dare l'ok (nessun avviso parte finché non c'è).

Spegnere: togliere l'UUID e rifare il deploy. Le email già in coda si annullano all'invio (`avvisi_cliente_spenti`); le righe già nella campanella restano finché l'ok manca.

**Controllo di sola lettura** (UUID inventati):
```sql
SELECT ready_since, ready_quarter FROM use_case_ready_state WHERE use_case_id = '<use case>';
SELECT kind, status, hold_reason, cancel_reason, send_on FROM use_case_alert_emails WHERE workspace_id = '<ws>' ORDER BY created_at DESC LIMIT 20;
```

**Ritorno indietro** (Vercel Hobby, un passo, senza skew protection): il codice di prima mostrerebbe le righe `pronto` e `fornitori` senza titolo e con un link a «Cosa serve». Deploy la sera e `main` fermo per circa 24 ore. Se si torna indietro, il proprietario (mai un agente) cancella in produzione `DELETE FROM use_case_notifications WHERE kind IN ('pronto', 'fornitori');`. Le tabelle della 0025 possono restare: il codice di prima non le legge.


### 10.9 «Referente in un tocco» (0026)

Il rilascio 5: i revisori scelgono il referente di uno use case con un'azione sola; il referente riceve subito l'email, conferma lo use case («Sì, è così» / «Correggi»), stima il tempo del lavoro (sempre in ore, mai euro) e chiude ogni domanda (una risposta, un file, «Non ce l'ho» o «È già allegato»). Il referente di uno use case non è una colonna: è il contatto dell'ultima richiesta al referente (`use_case_referent_checks`), nessuno quando quella è revocata.

**Migrazione 0026 (a mano, prima del deploy)**, come la 0024 (§10.2) e la 0025 (§10.8):

1. Prima del deploy, il proprietario: restore point su Neon, poi `psql --no-psqlrc --single-transaction --set=ON_ERROR_STOP=1 -f drizzle/0026_use_case_referent_check.sql` (crea `use_case_referent_checks`, aggiunge `file_required` a `use_case_referent_request_items`, `comment` e `already_attached` a `use_case_need_answers` e un solo CHECK, `use_case_need_answers_comment_check`; non scrive dati).
2. `SELECT <USE_CASE_REFERENT_CHECK_PROBE_SQL>` (da `src/lib/db/use-case-hub-referent-check-ddl.ts`) deve dare `true`, oppure `use-case-admin doctor` (con `USE_CASE_ADMIN_DATABASE_URL` nel comando, come in §10.8) deve dire `migrazione0026: true`.
3. Mai drizzle-kit, mai `db:push`. Il self-heal (`ENSURE_VERSION` 20) trova lo schema aggiornato e non fa niente. Senza la 0026 l'app serve senza «Chiedi al referente» (il pannello non c'è) e la pagina del referente dice «Non disponibile».
4. Il ramo non si pubblica prima della revisione: le anteprime usano il database di produzione e il self-heal applicherebbe la 0026 lì. La serie va in produzione tutta insieme, la sera, con `main` fermo per circa 24 ore dopo (Vercel Hobby: niente skew protection, ritorno indietro di un passo).
5. Ritorno indietro, prima di premerlo: il codice di prima vede una richiesta al referente come una richiesta con le sole domande, quindi la completa senza la conferma (subito, se non ha domande). Il proprietario (mai un agente) legge il numero e decide se revocarle prima: `SELECT count(*) FROM use_case_referent_requests r JOIN use_case_referent_checks c ON c.request_id = r.id WHERE r.status = 'inviata' AND c.submitted_at IS NULL;` (solo un numero). Gli oggetti della 0026 restano.
6. Ritorno indietro, mentre il codice di prima è in produzione: la sua cancellazione, la sua conservazione di 12 mesi e la sua pulizia delle bozze non tolgono commenti e note di conferma. Subito dopo ogni «Cancella i dati di questa persona» fatto sul codice di prima, il proprietario esegue la pulizia (il cron del codice nuovo esegue ogni giorno gli stessi tre statement, `REFERENT_CHECK_SWEEP_SQL`, dopo il ritorno avanti):
```sql
UPDATE use_case_need_answers SET comment = NULL, updated_at = now() WHERE comment IS NOT NULL AND removed_at IS NOT NULL;
UPDATE use_case_referent_checks c SET confirm_note = NULL, purged_at = coalesce(c.purged_at, now()), updated_at = now()
  FROM use_case_referent_requests r WHERE c.request_id = r.id AND r.purged_at IS NOT NULL AND c.confirm_note IS NOT NULL;
UPDATE use_case_referent_checks c SET confirm = NULL, confirm_note = NULL, estimate = NULL, times_per_month = NULL, minutes_each = NULL, updated_at = now()
  FROM use_case_referent_requests r WHERE c.request_id = r.id AND c.submitted_at IS NULL AND r.status <> 'inviata'
  AND (c.confirm IS NOT NULL OR c.confirm_note IS NOT NULL OR c.estimate IS NOT NULL OR c.times_per_month IS NOT NULL OR c.minutes_each IS NOT NULL);
```
7. Dopo il ritorno avanti, una richiesta al referente che il codice di prima ha completato senza la conferma si mostra «Il referente ha risposto» con «Lo use case: nessuna conferma.» sulla scheda: «Chiedi di nuovo» non c'è; «Cambia referente», o la stessa persona scelta di nuovo, chiede la conferma.

**Controllo di sola lettura** (UUID inventati):
```sql
SELECT r.status, c.confirm IS NOT NULL AS confermato, c.estimate, c.submitted_at IS NOT NULL AS inviata
FROM use_case_referent_requests r JOIN use_case_referent_checks c ON c.request_id = r.id
WHERE r.use_case_id = '<use case>' ORDER BY r.created_at DESC, r.id DESC LIMIT 5;
```

### 10.10 «L'impatto, per ogni beneficio» (0027)

Il rilascio 5.1: al passo «L'impatto» della pagina del referente c'è una riga per ogni voce di «Benefici e costi» (ore, euro, qualitative), ognuna con un tocco («Sì» / «È di meno» / «È di più» / «Non so» su una cifra del team, «Ti torna?» con «Sì» / «No» / «Non so» su un beneficio senza cifra, i due numeri oppure «Non so» quando il team non li ha) e un commento facoltativo; sulla scheda il team vede ogni risposta accanto alla sua voce e usa con un clic i numeri di una voce («Usa la stima di {Nome}»). «Non so» su una cifra (decisione del titolare del 04/11/2026) non salva numeri e conta come risposta; sulla scheda si legge «{Nome}: non lo sa.», mai con «Usa la stima di {Nome}»: il team la chiude con «Rivedi la stima» o «Fatto», e finché non lo fa lo use case è «Risposte da verificare» con la riga «Il referente non sa rispondere su una stima.» (una stima diversa, se c'è, viene prima). Gli euro di una voce «euro» il referente li vede (decisione del 04/11/2026); mai punteggi, costi, quote, ore liberate, altri use case o persone. Senza modello del valore resta la stima del tempo del rilascio 5.

**Migrazione 0027 (la applica l'app, al primo avvio dopo il deploy)**, come la 0026 nel rilascio 5 (decisione del titolare del 04/11/2026):

1. Prima del deploy, il proprietario: restore point su Neon. Niente psql: al primo avvio a freddo dopo il deploy il self-heal (`ensureDbSchema()`, `ENSURE_VERSION` 21) trova la sonda della 0027 falsa e applica gli stessi statement di `drizzle/0027_use_case_referent_benefits.sql` (`USE_CASE_REFERENT_BENEFITS_DDL`), in una transazione con l'advisory lock del file e `lock_timeout` 3s: aggiunge `benefits` a `use_case_referent_checks`, crea `use_case_referent_check_benefits` («Non so» vale su ogni voce, sempre senza numeri) e allarga, con lo stesso nome, il CHECK `use_case_referent_checks_submitted_check`; non scrive dati. L'allargamento è l'unico statement non solo additivo (DROP CONSTRAINT e ADD CONSTRAINT … NOT VALID, poi VALIDATE): la condizione nuova è quella della 0026 con `benefits` in OR, quindi ogni riga di prima resta valida. Gli avvii dopo trovano la sonda vera e non fanno niente.
2. Subito dopo il deploy: aprire una pagina dell'app (il primo avvio), poi `use-case-admin doctor` (con `USE_CASE_ADMIN_DATABASE_URL` nel comando, come in §10.8) deve dire `migrazione0027: true`, oppure `SELECT <USE_CASE_REFERENT_BENEFITS_PROBE_SQL>` (da `src/lib/db/use-case-hub-referent-benefits-ddl.ts`) deve dare `true`. Poi la scheda di uno use case con il referente e il suo pannello «Referente» si aprono come prima.
3. Se la sonda resta `false` (nel log «0027 self-heal failed…», per esempio il `lock_timeout` dietro una transazione lunga): l'app serve senza «Chiedi al referente» (il pannello non c'è) e la pagina del referente dice «Non disponibile», come senza la 0026; il self-heal riprova al massimo ogni 5 minuti per processo. La strada di riserva, solo allora, è il file a mano: `psql --no-psqlrc --single-transaction --set=ON_ERROR_STOP=1 -f drizzle/0027_use_case_referent_benefits.sql` (idempotente, con lo stesso lock e lo stesso `lock_timeout`), poi di nuovo il doctor. Mai drizzle-kit, mai `db:push`.
4. Il ramo non si pubblica prima della revisione (le anteprime usano il database di produzione e il self-heal applicherebbe la 0027 lì). Una sola messa in produzione, il 05/11/2026 alle 09:45, quando finisce il fermo di 24 ore dopo il rilascio 5 (scelta del titolare, come per i rilasci 4 e 5), con `main` fermo per circa 24 ore dopo. Una pagina del referente aperta prima del deploy (il rilascio 5, senza Skew Protection) che salva il passo «Il tempo» su uno use case con il modello del valore riceve `link_non_valido` e si ricarica intera: arriva alle righe per beneficio, niente di scritto, il link resta valido.
5. Ritorno indietro, prima di premerlo: il codice del rilascio 5 non legge `use_case_referent_check_benefits`. Una conferma inviata per beneficio si mostra sulla scheda come «Il tempo: nessuna stima del team.» senza numeri, e il riquadro può chiedere «Aggiungi alla stima» / «Non serve» su quello use case; una bozza per beneficio non ancora inviata torna al passo «Il tempo» del rilascio 5 (il referente risponde di nuovo sulle ore). Il proprietario (mai un agente) legge i due numeri e decide: `SELECT count(*) FILTER (WHERE c.submitted_at IS NOT NULL) AS inviate, count(*) FILTER (WHERE c.submitted_at IS NULL) AS bozze FROM use_case_referent_checks c WHERE c.benefits;` (solo numeri). Gli oggetti della 0027 restano.
6. Ritorno indietro, mentre il codice di prima è in produzione: la sua cancellazione dei dati, la sua conservazione di 12 mesi e la sua pulizia delle bozze non toccano le risposte per beneficio. Subito dopo ogni «Cancella i dati di questa persona» fatto sul codice di prima, il proprietario esegue la pulizia (il cron del codice nuovo esegue ogni giorno gli stessi tre statement, `REFERENT_BENEFITS_SWEEP_SQL`, dopo quelli della 0026):
```sql
UPDATE use_case_referent_check_benefits b SET comment = NULL, updated_at = now()
  FROM use_case_referent_requests r WHERE b.request_id = r.id AND r.purged_at IS NOT NULL AND b.comment IS NOT NULL;
DELETE FROM use_case_referent_check_benefits b USING use_case_referent_checks c, use_case_referent_requests r
  WHERE b.request_id = c.request_id AND c.request_id = r.id AND c.submitted_at IS NULL AND r.status <> 'inviata';
UPDATE use_case_referent_checks c SET benefits = false, updated_at = now()
  FROM use_case_referent_requests r WHERE c.request_id = r.id AND c.submitted_at IS NULL AND r.status <> 'inviata' AND c.benefits;
```
7. Dopo il ritorno avanti, le conferme inviate con il codice di prima (`benefits` falso) si leggono come nel rilascio 5: la stima del tempo e «Usa la stima di {Nome}» sulla voce «ore». Lo stesso vale per una conferma cominciata per beneficio con il codice nuovo e finita con quello di prima: il codice di prima scrive la sua stima del tempo (istantanea, scelta, numeri) e `submitted_at` senza toccare `benefits`, che resta vero. Il codice nuovo legge `benefits` solo quando le colonne della stima del tempo sono vuote (`BENEFITS_FLAG_SQL` in `src/lib/use-cases/referent/impact.ts`, in tutti e quattro i lettori: la pagina del referente, il blocco della scheda, le azioni del team, gli stati della lista): la scheda mostra la stima del rilascio 5 da verificare, con «Usa la stima di {Nome}», e la pagina del referente la sua stima, mai le righe per beneficio di prima; una bozza così non ancora inviata mostra le righe per beneficio vuote, e il referente risponde di nuovo. Una riga per beneficio senza risposta si legge «{Nome}: nessuna risposta.», mai «sì». Quante sono, solo numeri: `SELECT count(*) FILTER (WHERE c.submitted_at IS NOT NULL) AS inviate, count(*) FILTER (WHERE c.submitted_at IS NULL) AS bozze FROM use_case_referent_checks c WHERE c.benefits AND (c.team_component_key IS NOT NULL OR c.estimate IS NOT NULL OR c.times_per_month IS NOT NULL OR c.minutes_each IS NOT NULL);`.

**Controllo di sola lettura** (UUID inventati):
```sql
SELECT b.component_key, b.kind, b.answer, b.outcome, c.submitted_at IS NOT NULL AS inviata
FROM use_case_referent_checks c JOIN use_case_referent_check_benefits b ON b.request_id = c.request_id
WHERE c.request_id = '<richiesta>' ORDER BY b.position;
```

### 10.11 Rilascio 5.1: meno paura, «caso d'uso» fuori dalla dashboard

Nessuna migrazione: solo testi e regole del codice.

- **Dati personali** (decisione del titolare del 04/11/2026: «basta che lo diciamo prima nelle informative»): nelle risposte, nella nota di «Correggi» e nei commenti del passo «L'impatto» nomi, email e telefoni non bloccano più e non danno avvisi; dati sanitari e discriminatori si rifiutano sempre, codici fiscali e date di nascita sono un avviso nella bozza e fermano «Invia». Lo stesso per i testi del team: il messaggio al referente («Aggiungi un messaggio») e la risposta del team dalla scheda («Aggiungi una risposta») accettano nomi, email e telefoni di altre persone e rifiutano dati sanitari, discriminatori, codici fiscali e date di nascita (non hanno bozza: si rifiutano subito). I titoli delle domande restano senza nomi, email e telefoni. I file non chiedono più la dichiarazione («Confermo, scelgo il file») né «Servono, lo lascio», e sulla scheda non c'è più «Può contenere dati personali»; il controllo automatico dei file resta uguale (tipo dal contenuto, quarantena, PDF con poco testo a Lateral Space, rifiuto di dati sanitari, discriminatori, codici fiscali e date di nascita), salvo una cosa: nei file del referente e in «Allega un file» del team, le colonne di nomi, cognomi, email, telefoni e indirizzi di un CSV o di un XLSX passano come lo stesso testo in un documento (prima facevano rifiutare il file con il messaggio dei codici fiscali); le colonne di IBAN, documenti d'identità e sesso si rifiutano ancora, con il loro messaggio («Il file ha IBAN, documenti d'identità o il sesso delle persone…»), e il messaggio dei codici fiscali esce solo se il controllo ne ha trovati. `personal_warning` si scrive ancora, come fatto del controllo. I dossier (`/r`) non cambiano: dichiarazione e testi come prima.
- **Informativa** `ucq-2026-11-1`: «Prima di iniziare» è una riga e due punti, con «Leggi l'informativa completa» a un tocco e «Iniziamo»; il testo completo resta intero. Chi aveva letto la versione `ucq-2026-10-1` la vede di nuovo una volta. Una pagina aperta prima del deploy che preme il vecchio «Ho letto, iniziamo» riceve «L'informativa è cambiata: ricarica la pagina e leggila di nuovo.».
- **«Caso d'uso» fuori dalla dashboard**: la pagina pubblica `/rispondi` e ogni email dell'area (richiesta, promemoria, grazie al referente; avvisi a chi ha chiesto; «Pronto da avviare» e «Autorizza i fornitori») dicono «caso d'uso», mai «use case»; la dashboard resta «use case» (l'anteprima dell'email in «Scegli il referente» mostra l'email com'è). Gli oggetti cominciano tutti con il nome dell'azienda: «{Azienda}: sei il referente per il caso d'uso «…»», «{Azienda}: alcune domande sul caso d'uso «…»», «{Azienda}: promemoria sul caso d'uso «…»», «{Azienda}: ultimo promemoria sul caso d'uso «…»», «{Azienda}: nuove domande sul caso d'uso «…»», «{Azienda}: promemoria su {n} casi d'uso», «{Azienda}: grazie per le risposte sul caso d'uso «…»», «{Azienda}: risposte arrivate sul caso d'uso «…»» (e «nuovi documenti», «il referente non sa rispondere», «nessuna risposta», «novità su {n} casi d'uso»), «{Azienda}: il caso d'uso «…» è pronto da avviare». La richiesta dice in una riga che cos'è: «Un caso d'uso è un'attività di lavoro che {Azienda} sta valutando di semplificare con l'intelligenza artificiale.». Il controllo dei testi ha l'ambito `esterno` (`src/lib/use-cases/copy-guard.ts`).

### 10.12 Il marchio nelle email e BIMI

- **Il marchio in cima alle email** (rilascio 5.1): ogni email dell'area «Use case» (referente, avvisi a chi ha chiesto, «Pronto da avviare», «Autorizza i fornitori») comincia con il marchio «U» di Unbundle e, accanto in testo, «Lateral Space via Unbundle». L'immagine è il file statico `public/email/unbundle-u.png` (96×96, mostrato a 32×32; lo rifà `node scripts/render-email-logo.mjs`, `--check` dice se è cambiato), con l'indirizzo assoluto dall'origine pubblica dell'app (`NEXT_PUBLIC_APP_URL`): in produzione `https://www.theunbundle.com/email/unbundle-u.png`. Stesso indirizzo per tutti, senza parametri: non è un pixel e non dice chi ha aperto l'email. Con le immagini bloccate si leggono il testo alternativo «Unbundle» e il nome accanto; il testo semplice dell'email non cambia. Le email dei dossier restano senza immagini. Dopo il deploy: `curl -sI https://www.theunbundle.com/email/unbundle-u.png` deve dare `200` e `content-type: image/png`.
- **L'avatar del mittente in Gmail (BIMI)**: il cerchio accanto a «Lateral Space via Unbundle» in Gmail non viene dall'email ma dal DNS del dominio che spedisce. È lavoro di DNS e di marchio, fuori dal codice; la lista per quando il proprietario decide:
  1. SPF e DKIM allineati per il mittente `notifiche.lateralspace.ai` (Resend firma con DKIM `d=notifiche.lateralspace.ai`): controllare in Resend che il dominio sia «Verified» e in un'email ricevuta che `dkim=pass` e `dmarc=pass`.
  2. DMARC su `lateralspace.ai` oggi è `p=none`: BIMI chiede l'applicazione. Prima `rua=` per i rapporti e qualche settimana di controllo che tutti i mittenti veri (Google Workspace, Resend, gli altri) passino; poi `p=quarantine` (con `pct=100`), poi se va bene `p=reject`. Se c'è `sp=`, non deve essere `none` (vale per `notifiche.`).
  3. Il logo di Lateral Space in SVG Tiny Portable/Secure (profilo `tiny-ps`): quadrato, sfondo pieno, `<title>`, niente script né risorse esterne, piccolo (meno di 32 KB), su un indirizzo https pubblico.
  4. Per Gmail (e Apple Mail) serve un certificato: VMC (con marchio registrato) oppure CMC (marchio in uso da almeno un anno, senza registrazione), da un'autorità ammessa (per esempio DigiCert o Sectigo). Senza certificato Gmail non mostra il logo.
  5. Il record: `default._bimi.lateralspace.ai TXT "v=BIMI1; l=https://<dominio>/bimi/lateral-space.svg; a=https://<dominio>/bimi/lateral-space.pem"` (il mittente `notifiche.lateralspace.ai` usa quello del dominio principale se non ne ha uno suo).
  6. Controllo: un validatore BIMI pubblico sul dominio, poi in Gmail «Mostra originale» di un'email nuova.

### 10.13 L'ok sui sub-responsabili registrato da Lateral Space

Decisione del titolare del 04/11/2026, senza un documento: l'«ok sui sub-responsabili» di un cliente lo può registrare anche Lateral Space, per conto del cliente, con un clic. Nessuna migrazione: la stessa tabella `uc_subprocessor_acks`, a sola aggiunta.

- **Chi**: una persona di Lateral Space (email verificata di `UC_LS_EMAIL_DOMAINS`) con ruolo Sponsor esecutivo, Responsabile della trasformazione o Responsabile di funzione nell'organizzazione o nel workspace (gli stessi ruoli del cliente). Un analista di Lateral Space legge soltanto. Il cliente autorizza come prima, con la casella «Ho i poteri…».
- **Come**: Impostazioni › Sub-responsabili mostra a Lateral Space il testo «Per conto di {cliente}: {cliente}, titolare del trattamento, autorizza Lateral Space … L'ok lo registra Lateral Space. …» e un solo pulsante, non pieno, «Registra l'ok di {cliente}» (nessuna casella). Il testo salvato comincia con «Registrato da Lateral Space per conto di {cliente}» e porta l'elenco della versione; la persona e il ruolo stanno in `declared_by_user_id` e `declared_by_role`.
- **Dopo**: la riga a schermo dice «Ok di {cliente} registrato da Lateral Space ({Nome}) il {data} alle {ora} (lista {versione}).». Anche una riga scritta a mano il cui testo comincia con «Registrato da Lateral Space» (come quella del workspace di prova del 04/11) si legge così. Le righe del cliente restano «Autorizzati da {Nome} il …».
- **Dove arriva Lateral Space**: il riquadro «Prossimo passo» (G4, «Autorizzare i fornitori»), «Scegli il referente» e «Chiedi al referente» danno a chi può registrare l'ok il link «Apri Impostazioni», con la riga «Manca l'ok di {cliente} sui fornitori che usiamo, …: puoi registrarlo tu per conto di {cliente}, in Impostazioni › Sub-responsabili.». L'avviso «Autorizza i fornitori» (campanella ed email, §10.8) resta un avviso al cliente: non va a Lateral Space.
- **Ritorno indietro**: il codice del rilascio 5 legge la stessa riga (l'ok c'è, le porte si aprono) e la mostra come «Autorizzati da {Nome} il …».
- **Controllo di sola lettura** (UUID inventati): `SELECT left(statement_text, 60) AS inizio, declared_by_role, declared_at FROM uc_subprocessor_acks WHERE workspace_id = '<ws>';`

### 10.14 Rilascio 6, parte B: «Più leggero»

Richiesta del titolare del 05/11/2026 («basterebbe un'icona con CTA "Indica il referente"»; «quando c'è la possibilità di semplificare semplifichiamo»), regole nell'analisi funzionale del rilascio 6 (§B, approvata il 05/11/2026; decisioni dell'08/11/2026). Nessuna migrazione: solo schermi e testi della dashboard; i dati, il MCP del team, l'export Excel, le email e `/rispondi` non cambiano.

- **Il passo è un pulsante** (scheda e pannello, `NextStepRow` di `next-step-box.tsx`, i testi in `GUIDED_TEXT.cta` di `src/lib/use-cases/guided.ts`): un'icona e un verbo di due o tre parole che fa il passo da dove si è: «Indica il referente» apre «Scegli il referente», «Chiedi al referente», «Chiedi le informazioni», «Chiedi a un'altra persona», «Sollecita il referente» (apre «Chiedi di nuovo»), «Sollecita le risposte», «Verifica le risposte», «Scegli il trimestre» (porta a «Quando»), «Autorizza i fornitori», «Avvia la realizzazione», «Apri il dossier», «Approva». È pieno solo quando il passo è di chi guarda. Senza un pulsante per chi guarda, l'icona e lo stato in parole («In attesa del referente», «Pronto da avviare», «Manca l'ok sui fornitori», «Nessun passo da fare»). La spiegazione sta nel «?» accanto (clic, Invio o mouse; i lettori di schermo la leggono con il pulsante), «Tocca a …» compare solo quando non tocca a chi guarda. Con le email spente il pulsante del referente resta, bordato, e la finestra dice il motivo; la riga del motivo resta sotto il pulsante. In «Da valutare» «Approva» resta in vista, le altre decisioni nel «⋯».
- **Uno stato si dice una volta**: la testata della scheda non ripete più «Referente: {Nome} · stato»; il blocco «Referente» non dice «Manca il referente.» accanto a «Indica il referente».
- **Il pannello** (`use-case-panel.tsx`): una sola pillola (la fase con «Quando»); origine e tipo stanno nella scheda; niente descrizione; «Valore 9.600 € l'anno» e «Costo 420 € + 300 € l'anno», una riga ciascuno, mai insieme (un importo o una fascia del team con la sua fonte); «Cosa serve · N» con i gruppi aperti e una barra sottile, che apre «Cosa serve» nella scheda; «Non avviare» nel «⋯». Per le finestre del referente il pannello legge il referente come la scheda (`loadUseCaseReferentPanel`, solo per un revisore che vede «Cosa serve» e solo con `?apri=`): una lettura in più all'apertura del pannello.
- **Conteggi al posto degli elenchi nella scheda**: i requisiti aperti stanno dietro «Requisiti · N», chiuso; si apre da solo arrivando a «Cosa serve» (pannello, «Verifica le risposte», campanella ed email con `?capitolo=cosa-serve`, `#cosa-serve`). In «Impatto» le voci di «Benefici e costi» con il loro conto, i chip, «Si misura con» e «Da dove vengono i numeri» stanno dietro «Come si calcola».
- **Le righe senza cifra del blocco «Referente»** (§B.5): «{Nome}: sì.», «{Nome}: no.», «{Nome}: non lo sa.», mai più «succede».
- **Le finestre**: «Scegli il referente» con un motivo che ferma l'invio ha un solo pulsante, «Chiudi».
- **Dopo il deploy**: aprire il pannello e la scheda di uno use case approvato senza referente: il pulsante «Indica il referente» (pieno, con le email accese) apre «Scegli il referente»; il «?» mostra la spiegazione; la scheda mostra «Requisiti · N» chiuso e «Cosa serve · N» del pannello porta lì con l'elenco aperto.
- **Ritorno indietro**: nessun dato nuovo; il codice del rilascio 5.1 legge tutto com'è.

### 10.15 Rilascio 6, parte A: «Il filo con il referente» (0028)

Analisi funzionale del rilascio 6 (§A, approvata il 04/11/2026; decisioni dell'08/11/2026: un filo per domanda, uno per voce di «Benefici e costi» e uno «Generale» per richiesta; i suggerimenti dell'AI accesi, solo ai revisori, mai inviati da soli; il referente modifica una risposta finché il team non la segna «A posto», poi può solo aggiungere). Non è una chat: ogni scambio resta attaccato alla domanda, alla voce o a «Generale» della sua richiesta, e il referente usa sempre lo stesso link.

**Che cosa fa il team** (scheda, solo i revisori che modificano «Cosa serve»; i contributori vedono solo le parole degli stati):

- **«Chiedi un chiarimento»** sotto ogni risposta del referente (una domanda, una voce di «Benefici e costi», la conferma «In generale»): una riga (2–300 caratteri; nomi, email e telefoni sì; dati sanitari, discriminatori, codici fiscali e date di nascita no), alla stessa persona sullo stesso link. Il server: la richiesta deve essere attiva («inviata» o «completata», link non scaduto, dati non cancellati); un chiarimento alla volta per risposta (`chiarimento_aperto`, ricontrollato dentro il batch dopo il lock della richiesta: due invii insieme, da due revisori o due schede, ne aprono uno solo); l'informazione torna «In attesa»; una richiesta completata torna «inviata» (`reopened_at`, promemoria da adesso), tranne quando la stessa persona ha già un'altra richiesta «inviata» su questo use case (l'indice `use_case_referent_requests_live_unique` ne vuole una sola: succede con «Scegli il referente», che resta con le regole del rilascio 5, o con le richieste nate nel rilascio 5.1): allora il chiarimento resta sulla richiesta completata e attiva, con il suo link e la sua email «un chiarimento», senza promemoria; il link si rinnova per 30 giorni con i suoi token (`renewed_at`); l'email al referente («{Azienda}: un chiarimento sul caso d'uso «…»», mai il testo) entra nel promemoria del giorno: in orario d'ufficio, al massimo una al giorno, altrimenti alle 9 del giorno lavorativo dopo. Con le email spente, l'ok sui fornitori mancante o le risposte dal link non attive la finestra dice il motivo e ha solo «Chiudi».
- **«Messaggi»** nel blocco «Referente»: il filo in ordine di tempo, con «Tocca a noi» o «Tocca al referente» nella riga dello stato; «Rispondi» su un dubbio del referente (una riga, anche su una richiesta completata: l'email «una risposta sul caso d'uso «…»» parte sul link ancora valido); «Fatto» su una sua risposta a una voce o a «Generale» («Usa la stima di {Nome}» e «Tieni la nostra» su quella voce la chiudono anche loro). Sotto ogni domanda i suoi messaggi, in «Risposte e file · n» (o «Messaggi · n»), e «Aggiornata il …» su una risposta cambiata.
- **Domande nuove alla stessa persona**: «Chiedi al referente» o «Scegli il referente» in modo «chiedi» verso chi ha già una richiesta attiva su questo use case la usano (sotto «Nuove domande» sulla sua pagina, `follow_up`), riaperta e rinnovata; «Aggiungi domande» vale anche su una richiesta completata con il link valido, ma non quando la stessa persona ne ha un'altra «inviata» qui: la scheda non lo offre e il server risponde `richiesta_aperta` (le domande vanno a quella viva, che «Chiedi al referente» sceglie da sé). Una persona con una richiesta viva resta «(richiesta già aperta)» nella finestra in tre passi: le domande si aggiungono con «Aggiungi domande» (stesso risultato).
- **Due stati nuovi**, nelle card, nel filtro «Referente», nel blocco e in «Prossimo passo»: «Il referente ha chiesto qualcosa» (prima di tutto; «Rispondi al referente», pieno, porta al blocco) e «Chiarimento in attesa» (prima di «In attesa del referente»; senza pulsante, «Tocca al referente.»). Una voce con un chiarimento in attesa non aspetta più il team. Un chiarimento o un dubbio aspetta qualcuno solo finché la sua richiesta è attiva: dopo la scadenza (o la cancellazione dei dati) non risponde più nessuno, quindi non tiene lo use case su «Il referente ha chiesto qualcosa» o «Chiarimento in attesa», la riga nel filo resta da leggere senza «Rispondi», e la voce torna da guardare («È di meno», «È di più»: «stima»); lo stesso nella lista (`threadCountsColumnsSql`, `benefitClarifyingSql`) e nel blocco (`threadFactsByRequest`). Nel blocco «Chiedi un chiarimento» sulla conferma sta subito sotto «Lo use case: confermato.», prima delle voci (in fondo quando non ce ne sono), e la finestra cita «Lo use case: sì, è così.» (o la nota).
- **Il referente** modifica una risposta inviata finché il team non la segna «A posto» o «Non si applica» (decisione 3), poi resta «Aggiungi qualcosa» (vedi sotto).
- **Campanella ed email a chi ha chiesto** (la stessa finestra di sempre): un dubbio del referente dà la riga «Il referente ha chiesto qualcosa» (tipo `domanda`, porta a «Cosa serve») e l'email «{Azienda}: il referente ha una domanda sul caso d'uso «…»»; una sua risposta a un chiarimento, un'aggiunta o una modifica contano come una risposta («Risposte arrivate»). Una modifica conta una volta al giorno (di Roma) per risposta: le altre modifiche dello stesso giorno cambiano il testo («Aggiornata il …») senza campanella, senza avviso e senza un'altra riga «risposta cambiata» nella Storia.

**Che cosa vede il referente** (`/rispondi/<token>`, «caso d'uso», telefono prima di tutto, un solo pulsante pieno):

- **Il link resta vivo dopo «Invia»**: con qualcosa di nuovo la pagina apre su «Da completare» («Hai 2 novità.»), con solo le novità, una scheda ciascuna: «Chiarimento» (la domanda del team, «Il team chiede: «…»», e il campo «La tua risposta»), «Nuova domanda» (la domanda come al primo giro, con il salvataggio da solo) e «Risposta del team» (il suo dubbio e la risposta, da leggere: la pagina la segna vista, `POST …/seen`, e la volta dopo sta sotto la sua domanda). In fondo «{k} di {n} fatte» e «Invia»: prima ogni domanda salva, poi «Manca ancora il punto 2.» se qualcosa manca, altrimenti le risposte ai chiarimenti una per una (`POST …/reply`) e le domande nuove (`POST …/submit`); poi «Grazie, è tutto.». Sotto, chiuso, «Già inviato · {n}» (un tocco: la conferma, l'impatto e le risposte di prima, in sola lettura; senza novità la pagina li mostra aperti sotto «Hai risposto il … Grazie!»), con le righe del filo («Il team ha chiesto: «…» · 08/11», «Hai risposto: «…»», «Hai chiesto: «…»», «Il team ha risposto: «…»», «Hai aggiunto: «…»», «Aggiornata il 08/11.»). Mai chi del team ha scritto («il team»), mai le proposte dell'AI, note, punteggi, costi o altri casi d'uso; gli euro solo sulle righe in euro, come nel rilascio 5.1.
- **«Ho un dubbio»** sotto ogni domanda (anche aperta), ogni voce dell'impatto inviata e il caso d'uso («Hai un dubbio sul caso d'uso?» per una richiesta di sole domande): una domanda al team (`POST …/doubt`, al massimo 1.000 caratteri); anche il dubbio rinnova il link per 30 giorni, così il team fa in tempo a rispondere. **«Modifica»** su una risposta inviata finché l'informazione non è «A posto» o «Non si applica» (`POST …/edit`; dopo `risposta_chiusa`, «Il team ha già segnato questa informazione «A posto»: puoi aggiungere qualcosa.») e poi **«Aggiungi qualcosa»** (`POST …/add`), anche sulle voci e sul caso d'uso; dopo un'aggiunta su una domanda (la pagina la offre solo quando la risposta non si modifica più) «Modifica» resta chiusa anche se l'informazione torna «Da verificare» (`risposta_chiusa`). Sono pulsanti di testo; il campo si apre lì sotto, uno alla volta, con «Annulla» e «Invia al team» (pieno solo quando la schermata non ha già «Invia»). Con un campo aperto e un testo non ancora inviato, l'«Invia» della schermata si ferma («Hai un messaggio per il team ancora da inviare: invialo o annullalo.») e porta il fuoco al campo: il testo non si perde mai. Le stesse regole dei testi del rilascio 5.1 (nomi, email e telefoni sì; dati sanitari, discriminatori, codici fiscali e date di nascita no). Chi aveva letto un'informativa di prima la legge di nuovo («Prima di iniziare», al posto del campo) prima di scrivere; per leggere non serve.
- Le rotte nuove (`doubt`, `reply`, `add`, `edit`: limite «invio», 20 al minuto; `seen`: limite «bozza») passano dall'handler comune (origine, `UC_SECRET` su Vercel, limiti per IP e per link) e dopo la risposta mandano la campanella, l'avviso a chi ha chiesto e l'AI (`scheduleReferentDispatch`).
- **Le email al referente**: al massimo una al giorno per persona con tutte le novità, nella solita finestra (lunedì–venerdì 9–18 di Roma, feste escluse): «{Azienda}: un chiarimento sul caso d'uso «…»» («Il team ti chiede un chiarimento sul caso d'uso «…»: lo trovi con lo stesso link.»), «{Azienda}: una risposta sul caso d'uso «…»» («Il team ha risposto al tuo dubbio sul caso d'uso «…»: trovi la risposta con lo stesso link.»), con più novità «{Azienda}: 2 novità sul caso d'uso «…»» e «Hai 2 novità sul caso d'uso «…»: le trovi con lo stesso link.». Come la pagina, «il team»: mai il nome di chi ha scritto (può essere un altro revisore); solo domande nuove: «nuove domande» come nel rilascio 5.1. Mai il testo dei messaggi. Un'email del giorno annullata perché la richiesta si era completata (il referente ha risposto prima) torna in coda con la novità dopo, sotto la stessa chiave; in «Chiedi al referente» l'anteprima «Cosa riceve {Nome}» è questa email «nuove» quando le domande entrano nella richiesta attiva. Ogni novità del team rinnova il link per 30 giorni; l'informativa dice «Il link è personale e scade 30 giorni dopo l'ultima novità.» (stessa versione `ucq-2026-11-2`, mai in produzione prima di questo rilascio).
- **I soliti due promemoria dopo una novità**: una richiesta riaperta conta i giorni dalla riapertura (`reopened_at`: il primo al terzo giorno lavorativo, l'ultimo al settimo), e i promemoria di prima della riapertura non contano più; «Prossimo promemoria dal …» sulla scheda fa lo stesso conto. Un promemoria su un chiarimento ne parla: «ti ricordiamo che {Nome} aspetta la tua risposta a un chiarimento sul caso d'uso «…».», mai «0 domande aperte».

**L'aiuto dell'AI** (decisione 2): quando arriva una risposta del referente (un testo, una voce «È di meno», «È di più», «No», «Non so» o con un commento, una correzione dello use case, una risposta a un chiarimento, un'aggiunta, una modifica) il batch mette in coda una riga «da_fare» in `use_case_referent_suggestions`; dopo la risposta (`after()`) e a ogni giro del cron (passo 11f) l'AI guarda se basta e, se manca qualcosa, propone una domanda. Il team la vede accanto alla risposta, «Forse chiedere: «…»», con «Chiedi questo» (la finestra con il testo già scritto: l'invio resta un clic di una persona) e «Lascia stare». Mai inviata da sola, mai al referente, mai ai contributori.
- `USE_CASE_REFERENT_AI=off` la spegne (niente righe, niente chiamate, niente a schermo, nemmeno le proposte già calcolate; «Chiedi questo» di una pagina aperta prima manda la riga come della persona, senza segnare la proposta usata); assente: accesa. Senza `ANTHROPIC_API_KEY` ogni riga diventa «nessuna» in silenzio. Il modello: `USE_CASE_REFERENT_AI_MODEL`, altrimenti quello dell'auto-ranking (`PORTFOLIO_RANKING_MODEL`, poi `claude-sonnet-5-5`).
- Solo per le richieste il cui referente ha letto un'informativa che lo dice (`REFERENT_AI_NOTICE_VERSIONS`): la versione `ucq-2026-11-2` aggiunge una frase calma («… un sistema di intelligenza artificiale può leggere le tue risposte e suggerire al team una domanda in più. Non decide niente e non scrive a nessuno …»). Chi aveva letto `ucq-2026-11-1` la vede di nuovo una volta. Solo con l'ok sui sub-responsabili (Anthropic è nell'elenco); mai con un chiarimento già in attesa su quella risposta.
- Una riga in attesa per risposta (una modifica o un'aggiunta mentre la riga aspetta non ne aggiunge un'altra: quando parte legge il testo di adesso) e al massimo 5 righe per la stessa risposta in 24 ore (`REFERENT_AI_LIMITS`). La chiamata usa il limite di token dell'auto-ranking (16.000: il ragionamento adattivo dei modelli recenti conta nel limite, e con 2.000 la risposta si troncava) e si interrompe dopo 30 secondi. Nel cron il passo dell'AI viene per ultimo, dopo le pulizie dei 90 giorni, e non comincia chiamate dopo 60 secondi: le righe prese e non calcolate tornano in coda senza contare il tentativo.
- Tre tentativi al massimo entro due giorni; un errore non tocca il referente; nei log solo il nome dell'errore e, quando c'è, il motivo dell'SDK (`[use-case-referent-ai] followup_failed`, `finish`: per esempio `length`).

**Conservazione e cancellazione**: «Cancella i dati di questa persona» e la conservazione di 12 mesi (contati anche dall'ultimo messaggio) svuotano i testi del filo (`removed_reason`) e cancellano le proposte dell'AI; la pulizia qui sotto le fa anche dopo un ritorno indietro.

**Migrazione 0028 (la applica l'app, al primo avvio dopo il deploy)**, come la 0027 (§10.10):

1. Prima del deploy, il proprietario: restore point su Neon. Niente psql: al primo avvio a freddo dopo il deploy il self-heal (`ensureDbSchema()`, `ENSURE_VERSION` 22) trova la sonda della 0028 falsa e applica gli stessi statement di `drizzle/0028_use_case_referent_thread.sql` (`USE_CASE_REFERENT_THREAD_DDL`), in una transazione con l'advisory lock del file e `lock_timeout` 3s: crea `use_case_referent_messages` (il filo) e `use_case_referent_suggestions` (le proposte dell'AI, solo per il team); aggiunge `reopened_at` e `renewed_at` a `use_case_referent_requests`, `follow_up` a `use_case_referent_request_items`, `edited_at` a `use_case_need_answers`, `clarifications` e `replies` a `use_case_referent_email_items`, `questions` a `use_case_requester_email_items`; allarga con lo stesso nome due CHECK (DROP CONSTRAINT e ADD CONSTRAINT … NOT VALID, poi VALIDATE, che non può fallire: la condizione nuova è quella di prima in OR, o l'elenco di prima più un nome): `use_case_requester_email_items_news_check` con `questions > 0` e `use_case_notifications_kind_check` con `domanda` (sotto l'advisory lock della 0025, che lo ha allargato per prima). Non scrive dati. Gli avvii dopo trovano la sonda vera e non fanno niente.
2. Subito dopo il deploy: aprire una pagina dell'app (il primo avvio), poi `use-case-admin doctor` (con `USE_CASE_ADMIN_DATABASE_URL` nel comando, come in §10.8) deve dire `migrazione0028: true`, oppure `SELECT <USE_CASE_REFERENT_THREAD_PROBE_SQL>` (da `src/lib/db/use-case-hub-referent-thread-ddl.ts`) deve dare `true`. Poi la scheda di uno use case con il referente e il suo blocco «Referente» si aprono come prima.
3. Se la sonda resta `false` (nel log «0028 self-heal failed…», per esempio il `lock_timeout` dietro una transazione lunga): l'app serve senza «Chiedi al referente» (il pannello non c'è) e la pagina del referente dice «Non disponibile», come senza la 0027; il self-heal riprova al massimo ogni 5 minuti per processo. La strada di riserva, solo allora, è il file a mano: `psql --no-psqlrc --single-transaction --set=ON_ERROR_STOP=1 -f drizzle/0028_use_case_referent_thread.sql` (idempotente, con lo stesso lock e lo stesso `lock_timeout`), poi di nuovo il doctor. Mai drizzle-kit, mai `db:push`.
4. Il ramo non si pubblica prima della revisione (le anteprime usano il database di produzione e il self-heal applicherebbe la 0028 lì). Una sola messa in produzione con la parte B, con `main` fermo per circa 24 ore dopo.
5. Ritorno indietro, prima di premerlo: il codice del rilascio 5.1 non legge le tabelle e le colonne nuove. Il proprietario (mai un agente) legge i numeri e decide:
   - le righe della campanella «Il referente ha chiesto qualcosa» il codice di prima le mostrerebbe senza titolo: `DELETE FROM use_case_notifications WHERE kind = 'domanda';`;
   - le email a chi ha chiesto con le sole domande del referente il codice di prima le scriverebbe senza novità: `SELECT count(*) FROM use_case_requester_email_items i JOIN use_case_requester_emails e ON e.id = i.email_id WHERE e.status IN ('in_coda', 'errore') AND i.questions > 0 AND i.answers = 0 AND i.unknowns = 0 AND i.documents = 0 AND i.follow_up IS NULL;` (solo un numero; se non è zero, annullarle: `UPDATE use_case_requester_emails e SET status = 'annullata', cancel_reason = 'ritorno_indietro', lease_until = NULL, updated_at = now() WHERE e.status IN ('in_coda', 'errore') AND EXISTS (SELECT 1 FROM use_case_requester_email_items i WHERE i.email_id = e.id AND i.questions > 0);`);
   - le informazioni che un «Chiedi un chiarimento» ha riportato «In attesa» restano «In attesa» con il codice di prima, senza una domanda aperta (il referente non vede il chiarimento): `SELECT count(*) FROM use_case_referent_messages m JOIN use_case_needs n ON n.id = m.need_id WHERE m.kind = 'chiarimento' AND m.handled_at IS NULL AND m.removed_at IS NULL AND n.status = 'chiesta';` (solo un numero; il team le riporta a mano dove servono);
   - una richiesta riaperta solo per un chiarimento il codice di prima la completa di nuovo al giro del cron (passo 4: nessuna domanda aperta); una riaperta per domande nuove resta una richiesta come le altre, con quelle domande. Gli oggetti della 0028 restano;
   - la pagina del referente del rilascio 5.1 torna di sola lettura dopo «Invia»: non mostra i chiarimenti, i dubbi, le risposte del team né le aggiunte (restano nel database e tornano visibili con il codice nuovo), e le rotte `doubt`, `reply`, `add`, `edit`, `seen` non ci sono più (404); una risposta modificata resta con il testo nuovo.
6. Ritorno indietro, mentre il codice di prima è in produzione: la sua cancellazione dei dati e la sua conservazione di 12 mesi non toccano il filo né le proposte dell'AI. Subito dopo ogni «Cancella i dati di questa persona» fatto sul codice di prima, il proprietario esegue la pulizia (il cron del codice nuovo esegue ogni giorno gli stessi due statement, `REFERENT_THREAD_SWEEP_SQL`, dopo quelli della 0027):
```sql
UPDATE use_case_referent_messages m SET body = NULL, removed_at = now(),
  removed_reason = CASE WHEN r.revoked_reason = 'cancellazione' THEN 'cancellazione' ELSE 'conservazione' END
  FROM use_case_referent_requests r WHERE m.request_id = r.id AND r.purged_at IS NOT NULL AND m.removed_at IS NULL;
DELETE FROM use_case_referent_suggestions s USING use_case_referent_requests r WHERE s.request_id = r.id AND r.purged_at IS NOT NULL;
```

**Controllo di sola lettura** (UUID inventati, nessun testo):
```sql
SELECT m.anchor, m.side, m.kind, m.created_at, m.handled_at IS NOT NULL AS gestito, m.removed_at IS NOT NULL AS tolto
FROM use_case_referent_messages m WHERE m.request_id = '<richiesta>' ORDER BY m.created_at, m.id;
SELECT status, count(*) FROM use_case_referent_suggestions WHERE workspace_id = '<ws>' GROUP BY status;
```

**Dopo il deploy** (con la parte del referente): su uno use case con un referente che ha risposto, «Chiedi un chiarimento» sotto una risposta manda una riga; la richiesta torna «inviata», lo use case dice «Chiarimento in attesa» e la riga sotto la risposta «Chiarimento in attesa: «…»»; nel filtro «Referente» ci sono le due parole nuove quando servono. Il link del referente apre su «Da completare» con quel chiarimento e un solo pulsante pieno, «Invia»; dopo la risposta la scheda dice di nuovo «Da verificare». Il cron (`GET /api/cron/use-case-referents`) risponde con i conteggi di sempre.

### 10.16 Rilascio 7: «Programma» (0029)

Progetto: `docs/programma/RILASCIO-7-PROGETTO.md` (decisioni del titolare del 09/11/2026). Una pagina nuova, `/dashboard/<ws>/programma`, con la voce «Programma» sotto «Overview»: solo per i revisori (sponsor, responsabile della trasformazione, responsabili di funzione, analisti) e solo con l'area «Use case» accesa. Agli altri risponde «non trovata».

**Che cosa mostra** (a colpo d'occhio, ogni riquadro, riga e «›» apre un pannello):

- **Risultati**: «Valore stimato all'anno» (approvati, in realizzazione, realizzati: le cifre delle card), «Valore già in uso» (i realizzati; senza: «ancora nessuno» e il primo mese previsto), «Valore per dipendente» (in uso ÷ dipendenti) e «Indice AI-native» su 100, con il delta dall'ultimo SAL.
- **Valore e costo, cumulati**: due linee, mai un netto; fino a oggi piene, dopo tratteggiate; il pareggio. Nel pannello gli scenari (il valore di chi non è ancora in uso al 70 % o al 130 %), i costi e il mese per mese.
- **Iniziative**: «In uso», «In realizzazione», «Da avviare» (per trimestre, mai «ondata») con valore all'anno, costo di avvio e mantenimento all'anno su colonne separate; «Supporto Lateral Space» e «Formazione» su righe loro. «Use case in uso da rivedere» quando uno rende meno di 2 € per euro di mantenimento.
- **Persone** (formate, ore, livelli AI solo aggregati: mai un gruppo sotto 5 risposte, nemmeno per sottrazione, quindi a coppie 0–1, 2–3, 4–5 se serve, altrimenti niente; prontezza per area sopra 5), **Obiettivi** (risultati chiave con base e aggiornamenti, KPI dal catalogo o con una formula), **Per il SAL** (cosa è cambiato, prossimi passi, decisioni per la leadership; «Chiudi il SAL», «Esporta il SAL» in PDF).

**Dipendenti e ricavo**: li salva la chat di Discovery (strumento `saveCompanyFacts`, solo numeri che la persona dice o conferma); senza, il riquadro «Valore per dipendente» li chiede lì, un campo alla volta (prima i dipendenti, poi il ricavo facoltativo). Li scrivono Lateral Space e chi gestisce il workspace.

**I costi di Lateral Space** (decisione 7): il canone di supporto al mese (con il suo periodo) entra nella linea dei costi; ogni mese si divide tra gli use case in realizzazione o in uso quel mese, in proporzione al valore all'anno (la parte di ognuno è nei pannelli delle iniziative). Lo sviluppo di uno use case, quando c'è, si accende caso per caso: la percentuale del workspace sul valore all'anno, o un importo fisso; prende il posto del costo di avvio della card (le ore interne della stima e il mantenimento restano). Canone, percentuale, sviluppo dei singoli casi, la parte di canone di ogni use case e i pesi dell'indice li vede e li cambia solo Lateral Space; il cliente vede solo gli euro (il canone intero, lo sviluppo nel costo di avvio). Nessuna «quota» o «fee» in pagina (test).

**Notifiche e stati da soli**: il cron dei giorni feriali (passo 11e, prima dell'AI, al massimo 15 s) scrive la fotografia del mese di ogni workspace con l'area accesa (sostituita ogni giorno: resta quella di fine mese) e una riga «Da rivedere» nella campanella dei revisori di Lateral Space per ogni use case in uso che rende poco, una volta sola per persona e use case (la pulizia dei 90 giorni lascia queste righe: sono il segno che l'avviso è già partito). «Chiudi il SAL» fotografa i numeri del giorno, senza campanella (la campanella vuole uno use case per riga). La chat di Discovery salva dipendenti e ricavo solo per chi li potrebbe scrivere nella pagina.

**Migrazione 0029 (la applica l'app, al primo avvio dopo il deploy)**, come la 0028 (§10.15):

1. Prima del deploy, il proprietario: restore point su Neon. Al primo avvio a freddo il self-heal (`ensureDbSchema()`, `ENSURE_VERSION` 23) trova la sonda della 0029 falsa e applica gli stessi statement di `drizzle/0029_program.sql` (`PROGRAM_DDL`), in una transazione con l'advisory lock del file e `lock_timeout` 3s: crea `program_settings`, `program_case_costs`, `program_snapshots`, `program_kpis`, `program_kpi_values` e `strategic_goal_checkins`; allarga con lo stesso nome `use_case_notifications_kind_check` con `da_rivedere` (sotto il lock della 0025). Non scrive dati e non cambia tabelle che c'erano (`strategic_goals` resta com'è).
2. Subito dopo il deploy: aprire una pagina, poi `use-case-admin doctor` deve dire `migrazione0029: true` (oppure `SELECT <PROGRAM_PROBE_SQL>` dà `true`). Poi `/programma` si apre con i quattro riquadri.
3. Se la sonda resta `false` (nel log «0029 self-heal failed…»): l'app serve come prima e «Programma» dice che si sta preparando; il self-heal riprova al massimo ogni 5 minuti. Solo allora, a mano: `psql --no-psqlrc --single-transaction --set=ON_ERROR_STOP=1 -f drizzle/0029_program.sql`. Mai drizzle-kit, mai `db:push`.
4. Il ramo non si pubblica prima della revisione (le anteprime usano il database di produzione).
5. Ritorno indietro al rilascio 6: il codice di prima non legge le tabelle nuove; le righe «Da rivedere» della campanella le mostrerebbe senza testo. Il proprietario, prima di premere il ritorno: `DELETE FROM use_case_notifications WHERE kind = 'da_rivedere';`. Gli oggetti della 0029 restano.

**Dopo il deploy**: aprire «Programma» su un workspace con l'area accesa; i quattro riquadri, il grafico e le iniziative tornano con le cifre della Panoramica; «Valore per dipendente» chiede i dipendenti dove mancano; il PDF del SAL si scarica. Il cron risponde con `programSnapshots` e `programReviewNotices` tra i conteggi.


### 10.17 Rilascio 8.0a: «Agent Factory», progetto, decisioni e pacchetto (0030)

Piano: `docs/rilascio-8/RILASCIO-8.0-PIANO.md` (scelte del titolare del 10/11/2026). Nel dossier, dal menu «⋯», la pagina nuova **«Progetto dell'agente»** (`/dashboard/<ws>/casi-duso/<caso>/progetto`): l'impostazione del caso nell'Agent Factory. La leggono il team del caso e l'AI Board (`ls_lead`, `ls_analista`, `ls_sviluppatore`, `owner_cliente`, `ai_board`, `osservatore`); agli altri risponde «non trovata».

**Che cosa fa:**

- **Le scelte**: i 10 argomenti dell'impostazione con la scelta, il perché e l'alternativa scartata. Ogni scelta è anche una decisione del caso. Si cambiano solo con il progetto «in corso».
- **Strumenti nuovi e stima**: gli strumenti nuovi per il cliente, l'ok dell'AI Board, le ore di costruzione e il costo di esercizio al mese.
- **Decisioni**: quelle che valgono oltre alle scelte (del team e dell'import); sotto, «Tutte le decisioni» con lo storico completo. Non si cambiano: una scelta rifatta aggiunge una decisione e quella di prima resta nello storico come «Sostituita il …», fuori dal brief dei coding agent.
- **Pacchetto** (solo per il team di Lateral Space): versione 1, 2, … (k1, k2 nei file) generate dalla scheda («Aggiorna il pacchetto»: una versione nuova solo se il contenuto cambia), con i tre file da leggere. E-mail, telefoni e i nomi che Unbundle conosce diventano «una persona» e «[numero]».
- **Un'azione principale**, secondo lo stato e chi guarda: «Imposta lo use case», «Manda in approvazione» (con le 10 scelte fatte), l'ok dell'AI Board, «Approva il progetto» (solo il responsabile del caso, e con strumenti nuovi solo dopo l'ok dell'AI Board), «Rivedi il progetto» (secondaria). L'ok dell'AI Board lo dà chi ha il ruolo `ai_board`, oppure lo registra il responsabile con una nota obbligatoria su chi l'ha dato e quando. Al posto dell'ok, l'AI Board può «Chiedere una modifica», con una nota: resta in vista finché il progetto non torna da approvare.
- **Riapri per cambiarlo**: solo il responsabile, con la conferma. Riporta in corso un progetto da approvare e fa decadere l'ok dell'AI Board, che lo sa dalla campanella.
- **Lo stato del dossier**: «Approva il progetto» porta il caso da «pronto per lo sviluppo» a «in sviluppo» (`transitionCase`); negli altri stati registra l'approvazione e lo stato resta com'è.

**Notifiche**: nella campanella «Progetto da approvare» (al responsabile), «Serve l'ok dell'AI Board» (all'AI Board), «Il pacchetto è cambiato» (a chi costruisce), «Progetto approvato» (a chi costruisce, al responsabile del cliente e all'AI Board), «L'AI Board chiede una modifica» (a chi costruisce), «L'ok dell'AI Board è da rifare» (all'AI Board), mai a chi ha agito. Arrivano per il ruolo nel team del caso: le vede anche chi nel workspace non rivede il portafoglio. E-mail interne di Lateral Space dalla coda dei dossier (`progetto_da_approvare`, `strumento_da_approvare`, `pacchetto_aggiornato`, `modifica_richiesta`), al massimo una al giorno per persona, caso e tipo, solo a utenti di Lateral Space verificati, con il link al progetto. L'e-mail all'AI Board del cliente arriva con la 8.0c, dopo l'ok ai sub-responsabili.

**Migrazione 0030 (la applica l'app, al primo avvio dopo il deploy)**, come la 0029 (§10.16):

1. Prima del deploy, il proprietario: restore point su Neon. Al primo avvio a freddo il self-heal (`ensureDbSchema()`, `ENSURE_VERSION` 24) trova la sonda della 0030 falsa e applica gli stessi statement di `drizzle/0030_agent_factory.sql` (`FACTORY_DDL`), in una transazione con l'advisory lock del file e `lock_timeout` 3s: crea `use_case_packages`, `use_case_projects` e `use_case_decisions` (sullo use case, non sul dossier: il DDL uc della 0018 non cambia e non serve riapplicarlo); allarga con lo stesso nome `use_case_notifications_kind_check` con i sei tipi dell'Agent Factory, `progetto_appr`, `strumento_nuovo`, `pacchetto_nuovo`, `progetto_ok`, `modifica_chiesta` e `ok_decaduto` (sotto il lock della 0025). Non scrive dati e non cambia tabelle che c'erano.
2. Subito dopo il deploy: aprire una pagina, poi `use-case-admin doctor` deve dire `migrazione0030: true` (oppure `SELECT <FACTORY_PROBE_SQL>` dà `true`). Poi «Progetto dell'agente» si apre dal menu «⋯» di un dossier.
3. Se la sonda resta `false` (nel log «0030 self-heal failed…»): l'app serve come prima e la pagina dice che non è ancora disponibile; il self-heal riprova al massimo ogni 5 minuti. Solo allora, a mano: `psql --no-psqlrc --single-transaction --set=ON_ERROR_STOP=1 -f drizzle/0030_agent_factory.sql`. Mai drizzle-kit, mai `db:push`.
4. Il ramo non si pubblica prima della revisione (le anteprime usano il database di produzione).
5. Ritorno indietro al rilascio 7: il codice di prima non legge le tabelle nuove; le righe nuove della campanella le mostrerebbe senza testo, e le e-mail in coda con i quattro modelli nuovi le annullerebbe («modello_non_previsto»). Il proprietario, prima di premere il ritorno: `DELETE FROM use_case_notifications WHERE kind IN ('progetto_appr', 'strumento_nuovo', 'pacchetto_nuovo', 'progetto_ok', 'modifica_chiesta', 'ok_decaduto');`. Gli oggetti della 0030 restano.

**L'import di un caso impostato fuori da Unbundle** (dopo il deploy, solo con l'ok del titolare): `use-case-admin factory-import --workspace <id del workspace> --use-case <codice> --from <repository del caso>/casi/<id>` porta il progetto approvato il 09/11/2026 come versione 1 (con l'ok dell'AI Board a Neon e Langfuse del 10/11), le decisioni di `decisioni.md` e il pacchetto fatto a mano come k1 («importato»). Prima a secco; poi `--apply --confirm-authorized --confirm-database <host>/<db> --environment production --production-approved`, una transazione. Rilanciato non scrive niente.

**Dopo il deploy**: dal menu «⋯» di un dossier di prova aprire «Progetto dell'agente»; «Imposta il caso», una scelta, «Genera il pacchetto» (i file senza nomi), «Manda in approvazione», l'ok dell'AI Board, «Approva il progetto». Come persona fuori dal team: 404.

### 10.18 Rilascio 8.0c: «Esterni al 100%» (0037)

Specifica: `docs/rilascio-8/RILASCIO-8.0c-ESTERNI.md` (scelte del titolare del 15/11/2026: D1 una persona del cliente nel workspace come Analista, D2 GitHub Team con main protetto sui repository del cliente, D3 niente catalogo per chi costruisce da fuori, D4 le persone di altre aziende aspettano il ruolo «Solo questo use case»). Una persona del cliente, anche con un'e-mail personale, costruisce i casi come uno sviluppatore di Lateral Space: imposta il progetto, prende i compiti, registra i repository, manda evals e banco, dal web, dalla CLI e dall'MCP del caso. Approvare resta di Lateral Space.

**Che cosa cambia:**

- **«Chi costruisce»** (era «Team di Lateral Space»), nella pagina «Agent Factory», solo per il manager di Lateral Space del workspace. La persona si sceglie tra i collaboratori, in due gruppi: «Lateral Space» ed «Esterni»; chi da fuori oggi non può costruire (Contributore, e-mail da verificare) si vede spento, con il perché. Per Lateral Space il ruolo è Sviluppatore, Analista o Responsabile, come prima. Per chi viene da fuori il ruolo è «Sviluppatore esterno», con il «Dove»: «In tutti i casi, anche nei nuovi» oppure «Solo in alcuni casi» (anche use case senza dossier).
- **Prima di aggiungere** chi viene da fuori, il server controlla in ordine: collaboratore del workspace; e-mail verificata e non di Lateral Space; ruolo da revisore (Analista o più). Chi non c'è si invita prima da Impostazioni › Persone, come Analista.
- **«Aggiungi»** scrive la concessione (tabella `use_case_external_builders`) e mette la persona da `osservatore` in ogni dossier aperto coperto dal «Dove», con i comandi del dossier: dove chi agisce non è responsabile, o dove la persona ha un ruolo del cliente, il caso si salta e il messaggio lo dice. Il messaggio dice anche i repository dei casi, a cui dare la scrittura su GitHub (a mano). Per una persona già presente, «Aggiungi» cambia il «Dove»: entra nei casi nuovi della scelta ed esce da quelli tolti, dove i suoi compiti tornano da prendere.
- **I dossier nuovi** («Avvia la realizzazione»): chi ha una concessione che li copre, e oggi può costruire, entra da `osservatore`, come il team di Lateral Space.
- **«Togli»** chiede conferma con i casi e i repository. Prima i poteri, in una transazione: le concessioni, i token della CLI e dell'MCP del caso nel workspace (revocati), i compiti in corso che tornano da prendere con una nota senza nomi, «compiti pronti» a chi costruisce quei casi. Poi esce dai dossier aperti: dove chi toglie non è responsabile resta osservatore, senza poteri, e il messaggio lo dice. GitHub e la sua chiave dell'AI Gateway si tolgono a mano. Per Lateral Space «Togli» resta com'era, in più i compiti tornano da prendere.
- **Chi lascia il workspace**: oltre ai ruoli nei casi, perde le concessioni; i compiti che aveva tornano da prendere e i suoi token della CLI nel workspace si revocano (per tutti, anche Lateral Space). Chi scende a Contributore, o perde la verifica dell'e-mail, smette di costruire alla richiesta dopo: la riga di «Chi costruisce» lo dice, e a chi scende a Contributore la CLI risponde che il ruolo si cambia da Impostazioni › Persone.
- **Un predicato solo** dice chi costruisce un caso da fuori, adesso: concessione per il caso (o per tutti: solo i dossier di uno use case, mai un dossier senza use case), solo la riga `osservatore` nel caso, e-mail verificata fuori da `UC_LS_EMAIL_DOMAINS`, ruolo da revisore (prima nell'organizzazione, poi nel workspace). Lo usano le porte (CLI, MCP del caso, azioni di chi costruisce, «Progetto dell'agente») e gli elenchi (voce nella barra, «Da fare per te», campanella, e-mail, «passa», proposte di compito). Senza la 0037 vale `false`: nessuno costruisce da fuori.
- **Nel dossier** chi costruisce da fuori legge come il cliente, da osservatore: mai la vista di Lateral Space, la zona personale, il catalogo validato o il token dell'MCP dei dossier. Nel team del dossier la sua riga dice «Osservatore · costruisce» e i ruoli del cliente si vedono spenti; il responsabile può toglierla, e da lì la persona non costruisce più quel caso: i suoi compiti lì tornano da prendere, come con «Togli». Lo stesso quando dal team del dossier toglie a una persona di Lateral Space l'ultimo ruolo con cui costruiva il caso (la conferma lo dice); chi nel caso tiene un altro ruolo di Lateral Space tiene i suoi compiti.
- **Protezioni**: a chi costruisce un caso da fuori niente ruoli del cliente in quel caso (`conflitto_ruoli`), non firma per il cliente (`firmatario_costruttore`); nel caso dove ha già un ruolo del cliente («Aggiungi» lo salta) resta del cliente: lì firma, anche dal link, e può avere un altro ruolo del cliente. Non fa il referente, né nel dossier né in «Chiedi al referente» (`referente_costruttore`; fuori anche dall'elenco «A chi»). Se chi costruisce non si riesce a leggere (la sonda della 0037 o la lettura delle concessioni non rispondono, oppure la tabella c'è ma la 0037 non è intera), questi tre controlli non passano alla cieca: rispondono «riprova tra poco» (`non_disponibile`: 503 calmo sulle pagine del link, «(riprova tra poco)» accanto ai referenti in «A chi», il link di approvazione aspetta in coda con `concessioni_non_lette`); finché la tabella della 0037 non c'è proprio, nessuno costruisce da fuori e passano come prima. Un ruolo di caso che il codice non conosce non vale per nessuno. La CLI risponde 503 («Unbundle non risponde per questo caso: riprova tra qualche minuto»), non «caso non trovato», quando le tabelle dei dossier non rispondono. «Collega questa CLI» si conferma solo in un workspace dove la persona costruisce o è nel team di un caso: lo ricontrolla il server. Un repository già registrato per un altro cliente si rifiuta (`repo_di_altro_cliente`). Chi costruisce da fuori registra solo un repository già registrato per i casi dello stesso cliente: la famiglia la crea e la registra Lateral Space, lui ci aggiunge i casi; per un repository nuovo o di un altro cliente la risposta è la stessa (`repo_non_del_cliente`), così non scopre chi usa un nome. Il repository modello si rifiuta a tutti (`repo_modello`). Una registrazione sbagliata la toglie solo l'operatore di Lateral Space: `use-case-admin repo-unregister --workspace <id> --repo owner/nome [--use-case <codice>]` (a secco, poi `--apply` con le conferme), che toglie anche le proposte da decidere arrivate da quel repository e segna chiuse le sue pull request aperte in quei casi: i compiti che erano in revisione tornano in corso (da fare, se nessuno li ha), come con una chiusura arrivata da GitHub, e il piano e l'esito dicono quante sono (`prDaChiudere`, `prChiuse`, `compitiTornati`). Le pull request già unite o chiuse e le proposte già decise restano. Su GitHub non cambia niente: lì le pull request e gli accessi si chiudono a mano. Se il repository si registra di nuovo, una pull request rimasta aperta su GitHub qui resta chiusa finché su GitHub non la si chiude e riapre.
- **La CLI**: `unbundle context` dice `ruoli` (con `builder_esterno`) e `scrive`. Il modello 1.5.0 decide da `scrive`; con la 1.4.1 la CLI rifiuta da sé `repo create` e `eval --invia` a chi costruisce da fuori. `AGENT_FACTORY_TEMPLATE_VERSION` è 1.5.0: la pagina «Agent Factory» mette in coda i repository indietro, da portare alla 1.5.0 con «unbundle aggiorna». Per questo il modello 1.5.0 va sul suo main prima del deploy.

**E-mail e campanella:** nessun tipo nuovo nella campanella, nessuna riga nuova nella campanella del dossier. Chi costruisce da fuori riceve la campanella di chi costruisce (pacchetto, progetto approvato, modifica chiesta, compiti, proposte, PR da rivedere, banco, evals), mai «da approvare», «domanda di un coding agent», «strumento nuovo», «ok da rifare». Le e-mail gli partono solo se costruisce quel caso adesso e il workspace ha l'ok ai sub-responsabili della versione di oggi; altrimenti si annullano con `sub_responsabili_mancanti` e resta la campanella. Due e-mail nuove, senza caso: `team_aggiunto` («Costruisci i casi d'uso di…», a chi entra: aspetta l'ok al massimo 14 giorni e parte solo se la concessione c'è ancora) e `team_tolto` («Non costruisci più…», solo con l'ok). Se le concessioni non si riescono a leggere (la sonda della 0037 non risponde, o la tabella non c'è ancora), le e-mail a chi costruisce da fuori restano in coda con `concessioni_non_lette` e si riprovano al giro dopo: una lettura mancata non le annulla e non le fa partire. «CLI collegata» parte come prima, a qualunque dominio.

**Migrazione 0037 (la applica l'app, al primo avvio dopo il deploy)**, con il metodo della 0030 (§10.17):

1. Prima del deploy: il modello 1.5.0 unito ed etichettato su `Voltaen/agent-factory-modello` (lo rivede uno sviluppatore di Lateral Space); poi il proprietario fa un restore point su Neon (assicurazione: la 0037 è solo additiva). Al primo avvio a freddo il self-heal (`ensureDbSchema()`, `ENSURE_VERSION` 31) trova la sonda della 0037 falsa e applica gli stessi statement di `drizzle/0037_costruttori_esterni.sql` (`EXTERNAL_BUILDERS_DDL`), in una transazione con l'advisory lock del file e `lock_timeout` 3s: crea `use_case_external_builders` con la chiave, i due indici unici (una riga «tutti» per persona e workspace, una per caso) e l'indice sulla persona. Non scrive dati, non cambia colonne né CHECK. Il DDL uc della 0018 e la sua impronta non cambiano: niente 503, niente `UC_SCHEMA_SELF_HEAL`. `use_case_workspace_team` (0035) non cambia.
2. Subito dopo il deploy: aprire una pagina, poi `use-case-admin doctor` deve dire `migrazione0037: true` (oppure `SELECT <EXTERNAL_BUILDERS_PROBE_SQL>` dà `true`: tabella, chiave e indici); l'impronta uc è sempre quella della 0018. «Chi costruisce» si apre con il team di Lateral Space di prima.
3. Se la sonda resta `false` (nel log «0037 self-heal failed…», per esempio il lock occupato): l'app serve come prima, nessuno costruisce da fuori (a chi ha una concessione la CLI e l'MCP del caso rispondono 503 «Unbundle non risponde per questo caso: riprova tra qualche minuto», la pagina «Non ancora disponibile»), il self-heal riprova al massimo ogni 5 minuti. Solo allora, a mano: `psql --no-psqlrc --single-transaction --set=ON_ERROR_STOP=1 -f drizzle/0037_costruttori_esterni.sql`. Mai drizzle-kit, mai `db:push`.
4. Il ramo non si pubblica prima del rilascio: le anteprime usano il database di produzione, e il self-heal creerebbe la tabella da un'anteprima.
5. Ritorno indietro: un passo su Vercel (Promote del deploy di prima), niente sul database. La tabella resta: il codice di prima non la legge e la sua sonda non la cerca. Chi costruisce da fuori torna osservatore: legge, non scrive. Le righe `osservatore` restano; si tolgono dal team del dossier, se serve. La pagina «Agent Factory» funziona: il team di Lateral Space non ha valori nuovi. Le e-mail `team_aggiunto` e `team_tolto` ancora in coda il codice di prima le annulla («modello_non_previsto»); quelle di chi costruisce, a chi viene da fuori, le annulla come oggi («destinatario_non_lateral_space»). Nessun tipo nuovo nella campanella: niente da cancellare a mano. Le righe già arrivate a chi costruiva da fuori restano; aprendole trova la pagina chiusa.

**Dopo il deploy**: un cliente senza chi costruisce da fuori resta come prima (lo sviluppatore di Lateral Space scrive, il responsabile approva); «Chi costruisce» si apre con il team di Lateral Space; una persona di prova del cliente, Analista con l'e-mail verificata, aggiunta da «Chi costruisce» in un workspace di prova: la voce «Agent Factory», «Collega Claude Code» in «Da fare per te», `unbundle context` con `scrive: true`, una scelta del progetto; «Togli» e la scrittura dopo non passa.

**Un cliente nuovo con chi costruisce da fuori** (ogni passo con il sì del titolare): §4 per accendere i dossier del workspace; un modello di dossier visibile al cliente, gli use case approvati, «Avvia la realizzazione»; il ruolo nel workspace della persona (Analista, D1) e l'ok ai sub-responsabili del cliente; «Chi costruisce» › la persona › Sviluppatore esterno › il «Dove»; il repository di ogni famiglia lo crea e lo registra Lateral Space (`unbundle repo create <ID> --repo owner/nome`), la persona ci registra gli altri casi; su GitHub la persona collaboratore esterno con la scrittura sui repository della famiglia (main protetto, D2) e la lettura sul modello; una chiave dell'AI Gateway sua, con un tetto, oppure i modelli finti.


### 10.19 Rilascio 9a: «Contesto» (0038)

Progetto: `docs/contesto/RILASCIO-9-CONTESTO.md` (approvato dal titolare il 15/11/2026). Piano di costruzione: `docs/contesto/RILASCIO-9a-COSTRUZIONE.md`. «Contesto» diventa la memoria del cliente: gli appunti di una call entrano (da Granola, dal web, da Claude con l'MCP del team), Unbundle li legge contro la memoria di oggi e propone che cosa cambia, una persona di Lateral Space conferma con un clic. Ogni fatto porta la sua fonte.

**Che cosa cambia:**

- **La pagina «Contesto»** sta a `/dashboard/<ws>/contesto`; il vecchio indirizzo `/setup/context` reindirizza. Due viste: «Memoria» e «Appunti» (per il cliente «Documenti»). «Da confermare» è una pagina sua, solo per Lateral Space.
- **La Memoria**: fatti brevi in sette sezioni, con i dati della Discovery letti dal vivo; «In breve», «Novità per te», «Prossimi passi», «Domande aperte», «Chiedi al contesto».
- **Chi vede che cosa**: gli appunti, le citazioni e le proposte li vede solo Lateral Space. Un fatto è «Per tutti» oppure «Solo Lateral Space»: lo propone il modello, lo conferma la persona. Chi segue solo un corso non vede niente.
- **Conferma**: niente entra in memoria senza il clic di una persona di Lateral Space. I fatti «dedotti» e i conflitti non sono mai preselezionati.
- **L'ok ai sub-responsabili**: il modello legge appunti e documenti solo nei workspace con l'ok per la lista di oggi. Dal deploy lo stesso controllo vale per la chat di Discovery e di mappatura, per la lettura dei PDF con il modello e per la sintesi dei documenti. Senza l'ok gli appunti si salvano e si cercano, e i fatti si scrivono a mano. La scheda «Sub-responsabili» in Impostazioni c'è in ogni workspace.
- **I documenti**: hanno un elenco e «Togli». Word, Excel, PowerPoint e PDF si leggono senza modello; il modello resta per le scansioni, con l'ok. Un file arriva al massimo a 4 MB.
- **La tesi del valore** sta sul workspace (`workspaces.company_value_thesis`), non più sull'organizzazione. Quella dell'organizzazione resta come valore di partenza e non si scrive più.
- **Granola**: ogni persona di Lateral Space collega il suo account da Impostazioni. Unbundle usa solo gli strumenti che leggono e tiene i token cifrati. Una call che non è di un cliente non entra in Unbundle.
- **La notte**: il cron `/api/cron/contesto` (02:00 UTC) aggiorna da Granola, legge gli appunti in attesa, riscrive «In breve» dove serve e cancella il testo degli appunti più vecchi di 12 mesi (restano i fatti e le citazioni brevi).
- **I log** portano solo id, codici e numeri: mai il testo di un appunto, di un fatto o di una citazione, mai un titolo, un nome o un'e-mail.

**Prima del deploy:**

1. La 9a esce insieme o dopo la 8.0c (§10.18) e la migrazione a `claude-sonnet-5-5`: il ramo le contiene tutte e due.
2. Il ramo non si pubblica prima del rilascio: le anteprime usano il database di produzione. Di riserva, `vercel.json` spegne le anteprime di `feat/rilascio-9a-contesto` (e dei tre pacchetti `feat/9a-granola`, `feat/9a-mcp`, `feat/9a-pagina`), e il self-heal del ramo non applica la 0038 in un'anteprima (`VERCEL_ENV=preview`). I tre pacchetti, però, hanno il self-heal senza questo controllo e un `vercel.json` che non li nomina: dopo l'unione si cancellano (`git branch -d`), e comunque non si pubblicano.
3. Vercel, Produzione, a mano: `CONTEXT_TOKEN_KEY` (32 byte in base64, generata sul proprio computer, mai in chat o in git; `AMBIENTE.md` §1). È la sola variabile nuova. Senza, «Collega Granola» resta spento e tutto il resto funziona. Non si cambia più: cambiarla vuol dire tutti da ricollegare. `NEXT_PUBLIC_APP_URL` deve essere l'indirizzo pubblico con `www`. `CRON_SECRET` c'è già: lo usa anche il cron nuovo.
4. Un restore point su Neon. La 0038 è additiva, ma riempie una colonna.
5. Di sera, con il main fermo per circa 24 ore dopo.

**Migrazione 0038 (la applica l'app, al primo avvio dopo il deploy)**, con il metodo della 0037 (§10.18):

1. Al primo avvio a freddo il self-heal (`ensureDbSchema()`, `ENSURE_VERSION` 32) trova la sonda della 0038 falsa e applica gli stessi statement di `drizzle/0038_contesto.sql` (`CONTEXT_DDL`), in una transazione con l'advisory lock del file e `lock_timeout` 3s: crea le 17 tabelle `context_*` con le loro chiavi e i loro indici, aggiunge `workspaces.company_value_thesis` e i due indici per la ricerca in italiano su `document_chunks` e `conversation_memory`. Nessuna tabella tolta, nessun CHECK più stretto, nessuna colonna cambiata. Il DDL uc della 0018 e la sua impronta non cambiano: niente 503, niente `UC_SCHEMA_SELF_HEAL`.
2. La tesi del valore si copia una volta sola, quando la colonna nasce. Se l'organizzazione ha un solo workspace, va a quello. Se ne ha di più, va al solo workspace con un messaggio di Discovery a non più di 10 minuti dal salvataggio della tesi; se i workspace così sono zero o più di uno, a nessuno.
3. Subito dopo il deploy: aprire una pagina, poi `use-case-admin doctor` deve dire `migrazione0038: true` (oppure `SELECT <CONTEXT_PROBE_SQL>` dà `true`: tabelle, indici unici, indici di ricerca, chiavi e la colonna); l'impronta uc è sempre quella della 0018.
4. Se la sonda resta `false` (nel log «0038 self-heal failed…», per esempio il lock occupato): l'app serve come prima, «Contesto» dice che si sta preparando, la tesi resta quella dell'organizzazione, il self-heal riprova al massimo ogni 5 minuti. Solo allora, a mano: `psql --no-psqlrc --single-transaction --set=ON_ERROR_STOP=1 -f drizzle/0038_contesto.sql`. Mai drizzle-kit, mai `db:push`.
5. Ritorno indietro: un passo su Vercel (Promote del deploy di prima). Le tabelle e la colonna della 0038 restano: il codice di prima non le legge. Il codice di prima torna a leggere e scrivere la tesi sull'organizzazione: una tesi salvata dopo il rilascio sul workspace non la vede. Il cron nuovo risponde 404 finché il codice non torna. I collegamenti a Granola restano salvati, cifrati, e nessuno li usa.
   - **Prima del Promote, i documenti «Solo Lateral Space».** Stanno in `uploaded_documents` e `document_chunks`, che il codice di prima legge senza guardare la visibilità: la chat di Discovery e di mappatura e «Pre-genera da documenti» li porterebbero al cliente. Se `SELECT count(*) FROM context_sources WHERE visibility = 'ls' AND document_id IS NOT NULL` dà più di zero, si mettono da parte (non si cancellano), in una transazione:
     ```sql
     BEGIN;
     CREATE TABLE context_rollback_ls_documents AS
       SELECT id, file_name, summary, department_id FROM uploaded_documents
       WHERE id IN (SELECT document_id FROM context_sources WHERE visibility = 'ls' AND document_id IS NOT NULL);
     CREATE TABLE context_rollback_ls_chunks AS
       SELECT * FROM document_chunks WHERE document_id IN (SELECT id FROM context_rollback_ls_documents);
     DELETE FROM document_chunks WHERE document_id IN (SELECT id FROM context_rollback_ls_documents);
     UPDATE uploaded_documents SET file_name = 'Documento', summary = NULL, department_id = NULL
       WHERE id IN (SELECT id FROM context_rollback_ls_documents);
     COMMIT;
     ```
   - **Al ritorno in avanti** (la 9a di nuovo in produzione), si rimettono al loro posto e le due tabelle si cancellano:
     ```sql
     BEGIN;
     UPDATE uploaded_documents d SET file_name = h.file_name, summary = h.summary,
         department_id = (SELECT x.id FROM departments x WHERE x.id = h.department_id)
       FROM context_rollback_ls_documents h WHERE d.id = h.id;
     INSERT INTO document_chunks SELECT c.* FROM context_rollback_ls_chunks c
       WHERE EXISTS (SELECT 1 FROM uploaded_documents d WHERE d.id = c.document_id);
     DROP TABLE context_rollback_ls_chunks, context_rollback_ls_documents;
     COMMIT;
     ```

**Dopo il deploy:**

1. La tesi del valore: la mostra solo il workspace giusto, nella sezione «Azienda» di «Contesto».
2. `/dashboard/<ws>/setup/context` porta a `/dashboard/<ws>/contesto`; la voce «Contesto» della barra è accesa.
3. In Vercel › Cron Jobs compare `/api/cron/contesto`, il sesto.
4. In un workspace di prova: «Aggiungi appunti» con poche righe; l'avviso dell'ok; «Registra l'ok»; la lettura; «Da confermare»; «Conferma»; i fatti in Memoria con la fonte, e «In breve» dopo qualche secondo. Con un account del cliente: i fatti «Solo Lateral Space» e gli appunti non si vedono.
5. Registrare l'ok ai sub-responsabili nei workspace dei clienti attivi (un clic l'uno), così la chat di Discovery non si ferma.
6. Granola, la prima prova vera (si vede solo in produzione): l'indirizzo `/api/granola/client-metadata` risponde il suo JSON; Impostazioni › «Collega Granola» con l'account del titolare. Se Granola rifiuta il cliente: `CONTEXT_GRANOLA_CLIENT=dcr` e un nuovo deploy; se rifiuta ancora: `CONTEXT_GRANOLA=off`. Resta la porta «Da Claude».
7. MCP del team: `tools/list` risponde 11 strumenti.

**Richieste delle persone e conservazione**: un appunto si toglie dalla vista «Appunti» («Togli»): i suoi fatti restano, segnati «senza fonte». Il testo degli appunti si cancella da solo dopo 12 mesi. Scollegare Granola revoca il token e cancella il collegamento; gli appunti già entrati restano.

**Costi**: una lettura di due pagine costa pochi centesimi. Tetti: 200 letture al giorno per workspace, 30 domande all'ora per persona, 300 al giorno per workspace.

### 10.20 Rilascio insieme: 8.0c, 9a e la mappatura come board (0037, 0038, 0039)

Piano della board: `docs/mappatura/MAPPATURA-BOARD-PIANO.md`. Un solo deploy porta la 8.0c (§10.18), la 9a (§10.19) e «Activity mapping» come board.

**Che cosa cambia nella mappatura:**

- `/dashboard/<ws>/mapping` ha una riga per unità; `/mapping/<unità>` è la board, con «Processi di oggi» e, dopo «Completa la mappatura», «Classificazione». Le attività di prima entrano nella board da sole («prima», «da validare»), senza cambiare una colonna di `activities`.
- L'assistente sta accanto alla board e scrive sulla stessa board, con l'unità controllata dalla rotta della chat (400 senza unità, 404 se non è del workspace). Senza l'ok ai sub-responsabili mostra l'avviso del §10.19 al posto del campo; «Proponi passi dai documenti» e il caricamento di un documento lo dicono.
- «Completa la mappatura» classifica con la tesi del valore del workspace (§10.19) e scrive una riga in campanella per il workspace. Nessuna e-mail, nessuna variabile nuova, nessun cron. Al build si scarica un font in più (Instrument Serif).

**Migrazioni (le applica l'app, al primo avvio dopo il deploy):**

1. `ENSURE_VERSION` 33. Al primo avvio a freddo il self-heal applica, nell'ordine, la 0037, la 0038 e la 0039: tre transazioni, ognuna con il suo advisory lock e `lock_timeout` 3s (31 e 32, nei §10.18 e §10.19, sono i numeri dei loro blocchi). La 0038 vuole la 0037; la 0039 non dipende dalle due. Provato con la build di produzione su una copia nuova del database modello dell'hub: le tre sonde false prima, vere dopo il primo accesso, nessun errore nel log.
2. La 0039 crea sei tabelle (`mapping_boards`, `mapping_processes`, `mapping_steps`, `mapping_notes`, `mapping_votes`, `mapping_applied_ops`), i loro indici e due indici unici su `departments` e `activities` per le chiavi composte. Non scrive dati e non cambia colonne né CHECK delle tabelle di prima. Il DDL uc della 0018 e la sua impronta non cambiano.
3. Subito dopo il deploy: aprire una pagina, poi `use-case-admin doctor` deve dire `migrazione0037: true` e `migrazione0038: true`; per la 0039, in sola lettura, `SELECT <MAPPING_BOARD_PROBE_SQL>` (`src/lib/db/mapping-board-ddl.ts`) dà `true`.
4. Se la sonda della 0039 resta `false` (nel log «0039 self-heal failed…»): l'app serve, la mappatura si legge e non si modifica, l'assistente risponde «La board non è ancora disponibile: riprova tra qualche minuto.», il self-heal riprova al massimo ogni 5 minuti. Solo allora, a mano: `psql --no-psqlrc --single-transaction --set=ON_ERROR_STOP=1 -f drizzle/0039_mapping_board.sql`. Mai drizzle-kit, mai `db:push`.
5. Un'anteprima di Vercel non applica la 0038 (`VERCEL_ENV=preview`), la 0037 e la 0039 sì: i rami di questi rilasci e `rilascio/insieme` non si pubblicano.

**Ritorno indietro:** un passo su Vercel (Promote del deploy di prima, che legge già le dipendenze delle attività con `inArray`). Prima, i documenti «Solo Lateral Space» come al §10.19, punto 5. Le sei tabelle restano: il codice di prima non le legge. I passi aggiunti sulla board sono attività come le altre e le pagine di prima li mostrano; i tool di prima della chat scrivono su `activities` e la board adotta quelle righe quando torna. Una riga `mapping_completed` in campanella resta senza link. Niente da cancellare.

**Dopo il deploy, a mano:** aprire un'unità, aggiungere un passo e vedere «Salvato»; in un workspace con l'ok, chiedere un passo all'assistente e vederlo comparire senza ricaricare; completare una piccola unità e vedere la riga in campanella e la scheda «Classificazione»; in «Chiaro» e sul telefono.

### 10.21 «File da compilare» (0040)

Il team allega a una o più esigenze di «Cosa serve» un file che il referente scarica dal suo link, compila e ricarica con il caricamento di sempre. Il file da compilare non è una risposta: non cambia lo stato dell'esigenza, non manda «Nuovi documenti» né avvisi.

**Che cosa fa il team** (scheda, chi modifica «Cosa serve»):

- «Aggiungi un file da compilare» accanto ad «Allega un file», sulle esigenze del cliente o «insieme» (o senza «Chi») ancora da chiedere, chieste, mancanti o parziali. Un file, N esigenze dello stesso use case (al massimo 50; al massimo 5 file da compilare per esigenza). Stessi tipi, stessi limiti e stessa catena dei file di «Cosa serve» (quarantena, tipo dal contenuto, intestazioni, testo sanitario; nomi, email e telefoni solo come fatto del controllo); un PDF con poco testo resta da controllare a un'altra persona e il referente non lo vede finché non è accettato.
- Sull'esigenza «Da compilare: {nome} · Sostituisci · Togli». «Sostituisci» carica una versione nuova che prende i legami della vecchia quando è pulita (un PDF da controllare: dopo «Accetta il file»); chi ha già il link vede la nuova. «Togli» toglie il file da quell'esigenza; dall'ultima, il file si cancella.
- Nell'anteprima di «Chiedi al referente» (e in «Cosa riceve {Nome}») «con file da compilare» accanto alle domande con un file pulito. Nella Storia: «file da compilare aggiunto», «sostituito», «tolto» e «scaricato dal referente» (una volta per richiesta e per versione).
- MCP: `list_needs` dà `templateFiles` per esigenza, `get_use_case` i file dello use case con `needIds`. Il caricamento resta solo dal web.

**Che cosa vede il referente** (`/rispondi/<token>`): sotto il titolo di ogni domanda legata (aperta o già inviata, non «gestita»), «Scarica il file da compilare» con nome e dimensione; il caricamento dice «Allega il file compilato» e da lì vale la catena di sempre («Da verificare», «Nuovi documenti», avviso). Il download (`GET /api/rispondi/<token>/da-compilare?file=<id>`) vale solo con il link valido, l'informativa letta e un file pulito legato a una domanda di quella richiesta; ogni altro caso è lo stesso 404 del link non valido. Conta nei limiti (per IP e «apertura» del link) e registra il primo download: è l'unica GET del referente che scrive. Sempre come allegato. L'email della richiesta e quella delle «nuove domande» aggiungono «Alcune domande hanno un file da compilare: lo scarichi dal link.» quando serve.

**Migrazione 0040 (la applica l'app, al primo avvio dopo il deploy):**

1. `ENSURE_VERSION` 34. Al primo avvio a freddo il self-heal trova falsa la sonda della 0040 e applica gli stessi statement di `drizzle/0040_file_da_compilare.sql` (`TEMPLATE_FILES_DDL`), in una transazione con l'advisory lock del file e `lock_timeout` 3s: crea `use_case_template_files` (una riga per versione), `use_case_template_links` (file ed esigenze) e `use_case_template_downloads` (il primo download per richiesta e versione, senza data), con i loro indici. Non scrive dati e non cambia le tabelle di prima. Gli avvii dopo trovano la sonda vera e non fanno niente.
2. Subito dopo il deploy: aprire una pagina, poi `use-case-admin doctor` deve dire `migrazione0040: true` (oppure, in sola lettura, `SELECT <TEMPLATE_FILES_PROBE_SQL>` da `src/lib/db/use-case-hub-template-files-ddl.ts` dà `true`).
3. Se la sonda resta `false` (nel log «0040 self-heal failed…»): l'app serve senza «File da compilare» (niente pulsante, niente link, `templateFiles` vuoti) e il self-heal riprova al massimo ogni 5 minuti. Solo allora, a mano: `psql --no-psqlrc --single-transaction --set=ON_ERROR_STOP=1 -f drizzle/0040_file_da_compilare.sql`. Mai drizzle-kit, mai `db:push`.
4. Il ramo non si pubblica: le anteprime usano il database di produzione. Come la 0038, il self-heal della 0040 non parte da un'anteprima (`VERCEL_ENV=preview`), ma la regola resta.

**Ritorno indietro:** un passo su Vercel (Promote del deploy di prima). Le tre tabelle restano e il codice di prima non le legge: i file da compilare spariscono dalla scheda e dalla pagina del referente (il download risponde 404), i file già ricaricati dal referente restano risposte come le altre. Gli oggetti dei file da compilare restano nell'archivio privato finché il codice nuovo non torna (la cancellazione di un workspace con il codice di prima non li vede). Niente da cancellare.

**Dopo il deploy, a mano** (in anteprima prima, se c'è un database di prova): un Excel legato a tre domande, chiesto a un referente di prova; dal suo link scaricato («Scaricato dal referente» nella Storia, una volta), ricaricato su una domanda con «Allega il file compilato» (l'esigenza passa a «Da verificare») e le altre due chiuse con «È già allegato».

### 10.22 Rilascio 9b: «Contesto nel lavoro» (0041)

Progetto: `docs/contesto/RILASCIO-9-CONTESTO.md` (la riga 9b del §13). Piano di costruzione: `docs/contesto/RILASCIO-9b-COSTRUZIONE.md`. Il contesto confermato da Lateral Space arriva dove si lavora: nella scheda dello use case, nel dossier, nel pacchetto, nella CLI e negli MCP. Le call possono chiudere una richiesta di «Cosa serve», i fatti vecchi tornano da verificare, le risposte del referente propongono fatti.

**Che cosa cambia:**

- **Scheda dello use case**: la piega «Contesto», chiusa, prima di «Storia», per i revisori: i fatti che toccano lo use case, le novità degli ultimi 14 giorni, gli impegni e le domande aperte. Il cliente vede solo quello «Per tutti».
- **«Cosa serve»**: quando una call (o un documento) risponde a una richiesta aperta del cliente, sotto la richiesta compare «Una call del 14 nov risponde: …» con «Chiudi con questo» (la richiesta passa ad «A posto», come a mano, e la «Storia» lo scrive) e «Non risponde». Solo con fatti «Per tutti».
- **Dossier › «Progetto dell'agente»**: la sezione «Contesto» e, quando serve, «Il contesto è cambiato dopo l'ultimo pacchetto (3 novità).». Il pacchetto ha un file in più, `CONTESTO.md`, solo con fatti «Per tutti», senza nomi né citazioni.
- **CLI e MCP del caso**: lo strato `contesto` (`unbundle context <ID> --contesto`, `get_case_context` con `layer: "contesto"`), la domanda `unbundle contesto <ID> "…"`, `unbundle nota` (solo Lateral Space) e `unbundle impara` (chi costruisce, dopo il sì della persona; diventa una proposta da confermare). Agli agenti solo fatti «Per tutti», anche per Lateral Space.
- **MCP del team**: tre letture in più, `get_context`, `ask_context`, `list_context_commitments` (14 strumenti).
- **Campanella**: «Il contesto è cambiato» (`contesto_nuovo`, a chi costruisce e al responsabile dei dossier aperti degli use case toccati; a chi costruisce da fuori solo per i fatti «Per tutti») e «Una risposta per «Cosa serve»» (`dalla_call`, ai revisori). Mai a chi ha agito. Nessuna e-mail nuova: le novità arrivano anche nel riepilogo del lunedì, che ha un blocco «Contesto» (solo numeri).
- **Freschezza**: ogni notte il cron `/api/cron/contesto` segna «da verificare» i fatti attivi non riconfermati da 6 mesi (anche quelli scritti a mano), senza cambiarne la versione. La pagina «Da verificare» (solo Lateral Space) li riconferma con «Ancora veri (n)». La risposta del cron ha in più `toCheck` e `links`.
- **Risposte del referente**: diventano una fonte di «Contesto» («Solo Lateral Space», una per richiesta) solo con l'informativa `ucq-2026-11-3` accettata e l'ok ai sub-responsabili; le proposte non sono mai preselezionate.
- **«Cerca una persona»** in «Appunti», per Lateral Space (§7.2).
- **Chat della Discovery e generatori**: «In breve» e i fatti «Per tutti» utili entrano nel prompt, solo con l'ok ai sub-responsabili. Nessuna chiamata nuova al modello.
- **I log** portano solo id, codici e numeri: mai un fatto, una citazione, un nome cercato.

**Migrazione 0041 (la applica l'app, al primo avvio dopo il deploy):**

1. `ENSURE_VERSION` 35. Al primo avvio a freddo il self-heal trova falsa la sonda della 0041 e applica gli stessi statement di `drizzle/0041_contesto_nel_lavoro.sql` (`CONTEXT_WORK_DDL`), in una transazione con l'advisory lock del file e `lock_timeout` 3s: allarga con lo stesso nome tre CHECK di «Contesto» (`context_sources.kind` con `risposta`, `context_sources.origin` con `rispondi`, `context_events.channel` con `cli` e `rispondi`), crea `context_need_links` (un fatto che risponde a una richiesta di «Cosa serve») con i suoi indici, aggiunge l'indice dei fatti da verificare e, sotto il lock della 0025, allarga il CHECK dei tipi della campanella con `contesto_nuovo` e `dalla_call`. Non scrive dati, non cambia colonne, non restringe niente. Allargare un CHECK prende per un attimo un lock esclusivo sulla tabella: tabelle piccole, e al massimo 3 secondi di attesa.
2. Subito dopo il deploy: aprire una pagina, poi `use-case-admin doctor` deve dire `migrazione0041: true` (oppure, in sola lettura, `SELECT <CONTEXT_WORK_PROBE_SQL>` da `src/lib/db/context-work-ddl.ts` dà `true`); `migrazione0038` e `migrazione0040` restano `true`.
3. Se la sonda resta `false` (nel log «0041 self-heal failed…»): l'app serve senza i legami con «Cosa serve», senza le fonti dalle risposte e senza la campanella nuova; `unbundle nota` e `unbundle impara` rispondono 503 «Unbundle non risponde: riprova tra qualche minuto»; tutto quello che legge solo la 0038 (piega, dossier, `CONTESTO.md`, strato `contesto`, MCP, chat, generatori, «Da verificare», «Cerca una persona») funziona. Il self-heal riprova al massimo ogni 5 minuti. Solo allora, a mano: `psql --no-psqlrc --single-transaction --set=ON_ERROR_STOP=1 -f drizzle/0041_contesto_nel_lavoro.sql`. Mai drizzle-kit, mai `db:push`.
4. Prima del deploy: un restore point su Neon (la 0041 è additiva, ma allarga quattro CHECK). Nessuna variabile nuova su Vercel.
5. Il ramo non si pubblica: le anteprime usano il database di produzione. Il self-heal della 0041 non parte da un'anteprima (`VERCEL_ENV=preview`) e `vercel.json` spegne le anteprime di `feat/rilascio-9b-contesto` e dei pacchetti `feat/9b-*`, ma la regola resta.

**Ritorno indietro:**

1. Prima del Promote: `CONTEXT_WORK_ROLLBACK_SWEEP_SQL` (in `src/lib/db/context-work-ddl.ts`), idempotente:

   ```sql
   DELETE FROM use_case_notifications WHERE kind IN ('contesto_nuovo', 'dalla_call');
   UPDATE context_proposals p SET status = 'superata', decided_at = now(), updated_at = now(), version = p.version + 1 FROM context_sources s WHERE s.id = p.source_id AND s.workspace_id = p.workspace_id AND p.status = 'aperta' AND (s.kind = 'risposta' OR (s.origin = 'cli' AND s.external_id LIKE 'impara:%'));
   ```

   La prima riga toglie dalla campanella `contesto_nuovo` e `dalla_call`: il codice di prima li mostrerebbe senza testo. La seconda fa «superate» le proposte aperte delle risposte del referente e delle cose imparate (`impara:`): il codice di prima conta come fonte del cliente solo un documento (`isClientSource`) e in «Da confermare» le mostrerebbe già spuntate, come appunti di Lateral Space. Non tornano: una risposta cambiata dopo rimette la sua fonte da leggere, una cosa imparata si ripete con `unbundle impara`.
2. Promote del deploy di prima, un passo su Vercel.
3. Subito dopo il Promote, di nuovo `CONTEXT_WORK_ROLLBACK_SWEEP_SQL`: fino a che il Promote non è attivo il deploy nuovo continua a scrivere campanelle e proposte. Una seconda volta non cambia niente.
4. Che cosa resta: la tabella, gli indici e i CHECK della 0041 (il codice di prima li ignora); i fatti segnati «da verificare» (il codice di prima mostra il segno e «Ancora vero» lo toglie); i pacchetti con `CONTESTO.md` (il codice di prima mostra i tre file e alla versione dopo li rifà senza); le cancellazioni di «Cerca una persona» (non si tornano indietro, per scelta).
5. Le fonti delle risposte del referente: il codice di prima le mostra in «Appunti» senza etichetta d'origine e, leggendole senza testo, le segna «non letto». E con il codice di prima «Cancella i dati di questa persona» e la conservazione dei 12 mesi non toccano «Contesto»: le citazioni nate dalle risposte di una richiesta cancellata restano. Al ritorno in avanti (subito dopo il deploy nuovo): `CONTEXT_WORK_ROLL_FORWARD_SQL`, idempotente, nell'ordine:

   ```sql
   WITH purged AS (UPDATE context_sources s SET text_purged_at = now(), read_started_at = NULL, updated_at = now(), version = s.version + 1, read_status = CASE WHEN s.read_status IN ('da_leggere', 'in_lettura') THEN 'non_letto' ELSE s.read_status END, read_reason = CASE WHEN s.read_status IN ('da_leggere', 'in_lettura') THEN 'vuoto' ELSE s.read_reason END WHERE s.text_purged_at IS NULL AND s.id IN (SELECT s.id FROM context_sources s JOIN use_case_referent_requests r ON r.workspace_id = s.workspace_id AND r.id::text = s.external_id WHERE s.origin = 'rispondi' AND s.kind = 'risposta' AND r.purged_at IS NOT NULL) RETURNING s.id, s.workspace_id) INSERT INTO context_events (workspace_id, action, channel, source_id) SELECT workspace_id, 'testo_cancellato', 'rispondi', id FROM purged;
   UPDATE context_proposals p SET status = 'superata', decided_at = now(), quote = NULL, updated_at = now(), version = p.version + 1 WHERE p.status = 'aperta' AND p.source_id IN (SELECT s.id FROM context_sources s JOIN use_case_referent_requests r ON r.workspace_id = s.workspace_id AND r.id::text = s.external_id WHERE s.origin = 'rispondi' AND s.kind = 'risposta' AND r.purged_at IS NOT NULL);
   UPDATE context_proposals x SET quote = NULL WHERE x.quote IS NOT NULL AND x.source_id IN (SELECT s.id FROM context_sources s JOIN use_case_referent_requests r ON r.workspace_id = s.workspace_id AND r.id::text = s.external_id WHERE s.origin = 'rispondi' AND s.kind = 'risposta' AND r.purged_at IS NOT NULL);
   UPDATE context_facts x SET quote = NULL WHERE x.quote IS NOT NULL AND x.source_id IN (SELECT s.id FROM context_sources s JOIN use_case_referent_requests r ON r.workspace_id = s.workspace_id AND r.id::text = s.external_id WHERE s.origin = 'rispondi' AND s.kind = 'risposta' AND r.purged_at IS NOT NULL);
   UPDATE context_commitments x SET quote = NULL WHERE x.quote IS NOT NULL AND x.source_id IN (SELECT s.id FROM context_sources s JOIN use_case_referent_requests r ON r.workspace_id = s.workspace_id AND r.id::text = s.external_id WHERE s.origin = 'rispondi' AND s.kind = 'risposta' AND r.purged_at IS NOT NULL);
   UPDATE context_questions x SET quote = NULL WHERE x.quote IS NOT NULL AND x.source_id IN (SELECT s.id FROM context_sources s JOIN use_case_referent_requests r ON r.workspace_id = s.workspace_id AND r.id::text = s.external_id WHERE s.origin = 'rispondi' AND s.kind = 'risposta' AND r.purged_at IS NOT NULL);
   UPDATE context_sources SET read_status = 'da_leggere', read_reason = NULL, read_attempts = 0 WHERE origin = 'rispondi' AND read_reason = 'vuoto' AND text_purged_at IS NULL;
   ```

   Le prime sei righe fanno quello che fa la cancellazione del codice nuovo per ogni richiesta con `purged_at`: la sua fonte non si legge più (`text_purged_at`, con la riga «testo cancellato» nella storia), le proposte aperte diventano «superate», le citazioni di proposte, fatti, impegni e domande nati da lei diventano nulle (i fatti restano: non hanno nomi). L'ultima rimette da leggere le fonti che il codice di prima ha letto vuote.
6. I referenti che hanno accettato l'informativa `ucq-2026-11-3` rivedono il riquadro «Prima di iniziare» con il codice di prima, e di nuovo al ritorno in avanti.
7. La CLI 1.6.0 resta: i comandi nuovi rispondono che Unbundle non li ha ancora.

**Dopo il deploy, a mano** (su un workspace di prova, con un account di Lateral Space e uno del cliente; «AI» vuol dire che serve il credito del modello e l'ok del titolare):

1. `doctor`: `migrazione0041: true`; «Contesto» e la campanella si aprono.
2. «Scrivi un fatto» legato a uno use case con un dossier: chi costruisce (non chi ha scritto) riceve «Il contesto è cambiato»; il link apre il progetto su «Contesto».
3. La scheda dello use case: la piega «Contesto» chiusa, il riassunto, aperta con il fatto e «Nuovo». Con l'account del cliente: niente fatti «Solo Lateral Space».
4. Il dossier: la sezione «Contesto»; «Il contesto è cambiato dopo l'ultimo pacchetto (1 novità).»; «Aggiorna il pacchetto»: la versione nuova ha `CONTESTO.md`, senza nomi e senza fatti «Solo Lateral Space».
5. CLI 1.6.0: `unbundle context <ID> --contesto` e `--dal`; la riga del brief; `unbundle impara <ID> "…" --si` porta la proposta in «Da confermare» («Da chi costruisce …»); senza `--si` non parte niente. MCP del caso: `get_case_context` con `layer: "contesto"`.
6. MCP del team: `tools/list` con 14 strumenti; `get_context` con il token di Lateral Space e con quello del cliente; `list_context_commitments`.
7. «Da verificare»: sul database di prova, un fatto con l'ultima conferma di sette mesi fa, il cron, la riga «1 fatto da verificare», «Ancora veri (1)» e «Non più vero». In produzione non si spostano date.
8. «Cerca una persona» con un nome inventato messo in un appunto di prova: i risultati, «Togli … da tutto», l'appunto senza testo, i fatti con «una persona».
9. Il riepilogo del lunedì (il primo dopo il deploy): il blocco «Contesto» nell'e-mail interna e in quella all'Owner del workspace di prova.
10. AI: `unbundle nota` con un appunto di prova e le proposte; una call che risponde a una richiesta aperta di «Cosa serve», la conferma, «Una risposta per «Cosa serve»» a un altro revisore, «Chiudi con questo» (la richiesta «A posto», la riga nella «Storia») e «Non risponde».
11. AI: un referente di prova con l'informativa nuova, una risposta, la fonte «Risposte del referente · …», le proposte non preselezionate; poi «Cancella i dati di questa persona» e le citazioni spariscono.
12. AI: `unbundle contesto <ID> "…"` e `ask_context`: la risposta con le fonti; nel workspace senza l'ok, solo i brani. La chat della Discovery non richiede quello che il contesto sa già.
13. Telefono e tema «Chiaro»: la piega, la riga di «Cosa serve», «Da verificare», «Cerca una persona».

### 10.23 Rilascio 8.2b: «Le evals dalla CI» (0042)

Specifica: `docs/rilascio-8/RILASCIO-8.2b-SPEC.md`. Dopo ogni unione su main la CI di GitHub manda a Unbundle le evals dei casi del repository con la **chiave della CI**: è del repository, non di una persona. Lateral Space la crea, la ruota e la revoca dall'Agent Factory; Unbundle la controlla a ogni invio. Il modello dell'Agent Factory che la usa è il 1.8.0, dopo la 1.7.0 dei casi senza AI (`unbundle ci casi`, `unbundle ci evals`, `unbundle ci banco`, `unbundle banco --pr`).

**Che cosa cambia:**

- **Agent Factory**: sotto i casi di ogni famiglia, la riga della CI, con lo stato («CI non collegata», «CI collegata il …», «CI collegata · ultimo invio …», «La chiave della CI scade il …», «Chiave nuova da mettere su GitHub…», «La chiave della CI è scaduta il …»). «Collega la CI», «Ruota la chiave» e «Revoca la chiave» solo a chi gestisce le chiavi: Lateral Space, chi gestisce il workspace o chi è responsabile di un caso aperto del repository (D6); chi costruisce, anche da fuori, vede lo stato. La chiave si vede una volta, con i passi per GitHub (segreto `UNBUNDLE_CI_TOKEN` del repository); in Unbundle restano l'impronta e il prefisso (`ub_ci_ab12`). 180 giorni; la rotazione lascia alla vecchia al massimo 7 giorni e il primo invio con la nuova la revoca.
- **«Da fare per te»**, solo a chi gestisce le chiavi: «Collega la CI di …» (con un caso dal progetto approvato in poi), «Ruota la chiave della CI di …: scade il …», «Metti su GitHub la chiave nuova della CI di …».
- **API della CI**: `GET /api/ci/casi` e `POST /api/ci/evals`, con `Authorization: Bearer ub_ci_…`, solo le evals e il banco di `main`, solo i casi registrati sul repository della chiave nel suo workspace. Le difese della CLI (mai la chiave nell'indirizzo, niente `Origin`, solo JSON, 64 KB), 600 letture e 120 scritture l'ora per chiave, l'idempotenza della CLI con `ci:<workspace>:<repository>`.
- **«Evals e banco di prova»**: ogni esecuzione dice da dove arriva, «dalla CI» (a chi costruisce con il link all'esecuzione su GitHub) o «dalla CLI». Lo stato del caso segue le regole della 8.2a; le evals di una persona restano.
- **E-mail** interne di Lateral Space, senza caso, a chi gestisce le chiavi del repository: `chiave_ci_creata` (tranne chi l'ha creata), `chiave_ci_scade` (a 14 giorni, una volta), `chiave_ci_bloccata` (la chiave trovata in un indirizzo). `evals_in_calo` arrivate dalla CI ha una riga in più. Nessun tipo nuovo nella campanella.
- **Revoche automatiche**: la chiave vista nell'indirizzo di una rotta della CLI, della CI o dei MCP (`esposta`); le chiavi di un repository che non ha più casi registrati (`senza_casi`, nel cron e in `repo-unregister`); tutto, con il workspace cancellato.
- **Cron `uc-reminders`** (giorni feriali, nella finestra d'invio, prima dell'invio della coda): le revoche `senza_casi`, l'avviso a 14 giorni, la cancellazione delle chiavi finite da più di 12 mesi. La risposta ha in più `ciKeys`.
- **Operatore**: `use-case-admin ci-keys --workspace <id>` (sola lettura: repository, prefisso, date, stato; mai la chiave, mai chi) e `use-case-admin ci-key-revoke --workspace <id> --repo owner/nome` (a secco, poi `--apply` con le conferme).
- **I log** dicono solo codici, nell'area `ci`: mai la chiave, mai il corpo.

**Migrazione 0042 (la applica l'app, al primo avvio dopo il deploy):**

1. `ENSURE_VERSION` 36. Al primo avvio a freddo il self-heal trova falsa la sonda della 0042 e applica gli stessi statement di `drizzle/0042_chiavi_ci.sql` (`CI_KEYS_DDL`), in una transazione con l'advisory lock del file e `lock_timeout` 3s: si ferma se manca la 0036, crea `use_case_ci_keys` con i suoi tre indici, aggiunge a `use_case_eval_runs` `source` (`cli` per tutte le righe di oggi, oppure `ci`), `ci_key_id` (ON DELETE SET NULL) e `ci_run_url`, con i quattro vincoli cercati per nome in un blocco `DO`, e l'indice delle esecuzioni di una chiave. Non scrive dati, non cambia colonne, non restringe niente. Il vincolo nuovo su `use_case_eval_runs` legge la tabella sotto un lock esclusivo: tabella piccola, e al massimo 3 secondi di attesa.
2. Subito dopo il deploy: aprire una pagina, poi `use-case-admin doctor` deve dire `migrazione0042: true` (oppure, in sola lettura, `SELECT <CI_KEYS_PROBE_SQL>` da `src/lib/db/use-case-hub-ci-keys-ddl.ts` dà `true`); `migrazione0036` resta `true`.
3. Se la sonda resta `false` (nel log «0042 self-heal failed…»): `/api/ci/*` risponde 503 «Unbundle non riceve ancora le evals dalla CI: riprova tra qualche minuto», la riga della famiglia dice «Non ancora disponibile: riprova tra qualche minuto.», le letture delle evals non chiedono le colonne nuove (tutto «dalla CLI»); il resto dell'app funziona. Il self-heal riprova al massimo ogni 5 minuti. Solo allora, a mano: `psql --no-psqlrc --single-transaction --set=ON_ERROR_STOP=1 -f drizzle/0042_chiavi_ci.sql`. Mai drizzle-kit, mai `db:push`.
4. Prima del deploy: un restore point su Neon (la 0042 è additiva). Nessuna variabile nuova su Vercel.
5. Il ramo non si pubblica: le anteprime usano il database di produzione. Il self-heal della 0042 non parte da un'anteprima (`VERCEL_ENV=preview`), ma la regola resta.

**Ritorno indietro:**

1. Promote del deploy di prima, un passo su Vercel. Niente sul database.
2. Che cosa resta: `use_case_ci_keys` e le tre colonne di `use_case_eval_runs`. Il codice di prima non le legge e scrive le evals con la fonte di default, `cli`, che vale anche per lui. Le righe `ci` restano e la pagina di prima le mostra come le altre.
3. Le e-mail in coda con i modelli nuovi (`chiave_ci_creata`, `chiave_ci_scade`, `chiave_ci_bloccata`) il codice di prima le annulla da sé («modello_non_previsto»). Nessun tipo nuovo nella campanella: niente da cancellare a mano.
4. Le chiavi restano in tabella e continuano a scadere; al ritorno in avanti valgono come prima. Il registro dell'idempotenza tiene le righe `ci:…`, che il codice di prima non legge.
5. Il modello 1.8.0 con l'Unbundle di prima: `/api/ci/*` risponde 404, il job «unbundle» dice «Questo Unbundle non riceve ancora le evals dalla CI (8.2b): restano qui.» ed esce con 0; la CI non diventa rossa. Se sbaglia la 1.8.0: una PR sul modello che torna alla versione di prima, poi `unbundle aggiorna` nelle famiglie. Senza il segreto `UNBUNDLE_CI_TOKEN` il job «unbundle» non fa niente.

**Dopo il deploy, a mano** (su un repository di prova, privato, in un workspace di prova, registrato su un caso di prova: mai il repository modello):

1. `doctor`: `migrazione0042: true`. `use-case-admin ci-keys --workspace <id>`: nessuna chiave.
2. «Evals e banco di prova» di un caso con le evals della 8.2a si apre uguale, con «dalla CLI»; `unbundle eval --invia` di una persona funziona; la riga della famiglia dice «CI non collegata».
3. «Collega la CI» › «Crea la chiave»: la chiave si vede una volta (ricaricando non c'è più); l'e-mail «nuova chiave della CI» arriva a chi gestisce le chiavi, tranne chi l'ha creata. Il segreto su GitHub, un'unione su main: le evals arrivano «dalla CI», con il link all'esecuzione; la riga dice «CI collegata · ultimo invio oggi …».
4. «Ruota la chiave»: «Chiave nuova da mettere su GitHub…»; con il segreto nuovo e un'unione la vecchia si revoca al primo invio (`ci-keys`: `ruotata`).
5. «Revoca la chiave»: la riga dice «CI non collegata» e il job «unbundle» dell'unione dopo diventa rosso (401).
6. Con un account di chi costruisce da fuori: lo stato della riga senza pulsanti; con un account del cliente: «dalla CI» senza link.
7. Si chiede di ricaricare le schede aperte; main resta fermo circa 24 ore.

### 10.24 Rilascio 8.2a: «Banco di prova ed evals» (0036), la nota che mancava

Contratto: `docs/rilascio-8/BANCO-DI-PROVA.md`. La 8.2a è in produzione dal 15/11 (main 6360e6f5, insieme alla 8.1a e alla 8.1b: il self-heal ha applicato dalla 0032 alla 0036); questa nota la scrive la 8.2b, perché il §10 passava dalla 0030 (§10.17) alla 0037 (§10.18). `unbundle banco` rifà le evals di un ruolo con ogni modello approvato; `unbundle eval --invia` manda le evals con i modelli di oggi. Unbundle tiene l'esito per caso e per ruolo, mai per persona.

**Che cosa cambia:**

- **Progetto dell'agente**, sezione «Evals e banco di prova» (`#banco`): lo stato delle evals del caso (`main` prima, poi i modelli veri, poi il livello completo `pull_request`, poi le più recenti) con l'andamento delle ultime 12; per ogni ruolo l'ultimo banco (qualità contro costo per 1.000 esecuzioni, la tabella, la raccomandazione, il comando per rifarlo); il banco «superato» quando le evals vere di `main` usano già un altro modello.
- **Agent Factory**: «evals 96 %», «sotto soglia», «il banco consiglia …»; in «Da fare per te», a chi costruisce il caso, il consiglio del banco e le evals di `main` vere sotto soglia.
- **Campanella ed e-mail** al team che costruisce, tranne chi ha lanciato, una al giorno per caso: `banco_consiglio` e `evals_in_calo` (mai con i modelli finti; `evals_in_calo` mai per un caso in costruzione).

**Migrazione 0036 (la applica l'app, al primo avvio dopo il deploy):**

1. `ENSURE_VERSION` 30. Il self-heal applica gli stessi statement di `drizzle/0036_evals.sql` (`EVALS_DDL`), con l'advisory lock del file e `lock_timeout` 3s: si ferma se manca la 0035, crea `use_case_eval_runs` e `use_case_eval_results` (nessuna colonna sulla persona) e, sotto il lock della 0025, allarga il CHECK dei tipi della campanella con `banco_consiglio` ed `evals_in_calo`. Non scrive dati e non restringe niente.
2. `use-case-admin doctor` deve dire `migrazione0036: true`. Se resta `false` (nel log «0036 self-heal failed…»): la CLI risponde «non ancora disponibile» al banco e alle evals e le pagine non le mostrano; il self-heal riprova al massimo ogni 5 minuti. Solo allora, a mano: `psql --no-psqlrc --single-transaction --set=ON_ERROR_STOP=1 -f drizzle/0036_evals.sql`. Mai drizzle-kit, mai `db:push`.

**Ritorno indietro:**

1. Promote del deploy di prima, poi `EVALS_ROLLBACK_SWEEP_SQL` (in `src/lib/db/use-case-hub-evals-ddl.ts`), idempotente:

   ```sql
   DELETE FROM use_case_notifications WHERE kind IN ('banco_consiglio', 'evals_in_calo');
   ```

   Il codice di prima non conosce i due tipi e li mostrerebbe senza testo nella campanella. Le e-mail in coda dei due tipi le annulla da sé («modello_non_previsto»).
2. Le tabelle della 0036 restano: il codice di prima le ignora. Finché il deploy della 8.2a non torna, `unbundle banco --invia` e `unbundle eval --invia` non trovano dove mandare: gli esiti restano nel terminale.

### 10.25 Rilascio 8.0d-1: «Porte» (0043)

Specifica: `docs/rilascio-8/RILASCIO-8.0d-ESTERNI-FASE-2.md`; l'inventario delle porte: `docs/casi-duso/DOORS-8.0d.md`. Il primo dei due rilasci di «Solo questo use case» (`esterno_caso`): il codice che conosce il valore e chiude ogni porta. **Nessuno può ancora ricevere il ruolo**: l'invito arriva con la 8.0d-2, dopo il blocco di main di questa.

**Che cosa cambia:** per Lateral Space, i clienti, i Contributori e chi segue un corso, niente a schermo. Le porte del workspace (`getCollaboratorAccess`, `requireWorkspaceAccess`, `requireWorkspacePage`) fanno passare solo i cinque ruoli da collaboratore; `learner` solo dove la porta lo dichiara, `esterno_caso` solo nelle porte di `CASE_ONLY_SURFACES` e poi con il predicato per il caso; un ruolo che il codice non conosce mai (prima passava come un collaboratore). I segnali della campanella a chi non è revisore solo se è Contributore.

**Sopra il rilascio 10** (ramo `rilascio/25-11-80d`, 23/11): il perimetro di «Solo questo use case» è l'Agent Factory, la Costruzione (`casi-duso/<id>/costruzione`: «Progetto dell'agente», con la «Qualità») e l'indirizzo breve del progetto (`use-cases/<id>/progetto`); `casi-duso/<id>/progetto` è un 308 alla Costruzione che non legge niente. «Il tuo account» gli dà solo «Claude e terminale» (i collegamenti della sua CLI), aperto sull'Agent Factory. `CASE_ONLY_SURFACES` ha 14 file; ogni superficie del rilascio 10 e la sua decisione: `docs/casi-duso/DOORS-8.0d.md`, «Il rilascio 10 sopra la 8.0d-1».

**Migrazione 0043 (la applica l'app, al primo avvio dopo il deploy):**

1. `ENSURE_VERSION` 37. Il self-heal applica gli stessi statement di `drizzle/0043_solo_questo_use_case.sql` (`CASE_ONLY_DDL`), in una transazione con l'advisory lock del file e `lock_timeout` 3s: il valore `esterno_caso` in coda a `member_role` e la tabella `use_case_builder_invites` con il suo indice. Solo il catalogo cambia: nessun dato, nessuna colonna, nessun CHECK; `workspace_memberships` non si tocca.
2. **Il valore non si toglie più.** PostgreSQL non ha un comando per togliere un valore da un enum. Il self-heal della 0043 non parte da un'anteprima (`VERCEL_ENV=preview`), e il ramo non si pubblica prima del rilascio.
3. Subito dopo il deploy: aprire una pagina, poi `use-case-admin doctor` deve dire `migrazione0043: true`. Se resta `false` (nel log «0043 self-heal failed…»), nessuno è «Solo questo use case» e l'accettazione di un suo invito risponde «riprova»; il self-heal riprova al massimo ogni 5 minuti. Solo allora, a mano: `psql --no-psqlrc --single-transaction --set=ON_ERROR_STOP=1 -f drizzle/0043_solo_questo_use_case.sql`. Mai drizzle-kit, mai `db:push`.
4. Prima del deploy: un restore point su Neon (la 0043 è additiva). Nessuna variabile nuova su Vercel. Una sera sua, main fermo circa 24 ore.

**Ritorno indietro:**

1. Promote del deploy di prima, un passo su Vercel. Niente sul database: il valore e la tabella restano, il codice di prima li ignora, e nessuno ha `esterno_caso` (senza la 8.0d-2 non si può dare).
2. **Mai più indietro della 8.0d-1 con persone «Solo questo use case» dentro** (dopo la 8.0d-2): il codice di prima le tratterebbe da collaboratori. Se servisse davvero, prima, in una transazione (con `psql --no-psqlrc --set=ON_ERROR_STOP=1`): token revocati, concessioni cancellate, inviti `esterno_caso` revocati, membership `esterno_caso` cancellate.

   ```sql
   BEGIN;
   UPDATE workspace_integration_tokens t SET revoked_at = now()
   WHERE t.revoked_at IS NULL AND EXISTS (SELECT 1 FROM workspace_memberships m
     WHERE m.workspace_id = t.workspace_id AND m.user_id = t.owner_user_id AND m.role::text = 'esterno_caso');
   DELETE FROM use_case_external_builders g USING workspace_memberships m
   WHERE m.workspace_id = g.workspace_id AND m.user_id = g.user_id AND m.role::text = 'esterno_caso';
   UPDATE workspace_invitations SET revoked_at = now() WHERE role::text = 'esterno_caso' AND revoked_at IS NULL;
   DELETE FROM workspace_memberships WHERE role::text = 'esterno_caso';
   COMMIT;
   ```

   I compiti che avevano restano a loro nome: li passa il responsabile. Le righe `osservatore` restano, senza poteri e senza accesso al workspace.

**Dopo il deploy, a mano:** `doctor` con `migrazione0043: true`; una pagina di Lateral Space, una del cliente, una di un Contributore e la Formazione di chi segue un corso, come prima.

### 10.26 Le email dell'AI Readiness (0044)

La metà email di «ogni funzione arriva con le sue notifiche» per l'AI Readiness, dopo la campanella dell'ondata 7b del rilascio 10. Due avvisi, solo a chi gestisce il workspace (Executive Sponsor e Transformation Lead, `canManageWorkspaceSettings`, il ruolo di adesso) con un'email verificata, e mai a «Solo questo use case», a chi segue un corso o a un ruolo che il codice non conosce:

- **le risposte nuove:** al massimo un'email al giorno per rilevazione e persona, solo conteggi («12 nuove risposte all'AI Readiness», con il totale e le risposte attese), mai una persona;
- **i risultati disponibili:** un'email, una volta, quando le risposte arrivano alla soglia: si rimette in coda a ogni risposta finché c'è la riga «i risultati ci sono» della campanella (un errore passeggero non la perde), e l'indice unico la tiene a una per rilevazione e persona.

Ognuno le spegne da sé: «Il tuo account» › «Notifiche via email» › «Avvisami per email sull'AI Readiness», accesa per default, visibile solo a chi le potrebbe ricevere (l'email verificata letta in `users.email_verified`, come la coda e l'invio). Partono solo con l'ok del cliente sui sub-responsabili della versione di oggi (Resend è uno di loro), a tutti, Lateral Space compreso, come gli avvisi a chi ha chiesto al referente e «Pronto da avviare»: senza, niente entra in coda, l'interruttore non si vede e all'invio la riga aspetta (resta la campanella). Le email partono con il cron `use-case-referents` (9:00 UTC dei giorni feriali, il cron delle email della 0025), nella finestra lun–ven 9–18 di Roma, feste escluse; con `USE_CASE_REFERENTS=off` o in un'anteprima non partono e resta la campanella. Il link dell'email è `/dashboard/<ws>/ai-readiness/aggiornamenti/<rilevazione>` (le risposte: «Raccolta» › «Persone») o `…/<rilevazione>/risultati` («Risultati»): controlla l'accesso come la pagina e risponde 307. Un link morto (la rilevazione eliminata, sconosciuta o di un altro workspace) porta alla pagina dell'AI Readiness con «Questa rilevazione non c'è più.», sempre allo stesso indirizzo.

**Una sola volta, mai due:** una riga in attesa per rilevazione, persona e tipo (indice unico parziale); «risultati» una volta per rilevazione e persona (indice unico parziale); prima dell'invio la riga segna il tentativo (`attempt_started_at`) e un tentativo dall'esito incerto (rete, 5xx, un processo interrotto) non si ripete mai: si annulla («esito_incerto»). Un errore certo (l'invio non è partito) si riprova, al massimo tre volte. Le righe in attesa da più di due giorni lavorativi si annullano («troppo_vecchia»).

**Migrazione 0044 (la applica l'app, al primo avvio dopo il deploy):**

1. `ENSURE_VERSION` 38. Il self-heal applica gli stessi statement di `drizzle/0044_avvisi_ai_readiness.sql` (`AIR_EMAIL_DDL`), in una transazione con l'advisory lock del file e `lock_timeout` 3s: la tabella `ai_readiness_alert_emails` con i suoi indici e, per ultima, la colonna `ai_readiness_emails` in fondo a `workspace_bell_state` (`boolean NOT NULL DEFAULT true`: un default costante, nessuna riscrittura; per ultima perché il suo lock esclusivo sulla campanella dura fino al commit). Solo aggiunte: nessun dato, nessuna colonna cambiata, nessun CHECK toccato; la 0025 (`use_case_alert_emails`) resta com'è.
2. Il self-heal della 0044 non parte da un'anteprima (`VERCEL_ENV=preview`): le anteprime usano il database di produzione.
3. Subito dopo il deploy: aprire una pagina, poi `use-case-admin doctor` deve dire `migrazione0044: true`. Se resta `false` (nel log «0044 self-heal failed…»), nessuna email dell'AI Readiness si mette in coda e l'interruttore non si vede; la campanella va avanti come prima; il self-heal riprova al massimo ogni 5 minuti. Solo allora, a mano: `psql --no-psqlrc --single-transaction --set=ON_ERROR_STOP=1 -f drizzle/0044_avvisi_ai_readiness.sql`. Mai drizzle-kit, mai `db:push`.
4. Prima del deploy: un restore point su Neon (la 0044 è additiva). Nessuna variabile nuova su Vercel: le email usano `RESEND_API_KEY`, `UC_EMAIL_FROM`, `UC_EMAIL_REPLY_TO`, `NEXT_PUBLIC_APP_URL` e `UC_LS_EMAIL_DOMAINS` come le altre.

**Ritorno indietro:**

1. Promote del deploy di prima, un passo su Vercel. Niente sul database: la colonna e la tabella restano e il codice di prima le ignora (scrive `workspace_bell_state` nominando le colonne, e la nuova prende il default; nessun suo cron legge la tabella). Le scelte delle persone restano salvate.
2. Le email in coda: il codice di prima non le manda e non le annulla, perché non conosce la tabella. Quando il codice nuovo torna, il primo giro annulla quelle in attesa da più di due giorni lavorativi («troppo_vecchia») prima di mandarne una. Per un ritorno indietro lungo si possono annullare subito, solo quelle in attesa:

   ```sql
   UPDATE ai_readiness_alert_emails SET status = 'annullata', cancel_reason = 'ritorno_indietro', lease_until = NULL, attempt_started_at = NULL, updated_at = now()
   WHERE status IN ('in_coda', 'errore');
   ```

**Dopo il deploy, a mano:** `doctor` con `migrazione0044: true`; in un workspace con l'ok del cliente sui sub-responsabili, «Il tuo account» di chi gestisce il workspace mostra «Avvisami per email sull'AI Readiness», quello di un Contributore no; una risposta a una rilevazione di prova mette una riga in coda per chi gestisce, e il prossimo giro del cron la manda.

### 10.27 Rilascio 8.0d-2: «Solo questo use case» (nessuna migrazione)

Specifica: `docs/rilascio-8/RILASCIO-8.0d-ESTERNI-FASE-2.md` §2.2-§2.4, §2.8, §2.9; le porte: `docs/casi-duso/DOORS-8.0d.md` («La 8.0d-2»). Il secondo dei due rilasci di «Solo questo use case» (`esterno_caso`): quello che dà il ruolo. **Esce solo dopo il blocco di main della 8.0d-1** (§10.25): chi riceve il ruolo deve trovare in produzione il codice che chiude ogni porta. `CASE_ONLY_SURFACES` non cambia (14 file).

**Che cosa cambia:**

- **«Chi costruisce» › «Invita da fuori, per un solo use case»**, solo il manager di Lateral Space del workspace (la guardia di «Chi costruisce» non cambia; il cliente non invita mai «Solo questo use case»: da Persone si invitano solo collaboratori). Il modulo: «E-mail», «Use case» (i dossier aperti; spenti, con il perché, quelli di cui chi invita non è responsabile e quelli in un repository con altri casi, D4), la spunta «Il cliente è d'accordo che questa persona lavori a questo use case» (D5). Il server ricontrolla in ordine: le sonde della 0043 e della 0037; l'e-mail (non di Lateral Space, di un membro dell'organizzazione, di un collaboratore o di chi segue un corso nel workspace); chi invita è responsabile (`ls_lead`) del dossier aperto; il repository suo; la spunta. Poi l'invito (`workspace_invitations`: ruolo `esterno_caso`, e-mail, un uso, 7 giorni) e il suo caso (`use_case_builder_invites`) in un'istruzione sola che rilegge le condizioni; un altro invito vivo per la stessa e-mail e lo stesso caso si revoca. La spunta resta con chi e quando nell'invito e poi nella concessione.
- **Il token non si salva mai**: nel database solo l'impronta, come gli altri inviti. L'e-mail `invito_caso` parte subito, fuori dalla coda, solo con l'ok del cliente sui fornitori (sub-responsabili) della versione di oggi, solo all'e-mail dell'invito; senza l'ok (o senza la configurazione delle e-mail, o con un invio non riuscito) chi invita riceve il link da mandare a mano, con «Copia». Il modello è quello del rilascio 10 (§3.12): l'oggetto «{Cliente}: costruisci il caso d'uso «{Titolo}»», mai il codice; il codice nel corpo.
- **Gli inviti** in «Chi costruisce»: «{e-mail} · da fuori · solo XX-0012 · invito inviato, scade il …» e, scaduti da meno di 30 giorni, «invito scaduto»; «Rimanda» (un invito nuovo con gli stessi controlli, il vecchio revocato insieme; la spunta data resta) e «Annulla». Anche il cliente può annullarlo da Impostazioni › Persone; «Crea un altro link» da lì resta rifiutato (8.0d-1).
- **La pagina dell'invito**: «Costruisci il caso d'uso {codice} di {cliente}», che cosa vedrà, chi approva, «Accetta». Lo use case cancellato e la 0043 non pronta hanno la scheda unica; chi segue un corso nel workspace legge che serve un invito da collaboratore.
- **L'accettazione** è quella della 8.0d-1 (membership `esterno_caso` e concessione per il caso in un'istruzione sola, la riga `osservatore` con chi ha invitato come attore). In più: `invito_accettato` in coda a chi ha invitato («{nome} ha accettato l'invito e costruisce XX-0012 da fuori. Su GitHub dai la scrittura su …»), interna, solo a una persona di Lateral Space, solo se la concessione c'è ancora, senza l'ok del cliente (come le altre e-mail interne dell'Agent Factory); nel payload solo id. La persona arriva nell'Agent Factory con «Fatto. Per cominciare collega Claude Code: nel terminale «unbundle login», poi scegli {cliente}.» (`?invito=1`); `team_aggiunto` non parte.
- **Un caso in più**: «Aggiungi», la persona nel gruppo «Solo questo use case», solo «Solo in alcuni casi» con gli stessi controlli dell'invito e la spunta; si aggiunge e basta (i suoi altri casi restano). «In tutti i casi» si rifiuta (`solo_questo_use_case`).
- **Le righe** di chi è «Solo questo use case»: «da fuori · solo XX-0012 · CLI collegata» (o «CLI da collegare», «da aggiungere al team di XX-0012», «XX-0012 è chiuso», «il suo use case non c'è più»). **«Togli»**: «Togliere {nome}? Esce dal workspace: lavorava solo a XX-0012. I compiti che ha in corso tornano da prendere. Su GitHub togli anche il suo accesso a …»; vale anche senza concessioni (lo use case cancellato). Poi `team_tolto`, con l'ok.
- **Il team del dossier** (Persone, il responsabile): la riga «Osservatore · costruisce · solo questo use case»; chi ha la concessione per il caso e non ancora la riga si sceglie in «Aggiungi una persona», in un gruppo suo e solo come osservatore. Il to-do «Aggiungi {nome} al team di XX-0012» apre Persone con il dialogo già sulla persona (`?aggiungi=`). Togliere la riga: «Esce anche dal workspace: lavorava solo a questo use case.» (con altri casi esce solo da questo).

**Migrazione:** nessuna. `ENSURE_VERSION` resta quello del main di quel momento. Bastano le tabelle della 0043 (`use_case_builder_invites`) e della 0037 (le concessioni) e la coda `uc_notifications` (`template_key` libero, `case_id` facoltativo); nessun tipo nuovo nella campanella, nessun CHECK toccato.

**Prima del primo invito vero** (ogni passo con il sì del titolare, §4.6 punto 3): GitHub come al §3.2 della specifica (D9); il repository suo per il caso; l'ok del cliente sui fornitori, per le e-mail; il sì del cliente (la spunta). Chi viene da fuori è collaboratore esterno di quel repository, mai membro dell'organizzazione GitHub.

**Ritorno indietro:**

1. Promote del deploy della 8.0d-1, un passo su Vercel. Niente sul database: chi è già «Solo questo use case» resta nel suo perimetro e costruisce (la 8.0d-1 lo conosce); gli inviti in attesa si accettano; non se ne creano di nuovi. Le `invito_accettato` in coda il codice di prima le annulla da sé («modello_non_previsto»).
2. **Mai più indietro della 8.0d-1 con persone «Solo questo use case» dentro**: prima il passo SQL del §10.25.

**Dopo il deploy, a mano** (in un workspace di prova, con un caso di prova e un repository suo; mai il repository modello): si chiede di ricaricare le schede aperte; il manager apre «Chi costruisce» › «Invita da fuori, per un solo use case»: gli spenti dicono perché; un invito senza l'ok del cliente dà il link da copiare, con l'ok parte l'e-mail; la riga in attesa, «Rimanda», «Annulla». Con un account di prova da fuori: la pagina dell'invito, «Accetta», l'Agent Factory con «Fatto…», una voce sola nella barra; `unbundle login` (solo quel workspace), `context` con `scrive: true`. A chi ha invitato arriva «invito accettato». Poi «Togli»: la riga sparisce, la CLI non scrive più. Main resta fermo circa 24 ore.

### 10.28 Le aree aziendali predefinite dell'AI Readiness (nessuna migrazione)

La Parte A di `docs/ai-readiness/AREE-PREDEFINITE.md` (RF-1…RF-8, D1-D6 decise con la proposta). Per rilevazione, in «Impostazioni» › «Aree aziendali» (solo chi gestisce il workspace): «Usa aree predefinite» (spento di default: ogni rilevazione esistente resta com'è), l'elenco (una per riga, anche incollate; al massimo 30, 60 caratteri, nessun doppione a parte maiuscole e minuscole), «Consenti "Un'altra area"», «Da abbinare» per le aree libere già raccolte, «Copia da un'altra rilevazione» dello stesso workspace. Facoltativo anche alla creazione. D5: nell'interfaccia i blocchi di domande si chiamano «sezioni», «area» è il gruppo di chi risponde.

**Dove stanno i dati:** nessuna tabella e nessuna colonna nuova. L'elenco è la chiave `areas` di `ai_readiness_assessments.scoring_config` (`{enabled, allowOther, list: [{id, name}], transversal: [...]}`), scritta con `jsonb_set` e il controllo che sia ancora quella letta (le altre chiavi restano). L'area di una persona resta `ai_readiness_respondents.organization_unit`: rinominare un'area, abbinarle un'area libera o eliminarla verso un'altra area aggiorna quel campo delle persone collegate nella stessa istruzione; «Da abbinare» lascia il testo com'è; «Trasversale» è vuoto o un nome segnato. Nessuna risposta si cancella mai; chi ha cancellato i suoi dati non si sposta.

**Che cosa cambia, solo con l'interruttore acceso:** il link per tutti (`/s/<token>`) mostra solo l'elenco, letto a ogni apertura (lo stesso link vede subito le modifiche); gli inviti scelgono l'area dall'elenco («Scheda per i referenti»: «Trasversale» di default); la lettura per area segue l'elenco, ogni area anche senza risposte, sotto la soglia senza punteggi; «Trasversale» e «Da abbinare» restano nei risultati generali, contati a parte, anche in Excel e nel PDF. Sempre, anche spento: dalla riga di una persona in «Raccolta» si cambia la sua area, con la regola qui sotto per chi ha già risposto.

**Si blocca quando rivela (decisione del titolare): un controllo unico.** Ogni scrittura che può cambiare come si raggruppano, nella lettura per area, le persone che hanno già risposto passa dalla stessa scrittura centrale (`regroup` in `src/lib/db/queries/ai-readiness-areas.ts`) e dallo stesso controllo (`regroupingReveals` in `src/lib/ai-readiness/areas.ts`): «Cambia area» (una persona), accendere e spegnere «Usa aree predefinite», rinominare (aree accese e spente), eliminare un'area verso un'altra o verso «Da abbinare», aggiungere e copiare aree, abbinare un'area libera, «Fanne una nuova area», segnare «Trasversale», riordinare e «Consenti "Un'altra area"». Con le risposte di quel momento e la soglia del controllo k (qui sotto, «La soglia del controllo»), i gruppi della lettura prima e dopo il cambio sono insiemi di persone; un gruppo si vede quando è un gruppo della lettura («Trasversale», «Da abbinare» e un team che non si vede non lo sono mai) con almeno k risposte. Il cambio si rifiuta quando un gruppo che si vede prima e uno che si vede dopo, qualunque (chi guarda può confrontare «Sales» prima con «Vendite» dopo), differiscono per almeno una e al massimo k − 1 persone: la differenza sarebbe il loro punteggio. Insiemi uguali vanno; con k ≤ 1 niente si rifiuta. Per una persona sola è la stessa regola di prima (la sua area di partenza o di arrivo che si vede prima e dopo), e prima della risposta ogni spostamento va. Il controllo decide sullo stato letto e la scrittura, in una transazione che prima ferma la rilevazione e le sue risposte, scrive solo se lo stato è ancora quello (un'impronta di persone, risposte, soglia, soglia più bassa e aree): una risposta, un cambio o un cambio di soglia arrivati nel frattempo fanno riprovare. Il rifiuto si legge dove si agisce (sotto l'interruttore, nella finestra del nome, dell'eliminazione, dell'abbinamento) e dice quale gruppo e per quante persone («Ora non si può: il punteggio di un'area cambierebbe solo per questa persona e si capirebbe il suo.», «… solo per queste N persone e si capirebbe il loro.»), con che cosa si può fare invece; nel menu di «Cambia area» le scelte rifiutate, «Trasversale» compresa, restano spente, «(non ora)», con il motivo. Con la Parte B (§10.30) passano dallo stesso controllo anche i gruppi delle domande a scelta e il cambio delle aree di una domanda, e i rifiuti dicono quando a rivelare sarebbero i conteggi di una domanda (decisione del titolare, 12/12/2026: i messaggi spiegano, come qui). Le persone nuove (inviti, link per tutti, «Un'altra area») non hanno ancora risposto: non cambiano nessun gruppo.

**La soglia del controllo (dal rilascio della Parte B, §10.30).** Spostare la soglia non scavalca il controllo. Prima lo scavalcava: con k = 3 «Vendite» si vede con 4 persone; si alza k a 50; si sposta una persona (a 50 nessun gruppo si vede: andava); si riabbassa k a 3 e «Vendite» dice 3: la differenza è la risposta della persona spostata. Ora il controllo unico e il menu di «Cambia area» usano la più bassa fra la soglia di adesso e la soglia più bassa in vigore dalla prima risposta inviata (`regroupThreshold` in `areas.ts`); i risultati si vedono sempre con la soglia di adesso. La soglia più bassa sta in `ai_readiness_assessments.scoring_config.thresholdFloor` (JSON, nessuna migrazione, nessuna colonna nuova): nello stesso JSON delle aree e delle domande che il controllo già legge e la sua impronta già confronta, accanto alle risposte attese che il modulo della soglia già scrive lì; la soglia stessa è una colonna, e `privacy_config` è l'informativa di chi risponde. La scrive solo il cambio di soglia (`writeAggregationThreshold` in `ai-readiness-areas.ts`), quando c'è almeno un questionario inviato: la più bassa fra quella salvata (se non c'è, la soglia di prima), la soglia di prima e la nuova. Prima del primo questionario inviato la soglia si sposta libera e niente si scrive. Il cambio scrive solo se la soglia, la soglia più bassa e «c'è un questionario inviato» sono ancora quelli letti (un altro cambio di soglia o il primo questionario inviato arrivati nel frattempo fanno rileggere, al più tre volte; poi «La soglia è cambiata nel frattempo: riprova.»); l'impronta dei raggruppamenti comprende la soglia e la soglia più bassa, quindi un raggruppamento deciso prima di un cambio di soglia riprova. Abbassare e alzare la soglia restano permessi: chi l'ha messa troppo alta la riabbassa per vedere i risultati.

**Rischi residui:** i cambi in due passi (ognuno va, insieme rivelano: per esempio prima fuori, poi dentro); i risultati che cambiano a ogni risposta nuova; chi cancella i suoi dati (la sua risposta esce dall'area); i rifiuti dicono quante persone sposterebbe un cambio, anche in un gruppo che non si vede (il titolare lo accetta, 12/12/2026, §10.30). Abbassare la soglia sotto la più bassa usata finora: un gruppo che al momento di uno spostamento stava sotto la soglia (e per questo lo spostamento è andato) diventa visibile e, confrontato con quello che si vedeva prima, può rivelare, come un cambio in due passi. Le rilevazioni in cui la soglia è stata abbassata dopo delle risposte prima del rilascio della Parte B, o mentre gira il codice di prima durante un ritorno indietro (non scrive `thresholdFloor`), non hanno scritta la soglia più bassa di quei momenti: il controllo parte dalla soglia di adesso, o da quella salvata, e per quei momenti lo scavalcamento descritto sopra resta possibile.

**(RB-3)** Una domanda libera aggiunta segnata «obbligatoria» ora lo resta, come le scale (prima il segno si salvava ma non valeva): se una rilevazione aperta ne ha una già segnata così, da questo deploy chi risponde deve scriverla.

**Ritorno indietro:** Promote del deploy di prima, un passo su Vercel. Niente sul database: il codice di prima non legge la chiave `areas` e torna al menu e ai team di prima. Le aree rinominate o spostate restano scritte nelle persone, come testo: il codice di prima le mostra come team.

**Dopo il deploy, a mano (lo fa Lateral Space, §7 della specifica):** sulla rilevazione del cliente, «Usa aree predefinite» acceso, le aree inserite, «Un'altra area» spento, l'area libera del referente segnata «Trasversale»; il link per tutti già distribuito mostra solo le aree dell'elenco; la risposta del referente resta nei risultati generali.

### 10.29 Rilascio 8.3a: «Esercizio» (0045)

Specifica: `docs/rilascio-8/RILASCIO-8.3-SPEC.md` (§4.2, §5); il contratto con il modello dell'Agent Factory: `docs/rilascio-8/RILASCIO-8.3a-CONTRATTO.md`. La 8.3a prende la 0045 e `ENSURE_VERSION` 39: la 8.0d-2 (§10.27) e le aree (§10.28) sono uscite senza migrazione.

L'agente lavora sul lavoro vero e Unbundle lo vede: ogni esecuzione manda una **sintesi** (solo numeri e codici, mai testi) con la **chiave dell'agente**, di sola scrittura, una per caso. Le persone fermano, riaccendono e fanno salire l'agente di un gradino alla volta (0 «In ombra» … 4 «Da solo»); Unbundle apre gli allarmi e, ai gradini 3-4, con un allarme critico riporta l'agente al gradino 2 (mai lo ferma). Il modello di oggi (1.6.0) manda già le sintesi: basta la chiave nel progetto Vercel dell'agente. Stato, battito, esiti, giudizi e i comandi della CLI arrivano con il modello 1.N (A8, fuori da questo rilascio).

**Con il modello 1.6.0 l'agente non legge lo stato.** «Ferma» e i gradini restano registrati, ma l'agente non li vede: finché non c'è una prima lettura, la pagina, le finestre, lo storico, la campanella e le e-mail lo dicono («registrato; l'agente non lo legge ancora») e non promettono tempi. Per fermare davvero un agente 1.6.0: l'interruttore (`AGENT_FACTORY_INTERRUTTORE_URL` che risponde `{"acceso": false}`, vale in 30 secondi) oppure `AGENT_FACTORY_SPENTO=1` nelle variabili del progetto Vercel dell'agente e un deploy nuovo. **Le misure le manda l'agente stesso** (le sintesi e gli esiti delle sue esecuzioni): la finestra dell'ok all'AI Board lo dice, e l'AI Board vede le misure fotografate alla richiesta.

**Che cosa cambia:**

- **«Progetto dell'agente» › «Esercizio»** (`#esercizio`), quando il caso ha uno stato dell'agente, una sintesi, o il dossier è da «In prova» in poi: la riga dello stato, i quattro numeri degli ultimi 7 giorni (esecuzioni; «Senza correzioni», ai gradini 3-4 «Fatte da solo», solo da 20 esiti in su; a una persona; costo per esecuzione), gli allarmi con «Chiudi», e le pieghe chiuse «Gradini di autonomia», «Giudici», «Prova al 10 %» (a chi costruisce), «Storico» (il lato, mai la persona), «Chiave dell'agente». Un pulsante pieno, secondo lo stato e chi guarda: «Riaccendi l'agente», «Approva il gradino N», «Registra l'ok dell'AI Board», «Chiedi il gradino N», «Rivedi N giudizi». I permessi sono quelli della tabella della specifica (§4.2 «Permessi»); chi costruisce da fuori ferma, scende, chiude allarmi e rivede giudizi, mai chiede, approva o riaccende.
- **I gate G2 e G3** (senza toccare il DDL uc): in «Qualità», al responsabile, «Porta in «Prova sul passato»» quando le evals di main al livello completo, dalla CI verificate da main (il token di GitHub, sotto) e con i modelli veri, rispettano le soglie (G2, da «In sviluppo» a «Prova sul passato»); l'ok dell'AI Board al primo gradino in più, con il dossier «In prova», firma il G3 e porta il dossier «In rodaggio» nella stessa transazione (senza AI Board nel team, l'ok registrato dal responsabile con la nota «chi e quando»). La riga di `uc_gate_reviews` è già decisa, con la firma e i fatti; il cambio di stato ha l'attore «sistema» (`esercizio`) e i motivi `g2_evals`, `g3_gradino`.
- **Agent Factory**: il rodaggio passa dalla stazione «In prova» a «In uso» e la riga del caso dice «in rodaggio»; la riga dice «gradino 2 · senza correzioni 93 % · 1 allarme» oppure «fermo»; il prossimo passo segue l'esercizio. «Da fare per te», di chi guarda: l'allarme critico (chi costruisce), il gradino pronto, l'ok che aspetta da 3 giorni lavorativi, l'agente fermo da 2 giorni e «si può portare «In uso»» (il responsabile), i giudizi da rivedere e la prova finita (chi costruisce), «Collega l'agente», «Ruota la chiave», «Crea una chiave nuova» (chi gestisce la chiave). Al manager, dal «⋯», «Giudici da tarare» (un pannello suo, una riga per giudice, `?apri=giudici`) accanto a «Repository da aggiornare». L'esercizio si legge per al più 30 casi a pagina, i più urgenti prima (allarme critico, fermo, gradino chiesto); oltre, la pagina dice «e altri N».
- **La card dello use case**: «Agente fermo» (puntino rosso più parola), solo mentre è fermo, a chi vede la card; nient'altro.
- **La chiave dell'agente** (`ub_run_…`): del caso, la crea, la ruota e la revoca solo Lateral Space con l'e-mail verificata che gestisce il workspace o è responsabile del caso (la regola sta in SQL). Si vede una volta, con i passi: `UNBUNDLE_RUNS_KEY` e `UNBUNDLE_RUNS_URL` (`<origine>/api/agente/esecuzioni`) nelle variabili del progetto Vercel dell'agente. In tabella l'impronta SHA-256 e il prefisso (`ub_run_ab12`). 180 giorni; la rotazione lascia alla vecchia al più 7 giorni e il primo uso della nuova la revoca (`ruotata`); al massimo due vive. Vista nell'indirizzo di qualunque rotta di `/api/*` (il proxy la cerca in tutte, anche tagliata alla sua lunghezza se seguita da altri caratteri; fuori dal proxy solo `/api/oauth/*` e `/api/mcp/connettore/*`, OAUTH-FASE2 §17, dove la cercano il connettore, anche spento, e la rotta segnaposto di `/api/oauth/*`, che poi risponde 404) si revoca subito (`esposta`) e la richiesta risponde 400; lo stesso per la chiave della CI.
- **API dell'agente**, con `Authorization: Bearer ub_run_…`, solo il caso della chiave (un altro: 404 `non_trovato`; con l'area spenta o esclusa per il workspace della chiave, 503 `area_spenta` con `Retry-After: 300`): `POST /api/agente/esecuzioni` (la sintesi; il corpo della 1.6.0 così com'è; con `id` una volta sola), `GET /api/agente/stato?caso=` (acceso o fermo con il motivo, il gradino, i giudici; `Cache-Control: private, max-age=30`), `POST /api/agente/esiti`, `POST /api/agente/giudizi`, `POST /api/agente/battito`, `POST /api/agente/mcp` (`stato`, `esito`, `report_run`, per Claude Cowork; una richiesta JSON-RPC alla volta, un batch risponde 400). Le difese della CLI (mai la chiave nell'indirizzo, niente `Origin`, solo JSON, 64 KB), 1.200 letture e 3.600 scritture l'ora per chiave. Il contratto: `docs/rilascio-8/RILASCIO-8.3a-CONTRATTO.md`. **Con il modello 1.9.0** una chiave revocata, scaduta o sbagliata (401) e un caso che non è della chiave (404 `non_trovato`) fermano l'agente; `area_spenta` e `non_disponibile` (503) no: l'agente lavora al gradino di riserva di `agent.yaml`, al più il 2. Quindi spegnere o escludere l'area di un workspace non ferma i suoi agenti 1.9: per fermarli, «Ferma l'agente», l'interruttore o `AGENT_FACTORY_SPENTO=1`; per fermarli tutti e subito, revocare le chiavi.
- **Le impostazioni di `agent.yaml` di main** (ricetta, profilo, riserva, obiettivo, soglie dei gradini e degli allarmi, giudici, benefici, tracce): **solo** `POST /api/ci/impostazioni` con la chiave della CI **e il token OIDC di un push su main** (sotto); la CLI risponde 403 `solo_ci`. `tracce` solo https verso un nome vero (mai un IP o un nome locale), l'host scritto accanto a «Apri la traccia». L'ultimo invio vale.
- **Una sintesi senza `gradino` da un agente 1.9** (revisione del modello 1.9.0): con le impostazioni di main a 1.9.0 o dopo, «Esercizio» dice a chi costruisce (pagina e CLI) quante sintesi degli ultimi 7 giorni hanno i campi del modello 1.N (`id` o `rilascio`) ma non il gradino; quelle della 1.6.0 rimaste dai giorni prima del passaggio non contano. Da guardare è la telemetria dell'agente. Non è un allarme e il cliente non la vede.
- **CLI**: `GET /api/cli/esercizio?caso=` (tutto «Esercizio» con il blocco di testo; mai la chiave, solo il suo stato) e `POST` con `azione` (`ferma`, `riaccendi`, `chiedi_gradino`, `ok_gradino`, `modifica_gradino`, `scendi`, `chiudi_allarme`, `giudica`, `giudici`; `impostazioni` risponde 403 `solo_ci`) e `Idempotency-Key`; per `giudica` il registro dell'idempotenza non tiene la persona. Il brief di `unbundle context` ha la riga «In esercizio: …». La ricetta del progetto in `unbundle setup <ID> dettagli` (`ricetta`).
- **Il controllo degli allarmi** dopo ogni sintesi, battito e lettura dello stato, al più una volta al minuto per caso, dopo la risposta. **Cron `/api/cron/esercizio`** (ogni giorno alle 6:30 UTC, `CRON_SECRET`; 404 dalle anteprime): il controllo di ogni caso con l'agente (il silenzio, la settimana, i gradini pronti, la prova finita, un caso sospeso o chiuso che ferma l'agente), poi la conservazione, a blocchi con un tetto di giri (il resto il giorno dopo): esecuzioni e giudizi 12 mesi, allarmi chiusi 24 mesi, chiavi finite 12 mesi.
- **Campanella**, per il ruolo nel caso: `allarme` (chi costruisce), `agente_fermo` e `agente_acceso` (team, AI Board, responsabile del cliente), `gradino_pronto` e `gradino_modifica` (il responsabile), `gradino_chiesto` (l'AI Board, o il responsabile se nel team non c'è), `gradino_nuovo` (team, AI Board, responsabile del cliente), `prova_finita` (chi costruisce). Mai a chi ha agito. Chi costruisce da fuori non riceve `gradino_pronto`, `gradino_chiesto`, `gradino_modifica`.
- **E-mail**, «caso d'uso», l'oggetto senza codice, nella coda solo id: `allarme_esercizio` (solo critici, una al giorno per caso e tipo, a chi costruisce), `agente_fermo`, `agente_acceso`, `gradino_cambiato` (team, AI Board, responsabile del cliente; mai chi ha agito), `gradino_da_approvare` (l'AI Board, o il responsabile). Partono subito dopo la risposta. Senza l'ok ai sub-responsabili del workspace non parte nessuna, **Lateral Space compreso**: resta la campanella.
- **I giudici partono spenti** (D8): li accende il responsabile con il tetto del mese in USD e l'ok del titolare scritto (chi e quando); oltre il tetto del mese lo stato li dice spenti all'agente.
- **I log** dicono solo codici, nelle aree `agente`, `agente-mcp`, `esercizio`, `esercizio/cron`: mai la chiave, mai il corpo.

**Impostazioni e prove G2 solo dalla CI di main** (decisione del titolare; il contratto: §4.3). La chiave della CI (`UNBUNDLE_CI_TOKEN`) è un segreto del repository che ogni ramo legge. Per questo, per le impostazioni e per il G2, Unbundle chiede anche il token OIDC di GitHub Actions nell'intestazione `X-Unbundle-Oidc`. Lo manda il modello 1.9.0 (`id-token: write`, audience `unbundle`). Il token deve essere firmato da GitHub (le chiavi da `https://token.actions.githubusercontent.com/.well-known/jwks`, in memoria un'ora; con GitHub che non risponde quelle già lette valgono al più un giorno) e dire: il repository della chiave, `refs/heads/main`, `push` e il commit del corpo. La chiave della CI si lega al `repository_id` del suo primo token verificato: dopo, un repository con lo stesso nome ma un altro id (cancellato, o passato ad altri, e ricreato) non manda impostazioni (403 `altro_repository`) e le sue evals restano «non verificate». Il legame sta nel segno «da main», con la chiave che l'ha scritto: la chiave della CI e i repository della famiglia non hanno un campo JSON. Una chiave nuova, anche dopo una rotazione, parte libera: se il repository è stato ricreato davvero dal team, la via è una chiave nuova.

- `/api/ci/impostazioni` senza il token, o con un token che non vale: 403 `solo_da_main`, niente scritto (nel log `ci` «impostazioni non da main» con il codice del motivo, mai il token). Con le chiavi di GitHub che non si leggono: 503 `oidc_non_disponibile`, `Retry-After: 60`.
- `/api/ci/evals` (evals e banco) senza il token: ricevute come prima (le CI del modello 1.8.0 continuano a funzionare). «Qualità» però dice «dalla CI, non verificate da main», la CLI `daMain: false`, e l'e-mail delle evals in calo non dice «di main». **Il G2 conta solo le evals con il segno «da main»**: le CI con il modello 1.8.0 non aprono più il G2 finché il repository non passa alla 1.9.0.
- Il segno è nei JSON che c'erano già, sotto `_da_main`: `use_case_agent_settings.step_thresholds` e `use_case_eval_runs.models`. **Nessuna migrazione.**
- **Le impostazioni ricevute prima di questo rilascio** (senza il segno) restano nella tabella, ma non si leggono più. Dal deploy ogni caso è misurato con le soglie del catalogo (gradini e allarmi; i giudici con la domanda presa dalla chiave, la soglia 0,95 e **senza «critico»**) finché main non le manda di nuovo con il token: con la 1.9.0 succede alla prima unione su main che tocca il caso. Per vedere quali casi aspettano, in sola lettura: `SELECT use_case_id, commit_sha, template_version FROM use_case_agent_settings WHERE jsonb_typeof(step_thresholds -> '_da_main') IS DISTINCT FROM 'object';`.
- **Che cosa serve al repository di ogni cliente.** Il token dice «un push su main», non «una modifica rivista»: **senza protezione, chiunque abbia il push su `main` può ancora mandare le impostazioni e le prove del G2**. Su `main` la protezione del ramo (o un ruleset) con: la pull request obbligatoria e almeno una revisione approvata, senza push diretti; «Dismiss stale pull request approvals when new commits are pushed» oppure «Require approval of the most recent reviewable push»; nessuno nell'elenco di chi aggira le regole (amministratori compresi); e in Settings › Actions › General «Allow GitHub Actions to create and approve pull requests» spento. Consigliato `CODEOWNERS` per `.github/workflows/` e per gli `agent.yaml`, con la revisione dei code owner obbligatoria. Unbundle accetta solo `main` (non conosce il ramo predefinito: un repository su `master` non passa).
- **Più avanti**, quando tutti i repository saranno alla 1.9: chiedere il segno anche per la versione del modello che la CI dice del repository (`repoVersionFromCiSql` in `use-case-evals.ts`, `CI_VERSION_FROM_MAIN_SQL` in `use-case-factory-line.ts`). Oggi la aggiornano anche le evals non verificate.

**Migrazione 0045 (la applica l'app, al primo avvio dopo il deploy):**

1. `ENSURE_VERSION` 39. Al primo avvio a freddo il self-heal trova falsa la sonda della 0045 e applica gli stessi statement di `drizzle/0045_esercizio.sql` (`ESERCIZIO_DDL`), in una transazione con l'advisory lock del file e `lock_timeout` 3s: si ferma se mancano la 0030 o la 0024; poi le sette tabelle nuove con le loro chiavi esterne (`use_case_agent_keys`, `use_case_agent_state`, `use_case_agent_settings`, `use_case_agent_runs`, `use_case_agent_events`, `use_case_alerts`, `use_case_judgments`) e i loro indici; poi le quattro colonne della ricetta in `use_case_projects`, con il loro vincolo cercato per nome; per ultimo, sotto il lock della 0025, gli otto tipi nuovi della campanella (`allarme`, `agente_fermo`, `agente_acceso`, `gradino_pronto`, `gradino_chiesto`, `gradino_nuovo`, `gradino_modifica`, `prova_finita`). Non scrive dati, non cambia colonne, non restringe niente; il DDL uc (0018) non cambia.
2. Il self-heal della 0045 non parte da un'anteprima (`VERCEL_ENV=preview`): le anteprime usano il database di produzione.
3. Subito dopo il deploy: aprire una pagina, poi `use-case-admin doctor` deve dire `migrazione0045: true` (oppure, in sola lettura, `SELECT <ESERCIZIO_PROBE_SQL>` da `src/lib/db/use-case-hub-esercizio-ddl.ts` dà `true`).
4. Se la sonda resta `false` (nel log «0045 self-heal failed…»): `/api/agente/*` e `/api/ci/impostazioni` rispondono 503, «Esercizio» dice «Non ancora disponibile»; il resto dell'app funziona e il self-heal riprova al massimo ogni 5 minuti. Solo allora, a mano: `psql --no-psqlrc --single-transaction --set=ON_ERROR_STOP=1 -f drizzle/0045_esercizio.sql`. Mai drizzle-kit, mai `db:push`.
5. Prima del deploy: un restore point su Neon (la 0045 è additiva).

**Ritorno indietro:**

1. Prima di premere il Promote (e di nuovo subito dopo), il codice di prima non conosce gli otto tipi nuovi della campanella:

   ```sql
   DELETE FROM use_case_notifications WHERE kind IN ('allarme', 'agente_fermo', 'agente_acceso', 'gradino_pronto', 'gradino_chiesto', 'gradino_nuovo', 'gradino_modifica', 'prova_finita');
   ```

2. Promote del deploy di prima, un passo su Vercel. Le tabelle e le colonne restano: il codice di prima non le legge. Le e-mail in coda con i modelli nuovi il codice di prima le annulla da sé («modello_non_previsto»).
3. Gli agenti ricevono 404 dallo stato e scendono al gradino di riserva di `agent.yaml`: è la direzione prudente. Se Unbundle non risponde affatto, la via d'uscita senza Unbundle è `AGENT_FACTORY_SPENTO=1` nelle variabili del progetto Vercel del caso e un deploy nuovo, oppure l'URL dell'interruttore.
4. Il G3 già firmato resta: il dossier resta «In rodaggio» e la riga di `uc_gate_reviews` resta, come le altre decise. Le chiavi dell'agente restano e continuano a scadere; il modello 1.6.0 con l'Unbundle di prima riceve 404 e non ferma l'agente (la telemetria non legge la risposta).
5. Il codice di prima non legge il segno «da main»: delle soglie legge solo i gradini, dei modelli solo i valori di testo. Tornando indietro, tutte le impostazioni valgono di nuovo, anche quelle di prima. Il G2 torna a contare le evals della CI senza token. Il modello 1.9.0 manda ancora l'intestazione `X-Unbundle-Oidc`, che il codice di prima ignora.

**Variabili:** nessuna nuova su Vercel (`CRON_SECRET` c'è già). `vercel.json` ha il cron nuovo e il ramo `feat/rilascio-8-3a` senza anteprime.

**Dopo il deploy, a mano** (su un caso di prova, in un workspace di prova, con il dossier «In prova»):

1. `doctor`: `migrazione0045: true`. Il «Progetto dell'agente» del caso ha «Esercizio» con «Ancora nessuna esecuzione…» e, al responsabile, «Collega l'agente».
2. «Collega l'agente»: la chiave si vede una volta (ricaricando non c'è più). Dal terminale, con la chiave in una variabile e mai nell'indirizzo: `curl -sS -X POST -H "Authorization: Bearer $UNBUNDLE_RUNS_KEY" -H "Content-Type: application/json" -d '{"caso":"XX-0049","versione":"1.0.0","esito":"fatto","durata_ms":1200,"costo_eur":null,"modelli":{},"token":{"ingresso":0,"uscita":0},"traccia":null,"quando":"<adesso, ISO>"}' <origine>/api/agente/esecuzioni` risponde `{"ricevuta":true}` e «Esercizio» dice 1 esecuzione; `GET <origine>/api/agente/stato?caso=XX-0049` con la stessa intestazione risponde acceso, gradino 0.
3. «Ferma l'agente» con il perché: la campanella al team e all'AI Board, l'e-mail (con l'ok ai sub-responsabili); lo stato risponde «fermo»; la card dello use case dice «Agente fermo» e l'Agent Factory «fermo». «Riaccendi l'agente»: tutto torna.
4. «Revoca la chiave»: la stessa chiamata risponde 401. Con un account del cliente: «Esercizio» senza la prova al 10 % e senza la chiave; con chi costruisce da fuori: niente «Chiedi», «Approva», «Riaccendi».
5. Solo da main: `POST <origine>/api/ci/impostazioni` con la chiave della CI e senza `X-Unbundle-Oidc` risponde 403 `solo_da_main`. Su un repository di prova con il modello 1.9.0 e main protetto, un'unione su main manda le impostazioni: in sola lettura, `SELECT step_thresholds -> '_da_main' ->> 'commit' FROM use_case_agent_settings WHERE use_case_id = '<id>'` dà il commit dell'unione. In «Qualità» le evals della stessa unione dicono «dalla CI»; quelle di un repository ancora alla 1.8.0 dicono «dalla CI, non verificate da main».
6. Si chiede di ricaricare le schede aperte; main resta fermo circa 24 ore.

**Prima di passare un caso già al gradino 1-2 al modello 1.9.0**: scrivere il gradino di partenza, altrimenti alla prima lettura lo stato risponde `0_ombra` e l'agente torna in ombra, anche quando la riga dello stato c'è già (la creano una sintesi, un battito, una lettura dello stato o «Ferma», sempre al gradino 0). Con il comando dell'operatore, mai con SQL a mano: `node --no-warnings scripts/use-case-admin.ts esercizio-gradino --workspace <id> --case XX-0049 --to 1|2 --reason "…" --actor <userId>`, prima a secco, poi con `--apply --confirm-authorized --confirm-database <host/database> --environment production --production-approved`. Scrive solo su un caso ancora a `0_ombra`, mai cambiato e con il dossier prima del collaudo (da «In prova» il primo gradino firma il G3: si chiede come sempre), ricontrollato dopo il lock; `--actor` una persona di Lateral Space con l'e-mail verificata (`UC_LS_EMAIL_DOMAINS`); la riga dello stato con la versione che sale, più la riga «approvato» dello storico, in una transazione sotto il lock dello stato del caso; rilanciato dice «niente da cambiare»; su un caso già salito o sceso si ferma con lo stato di adesso. Il contratto: `docs/rilascio-8/RILASCIO-8.3a-CONTRATTO.md` §9 («Il gradino di partenza dei casi già al lavoro»).

**Restano al titolare** (il codice non le decide): il tetto di spesa dei giudici per caso al mese e la loro accensione (partono spenti); il primo caso vero «In rodaggio»; la protezione su GitHub di main del modello e di **ogni repository dei clienti** (la revisione obbligatoria su main, le approvazioni vecchie che decadono, nessuna eccezione, le Actions che non approvano pull request, `CODEOWNERS` per i workflow e gli `agent.yaml`: senza, chi ha il push su main manda impostazioni e prove del G2). Il modello 1.N con i componenti `gradino`, `esiti`, `giudici`, `battito` e i comandi `unbundle esercizio` è A8, dopo questo rilascio: Unbundle funziona con la 1.6.0 di oggi.

### 10.30 AI Readiness, Parte B: domande a scelta e domande per alcune aree (nessuna migrazione)

Specifica: `docs/ai-readiness/AREE-PREDEFINITE.md` §8, RB-1 e RB-2 (la RB-3 è uscita con le aree, §10.28). Le regole stanno in `src/lib/ai-readiness/choice.ts`; il controllo dei raggruppamenti resta quello unico di `src/lib/ai-readiness/areas.ts` (`regroupingReveals`) e la scrittura quella unica di `src/lib/db/queries/ai-readiness-areas.ts` (`regroup`). Dopo due revisioni le regole mettevano la privacy prima di tutto; il titolare le ha volute **«più lasche»** (decisione del 12/12/2026, qui sotto). Resta il principio: chi gestisce una rilevazione non deve poter capire che cosa ha **scelto** una persona; che abbia **partecipato**, ora sì.

**La decisione del titolare del 12/12/2026 («meno brutale, più lasco»), tre punti e solo questi:**

1. **Le domande a scelta si cambiano anche dopo le risposte.** Si rinominano, si aggiungono e si tolgono opzioni, «Altro (specificare)» si spegne e si riaccende, «Al massimo» si alza, si abbassa, nasce o si toglie, la singola diventa multipla, le aree si allargano (sempre dal controllo unico; restringerle, con risposte, no: vedi «Decise oltre P1-P7»). Le risposte restano salvate com'erano: la scelta di un'opzione tolta, o di «Altro» mentre è spento, smette di contare nella riga della sua opzione (nei risultati e nei file), e chi l'ha fatta resta fra chi ha risposto (il numero delle risposte, la soglia, la base delle percentuali, il controllo); «Altro» riacceso torna a contare; «Al massimo» vale per le risposte nuove. Solo da multipla a singola (integrità dei dati) e restringere le aree (revisione della privacy) serve che nessuno abbia ancora risposto.
2. **Sotto la soglia si vede quante persone hanno risposto**, mai i conteggi per opzione né «Altro».
3. **I messaggi spiegano:** ogni rifiuto di un raggruppamento, e il motivo sotto il menu di «Cambia area», dicono quale gruppo cambierebbe (il punteggio di un'area o i conteggi di una domanda a scelta) e per quante persone, come in produzione (§10.28).

Restano come prima: il controllo «si blocca quando rivela» per ogni raggruppamento, anche i gruppi delle domande a scelta; la soglia più bassa del controllo (`thresholdFloor`); i salvataggi con il confronto delle domande lette; i caratteri che non si vedono tolti e le misure massime (`capText`); «Risposte singole» solo con i questionari inviati; «ricarica la pagina» quando le domande cambiano sotto una pagina aperta; la bozza del dispositivo con una scelta singola che non c'è più (un'opzione tolta) resta senza scelta, mai nel primo tondo; `areasClear` deciso dal server; le scale mai limitate ad alcune aree (il titolare **non** ha allentato questo punto); i testi di «Altro» solo in «Risposte singole».

**Che cosa cambia:**

- **«Domande» › «Aggiungi una domanda»**: oltre a «Scala» e «Risposta libera», «Scelta singola» e «Scelta multipla», che non entrano nel punteggio. Le opzioni una per riga di campo, «Aggiungi "Altro (specificare)"», per la multipla «Al massimo quante scelte» (vuoto: nessun limite), «Risposta obbligatoria». In «Modifica» si cambia tutto, anche con risposte inviate (punto 1; le aree, con risposte, solo in più); con risposte il modulo ha una nota, letta con il tipo, che dice che le risposte restano salvate, che la scelta di un'opzione tolta (o di «Altro» spento) smette di contare mentre chi l'ha fatta resta fra chi ha risposto e, per la multipla, che «Al massimo» vale per le risposte nuove e che non torna singola (per la singola: «Se diventa multipla, non torna singola.»); per una multipla con risposte la voce «Scelta singola» del menu è spenta (il server lo ricontrolla: «La domanda ha già delle risposte: resta una scelta multipla. Per una scelta singola si può aggiungere una domanda nuova al posto di questa.»). Ogni opzione ha il suo «Togli», sempre. La riga della domanda dice il tipo, «non entra nel punteggio», «al massimo N scelte», «solo per …». Il modulo resta aperto finché il salvataggio non riesce: l'errore si legge accanto al campo e quello che si è scritto resta; un salvataggio riuscito chiude solo il modulo che ha salvato (un «Aggiungi una domanda» aperto resta, con quello che c'è scritto).
- **Per alcune aree (RB-2)**: con le aree predefinite accese, le domande aggiunte **a scelta o a risposta libera** hanno «Solo per alcune aree»; nessuna spunta, la vedono tutti. Le scale no (P5). Con le aree spente il campo non c'è, il limite resta salvato e la riga lo dice («la vedono tutti; il limite resta salvato e torna a valere se le riaccendi»). Un'area tolta dall'elenco resta nel limite finché non si tocca «Togli il limite»: la tiene il server, qualunque cosa mandi il modulo (correggere il testo non la toglie, e un modulo o un client che non la rimanda non fa passare la domanda a tutti); le aree dell'elenco seguono le spunte. «Togli il limite» manda un segno esplicito (`areasClear`). Con risposte a una domanda a scelta le aree si possono solo aggiungere: quelle salvate restano spuntate e spente (e viaggiano nascoste), «Togli il limite» la fa vedere a tutti, e la riga dice «Ci sono già risposte: le aree si possono solo aggiungere.» (per una domanda che vedono tutti «Ci sono già risposte: la vedono tutti, e resta così.», e niente si spunta); ogni aggiunta passa dal controllo unico (sotto, P6). Con le aree spente il server non cambia i limiti, qualunque cosa mandi il modulo.
- **Chi risponde** (`/a/<token>`): tondi per la singola, caselle per la multipla, ogni riga tutta da toccare (44 px), «Altro (specificare)» compreso, con il suo campo sotto (scrivere sceglie «Altro»), «Puoi sceglierne al massimo N» letto con la domanda; oltre il massimo la casella appena toccata torna vuota con una riga che lo dice, che il lettore di schermo annuncia anche quando torna uguale. Le domande per alcune aree le vede solo chi sta in una di quelle aree quando comincia; «Trasversale» e «Da abbinare» no. Se il massimo scende mentre la pagina è aperta, la bozza tiene tutte le scelte e l'invio dice «Puoi sceglierne al massimo N» su quella domanda; se le domande della persona cambiano mentre la pagina è aperta (una domanda obbligatoria che la pagina non ha), l'invio dice «Il questionario è cambiato nel frattempo: ricarica la pagina.». Lo stesso quando una domanda a scelta che la pagina mostra cambia (un'opzione tolta, «Altro» spento, da multipla a singola) e l'invio manda una scelta che la domanda non ha più: la pagina offre ancora le scelte di prima, e «Questa scelta non c'è più: scegli di nuovo.» farebbe girare a vuoto (resta solo per una pagina senza l'elenco delle domande mostrate).
- **Risultati**: la piega «Domande a scelta» (chiusa), solo se ce ne sono: per domanda il tipo, «solo per …», quante persone hanno risposto e, dalla soglia della rilevazione, ogni opzione con il conteggio e la percentuale; sotto la soglia «sotto soglia: servono N risposte», con quante sono arrivate e senza conteggi (per esempio «Scelta singola · solo per Direzione · 3 risposte · sotto soglia: servono 5 risposte», come le aree). «Altro» solo come conteggio, dalla soglia. Chi ha risposto è chi ha inviato una scelta, qualunque sia (anche un'opzione poi tolta, o «Altro» spento); le righe contano solo le scelte che la domanda ha ancora: dopo un'opzione tolta, o con «Altro» spento, le percentuali possono sommare meno di 100.
- **File**: nell'Excel il foglio «Domande a scelta» (domanda, aree, risposte alla domanda, opzione, conteggio, %), solo se ce ne sono; sotto la soglia una riga «sotto soglia» con il numero delle risposte e senza conteggi. Nel PDF le righe «Domande a scelta:» con la stessa regola; sotto la soglia come le righe dei team: «Domanda (solo per …): dati insufficienti (3/5)» (la stessa forma di `teamBelow`, e quella della prima versione della Parte B); le parole più lunghe della riga spezzate, e il report va su più pagine (prima si fermava alla 52ª riga). Nel foglio «Risposte singole» solo i questionari inviati, mai le bozze (l'informativa si accetta all'invio; prima c'erano anche loro), con i testi delle opzioni e «Altro: testo», anche con «Altro» spento; un'opzione tolta dopo le risposte, o una domanda a scelta aggiunta tolta tutta, dice «Opzione tolta», mai il suo id. I file delle domande («Scarica» in «Domande») dicono «Scelta multipla», le opzioni con «Altro (specificare)», il massimo e le aree.

**Dove stanno i dati: nessuna tabella e nessuna colonna nuova.** Le domande a scelta in `ai_readiness_assessments.scoring_config.choiceQuestions` (`answerType` `single_choice` o `multi_choice`, `options: [{id, label}]`, `allowOther`, `maxChoices`, `areaIds`, `required`), **a parte** da `templateOverrides`: il codice di prima legge ogni domanda di `templateOverrides.added` come una scala, e tornando indietro le scelte sarebbero diventate scale con il punteggio; `choiceQuestions` non la legge e, quando salva le domande, non la tocca. Le aree di una risposta libera in `templateOverrides.added[].areaIds`; una scala non ne ha (un limite salvato su una scala durante le prove non vale, e il primo salvataggio di quella domanda lo toglie). Le risposte in `ai_readiness_responses.answers`, come le altre: il valore è l'id dell'opzione (l'elenco per la multipla), «Altro» è `__altro__` con il testo in `other`; il testo di «Altro» anche in `free_text_answers`, come una risposta libera. Cambiare una domanda non tocca mai le risposte: una scelta di un'opzione tolta resta salvata con il suo id (un'opzione nuova nasce con un altro id, a caso). L'area con cui una persona comincia in `ai_readiness_respondents.question_scope.areaAtStart` (l'id dell'area, o null), scritta alla prima risposta salvata, o all'invio, una volta sola. La soglia più bassa del controllo in `scoring_config.thresholdFloor` (§10.28, «La soglia del controllo»). `ENSURE_VERSION` non cambia.

**Le scelte di progetto P1-P7 (del capo del lavoro; il 12/12/2026 il titolare ha allentato P1, P3 e i messaggi del P6, e il resto resta com'è), come sono finite:**

- **P1** Da 2 a 20 opzioni, ognuna al massimo 120 caratteri, nessun doppione a parte maiuscole e minuscole (e spazi e caratteri che non si vedono), id fissi; rinominare un'opzione tiene le sue risposte. Con «Altro (specificare)» acceso nessuna opzione si chiama «Altro». «Al massimo» va da 1 al numero delle scelte («Altro» compreso). **Con risposte inviate (decisione del titolare, punto 1)** si cambia tutto (`planChoice`): la scelta di un'opzione tolta, o di «Altro» spento, esce solo dalla riga della sua opzione (`chosenValues`), e chi l'ha fatta resta fra chi ha risposto, nei risultati, nei file e nel controllo (`hasChoice`); le risposte restano salvate; «Al massimo» vale per le risposte nuove: le inviate contano con tutte le loro scelte, e una bozza oltre il massimo tiene le sue scelte e l'invio la ferma su quella domanda. Solo da multipla a singola si rifiuta: una risposta con più scelte non entrerebbe in una singola; il rifiuto dice che ci sono risposte (la partecipazione, ora accettata) e propone una domanda nuova. Fino a questa decisione, con risposte, il tipo, ogni opzione, «Altro» e le aree restavano fermi e il massimo non scendeva.
- **P2** Fuori da ogni punteggio: pilastri, sezioni, indice e affidabilità (`isScoredQuestion`). «Obbligatoria» come per le altre aggiunte (RB-3): vale come la segna chi gestisce; nasce facoltativa, con la casella già nel modulo dell'aggiunta.
- **P3** I conteggi e le percentuali (sulle persone che hanno risposto: nella multipla la somma può passare 100) solo con almeno k risposte alla domanda, k la soglia della rilevazione; sotto, «sotto soglia» con quante persone hanno risposto (decisione del titolare, punto 2: nei dati mandati alla pagina `answered` è di nuovo il numero; per opzione e per «Altro» niente). Chi ha risposto, per il numero, la soglia e la base delle percentuali, è chi ha inviato una scelta non vuota, qualunque sia (`hasChoice`, la regola di «ci sono risposte»): togliere un'opzione o spegnere «Altro» non lo cambia (revisione della privacy: se cambiasse, con una persona nota direbbe che cosa aveva scelto); dopo un'opzione tolta, o con «Altro» spento, la somma delle percentuali può restare sotto 100. I testi di «Altro» seguono la regola delle risposte libere di oggi, né più né meno: solo nel foglio «Risposte singole» dell'Excel, che c'è solo con `includeRaw=1` e `privacyConfig.allowIndividualView`, a chi può scaricare i file, e nella copia dei propri dati di chi ha risposto. Mai nei risultati, nel PDF, nel foglio «Domande a scelta», nelle e-mail o nella sintesi.
- **P4** Nessuna lettura per area dei conteggi.
- **P5** Le domande per alcune aree le vede chi sta in una di quelle aree; «Trasversale» e «Da abbinare» no. **Solo le domande a scelta e le risposte libere:** una scala entra nei punteggi di sezione e di pilastro dell'azienda, e limitata a un'area li farebbe con le risposte di quell'area sola, senza soglia (nella revisione: il punteggio di una sezione dell'azienda era la risposta di una persona mentre la sua area diceva «sotto soglia»). Il server rifiuta un limite su una scala, aggiunta o modificata, e una scala non si filtra mai per area. Spente, i limiti restano e non valgono (tutti), e l'editor lo dice. L'area che conta è quella con cui la persona comincia (la prima risposta salvata, o l'invio): poi un cambio d'area non cambia le sue domande, e le risposte già date restano.
- **P6** Vedi sotto, «si blocca quando rivela».
- **P7** Il foglio «Domande a scelta» e le righe del PDF, con la stessa soglia; i testi in `READINESS_TEXT.files`, in italiano.

**Decise oltre P1-P7** (il 12/12/2026 il titolare ha tolto il blocco delle aree di una domanda con risposte; il resto resta com'è):

- I conteggi di una domanda limitata ad alcune aree contano chi sta **adesso** in una delle sue aree (è il gruppo del P6): chi cambia area dopo aver risposto esce dai conteggi, e ci rientra se torna; la risposta resta salvata. Con le aree spente contano tutti.
- Un'area eliminata non comprende più nessuno: una domanda limitata solo ad aree eliminate non la vede più nessuno che comincia adesso (chi ha cominciato in quell'area la vede ancora), e l'editor lo dice. Il limite resta salvato, anche quando si corregge altro nella domanda (non passa a «tutti» senza volerlo), finché non si tocca «Togli il limite»: un limite [eliminata, Sales] resta [eliminata, Sales]. Lo decide il server (`planQuestionAreas`), non i campi nascosti del modulo.
- **Con risposte inviate le aree di una domanda a scelta si possono solo allargare** (revisione della privacy del 12/12/2026, con l'intento del titolare: più lasco, ma mai la risposta di una persona; `narrowsAreas` in `choice.ts`): la domanda tiene le sue aree e ne prende altre, o passa a tutti («Togli il limite»). Togliere un'area dell'elenco, o passare da tutti a un limite, si rifiuta: «La domanda ha già delle risposte: le sue aree si possono solo aggiungere. Per toglierne una si può aggiungere una domanda nuova al posto di questa.» (il rifiuto dice che ci sono risposte: la partecipazione, accettata). Le aree che non sono più nell'elenco non comprendono nessuno e si tolgono con «Togli il limite». **Perché:** il controllo unico confronta due letture alla volta, e restringendo si passa da letture sotto la soglia, o diverse fra loro, che il confronto a due non lega: con risposte di tutti e una persona sola in Direzione, da tutti a {Vendite} (12 → 6), poi ad Acquisti, vuota, poi a {Vendite, Direzione} sono tre salvataggi che vanno uno per uno, ma la prima lettura e l'ultima differiscono per quella persona, e la differenza è la sua scelta; lo stesso con una catena di letture che si vedono, {Vendite} → {Vendite, Marketing} → {Marketing, Direzione}. Allargando soltanto, il gruppo di una domanda cresce e basta, e ogni allargamento passa dal controllo unico e dalla scrittura unica (`writeQuestionOverrides`, `regroup`), che lo rifiuta quando un gruppo che si vede cambierebbe per almeno una e al massimo k − 1 persone. Con le aree spente i limiti non cambiano, qualunque cosa mandi il modulo: lì il controllo vede tutti in ogni domanda, e un limite cambiato con le aree spente salterebbe il controllo alla riaccensione. Senza risposte si cambia tutto; restringere conta allora su «nessuna risposta inviata», come da multipla a singola (`choiceNeedsNoAnswers`, il ricontrollo nella scrittura). Le risposte libere non hanno conteggi: le loro aree cambiano come prima. Le opzioni non decidono chi conta: chi entra o esce sono le persone che hanno risposto, qualunque cosa abbiano scelto, anche quando lo stesso salvataggio toglie un'opzione o spegne «Altro» (revisione della privacy: contando solo le opzioni rimaste, il rifiuto e il suo numero direbbero quante persone di un gruppo che non si vede hanno scelto un'opzione).
- **La soglia del controllo** (§10.28): il controllo unico e il menu di «Cambia area» usano la più bassa fra la soglia di adesso e la più bassa in vigore dalla prima risposta inviata, per i punteggi delle aree e per i conteggi delle domande a scelta: alzare la soglia, spostare una persona e riabbassarla non rivela più. I risultati si vedono con la soglia di adesso; abbassarla e alzarla restano permessi.
- Ogni salvataggio delle domande scrive solo se `templateOverrides` e `choiceQuestions` sono ancora quelli letti all'inizio (lo stesso confronto di `regroup`, `saveQuestionOverrides`): due persone che salvano insieme, la seconda legge «Le domande sono cambiate nel frattempo: riprova.», mai una modifica persa. Cambiare le aree di una domanda passa in più dal controllo unico e dalla scrittura unica (`writeQuestionOverrides`). Le risposte inviate l'azione le legge una volta sola, all'inizio: i soli salvataggi che contano su «nessuna risposta inviata» sono da multipla a singola e le aree che si restringono (`choiceNeedsNoAnswers`), e scrivono solo se, nella stessa istruzione del confronto, nessun questionario inviato ha una scelta per quella domanda (la regola di `choiceAnswered`, una scelta non vuota). Una prima risposta arrivata dopo la lettura li fa fallire: «Le risposte o le domande sono cambiate nel frattempo: riprova.»; riprovando, il modulo dice che la domanda resta multipla, o che le sue aree si possono solo aggiungere. Ogni altro cambio va anche con risposte e non ha bisogno del ricontrollo.
- Igiene dei dati: al massimo 60 domande aggiunte per rilevazione (scale, libere e a scelta insieme), il testo di una domanda al massimo 300 caratteri e il suo aiuto al massimo 500; dal testo e dall'aiuto delle domande, dai cinque livelli delle scale, dalle opzioni e dai testi di «Altro» si tolgono i caratteri che non si vedono: quelli che Unicode dice di non mostrare (che girano il verso del testo, a larghezza zero, il trattino morbido, i riempitivi hangul, i selettori di variante, i caratteri tag U+E0000-U+E007F) e i simboli vuoti come il braille vuoto U+2800 (`stripInvisible`). Un testo fatto solo di questi caratteri è vuoto; il testo italiano e gli spazi restano; un'emoji composta perde l'unione.
- Nell'editor il tipo cambia solo fra «Scelta singola» e «Scelta multipla» (da multipla a singola solo senza risposte); scale e libere restano come prima.
- In una sezione le domande a scelta vengono dopo le altre domande aggiunte (sono salvate a parte).

**Si blocca quando rivela (P6).** I conteggi di ogni domanda a scelta aggiunta sono un gruppo del controllo unico: chi ha inviato una scelta per quella domanda, qualunque sia (anche un'opzione poi tolta, o «Altro» spento: `answeredChoiceIds`, le stesse persone del numero delle risposte nei risultati) e sta nelle sue aree (con le aree spente o senza limiti, tutti), quando sono almeno k. Le domande sono quelle che contano i risultati: dal questionario dopo le modifiche, sui pilastri inclusi (mai una domanda in una sezione esclusa, senza testo o rimossa). Si confrontano con lo stesso gruppo della stessa domanda dopo il cambio (mai con un'area o con un'altra domanda: misurano altro); se differiscono per almeno una e al massimo k − 1 persone, il cambio si rifiuta come per i punteggi delle aree: «Cambia area», accendere e spegnere, rinominare, eliminare, abbinare e cambiare le aree di una domanda (con risposte inviate solo allargarle: restringerle si rifiuta prima, vedi sopra). Togliere un'opzione o spegnere «Altro» non cambia nessun gruppo: chi ha risposto resta fra chi ha risposto (nel numero delle risposte, nella soglia, nel controllo, nel menu di «Cambia area» e nei numeri dei rifiuti) e sparisce solo la riga di quell'opzione; per questo non passa dal controllo. (Revisione della privacy: prima chi aveva scelto solo quell'opzione usciva da tutto, e con una persona nota il numero sotto la soglia, il suo menu o un rifiuto dicevano che cosa aveva scelto.) **I rifiuti dicono quale gruppo e quante persone** (decisione del titolare, punto 3: i testi di produzione di §10.28 e, per le domande, quelli della prima versione della Parte B): per «Cambia area» «Ora non si può: il punteggio di un'area cambierebbe solo per questa persona e si capirebbe il suo. Si può spostare chi non ha ancora risposto.», o, quando a rivelare sarebbe una domanda, «Ora non si può: i conteggi di una domanda a scelta cambierebbero solo per questa persona e si capirebbe che cosa ha scelto. Si può spostare chi non ha ancora risposto.»; il motivo sotto il menu dice quale dei due (`blockedMoves`, `why`) o, quando alcune scelte sono spente per un'area e altre per una domanda, «Ora non si può: il punteggio di un'area o i conteggi di una domanda a scelta cambierebbero solo per questa persona, e si capirebbe la sua risposta. …»; i cambi che spostano più persone «Ora non si può: il punteggio di un'area cambierebbe solo per queste N persone e si capirebbe il loro.» (o «Ora non si può: i conteggi di una domanda a scelta cambierebbero solo per queste N persone e si capirebbe che cosa hanno scelto.»; «questa persona» quando è una), con che cosa si può fare invece; le aree di una domanda «Ora non si può: i conteggi di questa domanda cambierebbero solo per N persone e si capirebbe che cosa hanno scelto. Le aree della domanda restano quelle di adesso.». L'impronta dello stato comprende anche `templateOverrides` e `choiceQuestions`: una modifica alle domande arrivata nel frattempo fa riprovare.

**Rischi residui:** quelli di §10.28 (i cambi in due passi, le risposte nuove, chi cancella i suoi dati), anche per i conteggi delle domande; chi ha cominciato con le aree spente prende la sua area alla prima risposta salvata dopo l'accensione, e le sue domande possono cambiare in quel momento. In più, con la decisione del titolare del 12/12/2026 e dalle revisioni:

- **La partecipazione si vede.** Sotto la soglia una domanda a scelta dice quante persone hanno risposto: per una domanda limitata ad aree piccole, o confrontando prima e dopo uno spostamento, dice chi ha partecipato (non che cosa ha scelto). Anche i rifiuti dicono quante persone e quale gruppo: il numero di risposte di un gruppo che non si vede (le N persone che un cambio sposterebbe) e, per «Cambia area», che la persona ha risposto a una domanda a scelta; i rifiuti da multipla a singola e delle aree che si restringono dicono che la domanda ha risposte.
- **I cambi in più passi che restano.** Le aree di una domanda con risposte si allargano soltanto, quindi da lì le letture di una domanda non si possono più confrontare togliendo e rimettendo un'area. Restano i passi fatti spostando le persone (§10.28: ognuno va, insieme rivelano, anche per i conteggi delle domande), le domande quasi uguali (a) e l'azienda meno le aree (b). E restano i passi fatti **con l'elenco delle aree** (revisione del 12/12/2026): eliminare un'area non tocca i limiti delle domande ma toglie le sue persone dai loro gruppi, e un gruppo che scende sotto la soglia non si confronta. Per esempio, con una domanda per {Vendite, Direzione} letta con 11 risposte (10 in Vendite, una persona sola in Direzione): eliminare Vendite (11 → 1), farne un'area nuova, eliminare Direzione (1 → 0), aggiungere alla domanda la Vendite nuova (0 → 10); la seconda lettura differisce dalla prima per quella persona. Lo stesso spegnendo le aree, cambiando l'elenco e riaccendendole. Servono cambi voluti, che rimescolano le aree di tutta la rilevazione e restano nel registro delle attività. **Da affrontare più avanti insieme ad (a) e (b)**, con una regola sulle persone invece che sugli id delle aree: con risposte a una domanda a scelta, nessun cambio (elenco delle aree, accensione, «Cambia area», aree della domanda) fa uscire dal suo gruppo una persona che ha risposto; oppure si tiene per ogni domanda la storia dei gruppi che si sono visti.
- **La gara sulla prima risposta**, da multipla a singola e per le aree che si restringono: il salvataggio non scrive se la prima risposta è già scritta, ma un questionario controllato con la domanda di prima e scritto subito dopo quel salvataggio resta salvato com'è: la domanda diventata singola ne conta una scelta sola, e una domanda ristretta conta chi sta nelle aree di adesso; da lì la domanda ha una risposta, resta singola e le sue aree si allargano soltanto.
- **(a) Due domande quasi uguali.** Una domanda a scelta per tutti e una uguale limitata ad alcune aree: sottraendo i conteggi della seconda da quelli della prima si possono capire le scelte di chi sta fuori dalle aree della seconda, quando sono poche persone. È probabilistico (due domande, non per forza le stesse risposte) e servono domande preparate apposta. **Il titolare (12/12/2026): documentato per ora, da affrontare più avanti insieme a (b).** Una regola più stretta possibile: non mostrare i conteggi di una domanda limitata finché le persone fuori dalle sue aree che hanno risposto alle domande per tutti sono fra 1 e k − 1.
- **(b) L'azienda meno le aree.** C'era già prima, non nasce qui: quando il resto dell'azienda fuori dalle aree che si vedono (aree sotto la soglia, «Trasversale», «Da abbinare») è di 1..k − 1 persone, il punteggio dell'azienda confrontato con quelli delle aree visibili può dire il loro. Da affrontare più avanti insieme ad (a).
- **(c) Il ritorno indietro.** Nel tempo in cui gira il codice di prima, i cambi d'area (persone ed elenco) non controllano i gruppi delle domande a scelta, che quel codice non conosce: al deploy successivo i conteggi di una domanda possono differire da quelli di prima del ritorno indietro per poche persone.

**Notifiche:** nessun evento nuovo. Le domande a scelta arrivano con i risultati: l'avviso «i risultati ci sono» e il riepilogo delle risposte nuove (§10.26) restano quelli.

**Ritorno indietro:** Promote del deploy di prima, un passo su Vercel. Niente sul database. Il codice di prima non legge `choiceQuestions`: le domande a scelta spariscono dal questionario e dai risultati e tornano com'erano, con le loro risposte, al deploy successivo; nelle bozze di chi risponde in quel tempo le scelte si perdono. Non legge `areaIds`: tutti vedono tutte le domande aggiunte. `areaAtStart` resta e non si legge. `thresholdFloor` resta: il codice di prima non lo legge e, cambiando la soglia, non lo aggiorna (nel frattempo il controllo usa la soglia di adesso: rischio residuo di §10.28). Nel foglio «Risposte singole» le risposte a scelta compaiono con il loro id (anche quelle delle opzioni tolte), senza il testo di «Altro», e tornano le bozze. Le modifiche alle domande fatte con il codice di prima non toccano `choiceQuestions` e non confrontano le domande salvate. I rifiuti dei raggruppamenti restano quelli di §10.28, con quante persone, ma senza i gruppi delle domande a scelta (rischio (c)). Le risposte di un'opzione tolta o di «Altro» spento restano salvate in ogni caso: niente da rimettere a posto.

**Dopo il deploy, a mano** (su una rilevazione di prova, in un workspace di prova):

- aggiungere una «Scelta multipla» con tre opzioni, «Altro» e «al massimo 2», limitata a un'area, e vedere che una «Scala» non offre «Solo per alcune aree»;
- rispondere dal link per tutti scegliendo quell'area (la domanda c'è, e oltre 2 scelte la casella torna vuota con la riga che lo dice), scegliendo un'opzione e «Altro» con un testo, e scegliendo un'altra area (la domanda non c'è);
- in «Risultati», sotto la soglia, la piega dice «Scelta multipla, più risposte per persona · solo per … · 1 risposta · sotto soglia: servono N risposte», senza conteggi per opzione; nell'Excel il foglio «Domande a scelta» ha 1 in «Risposte alla domanda» e nessun conteggio; nel PDF «… dati insufficienti (1/N)»;
- in «Modifica» la nota «Ci sono già risposte e restano salvate: …», «Togli» acceso su ogni opzione, «Scelta singola» spenta nel menu del tipo, «Al massimo» libero; togliere l'opzione scelta e spegnere «Altro», salvare: in «Risultati» resta «1 risposta», nel foglio «Risposte singole» la risposta dice «Opzione tolta, Altro: testo»; riaccendere «Altro» e salvare;
- le aree della domanda, con risposte: quella salvata resta spuntata e spenta, la riga dice «Ci sono già risposte: le aree si possono solo aggiungere.»; aggiungere un'area va (con poche risposte nessun gruppo si vede); con abbastanza risposte di prova, un'aggiunta che porterebbe dentro poche persone si rifiuta con «i conteggi di questa domanda cambierebbero solo per N persone …»;
- «Cambia area» della persona che ha risposto, verso un'area fuori dalla domanda: con almeno una risposta in più della soglia nelle aree della domanda la scelta è spenta, «(non ora)», e il motivo dice «i conteggi di una domanda a scelta …»;
- il testo di «Altro» non compare né nei risultati né nei file senza le risposte singole, e nel foglio «Risposte singole» non ci sono bozze.

### 10.31 Rilascio 8.3b: «Valore e ricette» (0046)

Specifica: `docs/rilascio-8/RILASCIO-8.3-SPEC.md` (§2.6, §2.7, §3, §4.3, §5); il contratto dei pacchetti B2-B5: `docs/rilascio-8/RILASCIO-8.3b-CONTRATTO.md`. La 8.3b prende la 0046 e `ENSURE_VERSION` 40: la 8.3a ha preso la 0045 e il 39.

Ogni mese l'agente al lavoro porta al «Programma» il **valore misurato**: Unbundle prepara la misura del mese dalle esecuzioni (il lavoro fatto da solo e quello controllato), il referente la conferma dal link in due tocchi («Sì», «Di meno», «Di più», «Non so»), e dal primo mese confermato il valore misurato (la media dei mesi confermati negli ultimi 3, per 12) prende il posto della stima nella card, quindi in Panoramica e nel «Programma». Il mantenimento di uno use case in uso è il più alto tra la stima e il costo misurato delle esecuzioni. Nell'Agent Factory il pannello «Ricette» dice i passi, gli use case e le misure per ricetta; la coda della fabbrica ha le proposte di miglioramento (le PR `migliora/…` o con l'etichetta «miglioramento»), le ricette nuove da approvare e i casi con una ricetta vecchia.

**Che cosa cambia:** lo scrivono i pacchetti B2-B5 e lo completa B6 (prove, revisioni, browser), come §10.29. Le regole che non cambiano: si misura lo use case, mai le persone (nessuna colonna sulla persona nelle tabelle nuove, nessuna lettura per persona); al referente solo «caso d'uso»; le proposte non si uniscono mai da sole e le approva una persona di Lateral Space diversa da chi le ha aperte (su GitHub, con la protezione di main); il cambio da USD a euro lo scrive solo Lateral Space.

**Migrazione 0046 (la applica l'app, al primo avvio dopo il deploy):**

1. `ENSURE_VERSION` 40. Al primo avvio a freddo il self-heal trova falsa la sonda della 0046 e applica gli stessi statement di `drizzle/0046_valore_e_ricette.sql` (`VALORE_DDL`), in una transazione con l'advisory lock del file e `lock_timeout` 3s: si ferma se mancano la 0045, la 0029 o la 0024; poi le due tabelle nuove con le loro chiavi esterne (`use_case_value_measures`, la misura del mese, una riga per use case, mese e beneficio, accanto alla richiesta al referente; `factory_improvements`, le proposte, una per PR) e i loro indici; poi `program_settings.usd_eur_rate` con il suo vincolo cercato per nome; per ultimo, sotto il lock della 0025, i tipi `misura` e `miglioramento` della campanella. Solo aggiunte: niente dati scritti.
2. Il self-heal della 0046 non parte da un'anteprima (`VERCEL_ENV=preview`): le anteprime usano il database di produzione. Un self-heal che non riesce non ferma l'app e riprova al massimo ogni 5 minuti.
3. Subito dopo il deploy: aprire una pagina, poi `use-case-admin doctor` deve dire `migrazione0046: true` (oppure, in sola lettura, `SELECT <VALORE_PROBE_SQL>` da `src/lib/db/use-case-hub-valore-ddl.ts` dà `true`).
4. Se la sonda resta `false` (nel log «0046 self-heal failed…»): niente misura del mese, niente valore misurato, niente pannello «Ricette» né proposte; il resto dell'app funziona come prima. Solo allora, a mano: `psql --no-psqlrc --single-transaction --set=ON_ERROR_STOP=1 -f drizzle/0046_valore_e_ricette.sql`. Mai drizzle-kit, mai `db:push`.
5. Prima del deploy: un restore point su Neon (la 0046 è additiva).

**Ritorno indietro:**

1. Prima di premere il Promote, si revocano le richieste vive che portano **solo** la misura (nessuna domanda, nessuna conferma): il codice di prima mostrerebbe al referente una pagina senza niente da fare. Un solo statement, si può rilanciare (la seconda volta non trova niente): i link revocati, le e-mail e i promemoria in coda annullati, le misure ancora da rispondere segnate `senza_risposta` (il mese resta stimato; dopo il ritorno in avanti «Chiedi di nuovo»). Le richieste con anche domande o la conferma restano vive: il codice di prima mostra quelle.

```sql
DO $$
DECLARE
  ids uuid[];
BEGIN
  PERFORM set_config('lock_timeout', '3s', true);
  WITH revoked AS (
    UPDATE use_case_referent_requests r SET status = 'revocata', revoked_at = now(), revoked_reason = 'revisore', version = r.version + 1
     WHERE r.status = 'inviata'
       AND EXISTS (SELECT 1 FROM use_case_value_measures m WHERE m.request_id = r.id)
       AND NOT EXISTS (SELECT 1 FROM use_case_referent_request_items i WHERE i.request_id = r.id)
       AND NOT EXISTS (SELECT 1 FROM use_case_referent_checks k WHERE k.request_id = r.id)
    RETURNING r.id
  )
  SELECT coalesce(array_agg(id), '{}'::uuid[]) INTO ids FROM revoked;
  UPDATE use_case_referent_tokens SET revoked_at = now() WHERE request_id = ANY (ids) AND revoked_at IS NULL;
  UPDATE use_case_referent_emails SET status = 'annullata', cancel_reason = 'revocata', lease_until = NULL, updated_at = now()
   WHERE request_id = ANY (ids) AND status IN ('in_coda', 'errore');
  UPDATE use_case_referent_email_items SET state = 'tolta', drop_reason = 'revocata' WHERE request_id = ANY (ids) AND state = 'in_coda';
  UPDATE use_case_referent_emails e SET status = 'annullata', cancel_reason = 'nessuna_voce', lease_until = NULL, updated_at = now()
   WHERE e.template = 'promemoria' AND e.status IN ('in_coda', 'errore')
     AND NOT EXISTS (SELECT 1 FROM use_case_referent_email_items x WHERE x.email_id = e.id AND x.state = 'in_coda')
     AND EXISTS (SELECT 1 FROM use_case_referent_email_items y WHERE y.email_id = e.id AND y.request_id = ANY (ids));
  UPDATE use_case_value_measures SET status = 'senza_risposta', updated_at = now() WHERE request_id = ANY (ids) AND status = 'proposta';
  RAISE NOTICE 'valore: % richieste con la sola misura revocate', cardinality(ids);
END $$;
```

2. Poi (e di nuovo subito dopo il Promote) la campanella, che il codice di prima non sa scrivere:

```sql
DELETE FROM use_case_notifications WHERE kind IN ('misura', 'miglioramento');
```

3. Promote del deploy di prima, un passo su Vercel. Le tabelle e la colonna restano: il codice di prima non le legge. Le card tornano alle stime; il «Programma» torna a contare come «misurato» solo la realizzazione.

**Variabili:** nessuna nuova su Vercel. `vercel.json` ha il ramo `feat/rilascio-8-3b` e i rami dei pacchetti (`feat/8-3b-misura`, `feat/8-3b-valore`, `feat/8-3b-ricette`, `feat/8-3b-miglioramenti`) senza anteprime.
