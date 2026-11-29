/**
 * Rilascio 8.3a «Esercizio»: DDL del self-heal della 0046 (docs/rilascio-8/RILASCIO-8.3-SPEC.md §4.2 «Dati»; il contratto
 * in docs/rilascio-8/RILASCIO-8.3a-CONTRATTO.md).
 *
 * Sono gli stessi statement di `drizzle/0046_esercizio.sql`, nello stesso ordine, dopo le due righe di apertura del file
 * (`lock_timeout` e l'advisory lock {@link ESERCIZIO_ADVISORY_LOCK}, che il self-heal prende da sé in `runEsercizioDdl`):
 * 1. il controllo che ci siano la 0030 (il progetto) e la 0024 (la campanella degli use case);
 * 2. prima le tabelle nuove con le chiavi esterne (aspettano solo un istante `workspaces`, `use_cases`, `users`):
 *    - `use_case_agent_keys`: la chiave dell'agente di un caso (A0), solo l'impronta SHA-256 e il prefisso (`ub_run_ab12`),
 *      con la catena delle rotazioni, come la chiave della CI (0042);
 *    - `use_case_agent_state`: una riga per use case, acceso o fermo, il gradino, il gradino chiesto, la versione, da quale
 *      lato e perché è fermo, i giudici (accesi, campione, tetto e l'ok del titolare), l'ultima lettura, l'ultimo battito,
 *      l'ultimo controllo degli allarmi;
 *    - `use_case_agent_settings`: le impostazioni di `agent.yaml` di main (ricetta, profilo, riserva, obiettivo, limiti,
 *      soglie, allarmi, giudici, benefici, tracce), con il commit e la fonte (CI o CLI);
 *    - `use_case_agent_runs`: le sintesi delle esecuzioni (contratto 5, A0) con l'esito della persona, 12 mesi;
 *    - `use_case_agent_events`: lo storico, solo aggiunte (la prova della sorveglianza umana). Chi ha agito serve solo a
 *      quella riga: mai letto per gruppi o in ordine di persona (art. 15.4). `unread_by_agent`: quando la riga è nata
 *      l'agente non aveva mai letto lo stato (il modello 1.6.0 non lo legge): il cambio è registrato, l'agente non lo vede;
 *    - `use_case_alerts`: gli allarmi, uno aperto per caso, tipo e giudice; 24 mesi;
 *    - `use_case_judgments`: un giudizio per esecuzione e giudice, con il confronto con le persone. Nessuna colonna sulla
 *      persona (D9: chi rivede non si salva);
 * 3. poi `use_case_projects`: la ricetta scelta (chiave, versione, nome e la copia dei passi), quattro colonne vuote e il
 *    loro vincolo cercato per nome;
 * 4. per ultimo, sotto l'advisory lock della 0025, il CHECK dei tipi della campanella allargato con gli otto tipi
 *    dell'esercizio (lo stesso blocco della 0025, che non restringe mai): il lock esclusivo sulla campanella di tutti dura
 *    fino al commit, quindi viene dopo le attese delle chiavi esterne.
 *
 * Solo aggiunte: nessuna tabella tolta, nessuna colonna cambiata, nessun dato scritto, nessun CHECK più stretto. Il codice
 * di prima ignora tabelle, colonne e tipi nuovi. Il DDL uc (0018) non cambia: G3 c'è già in `GATE_KEYS`. Tutto si cancella
 * con lo use case (ON DELETE CASCADE).
 *
 * `src/lib/db/use-case-hub-esercizio-ddl.test.ts` controlla che la migrazione contenga questi statement, nello stesso
 * ordine e nient'altro, che i CHECK siano le regole del vocabolario e che la sonda copra ogni oggetto.
 * Modulo puro: importa solo moduli puri; lo caricano anche gli script di verifica (il doctor).
 */
import { ALERTS_ADVISORY_LOCK, NOTIFICATION_KINDS_CHECK_NAME, notificationKindsWideningDdl } from "./use-case-hub-alerts-ddl.ts";
import { USE_CASE_NOTIFICATION_KINDS_0041 } from "./context-work-ddl.ts";
import { sqlPattern } from "./use-case-hub-evals-ddl.ts";
import { MODEL_ID_RE, ROLE_RE } from "../use-cases/factory/benchmark.ts";
import {
  AGENT_KEY_REVOKED_REASONS,
  AGREEMENT_SOURCES,
  ALERT_CLOSINGS,
  ALERT_KINDS,
  ALERT_SEVERITIES,
  ALERT_STATUSES,
  EVENT_KINDS,
  EXERCISE_LIMITS,
  HUMAN_OUTCOMES,
  JUDGE_ALERTS,
  PROFILES,
  RUN_OUTCOMES,
  SETTINGS_SOURCES,
  SIDES,
  STEPS,
  TRIAL_ARMS,
} from "../use-cases/esercizio/vocab.ts";

// ─── Vocabolario ─────────────────────────────────────────────────────

