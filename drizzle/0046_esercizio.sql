-- Rilascio 8.3a «Esercizio» (docs/rilascio-8/RILASCIO-8.3-SPEC.md §4.2; il contratto in docs/rilascio-8/RILASCIO-8.3a-CONTRATTO.md).
-- Quando un agente della fabbrica lavora per un cliente: si ferma con un tocco, sale di autonomia un gradino alla volta con
-- l'ok dell'AI Board, dà l'allarme quando esce dalle soglie, viene giudicato a campione e i giudici li tarano le persone.
--
-- Questa migrazione aggiunge, prima le tabelle con le chiavi esterne:
--   - use_case_agent_keys: la chiave dell'agente di un caso (ub_run_…, A0), solo l'impronta SHA-256 e il prefisso da mostrare,
--     chi l'ha creata e quando, la revoca (a_mano, ruotata, esposta), l'ultimo uso, la catena delle rotazioni;
--   - use_case_agent_state: una riga per use case: acceso o fermo (da quando, da quale lato, perché), il gradino e da quando,
--     il gradino chiesto con data e nota, la versione dello stato, i giudici (accesi, campione, tetto al mese e l'ok del
--     titolare), l'ultima lettura dell'agente, l'ultimo battito, l'ultimo controllo degli allarmi;
--   - use_case_agent_settings: le impostazioni di agent.yaml di main (ricetta, profilo, gradini, soglie, allarmi, giudici,
--     benefici misurati, tracce), con il commit e la fonte;
--   - use_case_agent_runs: le sintesi delle esecuzioni (contratto 5), con l'id dell'esecuzione, il rilascio, il gradino, la
--     riserva, le regole scattate, le unità, il braccio della prova, e l'esito della persona e quando. 12 mesi;
--   - use_case_agent_events: lo storico, solo aggiunte (fermato, riacceso, gradino chiesto, approvato, modifica chiesta, sceso,
--     sceso da solo, allarme chiuso a mano, giudici). Chi ha agito serve solo a quella riga, mai per gruppi; se l'agente non
--     aveva mai letto lo stato (il modello 1.6.0 non lo legge), la riga lo dice: registrato, l'agente non lo vede (la colonna
--     unread_by_agent anche con ADD COLUMN IF NOT EXISTS, per un database di prova o di un ramo con la prima stesura);
--   - use_case_alerts: gli allarmi, uno aperto per caso, tipo e giudice. 24 mesi;
--   - use_case_judgments: un giudizio per esecuzione e giudice e il confronto con le persone. Nessuna colonna sulla persona;
-- poi use_case_projects.recipe_key, recipe_version, recipe_name, recipe_steps (la ricetta scelta, con la copia dei passi), con
-- il vincolo cercato per nome; per ultimo, sotto il lock della 0025, gli otto tipi nuovi della campanella (allarme,
-- agente_fermo, agente_acceso, gradino_pronto, gradino_chiesto, gradino_nuovo, gradino_modifica, prova_finita).
-- Solo aggiunte: nessun dato scritto, nessuna colonna cambiata, nessun CHECK più stretto. Il DDL uc (0018) non cambia. Il codice
-- di prima ignora tabelle, colonne e tipi nuovi. Tutto si cancella con lo use case (ON DELETE CASCADE).
-- Scritta a mano, idempotente. In produzione la applica il self-heal dell'app al primo avvio dopo il deploy (mai da
-- un'anteprima): gli stessi statement, nello stesso ordine, sono in src/lib/db/use-case-hub-esercizio-ddl.ts
-- (ensureDbSchema, dopo la 0044 e la 0045, ENSURE_VERSION 40). Solo come strada di riserva, a mano (mai drizzle-kit, mai db:push):
--   psql --no-psqlrc --single-transaction --set=ON_ERROR_STOP=1 -f drizzle/0046_esercizio.sql

