/**
 * Rilascio 8.3b «Valore e ricette»: DDL del self-heal della 0046 (docs/rilascio-8/RILASCIO-8.3-SPEC.md §4.3 «Dati»; il
 * contratto dei pacchetti B2-B5 in docs/rilascio-8/RILASCIO-8.3b-CONTRATTO.md).
 *
 * Sono gli stessi statement di `drizzle/0046_valore_e_ricette.sql`, nello stesso ordine, dopo le due righe di apertura del
 * file (`lock_timeout` e l'advisory lock {@link VALORE_ADVISORY_LOCK}, che il self-heal prende da sé in `runValoreDdl`):
 * 1. il controllo che ci siano la 0045 (l'esercizio: le sintesi da cui viene il volume), la 0029 (le impostazioni del
 *    «Programma») e la 0024 (le richieste al referente e la campanella degli use case);
 * 2. prima le tabelle nuove con le chiavi esterne (aspettano solo un istante `workspaces`, `use_cases` e
 *    `use_case_referent_requests`):
 *    - `use_case_value_measures`: la misura del mese, una riga per use case, mese e beneficio: il tipo (ore o euro), il lavoro
 *      fatto da solo e controllato (dalle esecuzioni), i minuti di prima e di adesso, il costo orario, il valore, lo stato, la
 *      richiesta al referente che la porta e le risposte. Accanto alla richiesta, come la conferma dell'impatto della 5.1
 *      (0026): le tabelle del referente non cambiano. Mai chi ha risposto: il referente è quello della richiesta;
 *    - `factory_improvements`: le proposte di miglioramento e le ricette nuove, una per PR (il repository in minuscolo):
 *      repository, numero, che cosa propone, dove tocca (caso, famiglia, modello), workspace e use case quando ci sono,
 *      stato e date. Nessuna colonna sulla persona: mai chi l'ha aperta, mai chi l'ha approvata (§2.7, D14);
 * 3. poi `program_settings.usd_eur_rate`: il cambio da USD a euro che scrive Lateral Space, con il suo vincolo cercato per
 *    nome;
 * 4. per ultimo, sotto l'advisory lock della 0025, il CHECK dei tipi della campanella allargato con `misura`,
 *    `miglioramento` e `misura_non_so` (lo stesso blocco della 0025, che non restringe mai): il lock esclusivo sulla campanella
 *    di tutti dura fino al commit, quindi viene dopo le attese delle chiavi esterne.
 *
 * Solo aggiunte: nessuna tabella tolta, nessuna colonna cambiata, nessun dato scritto, nessun CHECK più stretto. Il codice
 * di prima ignora tabelle, colonne e tipi nuovi. Tutto si cancella con lo use case e con il workspace (ON DELETE CASCADE);
 * una richiesta cancellata lascia la misura senza richiesta (ON DELETE SET NULL).
 *
 * `src/lib/db/use-case-hub-valore-ddl.test.ts` controlla che la migrazione contenga questi statement, nello stesso ordine
 * e nient'altro, che i CHECK siano le regole del vocabolario (`src/lib/use-cases/valore/vocab.ts`) e che la sonda copra
 * ogni oggetto. Modulo puro: importa solo moduli puri; lo caricano anche gli script di verifica (il doctor).
 */
import { ALERTS_ADVISORY_LOCK, NOTIFICATION_KINDS_CHECK_NAME, notificationKindsWideningDdl } from "./use-case-hub-alerts-ddl.ts";
import { RECIPE_KEY_RE, USE_CASE_NOTIFICATION_KINDS_0045 } from "./use-case-hub-esercizio-ddl.ts";
import { sqlPattern } from "./use-case-hub-evals-ddl.ts";
import {
  ANSWERED_MEASURE_STATUSES,
  BENEFIT_KEY_RE,
  CONFIRMED_MEASURE_STATUSES,
  IMPROVEMENT_KINDS,
  IMPROVEMENT_LIMITS,
  IMPROVEMENT_REPO_RE,
  IMPROVEMENT_SCOPES,
  IMPROVEMENT_STATES,
  MEASURE_KINDS,
  MEASURE_LIMITS,
  MEASURE_MONTH_RE,
  MEASURE_STATUSES,
  USD_EUR_RATE_LIMITS,
} from "../use-cases/valore/vocab.ts";