/** La chiave dell'advisory lock della 0046: la stessa nel file e in `runEsercizioDdl`. */
export const ESERCIZIO_ADVISORY_LOCK = "unbundle:use-case-esercizio-ddl";

/** Errore della 0046 su un database senza la 0030 o senza la campanella degli use case. */
export const MISSING_FACTORY_FOR_ESERCIZIO_MESSAGE = "esercizio: mancano la 0030 o la 0024. Applica prima drizzle/0030_agent_factory.sql e drizzle/0024_use_case_referents.sql.";

/**
 * Gli otto tipi nuovi della campanella (al massimo 16 caratteri): un allarme, l'agente fermo, di nuovo acceso, pronto per
 * un gradino in più, un gradino da approvare, il gradino cambiato, la modifica chiesta dall'AI Board, la prova finita.
 */
export const ESERCIZIO_NOTICE_KINDS = ["allarme", "agente_fermo", "agente_acceso", "gradino_pronto", "gradino_chiesto", "gradino_nuovo", "gradino_modifica", "prova_finita"] as const;
export type EsercizioNoticeKind = (typeof ESERCIZIO_NOTICE_KINDS)[number];

/** I tipi della campanella dopo la 0046: quelli della 0041 (la 0042-0044 non ne aggiungono) più gli otto dell'esercizio. */
export const USE_CASE_NOTIFICATION_KINDS_0046 = [...USE_CASE_NOTIFICATION_KINDS_0041, ...ESERCIZIO_NOTICE_KINDS] as const;
export type UseCaseNoticeKind0046 = (typeof USE_CASE_NOTIFICATION_KINDS_0046)[number];

/** L'id di un'esecuzione mandato dall'agente: lo stesso per sintesi, esiti e giudizi. */
export const RUN_REF_RE = /^[A-Za-z0-9_-]{8,64}$/;
/** Il commit del deploy dell'agente (`VERCEL_GIT_COMMIT_SHA`), intero o accorciato. */
export const RELEASE_RE = /^[0-9a-f]{7,40}$/;
/** L'id della traccia nello strumento delle tracce del caso. */
export const TRACE_REF_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** La chiave di un giudice (il nome della rubrica in `casi/<id>/giudici/`). */
export const JUDGE_KEY_RE = /^[a-z][a-z0-9_]{0,39}$/;
/** Il codice di un criterio della rubrica. */
export const CRITERION_RE = /^[a-z][a-z0-9_]{0,59}$/;
/** L'impronta SHA-256 di una chiave dell'agente. */
export const AGENT_KEY_HASH_RE = /^[0-9a-f]{64}$/;
/** Il prefisso da mostrare: `ub_run_` e i primi 4 caratteri della parte casuale. */
export const AGENT_KEY_PREFIX_RE = /^ub_run_[A-Za-z0-9_-]{4}$/;
/** Il commit di main delle impostazioni: le 40 cifre. */
export const SETTINGS_COMMIT_RE = /^[0-9a-f]{40}$/;
/** La chiave di una ricetta (`ricette/<chiave>/` del modello). */
export const RECIPE_KEY_RE = /^[a-z][a-z0-9-]{0,39}$/;
/** La ricetta come la dice `agent.yaml` (`rispondi@2`). */
export const RECIPE_REF_RE = /^[a-z][a-z0-9-]{0,39}@[1-9][0-9]{0,2}$/;
/** La versione del modello dell'Agent Factory (`1.9.0`). */
export const TEMPLATE_VERSION_RE = /^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$/;
/** La base delle tracce: solo https. */
export const TRACE_BASE_RE = /^https:\/\/[A-Za-z0-9.-]{1,120}(?::[0-9]{1,5})?\/[A-Za-z0-9._~%/:@!$&()*+,;=-]{0,180}$/;

// ─── Composizione del testo SQL ──────────────────────────────────────

const quoted = (values: readonly string[]) => values.map((value) => `'${value}'`).join(", ");
const L = EXERCISE_LIMITS;
const STEP_LIST = quoted(STEPS);

/** Un vincolo di `use_case_projects` aggiunto solo se manca, cercato per nome. */
const addProjectConstraintIfMissing = (name: string, definition: string) => `  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.use_case_projects'::regclass AND conname = '${name}') THEN
    ALTER TABLE use_case_projects ADD CONSTRAINT ${name} ${definition};
  END IF;`;

/** I vincoli con nome che la 0046 aggiunge a `use_case_projects`, nell'ordine del blocco `DO`. */
export const RECIPE_PROJECT_CONSTRAINTS: readonly { name: string; definition: string }[] = Object.freeze([
  {
    name: "use_case_projects_recipe_check",
    definition: `CHECK ((recipe_key IS NULL) = (recipe_version IS NULL) AND (recipe_key IS NULL) = (recipe_name IS NULL) AND (recipe_key IS NULL) = (recipe_steps IS NULL)
      AND (recipe_key IS NULL OR recipe_key ~ '${sqlPattern(RECIPE_KEY_RE)}') AND (recipe_version IS NULL OR recipe_version BETWEEN 1 AND 999)
      AND (recipe_steps IS NULL OR (jsonb_typeof(recipe_steps) = 'array' AND jsonb_array_length(recipe_steps) <= ${L.recipeStepsMax})))`,
  },
]);