SELECT set_config('lock_timeout', '3s', true);
SELECT pg_advisory_xact_lock(hashtext('unbundle:use-case-esercizio-ddl'));

DO $$ BEGIN
  IF to_regclass('public.use_case_projects') IS NULL OR to_regclass('public.use_case_notifications') IS NULL THEN
    RAISE EXCEPTION 'esercizio: mancano la 0030 o la 0024. Applica prima drizzle/0030_agent_factory.sql e drizzle/0024_use_case_referents.sql.';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS use_case_agent_keys (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  use_case_id uuid NOT NULL REFERENCES use_cases(id) ON DELETE CASCADE,
  token_hash char(64) NOT NULL CONSTRAINT use_case_agent_keys_hash_check CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  token_prefix varchar(16) NOT NULL CONSTRAINT use_case_agent_keys_prefix_check CHECK (token_prefix ~ '^ub_run_[A-Za-z0-9_-]{4}$'),
  replaces_key_id uuid REFERENCES use_case_agent_keys(id) ON DELETE SET NULL,
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  last_used_at timestamptz,
  revoked_at timestamptz,
  revoked_reason varchar(12) CONSTRAINT use_case_agent_keys_reason_check CHECK (revoked_reason IS NULL OR revoked_reason IN ('a_mano', 'ruotata', 'esposta')),
  revoked_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT use_case_agent_keys_pkey PRIMARY KEY (id),
  CONSTRAINT use_case_agent_keys_hash_unique UNIQUE (token_hash),
  CONSTRAINT use_case_agent_keys_revoked_check CHECK ((revoked_at IS NULL) = (revoked_reason IS NULL)),
  CONSTRAINT use_case_agent_keys_revoked_by_check CHECK (revoked_by_user_id IS NULL OR revoked_at IS NOT NULL),
  CONSTRAINT use_case_agent_keys_expiry_check CHECK (expires_at > created_at),
  CONSTRAINT use_case_agent_keys_replaces_check CHECK (replaces_key_id IS NULL OR replaces_key_id <> id)
);

CREATE INDEX IF NOT EXISTS use_case_agent_keys_use_case_idx ON use_case_agent_keys (use_case_id) WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS use_case_agent_keys_replaces_idx ON use_case_agent_keys (replaces_key_id) WHERE replaces_key_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS use_case_agent_keys_workspace_idx ON use_case_agent_keys (workspace_id);