// ─── Vocabolario ─────────────────────────────────────────────────────

/** La chiave dell'advisory lock della 0046: la stessa nel file e in `runValoreDdl`. */
export const VALORE_ADVISORY_LOCK = "unbundle:use-case-valore-ddl";

/** Errore della 0046 su un database senza la 0045, la 0029 o la 0024. */
export const MISSING_FOR_VALORE_MESSAGE =
  "valore: mancano la 0045, la 0029 o la 0024. Applica prima drizzle/0045_esercizio.sql (e prima ancora drizzle/0029_program.sql e drizzle/0024_use_case_referents.sql).";

/**
 * I tipi nuovi della campanella (al massimo 16 caratteri): è arrivata la risposta sulla misura del mese (B2), una proposta di
 * miglioramento di un caso o di una famiglia da rivedere (B5). Le proposte al modello non hanno uno use case: stanno solo
 * nella coda della fabbrica. (B6b) `misura_non_so`: il referente ha risposto «Non so», che non porta un valore misurato, e
 * la riga lo dice con il suo testo.
 */
export const VALORE_NOTICE_KINDS = ["misura", "miglioramento", "misura_non_so"] as const;
export type ValoreNoticeKind = (typeof VALORE_NOTICE_KINDS)[number];

/** I tipi della campanella dopo la 0046: quelli della 0045 più i due della 8.3b. */
export const USE_CASE_NOTIFICATION_KINDS_0046 = [...USE_CASE_NOTIFICATION_KINDS_0045, ...VALORE_NOTICE_KINDS] as const;
export type UseCaseNoticeKind0046 = (typeof USE_CASE_NOTIFICATION_KINDS_0046)[number];

/** Le tabelle nuove della 0046, nell'ordine del file. */
export const VALORE_TABLES = ["use_case_value_measures", "factory_improvements"] as const;

/** Le colonne nuove di `program_settings`. */
export const PROGRAM_RATE_COLUMNS = ["usd_eur_rate"] as const;

// ─── Composizione del testo SQL ──────────────────────────────────────

const quoted = (values: readonly string[]) => values.map((value) => `'${value}'`).join(", ");
const M = MEASURE_LIMITS;
const I = IMPROVEMENT_LIMITS;
const ANSWERED = quoted(ANSWERED_MEASURE_STATUSES);
const CONFIRMED = quoted(CONFIRMED_MEASURE_STATUSES);
const between = (column: string, max: number) => `${column} IS NULL OR ${column} BETWEEN 0 AND ${max}`;

/** I vincoli con nome che la 0046 aggiunge a `program_settings`, nell'ordine del blocco `DO`. */
export const PROGRAM_RATE_CONSTRAINTS: readonly { name: string; definition: string }[] = Object.freeze([
  {
    name: "program_settings_usd_eur_rate_check",
    definition: `CHECK (usd_eur_rate IS NULL OR (usd_eur_rate > 0 AND usd_eur_rate <= ${USD_EUR_RATE_LIMITS.max}))`,
  },
]);

/** Un vincolo di `program_settings` aggiunto solo se manca, cercato per nome. */
const addProgramConstraintIfMissing = (name: string, definition: string) => `  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.program_settings'::regclass AND conname = '${name}') THEN
    ALTER TABLE program_settings ADD CONSTRAINT ${name} ${definition};
  END IF;`;