/** Le colonne nuove di `use_case_projects`. */
export const RECIPE_PROJECT_COLUMNS = ["recipe_key", "recipe_version", "recipe_name", "recipe_steps"] as const;

/**
 * Le colonne dello storico aggiunte dopo la prima stesura della 0046 (la revisione della 8.3a): anche con `ADD COLUMN IF NOT
 * EXISTS`, perché un database di prova o di un ramo con la prima stesura ha già la tabella senza. La sonda le cerca.
 */
export const EVENTS_ADDED_COLUMNS = ["unread_by_agent"] as const;

/** Le tabelle nuove della 0046, nell'ordine del file. */
export const ESERCIZIO_TABLES = [
  "use_case_agent_keys",
  "use_case_agent_state",
  "use_case_agent_settings",
  "use_case_agent_runs",
  "use_case_agent_events",
  "use_case_alerts",
  "use_case_judgments",
] as const;

/** Gli statement della 0046 dopo le due righe di apertura, nell'ordine del file. */
export const ESERCIZIO_DDL: readonly string[] = Object.freeze([
  `DO $$ BEGIN
  IF to_regclass('public.use_case_projects') IS NULL OR to_regclass('public.use_case_notifications') IS NULL THEN
    RAISE EXCEPTION '${MISSING_FACTORY_FOR_ESERCIZIO_MESSAGE}';
  END IF;
END $$;`,
  `CREATE TABLE IF NOT EXISTS use_case_agent_keys (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  use_case_id uuid NOT NULL REFERENCES use_cases(id) ON DELETE CASCADE,
  token_hash char(64) NOT NULL CONSTRAINT use_case_agent_keys_hash_check CHECK (token_hash ~ '${sqlPattern(AGENT_KEY_HASH_RE)}'),
  token_prefix varchar(16) NOT NULL CONSTRAINT use_case_agent_keys_prefix_check CHECK (token_prefix ~ '${sqlPattern(AGENT_KEY_PREFIX_RE)}'),
  replaces_key_id uuid REFERENCES use_case_agent_keys(id) ON DELETE SET NULL,
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  last_used_at timestamptz,
  revoked_at timestamptz,
  revoked_reason varchar(${L.reason}) CONSTRAINT use_case_agent_keys_reason_check CHECK (revoked_reason IS NULL OR revoked_reason IN (${quoted(AGENT_KEY_REVOKED_REASONS)})),
  revoked_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT use_case_agent_keys_pkey PRIMARY KEY (id),
  CONSTRAINT use_case_agent_keys_hash_unique UNIQUE (token_hash),
  CONSTRAINT use_case_agent_keys_revoked_check CHECK ((revoked_at IS NULL) = (revoked_reason IS NULL)),
  CONSTRAINT use_case_agent_keys_revoked_by_check CHECK (revoked_by_user_id IS NULL OR revoked_at IS NOT NULL),
  CONSTRAINT use_case_agent_keys_expiry_check CHECK (expires_at > created_at),
  CONSTRAINT use_case_agent_keys_replaces_check CHECK (replaces_key_id IS NULL OR replaces_key_id <> id)
);`,
  `CREATE INDEX IF NOT EXISTS use_case_agent_keys_use_case_idx ON use_case_agent_keys (use_case_id) WHERE revoked_at IS NULL;`,
  `CREATE INDEX IF NOT EXISTS use_case_agent_keys_replaces_idx ON use_case_agent_keys (replaces_key_id) WHERE replaces_key_id IS NOT NULL;`,
  `CREATE INDEX IF NOT EXISTS use_case_agent_keys_workspace_idx ON use_case_agent_keys (workspace_id);`,
  `CREATE TABLE IF NOT EXISTS use_case_agent_state (
  use_case_id uuid NOT NULL REFERENCES use_cases(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  active boolean NOT NULL DEFAULT true,
  step varchar(${L.step}) NOT NULL DEFAULT '${STEPS[0]}' CONSTRAINT use_case_agent_state_step_check CHECK (step IN (${STEP_LIST})),
  step_since timestamptz NOT NULL DEFAULT now(),
  requested_step varchar(${L.step}) CONSTRAINT use_case_agent_state_requested_check CHECK (requested_step IS NULL OR requested_step IN (${STEP_LIST})),
  requested_at timestamptz,
  requested_note varchar(${L.note}),
  version integer NOT NULL DEFAULT 1 CONSTRAINT use_case_agent_state_version_check CHECK (version >= 1),
  stopped_at timestamptz,
  stopped_side varchar(${L.sideLength}) CONSTRAINT use_case_agent_state_side_check CHECK (stopped_side IS NULL OR stopped_side IN (${quoted(SIDES)})),
  stopped_note varchar(${L.stopNote}),
  judges_on boolean NOT NULL DEFAULT false,
  judges_sample numeric(4,3) NOT NULL DEFAULT 0.05 CONSTRAINT use_case_agent_state_sample_check CHECK (judges_sample > 0 AND judges_sample <= 1),
  judges_cap_usd numeric(10,2) CONSTRAINT use_case_agent_state_cap_check CHECK (judges_cap_usd IS NULL OR judges_cap_usd > 0),
  judges_cap_note varchar(${L.stopNote}),
  last_read_at timestamptz,
  last_heartbeat_at timestamptz,
  heartbeat_release varchar(${L.release}),
  last_check_at timestamptz,
  ready_notified_step varchar(${L.step}),
  trial_notified varchar(${L.role + L.model + 1}),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT use_case_agent_state_pkey PRIMARY KEY (use_case_id),
  CONSTRAINT use_case_agent_state_stopped_check CHECK (active = (stopped_at IS NULL) AND (stopped_at IS NULL) = (stopped_side IS NULL)),
  CONSTRAINT use_case_agent_state_request_check CHECK ((requested_step IS NULL) = (requested_at IS NULL)),
  CONSTRAINT use_case_agent_state_judges_check CHECK (NOT judges_on OR judges_cap_usd IS NOT NULL)
);`,
  `CREATE INDEX IF NOT EXISTS use_case_agent_state_workspace_idx ON use_case_agent_state (workspace_id);`,
  `CREATE TABLE IF NOT EXISTS use_case_agent_settings (
  use_case_id uuid NOT NULL REFERENCES use_cases(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  commit_sha char(40) NOT NULL CONSTRAINT use_case_agent_settings_commit_check CHECK (commit_sha ~ '${sqlPattern(SETTINGS_COMMIT_RE)}'),
  template_version varchar(20) CONSTRAINT use_case_agent_settings_version_check CHECK (template_version IS NULL OR template_version ~ '${sqlPattern(TEMPLATE_VERSION_RE)}'),
  source varchar(3) NOT NULL CONSTRAINT use_case_agent_settings_source_check CHECK (source IN (${quoted(SETTINGS_SOURCES)})),
  recipe varchar(${L.recipe}) CONSTRAINT use_case_agent_settings_recipe_check CHECK (recipe IS NULL OR recipe ~ '${sqlPattern(RECIPE_REF_RE)}'),
  profile varchar(12) CONSTRAINT use_case_agent_settings_profile_check CHECK (profile IS NULL OR profile IN (${quoted(PROFILES)})),
  fallback_step varchar(${L.step}) CONSTRAINT use_case_agent_settings_fallback_check CHECK (fallback_step IS NULL OR fallback_step IN (${STEP_LIST})),
  target_step varchar(${L.step}) CONSTRAINT use_case_agent_settings_target_check CHECK (target_step IS NULL OR target_step IN (${STEP_LIST})),
  limits varchar(${L.limits}),
  step_thresholds jsonb NOT NULL DEFAULT '{}'::jsonb,
  alert_thresholds jsonb NOT NULL DEFAULT '{}'::jsonb,
  judges jsonb NOT NULL DEFAULT '[]'::jsonb,
  benefits jsonb NOT NULL DEFAULT '[]'::jsonb,
  trace_base varchar(${L.traceBase}) CONSTRAINT use_case_agent_settings_trace_check CHECK (trace_base IS NULL OR trace_base ~ '^https://'),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT use_case_agent_settings_pkey PRIMARY KEY (use_case_id),
  CONSTRAINT use_case_agent_settings_json_check CHECK (jsonb_typeof(step_thresholds) = 'object' AND jsonb_typeof(alert_thresholds) = 'object'
    AND jsonb_typeof(judges) = 'array' AND jsonb_array_length(judges) <= ${L.judgesMax} AND jsonb_typeof(benefits) = 'array' AND jsonb_array_length(benefits) <= ${L.benefitsMax})
);`,
  `CREATE INDEX IF NOT EXISTS use_case_agent_settings_workspace_idx ON use_case_agent_settings (workspace_id);`,
  `CREATE TABLE IF NOT EXISTS use_case_agent_runs (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  use_case_id uuid NOT NULL REFERENCES use_cases(id) ON DELETE CASCADE,
  key_id uuid REFERENCES use_case_agent_keys(id) ON DELETE SET NULL,
  run_ref varchar(${L.runId}) CONSTRAINT use_case_agent_runs_ref_check CHECK (run_ref IS NULL OR run_ref ~ '${sqlPattern(RUN_REF_RE)}'),
  outcome varchar(${L.outcome}) NOT NULL CONSTRAINT use_case_agent_runs_outcome_check CHECK (outcome IN (${quoted(RUN_OUTCOMES)})),
  case_version varchar(${L.caseVersion}),
  duration_ms integer NOT NULL CONSTRAINT use_case_agent_runs_duration_check CHECK (duration_ms BETWEEN 0 AND ${L.durationMsMax}),
  cost_usd numeric(14,6) CONSTRAINT use_case_agent_runs_cost_usd_check CHECK (cost_usd IS NULL OR cost_usd BETWEEN 0 AND ${L.costUsdMax}),
  cost_eur numeric(14,6) CONSTRAINT use_case_agent_runs_cost_eur_check CHECK (cost_eur IS NULL OR cost_eur BETWEEN 0 AND ${L.costUsdMax}),
  models jsonb NOT NULL DEFAULT '{}'::jsonb CONSTRAINT use_case_agent_runs_models_check CHECK (jsonb_typeof(models) = 'object'),
  tokens_in bigint NOT NULL DEFAULT 0 CONSTRAINT use_case_agent_runs_tokens_in_check CHECK (tokens_in BETWEEN 0 AND ${L.tokensMax}),
  tokens_out bigint NOT NULL DEFAULT 0 CONSTRAINT use_case_agent_runs_tokens_out_check CHECK (tokens_out BETWEEN 0 AND ${L.tokensMax}),
  trace_ref varchar(${L.trace}) CONSTRAINT use_case_agent_runs_trace_check CHECK (trace_ref IS NULL OR trace_ref ~ '${sqlPattern(TRACE_REF_RE)}'),
  release_ref varchar(${L.release}) CONSTRAINT use_case_agent_runs_release_check CHECK (release_ref IS NULL OR release_ref ~ '${sqlPattern(RELEASE_RE)}'),
  step varchar(${L.step}) CONSTRAINT use_case_agent_runs_step_check CHECK (step IS NULL OR step IN (${STEP_LIST})),
  fallback_used boolean,
  rules_fired smallint CONSTRAINT use_case_agent_runs_rules_check CHECK (rules_fired IS NULL OR rules_fired BETWEEN 0 AND ${L.rulesMax}),
  units integer CONSTRAINT use_case_agent_runs_units_check CHECK (units IS NULL OR units BETWEEN 0 AND ${L.unitsMax}),
  arm varchar(5) CONSTRAINT use_case_agent_runs_arm_check CHECK (arm IS NULL OR arm IN (${quoted(TRIAL_ARMS)})),
  trial_role varchar(${L.role}) CONSTRAINT use_case_agent_runs_trial_role_check CHECK (trial_role IS NULL OR trial_role ~ '${sqlPattern(ROLE_RE)}'),
  trial_model varchar(${L.model}) CONSTRAINT use_case_agent_runs_trial_model_check CHECK (trial_model IS NULL OR trial_model ~ '${sqlPattern(MODEL_ID_RE)}'),
  human_outcome varchar(${L.humanOutcome}) CONSTRAINT use_case_agent_runs_human_check CHECK (human_outcome IS NULL OR human_outcome IN (${quoted(HUMAN_OUTCOMES)})),
  human_outcome_at timestamptz,
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT use_case_agent_runs_pkey PRIMARY KEY (id),
  CONSTRAINT use_case_agent_runs_human_at_check CHECK ((human_outcome IS NULL) = (human_outcome_at IS NULL)),
  CONSTRAINT use_case_agent_runs_trial_check CHECK ((trial_role IS NULL) = (trial_model IS NULL) AND (arm IS NULL OR trial_role IS NOT NULL))
);`,
  `CREATE UNIQUE INDEX IF NOT EXISTS use_case_agent_runs_ref_unique ON use_case_agent_runs (use_case_id, run_ref) WHERE run_ref IS NOT NULL;`,
  `CREATE INDEX IF NOT EXISTS use_case_agent_runs_case_idx ON use_case_agent_runs (use_case_id, occurred_at DESC);`,
  `CREATE INDEX IF NOT EXISTS use_case_agent_runs_received_idx ON use_case_agent_runs (received_at);`,
  `CREATE INDEX IF NOT EXISTS use_case_agent_runs_workspace_idx ON use_case_agent_runs (workspace_id);`,
  `CREATE INDEX IF NOT EXISTS use_case_agent_runs_key_idx ON use_case_agent_runs (key_id) WHERE key_id IS NOT NULL;`,
  `CREATE TABLE IF NOT EXISTS use_case_agent_events (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  use_case_id uuid NOT NULL REFERENCES use_cases(id) ON DELETE CASCADE,
  kind varchar(${L.eventKind}) NOT NULL CONSTRAINT use_case_agent_events_kind_check CHECK (kind IN (${quoted(EVENT_KINDS)})),
  from_step varchar(${L.step}) CONSTRAINT use_case_agent_events_from_check CHECK (from_step IS NULL OR from_step IN (${STEP_LIST})),
  to_step varchar(${L.step}) CONSTRAINT use_case_agent_events_to_check CHECK (to_step IS NULL OR to_step IN (${STEP_LIST})),
  side varchar(${L.sideLength}) NOT NULL CONSTRAINT use_case_agent_events_side_check CHECK (side IN (${quoted(SIDES)})),
  note varchar(${L.note}),
  measures jsonb CONSTRAINT use_case_agent_events_measures_check CHECK (measures IS NULL OR jsonb_typeof(measures) = 'object'),
  alert_id uuid,
  actor_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  unread_by_agent boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT use_case_agent_events_pkey PRIMARY KEY (id),
  CONSTRAINT use_case_agent_events_actor_check CHECK (side <> 'unbundle' OR actor_user_id IS NULL)
);`,
  `ALTER TABLE use_case_agent_events ADD COLUMN IF NOT EXISTS unread_by_agent boolean NOT NULL DEFAULT false;`,
  `CREATE INDEX IF NOT EXISTS use_case_agent_events_case_idx ON use_case_agent_events (use_case_id, created_at DESC);`,
  `CREATE INDEX IF NOT EXISTS use_case_agent_events_workspace_idx ON use_case_agent_events (workspace_id);`,
  `CREATE TABLE IF NOT EXISTS use_case_alerts (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  use_case_id uuid NOT NULL REFERENCES use_cases(id) ON DELETE CASCADE,
  kind varchar(${L.alertKind}) NOT NULL CONSTRAINT use_case_alerts_kind_check CHECK (kind IN (${quoted(ALERT_KINDS)})),
  severity varchar(${L.severity}) NOT NULL CONSTRAINT use_case_alerts_severity_check CHECK (severity IN (${quoted(ALERT_SEVERITIES)})),
  judge varchar(${L.judge}) CONSTRAINT use_case_alerts_judge_key_check CHECK (judge IS NULL OR judge ~ '${sqlPattern(JUDGE_KEY_RE)}'),
  status varchar(8) NOT NULL DEFAULT 'aperto' CONSTRAINT use_case_alerts_status_check CHECK (status IN (${quoted(ALERT_STATUSES)})),
  opened_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  closed_how varchar(${L.closing}) CONSTRAINT use_case_alerts_closed_how_check CHECK (closed_how IS NULL OR closed_how IN (${quoted(ALERT_CLOSINGS)})),
  close_note varchar(${L.note}),
  occurrences integer NOT NULL DEFAULT 1 CONSTRAINT use_case_alerts_occurrences_check CHECK (occurrences >= 1),
  facts jsonb NOT NULL DEFAULT '{}'::jsonb CONSTRAINT use_case_alerts_facts_check CHECK (jsonb_typeof(facts) = 'object'),
  CONSTRAINT use_case_alerts_pkey PRIMARY KEY (id),
  CONSTRAINT use_case_alerts_closed_check CHECK ((status = 'chiuso') = (closed_at IS NOT NULL) AND (closed_at IS NULL) = (closed_how IS NULL)),
  CONSTRAINT use_case_alerts_note_check CHECK (closed_how IS DISTINCT FROM 'a_mano' OR close_note IS NOT NULL),
  CONSTRAINT use_case_alerts_judge_check CHECK ((kind IN (${quoted(JUDGE_ALERTS)})) = (judge IS NOT NULL))
);`,
  `CREATE UNIQUE INDEX IF NOT EXISTS use_case_alerts_open_unique ON use_case_alerts (use_case_id, kind, coalesce(judge, '')) WHERE status = 'aperto';`,
  `CREATE INDEX IF NOT EXISTS use_case_alerts_case_idx ON use_case_alerts (use_case_id, opened_at DESC);`,
  `CREATE INDEX IF NOT EXISTS use_case_alerts_workspace_idx ON use_case_alerts (workspace_id);`,
  `CREATE TABLE IF NOT EXISTS use_case_judgments (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  use_case_id uuid NOT NULL REFERENCES use_cases(id) ON DELETE CASCADE,
  run_ref varchar(${L.runId}) NOT NULL CONSTRAINT use_case_judgments_ref_check CHECK (run_ref ~ '${sqlPattern(RUN_REF_RE)}'),
  judge varchar(${L.judge}) NOT NULL CONSTRAINT use_case_judgments_judge_check CHECK (judge ~ '${sqlPattern(JUDGE_KEY_RE)}'),
  passed boolean NOT NULL,
  criterion varchar(${L.criterion}) CONSTRAINT use_case_judgments_criterion_check CHECK (criterion IS NULL OR criterion ~ '${sqlPattern(CRITERION_RE)}'),
  model varchar(${L.model}) NOT NULL CONSTRAINT use_case_judgments_model_check CHECK (model ~ '${sqlPattern(MODEL_ID_RE)}'),
  cost_usd numeric(12,6) NOT NULL DEFAULT 0 CONSTRAINT use_case_judgments_cost_check CHECK (cost_usd BETWEEN 0 AND ${L.costUsdMax}),
  release_ref varchar(${L.release}) CONSTRAINT use_case_judgments_release_check CHECK (release_ref IS NULL OR release_ref ~ '${sqlPattern(RELEASE_RE)}'),
  agrees boolean,
  agreement_source varchar(${L.source}) CONSTRAINT use_case_judgments_source_check CHECK (agreement_source IS NULL OR agreement_source IN (${quoted(AGREEMENT_SOURCES)})),
  agreement_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT use_case_judgments_pkey PRIMARY KEY (id),
  CONSTRAINT use_case_judgments_run_judge_unique UNIQUE (use_case_id, run_ref, judge),
  CONSTRAINT use_case_judgments_agreement_check CHECK ((agrees IS NULL) = (agreement_source IS NULL) AND (agrees IS NULL) = (agreement_at IS NULL))
);`,
  `CREATE INDEX IF NOT EXISTS use_case_judgments_case_idx ON use_case_judgments (use_case_id, judge, created_at DESC);`,
  `CREATE INDEX IF NOT EXISTS use_case_judgments_created_idx ON use_case_judgments (created_at);`,
  `CREATE INDEX IF NOT EXISTS use_case_judgments_workspace_idx ON use_case_judgments (workspace_id);`,
  `ALTER TABLE use_case_projects ADD COLUMN IF NOT EXISTS recipe_key varchar(40);`,
  `ALTER TABLE use_case_projects ADD COLUMN IF NOT EXISTS recipe_version integer;`,
  `ALTER TABLE use_case_projects ADD COLUMN IF NOT EXISTS recipe_name varchar(${L.recipeName});`,
  `ALTER TABLE use_case_projects ADD COLUMN IF NOT EXISTS recipe_steps jsonb;`,
  `DO $$ BEGIN
${RECIPE_PROJECT_CONSTRAINTS.map((c) => addProjectConstraintIfMissing(c.name, c.definition)).join("\n")}
END $$;`,
  // I tipi della campanella: lo stesso blocco della 0025, sotto il suo advisory lock (l'ordine è sempre 0046 poi 0025), per
  // ultimo.
  `SELECT pg_advisory_xact_lock(hashtext('${ALERTS_ADVISORY_LOCK}'));`,
  notificationKindsWideningDdl(USE_CASE_NOTIFICATION_KINDS_0046),
]);

