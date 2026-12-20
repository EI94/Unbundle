-- Rilascio 8.3b «Valore e ricette» (docs/rilascio-8/RILASCIO-8.3-SPEC.md §2.6, §2.7, §3, §4.3; il contratto dei pacchetti
-- B2-B5 in docs/rilascio-8/RILASCIO-8.3b-CONTRATTO.md). Ogni mese l'agente porta al «Programma» il valore misurato,
-- confermato dal referente; le ricette fanno costare il secondo caso meno del primo; le proposte di miglioramento le rivede
-- una persona di Lateral Space.
--
-- Questa migrazione aggiunge, prima le tabelle con le chiavi esterne:
--   - use_case_value_measures: la misura del mese, una riga per use case, mese (AAAA-MM) e beneficio: il tipo (ore o euro),
--     il lavoro fatto da solo e controllato (dalle esecuzioni), i minuti di prima (e il giorno in cui il referente li ha
--     confermati) e di adesso, il costo orario, il valore, lo stato (proposta, confermata, corretta, non_so, senza_risposta),
--     le risposte, la richiesta al referente che la porta (ON DELETE SET NULL) e quando. Accanto alla richiesta, come la
--     conferma dell'impatto della 5.1 (0026): le tabelle del referente non cambiano. Mai chi ha risposto;
--   - factory_improvements: le proposte di miglioramento e le ricette nuove, una per PR (il repository in minuscolo, come lo
--     cercano le letture): repository, numero, che cosa propone, dove tocca (caso, famiglia, modello), workspace e use case
--     quando ci sono, stato e date, l'avviso dopo 5 giorni lavorativi. Nessuna colonna sulla persona;
-- poi program_settings.usd_eur_rate (il cambio da USD a euro che scrive solo Lateral Space), con il vincolo cercato per
-- nome; per ultimo, sotto il lock della 0025, i tre tipi nuovi della campanella (misura, miglioramento, misura_non_so).
-- Solo aggiunte: nessun dato scritto, nessuna colonna cambiata, nessun CHECK più stretto. Il codice di prima ignora tabelle,
-- colonne e tipi nuovi. Tutto si cancella con lo use case e con il workspace (ON DELETE CASCADE).
-- Scritta a mano, idempotente. In produzione la applica il self-heal dell'app al primo avvio dopo il deploy (mai da
-- un'anteprima): gli stessi statement, nello stesso ordine, sono in src/lib/db/use-case-hub-valore-ddl.ts
-- (ensureDbSchema, dopo la 0045, ENSURE_VERSION 40). Solo come strada di riserva, a mano (mai drizzle-kit, mai db:push):
--   psql --no-psqlrc --single-transaction --set=ON_ERROR_STOP=1 -f drizzle/0046_valore_e_ricette.sql

SELECT set_config('lock_timeout', '3s', true);
SELECT pg_advisory_xact_lock(hashtext('unbundle:use-case-valore-ddl'));

DO $$ BEGIN
  IF to_regclass('public.use_case_agent_runs') IS NULL OR to_regclass('public.program_settings') IS NULL OR to_regclass('public.use_case_referent_requests') IS NULL OR to_regclass('public.use_case_notifications') IS NULL THEN
    RAISE EXCEPTION 'valore: mancano la 0045, la 0029 o la 0024. Applica prima drizzle/0045_esercizio.sql (e prima ancora drizzle/0029_program.sql e drizzle/0024_use_case_referents.sql).';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS use_case_value_measures (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  use_case_id uuid NOT NULL REFERENCES use_cases(id) ON DELETE CASCADE,
  month varchar(7) NOT NULL CONSTRAINT use_case_value_measures_month_check CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  benefit_key varchar(40) NOT NULL CONSTRAINT use_case_value_measures_benefit_check CHECK (benefit_key ~ '^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$'),
  kind varchar(4) NOT NULL CONSTRAINT use_case_value_measures_kind_check CHECK (kind IN ('ore', 'euro')),
  status varchar(14) NOT NULL DEFAULT 'proposta' CONSTRAINT use_case_value_measures_status_check CHECK (status IN ('proposta', 'confermata', 'corretta', 'non_so', 'senza_risposta')),
  work_alone integer CONSTRAINT use_case_value_measures_work_alone_check CHECK (work_alone IS NULL OR work_alone BETWEEN 0 AND 100000000),
  work_checked integer CONSTRAINT use_case_value_measures_work_checked_check CHECK (work_checked IS NULL OR work_checked BETWEEN 0 AND 100000000),
  minutes_before numeric(10,2) CONSTRAINT use_case_value_measures_minutes_before_check CHECK (minutes_before IS NULL OR minutes_before BETWEEN 0 AND 100000),
  minutes_before_on date,
  minutes_now numeric(10,2) CONSTRAINT use_case_value_measures_minutes_now_check CHECK (minutes_now IS NULL OR minutes_now BETWEEN 0 AND 100000),
  hourly_cost_eur numeric(10,2) CONSTRAINT use_case_value_measures_hourly_check CHECK (hourly_cost_eur IS NULL OR hourly_cost_eur BETWEEN 0 AND 10000),
  value_eur numeric(14,2) CONSTRAINT use_case_value_measures_value_check CHECK (value_eur IS NULL OR value_eur BETWEEN 0 AND 1000000000),
  answer_work integer CONSTRAINT use_case_value_measures_answer_work_check CHECK (answer_work IS NULL OR answer_work BETWEEN 0 AND 100000000),
  answer_minutes_now numeric(10,2) CONSTRAINT use_case_value_measures_answer_minutes_check CHECK (answer_minutes_now IS NULL OR answer_minutes_now BETWEEN 0 AND 100000),
  answer_eur numeric(14,2) CONSTRAINT use_case_value_measures_answer_eur_check CHECK (answer_eur IS NULL OR answer_eur BETWEEN 0 AND 1000000000),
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
  CONSTRAINT use_case_value_measures_answered_check CHECK ((status IN ('confermata', 'corretta', 'non_so')) = (answered_at IS NOT NULL)),
  CONSTRAINT use_case_value_measures_answers_check CHECK (status IN ('confermata', 'corretta') OR (answer_work IS NULL AND answer_minutes_now IS NULL AND answer_eur IS NULL)),
  CONSTRAINT use_case_value_measures_corrected_check CHECK (status <> 'corretta' OR answer_work IS NOT NULL OR answer_minutes_now IS NOT NULL OR answer_eur IS NOT NULL),
  CONSTRAINT use_case_value_measures_confirmed_check CHECK (status NOT IN ('confermata', 'corretta') OR (value_eur IS NOT NULL AND (kind = 'ore' OR answer_eur IS NOT NULL)))
);