/** Gli statement della 0046 dopo le due righe di apertura, nell'ordine del file. */
export const VALORE_DDL: readonly string[] = Object.freeze([
  `DO $$ BEGIN
  IF to_regclass('public.use_case_agent_runs') IS NULL OR to_regclass('public.program_settings') IS NULL OR to_regclass('public.use_case_referent_requests') IS NULL OR to_regclass('public.use_case_notifications') IS NULL THEN
    RAISE EXCEPTION '${MISSING_FOR_VALORE_MESSAGE}';
  END IF;
END $$;`,
  `CREATE TABLE IF NOT EXISTS use_case_value_measures (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  use_case_id uuid NOT NULL REFERENCES use_cases(id) ON DELETE CASCADE,
  month varchar(7) NOT NULL CONSTRAINT use_case_value_measures_month_check CHECK (month ~ '${sqlPattern(MEASURE_MONTH_RE)}'),
  benefit_key varchar(${M.benefitKey}) NOT NULL CONSTRAINT use_case_value_measures_benefit_check CHECK (benefit_key ~ '${sqlPattern(BENEFIT_KEY_RE)}'),
  kind varchar(4) NOT NULL CONSTRAINT use_case_value_measures_kind_check CHECK (kind IN (${quoted(MEASURE_KINDS)})),
  status varchar(14) NOT NULL DEFAULT '${MEASURE_STATUSES[0]}' CONSTRAINT use_case_value_measures_status_check CHECK (status IN (${quoted(MEASURE_STATUSES)})),
  work_alone integer CONSTRAINT use_case_value_measures_work_alone_check CHECK (${between("work_alone", M.workMax)}),
  work_checked integer CONSTRAINT use_case_value_measures_work_checked_check CHECK (${between("work_checked", M.workMax)}),
  minutes_before numeric(10,2) CONSTRAINT use_case_value_measures_minutes_before_check CHECK (${between("minutes_before", M.minutesMax)}),
  minutes_before_on date,
  minutes_now numeric(10,2) CONSTRAINT use_case_value_measures_minutes_now_check CHECK (${between("minutes_now", M.minutesMax)}),
  hourly_cost_eur numeric(10,2) CONSTRAINT use_case_value_measures_hourly_check CHECK (${between("hourly_cost_eur", M.hourlyCostMax)}),
  value_eur numeric(14,2) CONSTRAINT use_case_value_measures_value_check CHECK (${between("value_eur", M.valueEurMax)}),
  answer_work integer CONSTRAINT use_case_value_measures_answer_work_check CHECK (${between("answer_work", M.workMax)}),
  answer_minutes_now numeric(10,2) CONSTRAINT use_case_value_measures_answer_minutes_check CHECK (${between("answer_minutes_now", M.minutesMax)}),
  answer_eur numeric(14,2) CONSTRAINT use_case_value_measures_answer_eur_check CHECK (${between("answer_eur", M.valueEurMax)}),
  request_id uuid REFERENCES use_case_referent_requests(id) ON DELETE SET NULL,
  asked_at timestamptz,
  answered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT use_case_value_measures_pkey PRIMARY KEY (id),
  CONSTRAINT use_case_value_measures_unique UNIQUE (use_case_id, month, benefit_key),
  CONSTRAINT use_case_value_measures_shape_check CHECK ((kind = 'ore' AND answer_eur IS NULL)
    OR (kind = 'euro' AND work_alone IS NULL AND work_checked IS NULL AND minutes_before IS NULL AND minutes_before_on IS NULL AND minutes_now IS NULL
      AND hourly_cost_eur IS NULL AND answer_work IS NULL AND answer_minutes_now IS NULL)),
  CONSTRAINT use_case_value_measures_before_on_check CHECK (minutes_before_on IS NULL OR minutes_before IS NOT NULL),
  CONSTRAINT use_case_value_measures_answered_check CHECK ((status IN (${ANSWERED})) = (answered_at IS NOT NULL)),
  CONSTRAINT use_case_value_measures_answers_check CHECK (status IN (${CONFIRMED}) OR (answer_work IS NULL AND answer_minutes_now IS NULL AND answer_eur IS NULL)),
  CONSTRAINT use_case_value_measures_corrected_check CHECK (status <> 'corretta' OR answer_work IS NOT NULL OR answer_minutes_now IS NOT NULL OR answer_eur IS NOT NULL),
  CONSTRAINT use_case_value_measures_confirmed_check CHECK (status NOT IN (${CONFIRMED}) OR (value_eur IS NOT NULL AND (kind = 'ore' OR answer_eur IS NOT NULL)))
);`,
  `CREATE INDEX IF NOT EXISTS use_case_value_measures_workspace_idx ON use_case_value_measures (workspace_id);`,
  `CREATE INDEX IF NOT EXISTS use_case_value_measures_request_idx ON use_case_value_measures (request_id) WHERE request_id IS NOT NULL;`,
  `CREATE TABLE IF NOT EXISTS factory_improvements (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  kind varchar(13) NOT NULL DEFAULT '${IMPROVEMENT_KINDS[0]}' CONSTRAINT factory_improvements_kind_check CHECK (kind IN (${quoted(IMPROVEMENT_KINDS)})),
  scope varchar(8) NOT NULL CONSTRAINT factory_improvements_scope_check CHECK (scope IN (${quoted(IMPROVEMENT_SCOPES)})),
  workspace_id uuid REFERENCES workspaces(id) ON DELETE CASCADE,
  use_case_id uuid REFERENCES use_cases(id) ON DELETE CASCADE,
  repo varchar(${I.repo}) NOT NULL CONSTRAINT factory_improvements_repo_check CHECK (repo ~ '${sqlPattern(IMPROVEMENT_REPO_RE)}'),
  number integer NOT NULL CONSTRAINT factory_improvements_number_check CHECK (number BETWEEN 1 AND ${I.numberMax}),
  recipe_key varchar(${I.recipeKey}) CONSTRAINT factory_improvements_recipe_key_check CHECK (recipe_key IS NULL OR recipe_key ~ '${sqlPattern(RECIPE_KEY_RE)}'),
  state varchar(8) NOT NULL DEFAULT '${IMPROVEMENT_STATES[0]}' CONSTRAINT factory_improvements_state_check CHECK (state IN (${quoted(IMPROVEMENT_STATES)})),
  draft boolean NOT NULL DEFAULT false,
  opened_at timestamptz NOT NULL,
  merged_at timestamptz,
  closed_at timestamptz,
  gh_updated_at timestamptz,
  reminded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT factory_improvements_pkey PRIMARY KEY (id),
  CONSTRAINT factory_improvements_where_check CHECK ((scope = 'modello') = (workspace_id IS NULL) AND (scope = 'caso') = (use_case_id IS NOT NULL)),
  CONSTRAINT factory_improvements_recipe_check CHECK ((kind = 'ricetta') = (recipe_key IS NOT NULL) AND (kind <> 'ricetta' OR scope = 'modello')),
  CONSTRAINT factory_improvements_merged_check CHECK ((state = 'unita') = (merged_at IS NOT NULL))
);`,
  // (B6b) Una riga per PR come la cercano le letture e `ON CONFLICT` di `factory-improvements.ts`: il repository in
  // minuscolo (GitHub non distingue le maiuscole). I nomi non sono quelli della 0046 di prova, mai uscita (su `repo`).
  `CREATE UNIQUE INDEX IF NOT EXISTS factory_improvements_client_pr_unique ON factory_improvements (workspace_id, lower(repo), number) WHERE workspace_id IS NOT NULL;`,
  `CREATE UNIQUE INDEX IF NOT EXISTS factory_improvements_model_pr_unique ON factory_improvements (lower(repo), number) WHERE workspace_id IS NULL;`,
  `CREATE INDEX IF NOT EXISTS factory_improvements_workspace_idx ON factory_improvements (workspace_id, opened_at DESC) WHERE workspace_id IS NOT NULL;`,
  `CREATE INDEX IF NOT EXISTS factory_improvements_use_case_idx ON factory_improvements (use_case_id) WHERE use_case_id IS NOT NULL;`,
  `ALTER TABLE program_settings ADD COLUMN IF NOT EXISTS usd_eur_rate numeric(10,${USD_EUR_RATE_LIMITS.scale});`,
  `DO $$ BEGIN
${PROGRAM_RATE_CONSTRAINTS.map((c) => addProgramConstraintIfMissing(c.name, c.definition)).join("\n")}
END $$;`,
  // I tipi della campanella: lo stesso blocco della 0025, sotto il suo advisory lock (l'ordine è sempre 0046 poi 0025), per
  // ultimo.
  `SELECT pg_advisory_xact_lock(hashtext('${ALERTS_ADVISORY_LOCK}'));`,
  notificationKindsWideningDdl(USE_CASE_NOTIFICATION_KINDS_0046),
]);