// ─── Ritorno indietro (RUNBOOK §10.28) ───────────────────────────────

/**
 * Prima del Promote del deploy di prima (e di nuovo subito dopo): il codice di prima non conosce gli otto tipi nuovi della
 * campanella e li mostrerebbe senza testo. Le tabelle restano; le e-mail in coda con i modelli nuovi il codice di prima le
 * annulla da sé («modello_non_previsto»).
 */
export const ESERCIZIO_ROLLBACK_SWEEP_SQL = `DELETE FROM use_case_notifications WHERE kind IN (${quoted(ESERCIZIO_NOTICE_KINDS)});`;

// ─── Sonda ───────────────────────────────────────────────────────────

/** Gli indici della 0046, per nome (oltre alle chiavi primarie e ai vincoli UNIQUE). */
export const ESERCIZIO_INDEXES = [
  "use_case_agent_keys_use_case_idx",
  "use_case_agent_keys_replaces_idx",
  "use_case_agent_keys_workspace_idx",
  "use_case_agent_state_workspace_idx",
  "use_case_agent_settings_workspace_idx",
  "use_case_agent_runs_ref_unique",
  "use_case_agent_runs_case_idx",
  "use_case_agent_runs_received_idx",
  "use_case_agent_runs_workspace_idx",
  "use_case_agent_runs_key_idx",
  "use_case_agent_events_case_idx",
  "use_case_agent_events_workspace_idx",
  "use_case_alerts_open_unique",
  "use_case_alerts_case_idx",
  "use_case_alerts_workspace_idx",
  "use_case_judgments_case_idx",
  "use_case_judgments_created_idx",
  "use_case_judgments_workspace_idx",
] as const;