CREATE INDEX IF NOT EXISTS use_case_value_measures_workspace_idx ON use_case_value_measures (workspace_id);

CREATE INDEX IF NOT EXISTS use_case_value_measures_request_idx ON use_case_value_measures (request_id) WHERE request_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS factory_improvements (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  kind varchar(13) NOT NULL DEFAULT 'miglioramento' CONSTRAINT factory_improvements_kind_check CHECK (kind IN ('miglioramento', 'ricetta')),
  scope varchar(8) NOT NULL CONSTRAINT factory_improvements_scope_check CHECK (scope IN ('caso', 'famiglia', 'modello')),
  workspace_id uuid REFERENCES workspaces(id) ON DELETE CASCADE,
  use_case_id uuid REFERENCES use_cases(id) ON DELETE CASCADE,
  repo varchar(140) NOT NULL CONSTRAINT factory_improvements_repo_check CHECK (repo ~ '^[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9._-]{1,100}$'),
  number integer NOT NULL CONSTRAINT factory_improvements_number_check CHECK (number BETWEEN 1 AND 999999999),
  recipe_key varchar(40) CONSTRAINT factory_improvements_recipe_key_check CHECK (recipe_key IS NULL OR recipe_key ~ '^[a-z][a-z0-9-]{0,39}$'),
  state varchar(8) NOT NULL DEFAULT 'aperta' CONSTRAINT factory_improvements_state_check CHECK (state IN ('aperta', 'unita', 'chiusa')),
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
);

CREATE UNIQUE INDEX IF NOT EXISTS factory_improvements_client_pr_unique ON factory_improvements (workspace_id, lower(repo), number) WHERE workspace_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS factory_improvements_model_pr_unique ON factory_improvements (lower(repo), number) WHERE workspace_id IS NULL;

CREATE INDEX IF NOT EXISTS factory_improvements_workspace_idx ON factory_improvements (workspace_id, opened_at DESC) WHERE workspace_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS factory_improvements_use_case_idx ON factory_improvements (use_case_id) WHERE use_case_id IS NOT NULL;

ALTER TABLE program_settings ADD COLUMN IF NOT EXISTS usd_eur_rate numeric(10,6);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.program_settings'::regclass AND conname = 'program_settings_usd_eur_rate_check') THEN
    ALTER TABLE program_settings ADD CONSTRAINT program_settings_usd_eur_rate_check CHECK (usd_eur_rate IS NULL OR (usd_eur_rate > 0 AND usd_eur_rate <= 10));
  END IF;
END $$;

SELECT pg_advisory_xact_lock(hashtext('unbundle:use-case-alerts-ddl'));

DO $$
DECLARE
  wanted text[] := ARRAY['risposte', 'documenti', 'senza_risposta', 'complete', 'pronto', 'fornitori', 'domanda', 'da_rivedere', 'progetto_appr', 'strumento_nuovo', 'pacchetto_nuovo', 'progetto_ok', 'modifica_chiesta', 'ok_decaduto', 'domanda_agente', 'compito_chiesto', 'compito_passato', 'compito_fermo', 'compiti_pronti', 'pr_da_rivedere', 'compito_proposto', 'banco_consiglio', 'evals_in_calo', 'contesto_nuovo', 'dalla_call', 'allarme', 'agente_fermo', 'agente_acceso', 'gradino_pronto', 'gradino_chiesto', 'gradino_nuovo', 'gradino_modifica', 'prova_finita', 'misura', 'miglioramento', 'misura_non_so']::text[];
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