// ─── Ritorno indietro (RUNBOOK §10.32) ───────────────────────────────

/**
 * Prima del Promote del deploy di prima (e di nuovo subito dopo), dopo {@link VALORE_ROLLBACK_REVOKE_SQL}: il codice di
 * prima non conosce i tipi nuovi della campanella e li mostrerebbe senza testo. Le tabelle restano.
 */
export const VALORE_ROLLBACK_SWEEP_SQL = `DELETE FROM use_case_notifications WHERE kind IN (${quoted(VALORE_NOTICE_KINDS)});`;

/**
 * Prima del Promote del deploy di prima, e di nuovo subito dopo (fino al Promote il cron o «Chiedi di nuovo» possono fare una
 * richiesta nuova con la sola misura; le richieste già completate restano): le richieste vive che portano **solo** la misura
 * del mese (nessuna domanda, nessuna conferma del referente) si revocano, perché il codice di prima mostrerebbe al referente
 * una pagina vuota. Un solo statement (un blocco `DO`, quindi una transazione): la richiesta revocata (`revisore`, la
 * versione che sale), i suoi link revocati, le sue e-mail e le sue voci di promemoria in coda annullate, e le sue misure
 * ancora da rispondere segnate `senza_risposta` (il mese resta stimato; dopo il ritorno in avanti «Chiedi di nuovo»). Le
 * richieste che portano anche domande o la conferma restano vive: il codice di prima mostra quelle, la misura resta lì
 * finché la richiesta non scade. (B6b) Le loro novità in coda (la voce «nuove») non contano più la misura come una domanda:
 * il codice di prima le manderebbe come «… ha aggiunto una domanda». Restano le domande aggiunte e il filo dalla nascita
 * dell'e-mail (`added_at`, dopo il primo invio); una voce che portava solo la misura si toglie (`solo_misura`). Poi i
 * promemoria rimasti senza voci annullati. Si può rilanciare: la seconda volta non trova niente.
 */