/** I vincoli con nome delle tabelle nuove (chiavi, CHECK e UNIQUE) e quello di `use_case_projects`. */
export const ESERCIZIO_NAMED_CONSTRAINTS: readonly string[] = Object.freeze([
  "use_case_agent_keys_hash_check",
  "use_case_agent_keys_prefix_check",
  "use_case_agent_keys_reason_check",
  "use_case_agent_keys_pkey",
  "use_case_agent_keys_hash_unique",
  "use_case_agent_keys_revoked_check",
  "use_case_agent_keys_revoked_by_check",
  "use_case_agent_keys_expiry_check",
  "use_case_agent_keys_replaces_check",
  "use_case_agent_state_step_check",
  "use_case_agent_state_requested_check",
  "use_case_agent_state_version_check",
  "use_case_agent_state_side_check",
  "use_case_agent_state_sample_check",
  "use_case_agent_state_cap_check",
  "use_case_agent_state_pkey",
  "use_case_agent_state_stopped_check",
  "use_case_agent_state_request_check",
  "use_case_agent_state_judges_check",
  "use_case_agent_settings_commit_check",
  "use_case_agent_settings_version_check",
  "use_case_agent_settings_source_check",
  "use_case_agent_settings_recipe_check",
  "use_case_agent_settings_profile_check",
  "use_case_agent_settings_fallback_check",
  "use_case_agent_settings_target_check",
  "use_case_agent_settings_trace_check",
  "use_case_agent_settings_pkey",
  "use_case_agent_settings_json_check",
  "use_case_agent_runs_ref_check",
  "use_case_agent_runs_outcome_check",
  "use_case_agent_runs_duration_check",
  "use_case_agent_runs_cost_usd_check",
  "use_case_agent_runs_cost_eur_check",
  "use_case_agent_runs_models_check",
  "use_case_agent_runs_tokens_in_check",
  "use_case_agent_runs_tokens_out_check",
  "use_case_agent_runs_trace_check",
  "use_case_agent_runs_release_check",
  "use_case_agent_runs_step_check",
  "use_case_agent_runs_rules_check",
  "use_case_agent_runs_units_check",
  "use_case_agent_runs_arm_check",
  "use_case_agent_runs_trial_role_check",
  "use_case_agent_runs_trial_model_check",
  "use_case_agent_runs_human_check",
  "use_case_agent_runs_pkey",
  "use_case_agent_runs_human_at_check",
  "use_case_agent_runs_trial_check",
  "use_case_agent_events_kind_check",
  "use_case_agent_events_from_check",
  "use_case_agent_events_to_check",
  "use_case_agent_events_side_check",
  "use_case_agent_events_measures_check",
  "use_case_agent_events_pkey",
  "use_case_agent_events_actor_check",
  "use_case_alerts_kind_check",
  "use_case_alerts_severity_check",
  "use_case_alerts_judge_key_check",
  "use_case_alerts_status_check",
  "use_case_alerts_closed_how_check",
  "use_case_alerts_occurrences_check",
  "use_case_alerts_facts_check",
  "use_case_alerts_pkey",
  "use_case_alerts_closed_check",
  "use_case_alerts_note_check",
  "use_case_alerts_judge_check",
  "use_case_judgments_ref_check",
  "use_case_judgments_judge_check",
  "use_case_judgments_criterion_check",
  "use_case_judgments_model_check",
  "use_case_judgments_cost_check",
  "use_case_judgments_release_check",
  "use_case_judgments_source_check",
  "use_case_judgments_pkey",
  "use_case_judgments_run_judge_unique",
  "use_case_judgments_agreement_check",
  ...RECIPE_PROJECT_CONSTRAINTS.map((c) => c.name),
]);