CREATE TABLE IF NOT EXISTS use_case_agent_state (
  use_case_id uuid NOT NULL REFERENCES use_cases(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  active boolean NOT NULL DEFAULT true,
  step varchar(24) NOT NULL DEFAULT '0_ombra' CONSTRAINT use_case_agent_state_step_check CHECK (step IN ('0_ombra', '1_propone', '2_approva_una_persona', '3_da_solo_con_soglia', '4_da_solo')),
  step_since timestamptz NOT NULL DEFAULT now(),
  requested_step varchar(24) CONSTRAINT use_case_agent_state_requested_check CHECK (requested_step IS NULL OR requested_step IN ('0_ombra', '1_propone', '2_approva_una_persona', '3_da_solo_con_soglia', '4_da_solo')),
  requested_at timestamptz,
  requested_note varchar(500),
  version integer NOT NULL DEFAULT 1 CONSTRAINT use_case_agent_state_version_check CHECK (version >= 1),
  stopped_at timestamptz,
  stopped_side varchar(8) CONSTRAINT use_case_agent_state_side_check CHECK (stopped_side IS NULL OR stopped_side IN ('team', 'cliente', 'unbundle')),
  stopped_note varchar(300),
  judges_on boolean NOT NULL DEFAULT false,
  judges_sample numeric(4,3) NOT NULL DEFAULT 0.05 CONSTRAINT use_case_agent_state_sample_check CHECK (judges_sample > 0 AND judges_sample <= 1),
  judges_cap_usd numeric(10,2) CONSTRAINT use_case_agent_state_cap_check CHECK (judges_cap_usd IS NULL OR judges_cap_usd > 0),
  judges_cap_note varchar(300),
  last_read_at timestamptz,
  last_heartbeat_at timestamptz,
  heartbeat_release varchar(40),
  last_check_at timestamptz,
  ready_notified_step varchar(24),
  trial_notified varchar(121),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT use_case_agent_state_pkey PRIMARY KEY (use_case_id),
  CONSTRAINT use_case_agent_state_stopped_check CHECK (active = (stopped_at IS NULL) AND (stopped_at IS NULL) = (stopped_side IS NULL)),
  CONSTRAINT use_case_agent_state_request_check CHECK ((requested_step IS NULL) = (requested_at IS NULL)),
  CONSTRAINT use_case_agent_state_judges_check CHECK (NOT judges_on OR judges_cap_usd IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS use_case_agent_state_workspace_idx ON use_case_agent_state (workspace_id);

CREATE TABLE IF NOT EXISTS use_case_agent_settings (
  use_case_id uuid NOT NULL REFERENCES use_cases(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  commit_sha char(40) NOT NULL CONSTRAINT use_case_agent_settings_commit_check CHECK (commit_sha ~ '^[0-9a-f]{40}$'),
  template_version varchar(20) CONSTRAINT use_case_agent_settings_version_check CHECK (template_version IS NULL OR template_version ~ '^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$'),
  source varchar(3) NOT NULL CONSTRAINT use_case_agent_settings_source_check CHECK (source IN ('ci', 'cli')),
  recipe varchar(80) CONSTRAINT use_case_agent_settings_recipe_check CHECK (recipe IS NULL OR recipe ~ '^[a-z][a-z0-9-]{0,39}@[1-9][0-9]{0,2}$'),
  profile varchar(12) CONSTRAINT use_case_agent_settings_profile_check CHECK (profile IS NULL OR profile IN ('codice', 'langgraph', 'agent_sdk', 'cowork', 'n8n')),
  fallback_step varchar(24) CONSTRAINT use_case_agent_settings_fallback_check CHECK (fallback_step IS NULL OR fallback_step IN ('0_ombra', '1_propone', '2_approva_una_persona', '3_da_solo_con_soglia', '4_da_solo')),
  target_step varchar(24) CONSTRAINT use_case_agent_settings_target_check CHECK (target_step IS NULL OR target_step IN ('0_ombra', '1_propone', '2_approva_una_persona', '3_da_solo_con_soglia', '4_da_solo')),
  limits varchar(300),
  step_thresholds jsonb NOT NULL DEFAULT '{}'::jsonb,
  alert_thresholds jsonb NOT NULL DEFAULT '{}'::jsonb,
  judges jsonb NOT NULL DEFAULT '[]'::jsonb,
  benefits jsonb NOT NULL DEFAULT '[]'::jsonb,
  trace_base varchar(200) CONSTRAINT use_case_agent_settings_trace_check CHECK (trace_base IS NULL OR trace_base ~ '^https://'),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT use_case_agent_settings_pkey PRIMARY KEY (use_case_id),
  CONSTRAINT use_case_agent_settings_json_check CHECK (jsonb_typeof(step_thresholds) = 'object' AND jsonb_typeof(alert_thresholds) = 'object'
    AND jsonb_typeof(judges) = 'array' AND jsonb_array_length(judges) <= 20 AND jsonb_typeof(benefits) = 'array' AND jsonb_array_length(benefits) <= 20)
);

CREATE INDEX IF NOT EXISTS use_case_agent_settings_workspace_idx ON use_case_agent_settings (workspace_id);

CREATE TABLE IF NOT EXISTS use_case_agent_runs (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  use_case_id uuid NOT NULL REFERENCES use_cases(id) ON DELETE CASCADE,
  key_id uuid REFERENCES use_case_agent_keys(id) ON DELETE SET NULL,
  run_ref varchar(64) CONSTRAINT use_case_agent_runs_ref_check CHECK (run_ref IS NULL OR run_ref ~ '^[A-Za-z0-9_-]{8,64}$'),
  outcome varchar(24) NOT NULL CONSTRAINT use_case_agent_runs_outcome_check CHECK (outcome IN ('fatto', 'passato_a_una_persona', 'fermo', 'errore')),
  case_version varchar(20),
  duration_ms integer NOT NULL CONSTRAINT use_case_agent_runs_duration_check CHECK (duration_ms BETWEEN 0 AND 86400000),
  cost_usd numeric(14,6) CONSTRAINT use_case_agent_runs_cost_usd_check CHECK (cost_usd IS NULL OR cost_usd BETWEEN 0 AND 10000),
  cost_eur numeric(14,6) CONSTRAINT use_case_agent_runs_cost_eur_check CHECK (cost_eur IS NULL OR cost_eur BETWEEN 0 AND 10000),
  models jsonb NOT NULL DEFAULT '{}'::jsonb CONSTRAINT use_case_agent_runs_models_check CHECK (jsonb_typeof(models) = 'object'),
  tokens_in bigint NOT NULL DEFAULT 0 CONSTRAINT use_case_agent_runs_tokens_in_check CHECK (tokens_in BETWEEN 0 AND 100000000),
  tokens_out bigint NOT NULL DEFAULT 0 CONSTRAINT use_case_agent_runs_tokens_out_check CHECK (tokens_out BETWEEN 0 AND 100000000),
  trace_ref varchar(64) CONSTRAINT use_case_agent_runs_trace_check CHECK (trace_ref IS NULL OR trace_ref ~ '^[A-Za-z0-9_-]{1,64}$'),
  release_ref varchar(40) CONSTRAINT use_case_agent_runs_release_check CHECK (release_ref IS NULL OR release_ref ~ '^[0-9a-f]{7,40}$'),
  step varchar(24) CONSTRAINT use_case_agent_runs_step_check CHECK (step IS NULL OR step IN ('0_ombra', '1_propone', '2_approva_una_persona', '3_da_solo_con_soglia', '4_da_solo')),
  fallback_used boolean,
  rules_fired smallint CONSTRAINT use_case_agent_runs_rules_check CHECK (rules_fired IS NULL OR rules_fired BETWEEN 0 AND 100),
  units integer CONSTRAINT use_case_agent_runs_units_check CHECK (units IS NULL OR units BETWEEN 0 AND 1000000),
  arm varchar(5) CONSTRAINT use_case_agent_runs_arm_check CHECK (arm IS NULL OR arm IN ('base', 'prova')),
  trial_role varchar(40) CONSTRAINT use_case_agent_runs_trial_role_check CHECK (trial_role IS NULL OR trial_role ~ '^[a-z][a-z0-9_-]{0,39}$'),
  trial_model varchar(80) CONSTRAINT use_case_agent_runs_trial_model_check CHECK (trial_model IS NULL OR trial_model ~ '^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,79}$'),
  human_outcome varchar(10) CONSTRAINT use_case_agent_runs_human_check CHECK (human_outcome IS NULL OR human_outcome IN ('accettata', 'corretta', 'rifiutata', 'uguale', 'diversa')),
  human_outcome_at timestamptz,
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT use_case_agent_runs_pkey PRIMARY KEY (id),
  CONSTRAINT use_case_agent_runs_human_at_check CHECK ((human_outcome IS NULL) = (human_outcome_at IS NULL)),
  CONSTRAINT use_case_agent_runs_trial_check CHECK ((trial_role IS NULL) = (trial_model IS NULL) AND (arm IS NULL OR trial_role IS NOT NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS use_case_agent_runs_ref_unique ON use_case_agent_runs (use_case_id, run_ref) WHERE run_ref IS NOT NULL;

CREATE INDEX IF NOT EXISTS use_case_agent_runs_case_idx ON use_case_agent_runs (use_case_id, occurred_at DESC);

CREATE INDEX IF NOT EXISTS use_case_agent_runs_received_idx ON use_case_agent_runs (received_at);

CREATE INDEX IF NOT EXISTS use_case_agent_runs_workspace_idx ON use_case_agent_runs (workspace_id);

CREATE INDEX IF NOT EXISTS use_case_agent_runs_key_idx ON use_case_agent_runs (key_id) WHERE key_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS use_case_agent_events (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  use_case_id uuid NOT NULL REFERENCES use_cases(id) ON DELETE CASCADE,
  kind varchar(16) NOT NULL CONSTRAINT use_case_agent_events_kind_check CHECK (kind IN ('fermato', 'riacceso', 'chiesto', 'approvato', 'modifica', 'sceso', 'sceso_da_solo', 'allarme_chiuso', 'giudici')),
  from_step varchar(24) CONSTRAINT use_case_agent_events_from_check CHECK (from_step IS NULL OR from_step IN ('0_ombra', '1_propone', '2_approva_una_persona', '3_da_solo_con_soglia', '4_da_solo')),
  to_step varchar(24) CONSTRAINT use_case_agent_events_to_check CHECK (to_step IS NULL OR to_step IN ('0_ombra', '1_propone', '2_approva_una_persona', '3_da_solo_con_soglia', '4_da_solo')),
  side varchar(8) NOT NULL CONSTRAINT use_case_agent_events_side_check CHECK (side IN ('team', 'cliente', 'unbundle')),
  note varchar(500),
  measures jsonb CONSTRAINT use_case_agent_events_measures_check CHECK (measures IS NULL OR jsonb_typeof(measures) = 'object'),
  alert_id uuid,
  actor_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  unread_by_agent boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT use_case_agent_events_pkey PRIMARY KEY (id),
  CONSTRAINT use_case_agent_events_actor_check CHECK (side <> 'unbundle' OR actor_user_id IS NULL)
);

ALTER TABLE use_case_agent_events ADD COLUMN IF NOT EXISTS unread_by_agent boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS use_case_agent_events_case_idx ON use_case_agent_events (use_case_id, created_at DESC);

CREATE INDEX IF NOT EXISTS use_case_agent_events_workspace_idx ON use_case_agent_events (workspace_id);

CREATE TABLE IF NOT EXISTS use_case_alerts (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  use_case_id uuid NOT NULL REFERENCES use_cases(id) ON DELETE CASCADE,
  kind varchar(16) NOT NULL CONSTRAINT use_case_alerts_kind_check CHECK (kind IN ('errori', 'silenzio', 'poco_lavoro', 'giudice_critico', 'dopo_rilascio', 'accordo', 'giudice', 'costo', 'lentezza', 'riserva')),
  severity varchar(12) NOT NULL CONSTRAINT use_case_alerts_severity_check CHECK (severity IN ('critico', 'da_guardare')),
  judge varchar(40) CONSTRAINT use_case_alerts_judge_key_check CHECK (judge IS NULL OR judge ~ '^[a-z][a-z0-9_]{0,39}$'),
  status varchar(8) NOT NULL DEFAULT 'aperto' CONSTRAINT use_case_alerts_status_check CHECK (status IN ('aperto', 'chiuso')),
  opened_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  closed_how varchar(10) CONSTRAINT use_case_alerts_closed_how_check CHECK (closed_how IS NULL OR closed_how IN ('rientrato', 'a_mano')),
  close_note varchar(500),
  occurrences integer NOT NULL DEFAULT 1 CONSTRAINT use_case_alerts_occurrences_check CHECK (occurrences >= 1),
  facts jsonb NOT NULL DEFAULT '{}'::jsonb CONSTRAINT use_case_alerts_facts_check CHECK (jsonb_typeof(facts) = 'object'),
  CONSTRAINT use_case_alerts_pkey PRIMARY KEY (id),
  CONSTRAINT use_case_alerts_closed_check CHECK ((status = 'chiuso') = (closed_at IS NOT NULL) AND (closed_at IS NULL) = (closed_how IS NULL)),
  CONSTRAINT use_case_alerts_note_check CHECK (closed_how IS DISTINCT FROM 'a_mano' OR close_note IS NOT NULL),
  CONSTRAINT use_case_alerts_judge_check CHECK ((kind IN ('giudice_critico', 'giudice')) = (judge IS NOT NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS use_case_alerts_open_unique ON use_case_alerts (use_case_id, kind, coalesce(judge, '')) WHERE status = 'aperto';

CREATE INDEX IF NOT EXISTS use_case_alerts_case_idx ON use_case_alerts (use_case_id, opened_at DESC);

CREATE INDEX IF NOT EXISTS use_case_alerts_workspace_idx ON use_case_alerts (workspace_id);

CREATE TABLE IF NOT EXISTS use_case_judgments (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  use_case_id uuid NOT NULL REFERENCES use_cases(id) ON DELETE CASCADE,
  run_ref varchar(64) NOT NULL CONSTRAINT use_case_judgments_ref_check CHECK (run_ref ~ '^[A-Za-z0-9_-]{8,64}$'),
  judge varchar(40) NOT NULL CONSTRAINT use_case_judgments_judge_check CHECK (judge ~ '^[a-z][a-z0-9_]{0,39}$'),
  passed boolean NOT NULL,
  criterion varchar(60) CONSTRAINT use_case_judgments_criterion_check CHECK (criterion IS NULL OR criterion ~ '^[a-z][a-z0-9_]{0,59}$'),
  model varchar(80) NOT NULL CONSTRAINT use_case_judgments_model_check CHECK (model ~ '^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,79}$'),
  cost_usd numeric(12,6) NOT NULL DEFAULT 0 CONSTRAINT use_case_judgments_cost_check CHECK (cost_usd BETWEEN 0 AND 10000),
  release_ref varchar(40) CONSTRAINT use_case_judgments_release_check CHECK (release_ref IS NULL OR release_ref ~ '^[0-9a-f]{7,40}$'),
  agrees boolean,
  agreement_source varchar(10) CONSTRAINT use_case_judgments_source_check CHECK (agreement_source IS NULL OR agreement_source IN ('esito', 'revisione')),
  agreement_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT use_case_judgments_pkey PRIMARY KEY (id),
  CONSTRAINT use_case_judgments_run_judge_unique UNIQUE (use_case_id, run_ref, judge),
  CONSTRAINT use_case_judgments_agreement_check CHECK ((agrees IS NULL) = (agreement_source IS NULL) AND (agrees IS NULL) = (agreement_at IS NULL))
);

CREATE INDEX IF NOT EXISTS use_case_judgments_case_idx ON use_case_judgments (use_case_id, judge, created_at DESC);

CREATE INDEX IF NOT EXISTS use_case_judgments_created_idx ON use_case_judgments (created_at);

CREATE INDEX IF NOT EXISTS use_case_judgments_workspace_idx ON use_case_judgments (workspace_id);

ALTER TABLE use_case_projects ADD COLUMN IF NOT EXISTS recipe_key varchar(40);

ALTER TABLE use_case_projects ADD COLUMN IF NOT EXISTS recipe_version integer;

ALTER TABLE use_case_projects ADD COLUMN IF NOT EXISTS recipe_name varchar(120);

ALTER TABLE use_case_projects ADD COLUMN IF NOT EXISTS recipe_steps jsonb;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.use_case_projects'::regclass AND conname = 'use_case_projects_recipe_check') THEN
    ALTER TABLE use_case_projects ADD CONSTRAINT use_case_projects_recipe_check CHECK ((recipe_key IS NULL) = (recipe_version IS NULL) AND (recipe_key IS NULL) = (recipe_name IS NULL) AND (recipe_key IS NULL) = (recipe_steps IS NULL)
      AND (recipe_key IS NULL OR recipe_key ~ '^[a-z][a-z0-9-]{0,39}$') AND (recipe_version IS NULL OR recipe_version BETWEEN 1 AND 999)
      AND (recipe_steps IS NULL OR (jsonb_typeof(recipe_steps) = 'array' AND jsonb_array_length(recipe_steps) <= 20)));
  END IF;
END $$;

SELECT pg_advisory_xact_lock(hashtext('unbundle:use-case-alerts-ddl'));

DO $$
DECLARE
  wanted text[] := ARRAY['risposte', 'documenti', 'senza_risposta', 'complete', 'pronto', 'fornitori', 'domanda', 'da_rivedere', 'progetto_appr', 'strumento_nuovo', 'pacchetto_nuovo', 'progetto_ok', 'modifica_chiesta', 'ok_decaduto', 'domanda_agente', 'compito_chiesto', 'compito_passato', 'compito_fermo', 'compiti_pronti', 'pr_da_rivedere', 'compito_proposto', 'banco_consiglio', 'evals_in_calo', 'contesto_nuovo', 'dalla_call', 'allarme', 'agente_fermo', 'agente_acceso', 'gradino_pronto', 'gradino_chiesto', 'gradino_nuovo', 'gradino_modifica', 'prova_finita']::text[];
  current_def text;
  current_valid boolean;
  allowed text[];
BEGIN
  -- Mai in coda dietro una transazione lunga: ogni lock aspetta al massimo 3s, poi ci si ferma.
  PERFORM set_config('lock_timeout', '3s', true);
  SELECT pg_get_constraintdef(c.oid), c.convalidated INTO current_def, current_valid
    FROM pg_constraint c
   WHERE c.conrelid = 'public.use_case_notifications'::regclass AND c.conname = 'use_case_notifications_kind_check';
  -- Mai restringere: ai tipi voluti seguono quelli che il vincolo di adesso ammette già.
  allowed := wanted || coalesce((
    SELECT array_agg(found.name ORDER BY found.first_at)
      FROM (SELECT r.m[1] AS name, min(r.n) AS first_at
              FROM regexp_matches(coalesce(current_def, ''), '''([a-z0-9_]+)''::', 'g') WITH ORDINALITY AS r(m, n)
             GROUP BY r.m[1]) AS found
     WHERE found.name <> ALL (wanted)
  ), '{}'::text[]);
  IF current_def IS NULL
     OR EXISTS (SELECT 1 FROM unnest(wanted) AS w(name) WHERE position(quote_literal(w.name) || '::' IN current_def) = 0) THEN
    ALTER TABLE use_case_notifications DROP CONSTRAINT IF EXISTS use_case_notifications_kind_check;
    EXECUTE 'ALTER TABLE use_case_notifications ADD CONSTRAINT use_case_notifications_kind_check CHECK (kind IN ('
      || (SELECT string_agg(quote_literal(a.name), ', ' ORDER BY a.n) FROM unnest(allowed) WITH ORDINALITY AS a(name, n))
      || ')) NOT VALID';
    current_valid := false;
  END IF;
  IF NOT current_valid THEN
    IF EXISTS (SELECT 1 FROM use_case_notifications n WHERE NOT (n.kind = ANY (allowed))) THEN
      RAISE WARNING 'use_case_notifications: righe con tipi fuori elenco, use_case_notifications_kind_check resta NOT VALID (vale per le righe nuove).';
    ELSE
      ALTER TABLE use_case_notifications VALIDATE CONSTRAINT use_case_notifications_kind_check;
    END IF;
  END IF;
END $$;