export const VALORE_ROLLBACK_REVOKE_SQL = `DO $$
DECLARE
  ids uuid[];
  voci int;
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
  WITH kept AS (
    SELECT it.email_id, it.request_id, least(it.new_questions, it.clarifications + it.replies + (SELECT count(*) FROM use_case_referent_request_items qi
             WHERE qi.request_id = r.id AND qi.added_at >= e.created_at AND qi.added_at > r.sent_at)) AS n
      FROM use_case_referent_email_items it
      JOIN use_case_referent_emails e ON e.id = it.email_id
      JOIN use_case_referent_requests r ON r.id = it.request_id
     WHERE it.kind = 'nuove' AND it.state = 'in_coda' AND e.status IN ('in_coda', 'errore')
       AND EXISTS (SELECT 1 FROM use_case_value_measures m WHERE m.request_id = r.id AND m.asked_at >= e.created_at AND m.asked_at > r.sent_at)
  )
  UPDATE use_case_referent_email_items it SET new_questions = CASE WHEN kept.n > 0 THEN kept.n ELSE it.new_questions END,
         state = CASE WHEN kept.n > 0 THEN it.state ELSE 'tolta' END, drop_reason = CASE WHEN kept.n > 0 THEN NULL ELSE 'solo_misura' END
    FROM kept WHERE it.email_id = kept.email_id AND it.request_id = kept.request_id AND kept.n < it.new_questions;
  GET DIAGNOSTICS voci = ROW_COUNT;
  UPDATE use_case_referent_emails e SET status = 'annullata', cancel_reason = 'nessuna_voce', lease_until = NULL, updated_at = now()
   WHERE e.template = 'promemoria' AND e.status IN ('in_coda', 'errore')
     AND NOT EXISTS (SELECT 1 FROM use_case_referent_email_items x WHERE x.email_id = e.id AND x.state = 'in_coda')
     AND EXISTS (SELECT 1 FROM use_case_referent_email_items y WHERE y.email_id = e.id AND (y.request_id = ANY (ids) OR y.drop_reason = 'solo_misura'));
  UPDATE use_case_value_measures SET status = 'senza_risposta', updated_at = now() WHERE request_id = ANY (ids) AND status = 'proposta';
  RAISE NOTICE 'valore: % richieste con la sola misura revocate, % novità senza la misura', cardinality(ids), voci;
END $$;`;

// ─── Sonda ───────────────────────────────────────────────────────────