/** Il valore cercato nel testo del vincolo (`pg_get_constraintdef` lo scrive `'valore'::character varying`). */
const mentions = (value: string, oid: string) => `position('''${value}''' IN pg_get_constraintdef(${oid})) > 0`;

/**
 * Vera solo con tutto il DDL della 0046: le sette tabelle, i loro indici e vincoli con nome, le quattro colonne della ricetta
 * con il loro vincolo, le colonne aggiunte allo storico (`unread_by_agent`), la campanella con gli otto tipi nuovi. Per `ensureDbSchema()`, `esercizioStoreReady()` e il doctor
 * (`migrazione0046`). Finché è falsa `/api/agente/*` e `/api/ci/impostazioni` rispondono 503, la sezione «Esercizio» dice
 * «Non ancora disponibile» e nessuna lettura chiede le tabelle nuove.
 */
export const ESERCIZIO_PROBE_SQL = `(
  ${ESERCIZIO_TABLES.map((name) => `to_regclass('public.${name}') IS NOT NULL`).join("\n  AND ")}
  AND ${ESERCIZIO_INDEXES.map((name) => `to_regclass('public.${name}') IS NOT NULL`).join("\n  AND ")}
  AND (
    SELECT count(*) FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'use_case_projects' AND column_name IN (${quoted(RECIPE_PROJECT_COLUMNS)})
  ) = ${RECIPE_PROJECT_COLUMNS.length}
  AND (
    SELECT count(*) FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'use_case_agent_events' AND column_name IN (${quoted(EVENTS_ADDED_COLUMNS)})
  ) = ${EVENTS_ADDED_COLUMNS.length}
  AND (
    SELECT count(*) FROM pg_constraint
    WHERE conrelid IN (${[...ESERCIZIO_TABLES, "use_case_projects"].map((name) => `to_regclass('public.${name}')`).join(", ")})
      AND conname IN (${quoted(ESERCIZIO_NAMED_CONSTRAINTS)})
  ) = ${ESERCIZIO_NAMED_CONSTRAINTS.length}
  AND EXISTS (
    SELECT 1 FROM pg_constraint c
    WHERE c.conrelid = to_regclass('public.use_case_notifications') AND c.conname = '${NOTIFICATION_KINDS_CHECK_NAME}'
      AND ${ESERCIZIO_NOTICE_KINDS.map((kind) => mentions(kind, "c.oid")).join(" AND ")}
  )
)`;