/**
 * Gli indici della 0046, per nome (oltre alle chiavi primarie e ai vincoli UNIQUE). (B6b) I due unici delle proposte sono su
 * `lower(repo)` e hanno nomi nuovi: un database con la 0046 di prova (gli indici su `repo`, con i nomi di prima) trova la
 * sonda falsa, e il self-heal aggiunge questi.
 */
export const VALORE_INDEXES = [
  "use_case_value_measures_workspace_idx",
  "use_case_value_measures_request_idx",
  "factory_improvements_client_pr_unique",
  "factory_improvements_model_pr_unique",
  "factory_improvements_workspace_idx",
  "factory_improvements_use_case_idx",
] as const;

/** I vincoli con nome delle tabelle nuove (chiavi, CHECK e UNIQUE) e quello di `program_settings`. */
export const VALORE_NAMED_CONSTRAINTS: readonly string[] = Object.freeze([
  "use_case_value_measures_month_check",
  "use_case_value_measures_benefit_check",
  "use_case_value_measures_kind_check",
  "use_case_value_measures_status_check",
  "use_case_value_measures_work_alone_check",
  "use_case_value_measures_work_checked_check",
  "use_case_value_measures_minutes_before_check",
  "use_case_value_measures_minutes_now_check",
  "use_case_value_measures_hourly_check",
  "use_case_value_measures_value_check",
  "use_case_value_measures_answer_work_check",
  "use_case_value_measures_answer_minutes_check",
  "use_case_value_measures_answer_eur_check",
  "use_case_value_measures_pkey",
  "use_case_value_measures_unique",
  "use_case_value_measures_shape_check",
  "use_case_value_measures_before_on_check",
  "use_case_value_measures_answered_check",
  "use_case_value_measures_answers_check",
  "use_case_value_measures_corrected_check",
  "use_case_value_measures_confirmed_check",
  "factory_improvements_kind_check",
  "factory_improvements_scope_check",
  "factory_improvements_repo_check",
  "factory_improvements_number_check",
  "factory_improvements_recipe_key_check",
  "factory_improvements_state_check",
  "factory_improvements_pkey",
  "factory_improvements_where_check",
  "factory_improvements_recipe_check",
  "factory_improvements_merged_check",
  ...PROGRAM_RATE_CONSTRAINTS.map((c) => c.name),
]);

/** Il valore cercato nel testo del vincolo (`pg_get_constraintdef` lo scrive `'valore'::character varying`). */
const mentions = (value: string, oid: string) => `position('''${value}''' IN pg_get_constraintdef(${oid})) > 0`;

/**
 * Vera solo con tutto il DDL della 0046: le due tabelle, i loro indici e vincoli con nome, la colonna del cambio in
 * `program_settings` con il suo vincolo, la campanella con i due tipi nuovi. Per `ensureDbSchema()`, `valoreStoreReady()`
 * dei pacchetti e il doctor (`migrazione0046`). Finché è falsa nessuna lettura chiede le tabelle o la colonna nuove: la misura
 * del mese, il valore misurato, il pannello «Ricette» e le proposte non ci sono, e il resto dell'app va come prima.
 */
export const VALORE_PROBE_SQL = `(
  ${VALORE_TABLES.map((name) => `to_regclass('public.${name}') IS NOT NULL`).join("\n  AND ")}
  AND ${VALORE_INDEXES.map((name) => `to_regclass('public.${name}') IS NOT NULL`).join("\n  AND ")}
  AND (
    SELECT count(*) FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'program_settings' AND column_name IN (${quoted(PROGRAM_RATE_COLUMNS)})
  ) = ${PROGRAM_RATE_COLUMNS.length}
  AND (
    SELECT count(*) FROM pg_constraint
    WHERE conrelid IN (${[...VALORE_TABLES, "program_settings"].map((name) => `to_regclass('public.${name}')`).join(", ")})
      AND conname IN (${quoted(VALORE_NAMED_CONSTRAINTS)})
  ) = ${VALORE_NAMED_CONSTRAINTS.length}
  AND EXISTS (
    SELECT 1 FROM pg_constraint c
    WHERE c.conrelid = to_regclass('public.use_case_notifications') AND c.conname = '${NOTIFICATION_KINDS_CHECK_NAME}'
      AND ${VALORE_NOTICE_KINDS.map((kind) => mentions(kind, "c.oid")).join(" AND ")}
  )
)`;
