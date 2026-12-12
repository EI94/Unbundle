import { sql } from "drizzle-orm";
import { db } from ".";
import { UC_DDL, UC_PROBE_SQL } from "../uc/ddl.ts";
import { CONNECTOR_DDL, CONNECTOR_PROBE_SQL } from "./connector-ddl.ts";
import { USE_CASE_HUB_DDL, USE_CASE_HUB_PROBE_SQL } from "./use-case-hub-ddl.ts";
import { USE_CASE_VALUE_DDL, USE_CASE_VALUE_PROBE_SQL } from "./use-case-hub-value-ddl.ts";
import { USE_CASE_HISTORY_DDL, USE_CASE_HISTORY_PROBE_SQL } from "./use-case-hub-history-ddl.ts";
import { USE_CASE_REFERENTS_DDL, USE_CASE_REFERENTS_PROBE_SQL } from "./use-case-hub-referents-ddl.ts";
import { USE_CASE_ALERTS_DDL, USE_CASE_ALERTS_PROBE_SQL } from "./use-case-hub-alerts-ddl.ts";
import { USE_CASE_REFERENT_CHECK_DDL, USE_CASE_REFERENT_CHECK_PROBE_SQL } from "./use-case-hub-referent-check-ddl.ts";
import { USE_CASE_REFERENT_BENEFITS_DDL, USE_CASE_REFERENT_BENEFITS_PROBE_SQL } from "./use-case-hub-referent-benefits-ddl.ts";
import { USE_CASE_REFERENT_THREAD_DDL, USE_CASE_REFERENT_THREAD_PROBE_SQL } from "./use-case-hub-referent-thread-ddl.ts";
import { PROGRAM_DDL, PROGRAM_PROBE_SQL } from "./use-case-hub-program-ddl.ts";
import { FACTORY_DDL, FACTORY_PROBE_SQL } from "./use-case-hub-factory-ddl.ts";
import { CLI_DDL, CLI_PROBE_SQL } from "./use-case-hub-cli-ddl.ts";
import { TASKS_DDL, TASKS_PROBE_SQL } from "./use-case-hub-tasks-ddl.ts";
import { GITHUB_DDL, GITHUB_PROBE_SQL } from "./use-case-hub-github-ddl.ts";
import { PROPOSALS_DDL, PROPOSALS_PROBE_SQL } from "./use-case-hub-proposals-ddl.ts";
import { WORKSPACE_TEAM_DDL, WORKSPACE_TEAM_PROBE_SQL } from "./use-case-hub-team-ddl.ts";
import { EVALS_DDL, EVALS_PROBE_SQL } from "./use-case-hub-evals-ddl.ts";
import { EXTERNAL_BUILDERS_DDL, EXTERNAL_BUILDERS_PROBE_SQL } from "./use-case-hub-builders-ddl.ts";
import { CONTEXT_DDL, CONTEXT_PROBE_SQL } from "./context-ddl.ts";
import { MAPPING_BOARD_DDL, MAPPING_BOARD_PROBE_SQL } from "./mapping-board-ddl.ts";
import { TEMPLATE_FILES_ADVISORY_LOCK, TEMPLATE_FILES_DDL, TEMPLATE_FILES_PROBE_SQL } from "./use-case-hub-template-files-ddl.ts";
import { CONTEXT_WORK_ADVISORY_LOCK, CONTEXT_WORK_DDL, CONTEXT_WORK_PROBE_SQL } from "./context-work-ddl.ts";
import { CI_KEYS_ADVISORY_LOCK, CI_KEYS_DDL, CI_KEYS_PROBE_SQL } from "./use-case-hub-ci-keys-ddl.ts";
import { CASE_ONLY_ADVISORY_LOCK, CASE_ONLY_DDL, CASE_ONLY_PROBE_SQL } from "./use-case-hub-case-only-ddl.ts";
import { AIR_EMAIL_ADVISORY_LOCK, AIR_EMAIL_DDL, AIR_EMAIL_PROBE_SQL } from "./ai-readiness-email-ddl.ts";
import { ESERCIZIO_ADVISORY_LOCK, ESERCIZIO_DDL, ESERCIZIO_PROBE_SQL } from "./use-case-hub-esercizio-ddl.ts";
import { VALORE_ADVISORY_LOCK, VALORE_DDL, VALORE_PROBE_SQL } from "./use-case-hub-valore-ddl.ts";

/**
 * Self-heal dello schema.
 *
 * In alcuni ambienti (es. progetti Vercel "gemelli" o DB fork dove non è stato
 * eseguito `drizzle-kit migrate`) mancano colonne/tabelle introdotte dalle
 * ultime migration (portfolio, ranking custom, notifiche).
 *
 * In quel caso Drizzle — che fa SELECT esplicito su tutte le colonne della
 * schema TS — lancia `column ... does not exist` e Next restituisce 500.
 *
 * Qui eseguiamo, **una sola volta per processo**, un set di statement
 * idempotenti (`IF NOT EXISTS`) che portano il DB in linea con lo schema TS.
 *
 * Nessun dato viene modificato: è puro catch-up strutturale. Le vere
 * migrazioni `drizzle/*.sql` restano la source of truth in CI.
 */

/** Incrementa ad ogni modifica a `runOnce`: così i worker warm ri-eseguono il catch-up. */
const ENSURE_VERSION = 40;

let ensurePromise: Promise<void> | null = null;
let ensureVersionApplied = 0;

async function runOnce(): Promise<void> {
  // Enum portfolio_review_status (creata dalla migration 0003) ─────────────
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."portfolio_review_status" AS ENUM (
        'needs_inputs', 'in_review', 'scored', 'archived'
      );
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `);

  // workspaces: ESG, team name, whatsapp webhook ───────────────────────────
  await db.execute(sql`
    ALTER TABLE "workspaces"
      ADD COLUMN IF NOT EXISTS "esg_enabled" boolean NOT NULL DEFAULT false;
  `);
  await db.execute(sql`
    ALTER TABLE "workspaces"
      ADD COLUMN IF NOT EXISTS "ai_transformation_team_name" varchar(255);
  `);
  await db.execute(sql`
    ALTER TABLE "workspaces"
      ADD COLUMN IF NOT EXISTS "whatsapp_webhook_url" varchar(1000);
  `);
  await db.execute(sql`
    ALTER TABLE "workspaces"
      ADD COLUMN IF NOT EXISTS "portfolio_share_epoch" integer NOT NULL DEFAULT 0;
  `);
  await db.execute(sql`
    ALTER TABLE "workspaces"
      ADD COLUMN IF NOT EXISTS "unit_terminology" jsonb;
  `);

  // workspace collaboration: accesso workspace-specifico e link invito ────
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "workspace_memberships" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "workspace_id" uuid NOT NULL
        REFERENCES "workspaces"("id") ON DELETE CASCADE,
      "user_id" uuid NOT NULL
        REFERENCES "users"("id") ON DELETE CASCADE,
      "role" "member_role" NOT NULL DEFAULT 'contributor',
      "source" varchar(50) NOT NULL DEFAULT 'direct',
      "invited_by_user_id" uuid
        REFERENCES "users"("id") ON DELETE SET NULL,
      "created_at" timestamp NOT NULL DEFAULT now(),
      "updated_at" timestamp NOT NULL DEFAULT now()
    );
  `);
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS "workspace_memberships_workspace_user_idx"
      ON "workspace_memberships" ("workspace_id", "user_id");
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "workspace_memberships_user_idx"
      ON "workspace_memberships" ("user_id");
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "workspace_invitations" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "workspace_id" uuid NOT NULL
        REFERENCES "workspaces"("id") ON DELETE CASCADE,
      "organization_id" uuid NOT NULL
        REFERENCES "organizations"("id") ON DELETE CASCADE,
      "email" varchar(255),
      "role" "member_role" NOT NULL DEFAULT 'contributor',
      "token_hash" varchar(128) NOT NULL UNIQUE,
      "max_uses" integer NOT NULL DEFAULT 1,
      "used_count" integer NOT NULL DEFAULT 0,
      "expires_at" timestamp NOT NULL,
      "revoked_at" timestamp,
      "created_by_user_id" uuid
        REFERENCES "users"("id") ON DELETE SET NULL,
      "created_at" timestamp NOT NULL DEFAULT now(),
      "updated_at" timestamp NOT NULL DEFAULT now()
    );
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "workspace_invitations_workspace_idx"
      ON "workspace_invitations" ("workspace_id");
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "workspace_invitations_token_hash_idx"
      ON "workspace_invitations" ("token_hash");
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "workspace_invitation_acceptances" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "invitation_id" uuid NOT NULL
        REFERENCES "workspace_invitations"("id") ON DELETE CASCADE,
      "workspace_id" uuid NOT NULL
        REFERENCES "workspaces"("id") ON DELETE CASCADE,
      "user_id" uuid NOT NULL
        REFERENCES "users"("id") ON DELETE CASCADE,
      "email_snapshot" varchar(255),
      "accepted_at" timestamp NOT NULL DEFAULT now()
    );
  `);
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS "workspace_invitation_acceptances_invite_user_idx"
      ON "workspace_invitation_acceptances" ("invitation_id", "user_id");
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "workspace_invitation_acceptances_workspace_idx"
      ON "workspace_invitation_acceptances" ("workspace_id");
  `);

  // workspace integration tokens: Claude/MCP e futuri connector esterni ───
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "workspace_integration_tokens" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "workspace_id" uuid NOT NULL
        REFERENCES "workspaces"("id") ON DELETE CASCADE,
      "label" varchar(255) NOT NULL,
      "provider" varchar(50) NOT NULL DEFAULT 'claude_mcp',
      "token_hash" varchar(128) NOT NULL UNIQUE,
      "token_prefix" varchar(32) NOT NULL,
      "scopes" jsonb NOT NULL DEFAULT '["portfolio:submit"]'::jsonb,
      "created_by_user_id" uuid
        REFERENCES "users"("id") ON DELETE SET NULL,
      "last_used_at" timestamp,
      "expires_at" timestamp,
      "revoked_at" timestamp,
      "created_at" timestamp NOT NULL DEFAULT now(),
      "updated_at" timestamp NOT NULL DEFAULT now()
    );
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "workspace_integration_tokens_workspace_idx"
      ON "workspace_integration_tokens" ("workspace_id");
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "workspace_integration_tokens_hash_idx"
      ON "workspace_integration_tokens" ("token_hash");
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "external_contribution_submissions" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "workspace_id" uuid NOT NULL
        REFERENCES "workspaces"("id") ON DELETE CASCADE,
      "integration_token_id" uuid NOT NULL
        REFERENCES "workspace_integration_tokens"("id") ON DELETE CASCADE,
      "idempotency_key" varchar(128) NOT NULL,
      "request_hash" varchar(128) NOT NULL,
      "status" varchar(50) NOT NULL DEFAULT 'pending',
      "use_case_id" uuid
        REFERENCES "use_cases"("id") ON DELETE SET NULL,
      "error_code" varchar(100),
      "created_at" timestamp NOT NULL DEFAULT now(),
      "updated_at" timestamp NOT NULL DEFAULT now()
    );
  `);
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS "external_contribution_idempotency_idx"
      ON "external_contribution_submissions" ("workspace_id", "integration_token_id", "idempotency_key");
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "external_contribution_workspace_idx"
      ON "external_contribution_submissions" ("workspace_id");
  `);

  // AI Readiness OS: assessment core ──────────────────────────────────────
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "ai_readiness_assessment_templates" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "name" varchar(255) NOT NULL,
      "description" text,
      "version" varchar(50) NOT NULL,
      "language" varchar(20) NOT NULL DEFAULT 'it',
      "created_by_user_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
      "is_system_template" boolean NOT NULL DEFAULT false,
      "status" varchar(50) NOT NULL DEFAULT 'draft',
      "pillars" jsonb NOT NULL,
      "sections" jsonb NOT NULL,
      "questions" jsonb NOT NULL,
      "scoring_schema" jsonb NOT NULL,
      "created_at" timestamp NOT NULL DEFAULT now(),
      "updated_at" timestamp NOT NULL DEFAULT now()
    );
  `);
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS "ai_readiness_templates_name_version_idx"
      ON "ai_readiness_assessment_templates" ("name", "version", "language");
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "ai_readiness_assessments" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "organization_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
      "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
      "template_id" uuid NOT NULL REFERENCES "ai_readiness_assessment_templates"("id") ON DELETE RESTRICT,
      "name" varchar(255) NOT NULL,
      "description" text,
      "status" varchar(50) NOT NULL DEFAULT 'draft',
      "language" varchar(20) NOT NULL DEFAULT 'it',
      "brand_config" jsonb,
      "terminology_config" jsonb,
      "privacy_config" jsonb,
      "scoring_config" jsonb,
      "modules_enabled" jsonb,
      "anonymous_mode" boolean NOT NULL DEFAULT true,
      "aggregation_threshold" integer NOT NULL DEFAULT 5,
      "opens_at" timestamp,
      "closes_at" timestamp,
      "created_by_user_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
      "created_at" timestamp NOT NULL DEFAULT now(),
      "updated_at" timestamp NOT NULL DEFAULT now()
    );
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "ai_readiness_assessments_workspace_idx"
      ON "ai_readiness_assessments" ("workspace_id");
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "ai_readiness_assessments_org_idx"
      ON "ai_readiness_assessments" ("organization_id");
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "ai_readiness_respondents" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "assessment_id" uuid NOT NULL REFERENCES "ai_readiness_assessments"("id") ON DELETE CASCADE,
      "organization_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
      "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
      "email" varchar(255),
      "name" varchar(255),
      "surname" varchar(255),
      "role" varchar(255),
      "seniority" varchar(255),
      "organization_unit" varchar(255),
      "country" varchar(100),
      "locale" varchar(20),
      "invite_token_hash" varchar(128) NOT NULL UNIQUE,
      "invite_status" varchar(50) NOT NULL DEFAULT 'invited',
      "pseudonymous_id" varchar(64) NOT NULL,
      "has_accepted_privacy_notice" boolean NOT NULL DEFAULT false,
      "has_marketing_consent" boolean NOT NULL DEFAULT false,
      "has_benchmark_consent" boolean NOT NULL DEFAULT false,
      "started_at" timestamp,
      "completed_at" timestamp,
      "last_seen_at" timestamp,
      "created_at" timestamp NOT NULL DEFAULT now(),
      "updated_at" timestamp NOT NULL DEFAULT now()
    );
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "ai_readiness_respondents_assessment_idx"
      ON "ai_readiness_respondents" ("assessment_id");
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "ai_readiness_respondents_workspace_idx"
      ON "ai_readiness_respondents" ("workspace_id");
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "ai_readiness_respondents_pseudo_idx"
      ON "ai_readiness_respondents" ("pseudonymous_id");
  `);
  await db.execute(sql`
    ALTER TABLE "ai_readiness_respondents"
      ADD COLUMN IF NOT EXISTS "survey_track" varchar(20) NOT NULL DEFAULT 'everyone';
  `);
  await db.execute(sql`
    ALTER TABLE "ai_readiness_respondents"
      ADD COLUMN IF NOT EXISTS "question_scope" jsonb;
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "ai_readiness_responses" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "assessment_id" uuid NOT NULL REFERENCES "ai_readiness_assessments"("id") ON DELETE CASCADE,
      "respondent_id" uuid NOT NULL REFERENCES "ai_readiness_respondents"("id") ON DELETE CASCADE,
      "pseudonymous_id" varchar(64) NOT NULL,
      "status" varchar(50) NOT NULL DEFAULT 'draft',
      "answers" jsonb NOT NULL DEFAULT '[]'::jsonb,
      "derived_scores" jsonb,
      "free_text_answers" jsonb,
      "metadata" jsonb,
      "submitted_at" timestamp,
      "created_at" timestamp NOT NULL DEFAULT now(),
      "updated_at" timestamp NOT NULL DEFAULT now()
    );
  `);
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS "ai_readiness_responses_respondent_assessment_idx"
      ON "ai_readiness_responses" ("assessment_id", "respondent_id");
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "ai_readiness_responses_assessment_idx"
      ON "ai_readiness_responses" ("assessment_id");
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "ai_readiness_responses_pseudo_idx"
      ON "ai_readiness_responses" ("pseudonymous_id");
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "ai_readiness_use_case_submissions" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "assessment_id" uuid NOT NULL REFERENCES "ai_readiness_assessments"("id") ON DELETE CASCADE,
      "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
      "respondent_id" uuid REFERENCES "ai_readiness_respondents"("id") ON DELETE SET NULL,
      "pseudonymous_id" varchar(64),
      "title" varchar(500) NOT NULL,
      "current_process" text,
      "pain_point" text,
      "desired_outcome" text,
      "frequency" varchar(255),
      "affected_users" integer,
      "estimated_beneficiaries" integer,
      "data_needed" text,
      "tools_used" text,
      "human_in_loop" text,
      "risk_level" varchar(50),
      "risk_reasoning" text,
      "impact_estimate" text,
      "efficiency_score" real,
      "effort_score" real,
      "feasibility_score" real,
      "strategic_value_score" real,
      "ai_solution_hypothesis" text,
      "prompt_or_snippet" text,
      "status" varchar(50) NOT NULL DEFAULT 'submitted',
      "source" varchar(50) NOT NULL DEFAULT 'assessment',
      "ai_suggested" boolean NOT NULL DEFAULT false,
      "human_validated" boolean NOT NULL DEFAULT false,
      "reviewer_user_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
      "reviewed_at" timestamp,
      "linked_use_case_id" uuid REFERENCES "use_cases"("id") ON DELETE SET NULL,
      "created_at" timestamp NOT NULL DEFAULT now(),
      "updated_at" timestamp NOT NULL DEFAULT now()
    );
  `);
  await db.execute(sql`
    ALTER TABLE "ai_readiness_use_case_submissions"
      ADD COLUMN IF NOT EXISTS "people_involved" text;
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "ai_readiness_use_cases_assessment_idx"
      ON "ai_readiness_use_case_submissions" ("assessment_id");
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "ai_readiness_use_cases_workspace_idx"
      ON "ai_readiness_use_case_submissions" ("workspace_id");
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "ai_readiness_scores" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "assessment_id" uuid NOT NULL REFERENCES "ai_readiness_assessments"("id") ON DELETE CASCADE,
      "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
      "scope_type" varchar(50) NOT NULL,
      "scope_key" varchar(255) NOT NULL,
      "pillar_scores" jsonb,
      "section_scores" jsonb,
      "overall_score" real,
      "bottleneck_pillar" varchar(100),
      "confidence" real,
      "respondent_count" integer NOT NULL DEFAULT 0,
      "aggregation_threshold_met" boolean NOT NULL DEFAULT false,
      "generated_at" timestamp NOT NULL,
      "created_at" timestamp NOT NULL DEFAULT now()
    );
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "ai_readiness_scores_assessment_idx"
      ON "ai_readiness_scores" ("assessment_id");
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "ai_readiness_scores_workspace_idx"
      ON "ai_readiness_scores" ("workspace_id");
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "ai_readiness_scores_scope_idx"
      ON "ai_readiness_scores" ("assessment_id", "scope_type", "scope_key");
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "ai_readiness_exports" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "assessment_id" uuid NOT NULL REFERENCES "ai_readiness_assessments"("id") ON DELETE CASCADE,
      "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
      "export_type" varchar(100) NOT NULL,
      "requested_by_user_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
      "file_url" text,
      "status" varchar(50) NOT NULL DEFAULT 'pending',
      "included_personal_data" boolean NOT NULL DEFAULT false,
      "anonymized" boolean NOT NULL DEFAULT true,
      "created_at" timestamp NOT NULL DEFAULT now(),
      "completed_at" timestamp
    );
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "ai_readiness_exports_assessment_idx"
      ON "ai_readiness_exports" ("assessment_id");
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "ai_readiness_exports_workspace_idx"
      ON "ai_readiness_exports" ("workspace_id");
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "ai_readiness_audit_events" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "organization_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
      "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
      "assessment_id" uuid REFERENCES "ai_readiness_assessments"("id") ON DELETE CASCADE,
      "actor_user_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
      "respondent_id" uuid REFERENCES "ai_readiness_respondents"("id") ON DELETE SET NULL,
      "event_type" varchar(100) NOT NULL,
      "event_payload" jsonb,
      "ip_hash" varchar(128),
      "user_agent" text,
      "created_at" timestamp NOT NULL DEFAULT now()
    );
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "ai_readiness_audit_workspace_idx"
      ON "ai_readiness_audit_events" ("workspace_id");
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "ai_readiness_audit_assessment_idx"
      ON "ai_readiness_audit_events" ("assessment_id");
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "ai_readiness_audit_event_type_idx"
      ON "ai_readiness_audit_events" ("event_type");
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "ai_readiness_insights" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "assessment_id" uuid NOT NULL REFERENCES "ai_readiness_assessments"("id") ON DELETE CASCADE,
      "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
      "scope_type" varchar(50) NOT NULL DEFAULT 'company',
      "scope_key" varchar(255) NOT NULL DEFAULT 'company',
      "insight_type" varchar(100) NOT NULL,
      "title" varchar(500) NOT NULL,
      "body" text NOT NULL,
      "evidence" jsonb,
      "ai_generated" boolean NOT NULL DEFAULT true,
      "human_validated" boolean NOT NULL DEFAULT false,
      "validated_by_user_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
      "validation_status" varchar(50) NOT NULL DEFAULT 'draft',
      "model" varchar(255),
      "prompt_version" varchar(100),
      "input_scope" jsonb,
      "generated_at" timestamp NOT NULL DEFAULT now(),
      "created_at" timestamp NOT NULL DEFAULT now(),
      "updated_at" timestamp NOT NULL DEFAULT now()
    );
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "ai_readiness_insights_assessment_idx"
      ON "ai_readiness_insights" ("assessment_id");
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "ai_readiness_insights_workspace_idx"
      ON "ai_readiness_insights" ("workspace_id");
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "ai_readiness_insights_scope_idx"
      ON "ai_readiness_insights" ("assessment_id", "scope_type", "scope_key");
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "ai_readiness_insights_type_idx"
      ON "ai_readiness_insights" ("assessment_id", "insight_type");
  `);

  // weekly_signals.is_read (se DB molto vecchio) ───────────────────────────
  await db.execute(sql`
    ALTER TABLE "weekly_signals"
      ADD COLUMN IF NOT EXISTS "is_read" boolean NOT NULL DEFAULT false;
  `);

  // slack_installations.installed_by ───────────────────────────────────────
  await db.execute(sql`
    ALTER TABLE "slack_installations"
      ADD COLUMN IF NOT EXISTS "installed_by" varchar(100);
  `);

  // use_cases: colonne del dominio portfolio / ranking / review ────────────
  await db.execute(sql`ALTER TABLE "use_cases" ADD COLUMN IF NOT EXISTS "source" varchar(50);`);
  await db.execute(sql`ALTER TABLE "use_cases" ADD COLUMN IF NOT EXISTS "proposed_by" varchar(255);`);
  await db.execute(sql`ALTER TABLE "use_cases" ADD COLUMN IF NOT EXISTS "portfolio_kind" varchar(50);`);
  await db.execute(sql`ALTER TABLE "use_cases" ADD COLUMN IF NOT EXISTS "impact_flag" boolean;`);
  await db.execute(sql`
    ALTER TABLE "use_cases"
      ADD COLUMN IF NOT EXISTS "portfolio_review_status" "portfolio_review_status"
        NOT NULL DEFAULT 'needs_inputs';
  `);
  await db.execute(sql`ALTER TABLE "use_cases" ADD COLUMN IF NOT EXISTS "submitted_at" timestamp;`);
  await db.execute(sql`ALTER TABLE "use_cases" ADD COLUMN IF NOT EXISTS "reviewed_at" timestamp;`);
  await db.execute(sql`
    ALTER TABLE "use_cases"
      ADD COLUMN IF NOT EXISTS "reviewed_by" uuid
        REFERENCES "users"("id") ON DELETE SET NULL;
  `);
  await db.execute(sql`ALTER TABLE "use_cases" ADD COLUMN IF NOT EXISTS "review_notes" text;`);
  await db.execute(sql`ALTER TABLE "use_cases" ADD COLUMN IF NOT EXISTS "flow_description" text;`);
  await db.execute(sql`ALTER TABLE "use_cases" ADD COLUMN IF NOT EXISTS "human_in_the_loop" text;`);
  await db.execute(sql`ALTER TABLE "use_cases" ADD COLUMN IF NOT EXISTS "guardrails" text;`);
  await db.execute(sql`ALTER TABLE "use_cases" ADD COLUMN IF NOT EXISTS "data_requirements" text;`);
  await db.execute(sql`ALTER TABLE "use_cases" ADD COLUMN IF NOT EXISTS "sustainability_impact" text;`);
  await db.execute(sql`ALTER TABLE "use_cases" ADD COLUMN IF NOT EXISTS "impact_economic" real;`);
  await db.execute(sql`ALTER TABLE "use_cases" ADD COLUMN IF NOT EXISTS "impact_time" real;`);
  await db.execute(sql`ALTER TABLE "use_cases" ADD COLUMN IF NOT EXISTS "impact_quality" real;`);
  await db.execute(sql`ALTER TABLE "use_cases" ADD COLUMN IF NOT EXISTS "impact_coordination" real;`);
  await db.execute(sql`ALTER TABLE "use_cases" ADD COLUMN IF NOT EXISTS "impact_social" real;`);
  await db.execute(sql`ALTER TABLE "use_cases" ADD COLUMN IF NOT EXISTS "feasibility_data" real;`);
  await db.execute(sql`ALTER TABLE "use_cases" ADD COLUMN IF NOT EXISTS "feasibility_workflow" real;`);
  await db.execute(sql`ALTER TABLE "use_cases" ADD COLUMN IF NOT EXISTS "feasibility_risk" real;`);
  await db.execute(sql`ALTER TABLE "use_cases" ADD COLUMN IF NOT EXISTS "feasibility_tech" real;`);
  await db.execute(sql`ALTER TABLE "use_cases" ADD COLUMN IF NOT EXISTS "feasibility_team" real;`);
  await db.execute(sql`ALTER TABLE "use_cases" ADD COLUMN IF NOT EXISTS "esg_environmental" real;`);
  await db.execute(sql`ALTER TABLE "use_cases" ADD COLUMN IF NOT EXISTS "esg_social" real;`);
  await db.execute(sql`ALTER TABLE "use_cases" ADD COLUMN IF NOT EXISTS "esg_governance" real;`);
  await db.execute(sql`ALTER TABLE "use_cases" ADD COLUMN IF NOT EXISTS "overall_esg_score" real;`);
  await db.execute(sql`ALTER TABLE "use_cases" ADD COLUMN IF NOT EXISTS "overall_impact_score" real;`);
  await db.execute(sql`ALTER TABLE "use_cases" ADD COLUMN IF NOT EXISTS "overall_feasibility_score" real;`);
  await db.execute(sql`ALTER TABLE "use_cases" ADD COLUMN IF NOT EXISTS "overall_score" real;`);
  await db.execute(sql`ALTER TABLE "use_cases" ADD COLUMN IF NOT EXISTS "custom_scores" jsonb;`);

  // workspace_scoring_models: tabella intera + colonne ────────────────────
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "workspace_scoring_models" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "workspace_id" uuid NOT NULL UNIQUE
        REFERENCES "workspaces"("id") ON DELETE CASCADE,
      "impact_flag_enabled" boolean NOT NULL DEFAULT false,
      "config" jsonb,
      "updated_by_user_id" uuid
        REFERENCES "users"("id") ON DELETE SET NULL,
      "created_at" timestamp NOT NULL DEFAULT now(),
      "updated_at" timestamp NOT NULL DEFAULT now()
    );
  `);
  await db.execute(sql`
    ALTER TABLE "workspace_scoring_models"
      ADD COLUMN IF NOT EXISTS "impact_flag_enabled" boolean NOT NULL DEFAULT false;
  `);
  await db.execute(sql`
    ALTER TABLE "workspace_scoring_models"
      ADD COLUMN IF NOT EXISTS "config" jsonb;
  `);
  await db.execute(sql`
    ALTER TABLE "workspace_scoring_models"
      ADD COLUMN IF NOT EXISTS "updated_by_user_id" uuid
        REFERENCES "users"("id") ON DELETE SET NULL;
  `);

  // slack_use_case_drafts: colonne usate dai nuovi handler ────────────────
  await db.execute(sql`
    ALTER TABLE "slack_use_case_drafts"
      ADD COLUMN IF NOT EXISTS "contribution_kind" varchar(50);
  `);
  await db.execute(sql`
    ALTER TABLE "slack_use_case_drafts"
      ADD COLUMN IF NOT EXISTS "slack_channel_id" varchar(50);
  `);
  await db.execute(sql`
    ALTER TABLE "slack_use_case_drafts"
      ADD COLUMN IF NOT EXISTS "sustainability_impact" text;
  `);
  await db.execute(sql`
    ALTER TABLE "slack_use_case_drafts"
      ADD COLUMN IF NOT EXISTS "reminder_24h_sent_at" timestamp;
  `);
  await db.execute(sql`
    ALTER TABLE "slack_use_case_drafts"
      ADD COLUMN IF NOT EXISTS "abandoned_at" timestamp;
  `);
  await db.execute(sql`
    ALTER TABLE "slack_use_case_drafts"
      ALTER COLUMN "urgency" TYPE varchar(255);
  `);

  // Connettore MCP organizzativo (drizzle/0019_connettore_mcp.sql) ─────────
  // Stessi statement e stesso ordine della migrazione, dopo use_cases ed
  // external_contribution_submissions (qui sopra): identità, configurazione e
  // limiti, colonne di use_cases, principal_key, indici e trigger.
  await runConnectorDdl();

  // Area «Use case» (drizzle/0020_use_case_hub.sql) ───────────────────────
  // Stessi statement e stesso ordine della migrazione, dopo il connettore (il
  // trigger della versione legge intake e public_note della 0019). Non l'indice
  // unico dei dossier: sta solo nella migrazione (docs/use-case/DESIGN.md §10.2).
  await runUseCaseHubDdl();

  // Benefici e «Cosa serve» (drizzle/0022_use_case_value.sql) ─────────────
  // Stessi statement e stesso ordine della migrazione, dopo l'hub (il trigger
  // di value_model scrive use_cases.version della 0020).
  await runUseCaseValueDdl();

  // «Cosa serve» nella Storia (drizzle/0023_use_case_needs_history.sql) ───
  // Lo stesso blocco della migrazione, dopo l'hub (allarga il CHECK della
  // Storia nato con la 0020) e dopo la 0022 (le esigenze che lo scrivono).
  await runUseCaseHistoryDdl();

  // «Chiedi al referente» (drizzle/0024_use_case_referents.sql) ─────────
  // Dopo la 0022 (le esigenze) e la 0023 (il CHECK della Storia, che la 0024 allarga ancora).
  // Non blocca il resto dell'app: un errore qui (per esempio il `lock_timeout` dietro una
  // transazione lunga, se la 0024 non è stata applicata a mano prima del rilascio) lo registra e
  // l'app serve senza la funzione (`referentStoreReady`, le letture con `to_regclass`).
  await runUseCaseReferentsDdlSafely();

  // «Pronto da avviare» e «Autorizza i fornitori» (drizzle/0025_use_case_alerts.sql) ──────
  // Dopo la 0024 (allarga il CHECK dei tipi di use_case_notifications). Come la 0024 non blocca il
  // resto dell'app: senza la 0025 chi scrive salta gli avvisi nuovi (`caseAlertsStoreReady`).
  await runUseCaseAlertsDdlSafely();

  // «Referente in un tocco» (drizzle/0026_use_case_referent_check.sql) ─────────────
  // Dopo la 0024 (le richieste e le risposte a cui aggiunge la tabella e le colonne). Come la 0024 e
  // la 0025 non blocca il resto dell'app: senza la 0026 «Chiedi al referente» e la pagina del
  // referente rispondono come senza la 0024 (`referentStoreReady` guarda anche la sua sonda).
  await runUseCaseReferentCheckDdlSafely();

  // «L'impatto, per ogni beneficio» (drizzle/0027_use_case_referent_benefits.sql) ──────────────
  // Dopo la 0026 (la conferma a cui le risposte per beneficio appartengono, e il CHECK dell'invio che la
  // 0027 allarga). Come la 0026 non blocca il resto dell'app: senza la 0027 «Chiedi al referente» e la
  // pagina del referente rispondono come senza la 0024 (`referentStoreReady` guarda anche la sua sonda).
  await runUseCaseReferentBenefitsDdlSafely();

  // «Il filo con il referente» (drizzle/0028_use_case_referent_thread.sql) ─────────────────────
  // Dopo la 0027 (le risposte per beneficio a cui il filo si attacca) e dopo la 0025 (allarga ancora il
  // CHECK dei tipi della campanella, sotto il suo lock). Come la 0027 non blocca il resto dell'app: senza la
  // 0028 «Chiedi al referente» e la pagina del referente rispondono come senza la 0024 (`referentStoreReady`
  // guarda anche la sua sonda).
  await runUseCaseReferentThreadDdlSafely();

  // «Programma» (drizzle/0029_program.sql) ─────────────────────────────────────────────────────
  // Dopo la 0028 (allarga ancora il CHECK dei tipi della campanella, sotto il lock della 0025). Non blocca il
  // resto dell'app: senza la 0029 la pagina «Programma» dice che non è ancora disponibile (`programStoreReady`).
  await runProgramDdlSafely();

  // «Agent Factory»: progetto, decisioni e pacchetto (drizzle/0030_agent_factory.sql) ───────────────────
  // Dopo la 0029 (allarga ancora il CHECK dei tipi della campanella, sotto il lock della 0025). Non blocca il
  // resto dell'app: senza la 0030 la scheda «Impostazione» dice che non è ancora disponibile (`factoryStoreReady`).
  await runFactoryDdlSafely();

  // «La CLI e l'MCP»: login, repository, domande dei coding agent, sintesi delle sessioni (drizzle/0031_cli.sql) ─────
  // Dopo la 0030 (allarga ancora il CHECK dei tipi della campanella, sotto il lock della 0025). Non blocca il resto
  // dell'app: senza la 0031 le API della CLI rispondono «non ancora disponibile» (`cliStoreReady`).
  await runCliDdlSafely();

  // «Lavoro in parallelo»: compiti, note di passaggio, repository della fabbrica (drizzle/0032_compiti.sql) ─────
  // Dopo la 0031 (allarga ancora il CHECK dei tipi della campanella, sotto il lock della 0025). Non blocca il resto
  // dell'app: senza la 0032 i compiti e la pagina «Agent Factory» dicono che non sono ancora disponibili
  // (`tasksStoreReady`).
  await runTasksDdlSafely();

  // «GitHub»: gli eventi ricevuti e le pull request dei casi (drizzle/0033_github.sql) ─────
  // Dopo la 0032 (allarga ancora il CHECK dei tipi della campanella, sotto il lock della 0025). Non blocca il resto
  // dell'app: senza la 0033 il webhook di GitHub risponde «non ancora disponibile» (`githubStoreReady`).
  await runGithubDdlSafely();

  // «Proposte di compito»: da GitHub (e più avanti da Slack), decise dal team (drizzle/0034_proposte.sql) ─────
  // Dopo la 0033 (allarga ancora il CHECK dei tipi della campanella, sotto il lock della 0025). Non blocca il resto
  // dell'app: senza la 0034 le proposte non si registrano e la pagina non le mostra (`proposalsStoreReady`).
  await runProposalsDdlSafely();

  // «Il team di Lateral Space per cliente»: chi costruisce in tutti i casi di un workspace (drizzle/0035_team_workspace.sql)
  // Non blocca il resto dell'app: senza la 0035 la sezione della pagina «Agent Factory» non si mostra.
  await runWorkspaceTeamDdlSafely();

  // «Banco di prova ed evals»: gli esiti del banco e delle evals di un caso (drizzle/0036_evals.sql) ─────
  // Dopo la 0035 (e allarga ancora il CHECK dei tipi della campanella, sotto il lock della 0025). Non blocca il resto
  // dell'app: senza la 0036 la CLI risponde «non ancora disponibile» e le pagine non mostrano le evals (`evalsStoreReady`).
  await runEvalsDdlSafely();

  // «Esterni al 100%»: le concessioni di «Chi costruisce» a chi viene da fuori Lateral Space (drizzle/0037_costruttori_esterni.sql)
  // Dopo la 0036. Non blocca il resto dell'app: senza la 0037 nessuno è sviluppatore esterno (il predicato vale false) e
  // «Chi costruisce» resta il team di Lateral Space (`externalBuildersReady`).
  await runExternalBuildersDdlSafely();

  // «Contesto»: la memoria del cliente, gli appunti, le proposte e il collegamento a Granola (drizzle/0038_contesto.sql) ─────
  // Dopo la 0037. Non blocca il resto dell'app: senza la 0038 la pagina «Contesto» dice che si sta preparando, la tesi
  // del valore resta quella dell'organizzazione e niente legge le tabelle nuove (`contextStoreReady`).
  await runContextDdlSafely();

  // «Mappatura board»: i processi, i passi, le note e i voti dell'activity mapping (drizzle/0039_mapping_board.sql) ─────
  // Dopo la 0038, ma non dipende dalle migrazioni dopo la 0036. Non blocca il resto dell'app: senza la 0039 la mappatura
  // resta leggibile, non modificabile (`mappingStoreReady`).
  await runMappingBoardDdlSafely();

  // «File da compilare»: i file che il team allega alle esigenze per il referente (drizzle/0040_file_da_compilare.sql) ─────
  // Dopo la 0039, ma dipende solo dalla 0024. Non blocca il resto dell'app: senza la 0040 «Aggiungi un file da compilare»
  // non si vede, la pagina del referente non ha link e niente legge le tabelle nuove (`templateFilesStoreReady`).
  await runTemplateFilesDdlSafely();

  // «Contesto nel lavoro»: tre CHECK di «Contesto» allargati, i legami con «Cosa serve», i fatti da verificare, due tipi
  // nuovi in campanella (drizzle/0041_contesto_nel_lavoro.sql) ─────
  // Dopo la 0040 (allarga ancora il CHECK dei tipi della campanella, sotto il lock della 0025). Non blocca il resto
  // dell'app: senza la 0041 niente legami con «Cosa serve», niente fonti dalle risposte, niente campanella nuova, e la CLI
  // risponde «riprova» a `nota` e `impara` (`contextWorkReady`); quello che legge solo la 0038 funziona.
  await runContextWorkDdlSafely();

  // «Le evals dalla CI»: le chiavi della CI e la fonte delle evals (drizzle/0042_chiavi_ci.sql) ─────
  // Dopo la 0041, ma dipende solo dalla 0036. Non blocca il resto dell'app: senza la 0042 `/api/ci/*` risponde 503, la riga
  // della famiglia dice «Non ancora disponibile» e le letture delle evals non chiedono le colonne nuove (`ciKeysStoreReady`).
  await runCiKeysDdlSafely();

  // «Solo questo use case»: il valore `esterno_caso` dell'enum dei ruoli e il caso degli inviti (drizzle/0043_solo_questo_use_case.sql)
  // Dopo la 0042, ma dipende solo dalla 0037. Non blocca il resto dell'app: senza la 0043 nessuno è «Solo questo use case»
  // e l'accettazione di un suo invito risponde «riprova» (`caseOnlyReady`). Il valore dell'enum non si toglie più: mai da
  // un'anteprima.
  await runCaseOnlyDdlSafely();

  // Le email dell'AI Readiness: la scelta della persona e la coda (drizzle/0044_avvisi_ai_readiness.sql). Dopo la 0043, ma
  // dipende solo dalla 0024 e dalle tabelle dell'AI Readiness. Non blocca il resto dell'app: senza la 0044 nessuna email
  // dell'AI Readiness si mette in coda, l'interruttore non si vede e la campanella va avanti come prima
  // (`airEmailStoreReady`).
  await runAirEmailDdlSafely();

  // «Esercizio» (rilascio 8.3a): la chiave dell'agente, lo stato, lo storico, le impostazioni, le sintesi delle esecuzioni,
  // gli allarmi, i giudizi, la ricetta nel progetto e gli otto tipi nuovi della campanella (drizzle/0045_esercizio.sql).
  // Dopo la 0044, ma dipende solo dalla 0030 e dalla 0024 (allarga il CHECK dei
  // tipi della campanella sotto il lock della 0025). Non blocca il resto dell'app: senza la 0045 `/api/agente/*` e
  // `/api/ci/impostazioni` rispondono 503, la sezione «Esercizio» dice che non è ancora disponibile e nessuna lettura chiede
  // le tabelle nuove (`esercizioStoreReady`).
  await runEsercizioDdlSafely();

  // «Valore e ricette» (rilascio 8.3b): la misura del mese, le proposte di miglioramento, il cambio da USD a euro del
  // «Programma» e i due tipi nuovi della campanella (drizzle/0046_valore_e_ricette.sql). Dopo la 0045, da cui dipende (le
  // sintesi delle esecuzioni), con la 0029 e la 0024 (allarga il CHECK dei tipi della campanella sotto il lock della 0025).
  // Non blocca il resto dell'app: senza la 0046 niente misura del mese, niente valore misurato, niente pannello «Ricette» né
  // proposte, e nessuna lettura chiede le tabelle o la colonna nuove (la sonda `VALORE_PROBE_SQL` dei pacchetti B2-B5).
  await runValoreDdlSafely();
}

/** Dopo un errore della 0024, un nuovo tentativo al massimo ogni 5 minuti per processo, mai a ogni richiesta. */
export const REFERENTS_DDL_RETRY_MS = 5 * 60_000;
let referentsDdlFailedAt: number | null = null;

/**
 * La 0024 senza far fallire `ensureDbSchema()`: `getWorkspaceById` e le altre letture di tutte le
 * pagine non la aspettano. L'errore resta nel log e il prossimo tentativo arriva dopo
 * `REFERENTS_DDL_RETRY_MS` (`ensureDbSchema`), non alla richiesta dopo.
 */
async function runUseCaseReferentsDdlSafely(): Promise<void> {
  try {
    await runUseCaseReferentsDdl();
    referentsDdlFailedAt = null;
  } catch (err) {
    referentsDdlFailedAt = Date.now();
    console.error("[db/ensure-schema] 0024 self-heal failed, the app keeps serving without «Chiedi al referente» (apply drizzle/0024 by hand):", err);
  }
}

/** Dopo un errore della 0025, come la 0024: un nuovo tentativo al massimo ogni 5 minuti per processo. */
let alertsDdlFailedAt: number | null = null;

/** La 0025 senza far fallire `ensureDbSchema()`, come `runUseCaseReferentsDdlSafely`. */
async function runUseCaseAlertsDdlSafely(): Promise<void> {
  try {
    await runUseCaseAlertsDdl();
    alertsDdlFailedAt = null;
  } catch (err) {
    alertsDdlFailedAt = Date.now();
    console.error("[db/ensure-schema] 0025 self-heal failed, the app keeps serving without «Pronto da avviare» and «Autorizza i fornitori» (apply drizzle/0025 by hand):", err);
  }
}

/** Dopo un errore della 0026, come la 0024: un nuovo tentativo al massimo ogni 5 minuti per processo. */
let referentCheckDdlFailedAt: number | null = null;

/** La 0026 senza far fallire `ensureDbSchema()`, come `runUseCaseReferentsDdlSafely`. */
async function runUseCaseReferentCheckDdlSafely(): Promise<void> {
  try {
    await runUseCaseReferentCheckDdl();
    referentCheckDdlFailedAt = null;
  } catch (err) {
    referentCheckDdlFailedAt = Date.now();
    console.error("[db/ensure-schema] 0026 self-heal failed, the app keeps serving without «Referente in un tocco» (apply drizzle/0026 by hand):", err);
  }
}

/** Dopo un errore della 0027, come la 0024: un nuovo tentativo al massimo ogni 5 minuti per processo. */
let referentBenefitsDdlFailedAt: number | null = null;

/** La 0027 senza far fallire `ensureDbSchema()`, come `runUseCaseReferentsDdlSafely`. */
async function runUseCaseReferentBenefitsDdlSafely(): Promise<void> {
  try {
    await runUseCaseReferentBenefitsDdl();
    referentBenefitsDdlFailedAt = null;
  } catch (err) {
    referentBenefitsDdlFailedAt = Date.now();
    console.error("[db/ensure-schema] 0027 self-heal failed, the app keeps serving without «Referente in un tocco» (apply drizzle/0027 by hand):", err);
  }
}

/** Dopo un errore della 0028, come la 0024: un nuovo tentativo al massimo ogni 5 minuti per processo. */
let referentThreadDdlFailedAt: number | null = null;

/** La 0028 senza far fallire `ensureDbSchema()`, come `runUseCaseReferentsDdlSafely`. */
async function runUseCaseReferentThreadDdlSafely(): Promise<void> {
  try {
    await runUseCaseReferentThreadDdl();
    referentThreadDdlFailedAt = null;
  } catch (err) {
    referentThreadDdlFailedAt = Date.now();
    console.error("[db/ensure-schema] 0028 self-heal failed, the app keeps serving without «Chiedi al referente» (apply drizzle/0028 by hand):", err);
  }
}

/** Dopo un errore della 0029, come la 0024: un nuovo tentativo al massimo ogni 5 minuti per processo. */
let programDdlFailedAt: number | null = null;

/** La 0029 senza far fallire `ensureDbSchema()`, come `runUseCaseReferentsDdlSafely`. */
async function runProgramDdlSafely(): Promise<void> {
  try {
    await runProgramDdl();
    programDdlFailedAt = null;
  } catch (err) {
    programDdlFailedAt = Date.now();
    console.error("[db/ensure-schema] 0029 self-heal failed, the app keeps serving without «Programma» (apply drizzle/0029 by hand):", err);
  }
}

/** Dopo un errore della 0030, come la 0024: un nuovo tentativo al massimo ogni 5 minuti per processo. */
let factoryDdlFailedAt: number | null = null;

/** Dopo un errore della 0031, come la 0024: un nuovo tentativo al massimo ogni 5 minuti per processo. */
let cliDdlFailedAt: number | null = null;

/** La 0031 senza far fallire `ensureDbSchema()`, come `runUseCaseReferentsDdlSafely`. */
async function runCliDdlSafely(): Promise<void> {
  try {
    await runCliDdl();
    cliDdlFailedAt = null;
  } catch (err) {
    cliDdlFailedAt = Date.now();
    console.error("[db/ensure-schema] 0031 self-heal failed, the app keeps serving without the CLI (apply drizzle/0031 by hand):", err);
  }
}

/** Dopo un errore della 0032, come la 0024: un nuovo tentativo al massimo ogni 5 minuti per processo. */
let tasksDdlFailedAt: number | null = null;

/** La 0032 senza far fallire `ensureDbSchema()`, come `runUseCaseReferentsDdlSafely`. */
async function runTasksDdlSafely(): Promise<void> {
  try {
    await runTasksDdl();
    tasksDdlFailedAt = null;
  } catch (err) {
    tasksDdlFailedAt = Date.now();
    console.error("[db/ensure-schema] 0032 self-heal failed, the app keeps serving without tasks (apply drizzle/0032 by hand):", err);
  }
}

/** Dopo un errore della 0033, come la 0024: un nuovo tentativo al massimo ogni 5 minuti per processo. */
let githubDdlFailedAt: number | null = null;

/** La 0033 senza far fallire `ensureDbSchema()`, come `runUseCaseReferentsDdlSafely`. */
async function runGithubDdlSafely(): Promise<void> {
  try {
    await runGithubDdl();
    githubDdlFailedAt = null;
  } catch (err) {
    githubDdlFailedAt = Date.now();
    console.error("[db/ensure-schema] 0033 self-heal failed, the app keeps serving without GitHub events (apply drizzle/0033 by hand):", err);
  }
}

/** Dopo un errore della 0034, come la 0024: un nuovo tentativo al massimo ogni 5 minuti per processo. */
let proposalsDdlFailedAt: number | null = null;

/** La 0034 senza far fallire `ensureDbSchema()`, come `runUseCaseReferentsDdlSafely`. */
async function runProposalsDdlSafely(): Promise<void> {
  try {
    await runProposalsDdl();
    proposalsDdlFailedAt = null;
  } catch (err) {
    proposalsDdlFailedAt = Date.now();
    console.error("[db/ensure-schema] 0034 self-heal failed, the app keeps serving without task proposals (apply drizzle/0034 by hand):", err);
  }
}

/** Dopo un errore della 0035, come la 0024: un nuovo tentativo al massimo ogni 5 minuti per processo. */
let workspaceTeamDdlFailedAt: number | null = null;

/** La 0035 senza far fallire `ensureDbSchema()`, come `runUseCaseReferentsDdlSafely`. */
async function runWorkspaceTeamDdlSafely(): Promise<void> {
  try {
    await runWorkspaceTeamDdl();
    workspaceTeamDdlFailedAt = null;
  } catch (err) {
    workspaceTeamDdlFailedAt = Date.now();
    console.error("[db/ensure-schema] 0035 self-heal failed, the app keeps serving without the workspace team (apply drizzle/0035 by hand):", err);
  }
}

/** Dopo un errore della 0036, come la 0024: un nuovo tentativo al massimo ogni 5 minuti per processo. */
let evalsDdlFailedAt: number | null = null;

/** La 0036 senza far fallire `ensureDbSchema()`, come `runUseCaseReferentsDdlSafely`. */
async function runEvalsDdlSafely(): Promise<void> {
  try {
    await runEvalsDdl();
    evalsDdlFailedAt = null;
  } catch (err) {
    evalsDdlFailedAt = Date.now();
    console.error("[db/ensure-schema] 0036 self-heal failed, the app keeps serving without the benchmark and the evals (apply drizzle/0036 by hand):", err);
  }
}

/** Dopo un errore della 0037, come la 0024: un nuovo tentativo al massimo ogni 5 minuti per processo. */
let externalBuildersDdlFailedAt: number | null = null;

/** La 0037 senza far fallire `ensureDbSchema()`, come `runUseCaseReferentsDdlSafely`. */
async function runExternalBuildersDdlSafely(): Promise<void> {
  try {
    await runExternalBuildersDdl();
    externalBuildersDdlFailedAt = null;
  } catch (err) {
    externalBuildersDdlFailedAt = Date.now();
    console.error("[db/ensure-schema] 0037 self-heal failed, the app keeps serving without external builders (apply drizzle/0037 by hand):", err);
  }
}

/** Dopo un errore della 0038, come la 0024: un nuovo tentativo al massimo ogni 5 minuti per processo. */
let contextDdlFailedAt: number | null = null;

/**
 * La 0038 senza far fallire `ensureDbSchema()`, come `runUseCaseReferentsDdlSafely`. Mai da un'anteprima di Vercel: le
 * anteprime usano il database di produzione, e la 0038 la applica solo il deploy di produzione (o il file a mano). Senza,
 * l'anteprima serve come prima e «Contesto» dice che si sta preparando.
 */
async function runContextDdlSafely(): Promise<void> {
  if (process.env.VERCEL_ENV === "preview") return;
  try {
    await runContextDdl();
    contextDdlFailedAt = null;
  } catch (err) {
    contextDdlFailedAt = Date.now();
    console.error("[db/ensure-schema] 0038 self-heal failed, the app keeps serving without «Contesto» (apply drizzle/0038 by hand):", err);
  }
}

/** Dopo un errore della 0039, come la 0024: un nuovo tentativo al massimo ogni 5 minuti per processo. */
let mappingBoardDdlFailedAt: number | null = null;

/** La 0039 senza far fallire `ensureDbSchema()`, come `runUseCaseReferentsDdlSafely`. */
async function runMappingBoardDdlSafely(): Promise<void> {
  try {
    await runMappingBoardDdl();
    mappingBoardDdlFailedAt = null;
  } catch (err) {
    mappingBoardDdlFailedAt = Date.now();
    console.error("[db/ensure-schema] 0039 self-heal failed, the app keeps serving the mapping read only (apply drizzle/0039 by hand):", err);
  }
}

/** Dopo un errore della 0040, come la 0024: un nuovo tentativo al massimo ogni 5 minuti per processo. */
let templateFilesDdlFailedAt: number | null = null;

/**
 * La 0040 senza far fallire `ensureDbSchema()`, come `runUseCaseReferentsDdlSafely`. Mai da un'anteprima di Vercel, come la
 * 0038: le anteprime usano il database di produzione, e la 0040 la applica solo il deploy di produzione (o il file a
 * mano). Senza, l'anteprima serve come prima e «File da compilare» non si vede.
 */
async function runTemplateFilesDdlSafely(): Promise<void> {
  if (process.env.VERCEL_ENV === "preview") return;
  try {
    await runTemplateFilesDdl();
    templateFilesDdlFailedAt = null;
  } catch (err) {
    templateFilesDdlFailedAt = Date.now();
    console.error("[db/ensure-schema] 0040 self-heal failed, the app keeps serving without «File da compilare» (apply drizzle/0040 by hand):", err);
  }
}

/** Dopo un errore della 0041, come la 0024: un nuovo tentativo al massimo ogni 5 minuti per processo. */
let contextWorkDdlFailedAt: number | null = null;

/**
 * La 0041 senza far fallire `ensureDbSchema()`, come `runUseCaseReferentsDdlSafely`. Mai da un'anteprima di Vercel, come la
 * 0038 e la 0040: le anteprime usano il database di produzione, e la 0041 la applica solo il deploy di produzione (o il
 * file a mano). Senza, l'anteprima serve come prima e «Contesto» resta quello della 9a.
 */
async function runContextWorkDdlSafely(): Promise<void> {
  if (process.env.VERCEL_ENV === "preview") return;
  try {
    await runContextWorkDdl();
    contextWorkDdlFailedAt = null;
  } catch (err) {
    contextWorkDdlFailedAt = Date.now();
    console.error("[db/ensure-schema] 0041 self-heal failed, the app keeps serving «Contesto» without its work links (apply drizzle/0041 by hand):", err);
  }
}

/** Dopo un errore della 0042, come la 0024: un nuovo tentativo al massimo ogni 5 minuti per processo. */
let ciKeysDdlFailedAt: number | null = null;

/**
 * La 0042 senza far fallire `ensureDbSchema()`, come `runUseCaseReferentsDdlSafely`. Mai da un'anteprima di Vercel, come la
 * 0038, la 0040 e la 0041: le anteprime usano il database di produzione, e la 0042 la applica solo il deploy di produzione
 * (o il file a mano). Senza, l'anteprima serve come prima: la CI non manda niente e le evals sono tutte «dalla CLI».
 */
async function runCiKeysDdlSafely(): Promise<void> {
  if (process.env.VERCEL_ENV === "preview") return;
  try {
    await runCiKeysDdl();
    ciKeysDdlFailedAt = null;
  } catch (err) {
    ciKeysDdlFailedAt = Date.now();
    console.error("[db/ensure-schema] 0042 self-heal failed, the app keeps serving without the CI keys (apply drizzle/0042 by hand):", err);
  }
}

/** Dopo un errore della 0043, come la 0024: un nuovo tentativo al massimo ogni 5 minuti per processo. */
let caseOnlyDdlFailedAt: number | null = null;

/**
 * La 0043 senza far fallire `ensureDbSchema()`, come `runUseCaseReferentsDdlSafely`. Mai da un'anteprima di Vercel, come la
 * 0038, la 0040, la 0041 e la 0042, e qui conta di più: le anteprime usano il database di produzione, e il valore
 * `esterno_caso` dell'enum non si toglie più. La 0043 la applica solo il deploy di produzione (o il file a mano). Senza,
 * l'anteprima serve come prima: nessuno è «Solo questo use case».
 */
async function runCaseOnlyDdlSafely(): Promise<void> {
  if (process.env.VERCEL_ENV === "preview") return;
  try {
    await runCaseOnlyDdl();
    caseOnlyDdlFailedAt = null;
  } catch (err) {
    caseOnlyDdlFailedAt = Date.now();
    console.error("[db/ensure-schema] 0043 self-heal failed, the app keeps serving without «Solo questo use case» (apply drizzle/0043 by hand):", err);
  }
}

/** Dopo un errore della 0044, come la 0024: un nuovo tentativo al massimo ogni 5 minuti per processo. */
let airEmailDdlFailedAt: number | null = null;

/**
 * La 0044 senza far fallire `ensureDbSchema()`, come `runUseCaseReferentsDdlSafely`. Mai da un'anteprima di Vercel, come
 * la 0043: le anteprime usano il database di produzione, e la 0044 la applica solo il deploy di produzione (o il file a
 * mano). Senza, l'anteprima serve come prima: nessuna email dell'AI Readiness, nessun interruttore.
 */
async function runAirEmailDdlSafely(): Promise<void> {
  if (process.env.VERCEL_ENV === "preview") return;
  try {
    await runAirEmailDdl();
    airEmailDdlFailedAt = null;
  } catch (err) {
    airEmailDdlFailedAt = Date.now();
    console.error("[db/ensure-schema] 0044 self-heal failed, the app keeps serving without the AI Readiness e-mails (apply drizzle/0044 by hand):", err);
  }
}

/** Dopo un errore della 0045, come la 0024: un nuovo tentativo al massimo ogni 5 minuti per processo. */
let esercizioDdlFailedAt: number | null = null;

/**
 * La 0045 senza far fallire `ensureDbSchema()`, come `runUseCaseReferentsDdlSafely`. Mai da un'anteprima di Vercel, come la
 * 0044: le anteprime usano il database di produzione, e la 0045 la applica solo il deploy di produzione (o il file a mano).
 * Senza, l'anteprima serve come prima: nessun esercizio.
 */
async function runEsercizioDdlSafely(): Promise<void> {
  if (process.env.VERCEL_ENV === "preview") return;
  try {
    await runEsercizioDdl();
    esercizioDdlFailedAt = null;
  } catch (err) {
    esercizioDdlFailedAt = Date.now();
    console.error("[db/ensure-schema] 0045 self-heal failed, the app keeps serving without «Esercizio» (apply drizzle/0045 by hand):", err);
  }
}

/** Dopo un errore della 0046, come la 0024: un nuovo tentativo al massimo ogni 5 minuti per processo. */
let valoreDdlFailedAt: number | null = null;

/**
 * La 0046 senza far fallire `ensureDbSchema()`, come `runUseCaseReferentsDdlSafely`. Mai da un'anteprima di Vercel, come la
 * 0045: le anteprime usano il database di produzione, e la 0046 la applica solo il deploy di produzione (o il file a mano).
 * Senza, l'anteprima serve come prima: nessuna misura del mese, nessun valore misurato.
 */
async function runValoreDdlSafely(): Promise<void> {
  if (process.env.VERCEL_ENV === "preview") return;
  try {
    await runValoreDdl();
    valoreDdlFailedAt = null;
  } catch (err) {
    valoreDdlFailedAt = Date.now();
    console.error("[db/ensure-schema] 0046 self-heal failed, the app keeps serving without «Valore e ricette» (apply drizzle/0046 by hand):", err);
  }
}

/** La 0030 senza far fallire `ensureDbSchema()`, come `runUseCaseReferentsDdlSafely`. */
async function runFactoryDdlSafely(): Promise<void> {
  try {
    await runFactoryDdl();
    factoryDdlFailedAt = null;
  } catch (err) {
    factoryDdlFailedAt = Date.now();
    console.error("[db/ensure-schema] 0030 self-heal failed, the app keeps serving without «Impostazione» (apply drizzle/0030 by hand):", err);
  }
}

/**
 * Applica il DDL del connettore in una sola transazione, serializzata da un
 * advisory lock: il backfill di `principal_key` e il suo NOT NULL non si
 * separano, e due avvii a freddo non si pestano i piedi.
 */
export async function runConnectorDdl(statements: readonly string[] = CONNECTOR_DDL): Promise<void> {
  const client = db.$client;
  await client.transaction([
    client.query("SELECT pg_advisory_xact_lock(hashtext('unbundle:connector-ddl'))"),
    ...statements.map((statement) => client.query(statement)),
  ]);
}

/**
 * Applica il DDL dell'hub in una sola transazione, serializzata da un advisory lock:
 * colonne, vincoli, trigger e tabelle arrivano insieme, e due avvii a freddo non si
 * pestano i piedi.
 */
export async function runUseCaseHubDdl(statements: readonly string[] = USE_CASE_HUB_DDL): Promise<void> {
  const client = db.$client;
  await client.transaction([
    client.query("SELECT pg_advisory_xact_lock(hashtext('unbundle:use-case-hub-ddl'))"),
    ...statements.map((statement) => client.query(statement)),
  ]);
}

/**
 * Applica il DDL della 0022 in una sola transazione, serializzata da un advisory lock:
 * colonna, trigger e tabelle delle esigenze arrivano insieme.
 */
export async function runUseCaseValueDdl(statements: readonly string[] = USE_CASE_VALUE_DDL): Promise<void> {
  const client = db.$client;
  await client.transaction([
    client.query("SELECT pg_advisory_xact_lock(hashtext('unbundle:use-case-value-ddl'))"),
    ...statements.map((statement) => client.query(statement)),
  ]);
}

/**
 * Applica il DDL della 0023 in una sola transazione, serializzata da un advisory lock (lo stesso
 * che prende il blocco, quindi anche il file): due avvii a freddo, o un avvio e la migrazione, non
 * sostituiscono il CHECK della Storia insieme. Prima, `lock_timeout` di 3s per la transazione
 * (`set_config(…, true)`, come `SET LOCAL`): dietro una transazione lunga il self-heal non mette
 * in coda le letture e le scritture della Storia, si ferma e riprova al prossimo avvio.
 */
export async function runUseCaseHistoryDdl(statements: readonly string[] = USE_CASE_HISTORY_DDL): Promise<void> {
  const client = db.$client;
  await client.transaction([
    client.query("SELECT set_config('lock_timeout', '3s', true)"),
    client.query("SELECT pg_advisory_xact_lock(hashtext('unbundle:use-case-history-ddl'))"),
    ...statements.map((statement) => client.query(statement)),
  ]);
}

/**
 * Applica il DDL della 0024 («Chiedi al referente», campanella per persona, avanzamento) in una
 * sola transazione, serializzata dallo stesso advisory lock del file, con `lock_timeout` di 3s come
 * la 0023. L'ultimo statement è il blocco della Storia, che prende da sé il lock della 0023: l'ordine
 * è sempre prima referenti, poi Storia, e la 0023 prende solo il suo, quindi non c'è stallo. In
 * produzione il file si applica a mano prima del rilascio: qui il self-heal trova lo schema già
 * aggiornato e non fa niente (resta il ripiego per i database locali e di prova).
 */
export async function runUseCaseReferentsDdl(statements: readonly string[] = USE_CASE_REFERENTS_DDL): Promise<void> {
  const client = db.$client;
  await client.transaction([
    client.query("SELECT set_config('lock_timeout', '3s', true)"),
    client.query("SELECT pg_advisory_xact_lock(hashtext('unbundle:use-case-referents-ddl'))"),
    ...statements.map((statement) => client.query(statement)),
  ]);
}

/**
 * Applica il DDL della 0025 in una sola transazione, serializzata dallo stesso advisory lock del file,
 * con `lock_timeout` di 3s come la 0024 (il blocco dei tipi prende un ACCESS EXCLUSIVE su
 * `use_case_notifications` solo se l'elenco va allargato). In produzione il file si applica a mano
 * prima del rilascio: qui il self-heal trova lo schema già aggiornato e non fa niente.
 */
export async function runUseCaseAlertsDdl(statements: readonly string[] = USE_CASE_ALERTS_DDL): Promise<void> {
  const client = db.$client;
  await client.transaction([
    client.query("SELECT set_config('lock_timeout', '3s', true)"),
    client.query("SELECT pg_advisory_xact_lock(hashtext('unbundle:use-case-alerts-ddl'))"),
    ...statements.map((statement) => client.query(statement)),
  ]);
}

/**
 * Applica il DDL della 0026 in una sola transazione, serializzata dallo stesso advisory lock del file,
 * con `lock_timeout` di 3s come la 0025 (le colonne nuove e il CHECK del commento prendono un lock
 * breve su `use_case_referent_request_items` e `use_case_need_answers`). In produzione il file si
 * applica a mano prima del rilascio: qui il self-heal trova lo schema già aggiornato e non fa niente.
 */
export async function runUseCaseReferentCheckDdl(statements: readonly string[] = USE_CASE_REFERENT_CHECK_DDL): Promise<void> {
  const client = db.$client;
  await client.transaction([
    client.query("SELECT set_config('lock_timeout', '3s', true)"),
    client.query("SELECT pg_advisory_xact_lock(hashtext('unbundle:use-case-referent-check-ddl'))"),
    ...statements.map((statement) => client.query(statement)),
  ]);
}

/**
 * Applica il DDL della 0027 in una sola transazione, serializzata dallo stesso advisory lock del file,
 * con `lock_timeout` di 3s come la 0026 (la colonna nuova e il CHECK dell'invio allargato prendono un
 * lock breve su `use_case_referent_checks`). In produzione la applica questo self-heal, al primo avvio
 * dopo il deploy, come la 0026 (RUNBOOK §10.10); il file a mano resta la strada di riserva.
 */
export async function runUseCaseReferentBenefitsDdl(statements: readonly string[] = USE_CASE_REFERENT_BENEFITS_DDL): Promise<void> {
  const client = db.$client;
  await client.transaction([
    client.query("SELECT set_config('lock_timeout', '3s', true)"),
    client.query("SELECT pg_advisory_xact_lock(hashtext('unbundle:use-case-referent-benefits-ddl'))"),
    ...statements.map((statement) => client.query(statement)),
  ]);
}

/**
 * Applica il DDL della 0028 in una sola transazione, serializzata dallo stesso advisory lock del file,
 * con `lock_timeout` di 3s come la 0027 (le colonne nuove e i due CHECK allargati prendono un lock breve
 * sulle loro tabelle; il blocco dei tipi della campanella prende anche il lock della 0025). In produzione
 * la applica questo self-heal, al primo avvio dopo il deploy, come la 0027 (RUNBOOK §10.15); il file a
 * mano resta la strada di riserva.
 */
export async function runUseCaseReferentThreadDdl(statements: readonly string[] = USE_CASE_REFERENT_THREAD_DDL): Promise<void> {
  const client = db.$client;
  await client.transaction([
    client.query("SELECT set_config('lock_timeout', '3s', true)"),
    client.query("SELECT pg_advisory_xact_lock(hashtext('unbundle:use-case-referent-thread-ddl'))"),
    ...statements.map((statement) => client.query(statement)),
  ]);
}

/**
 * Applica il DDL della 0029 in una sola transazione, serializzata dallo stesso advisory lock del file, con
 * `lock_timeout` di 3s come la 0028 (le tabelle sono nuove; il blocco dei tipi della campanella prende anche
 * il lock della 0025). In produzione la applica questo self-heal, al primo avvio dopo il deploy (RUNBOOK
 * §10.16); il file a mano resta la strada di riserva.
 */
export async function runProgramDdl(statements: readonly string[] = PROGRAM_DDL): Promise<void> {
  const client = db.$client;
  await client.transaction([
    client.query("SELECT set_config('lock_timeout', '3s', true)"),
    client.query("SELECT pg_advisory_xact_lock(hashtext('unbundle:use-case-program-ddl'))"),
    ...statements.map((statement) => client.query(statement)),
  ]);
}

/**
 * Applica il DDL della 0030 in una sola transazione, serializzata dallo stesso advisory lock del file, con
 * `lock_timeout` di 3s come la 0029 (le tabelle sono nuove; il blocco dei tipi della campanella prende anche
 * il lock della 0025). In produzione la applica questo self-heal, al primo avvio dopo il deploy; il file a
 * mano resta la strada di riserva.
 */
export async function runFactoryDdl(statements: readonly string[] = FACTORY_DDL): Promise<void> {
  const client = db.$client;
  await client.transaction([
    client.query("SELECT set_config('lock_timeout', '3s', true)"),
    client.query("SELECT pg_advisory_xact_lock(hashtext('unbundle:use-case-factory-ddl'))"),
    ...statements.map((statement) => client.query(statement)),
  ]);
}

/**
 * Applica il DDL della 0031 in una sola transazione, serializzata dallo stesso advisory lock del file, con
 * `lock_timeout` di 3s come la 0030 (le tabelle sono nuove; il blocco dei tipi della campanella prende anche il
 * lock della 0025). In produzione la applica questo self-heal, al primo avvio dopo il deploy; il file a mano resta
 * la strada di riserva.
 */
export async function runCliDdl(statements: readonly string[] = CLI_DDL): Promise<void> {
  const client = db.$client;
  await client.transaction([
    client.query("SELECT set_config('lock_timeout', '3s', true)"),
    client.query("SELECT pg_advisory_xact_lock(hashtext('unbundle:use-case-cli-ddl'))"),
    ...statements.map((statement) => client.query(statement)),
  ]);
}

/**
 * Applica il DDL della 0032 in una sola transazione, serializzata dallo stesso advisory lock del file, con
 * `lock_timeout` di 3s come la 0031 (le tabelle sono nuove; il blocco dei tipi della campanella prende anche il
 * lock della 0025). In produzione la applica questo self-heal, al primo avvio dopo il deploy; il file a mano resta
 * la strada di riserva.
 */
export async function runTasksDdl(statements: readonly string[] = TASKS_DDL): Promise<void> {
  const client = db.$client;
  await client.transaction([
    client.query("SELECT set_config('lock_timeout', '3s', true)"),
    client.query("SELECT pg_advisory_xact_lock(hashtext('unbundle:use-case-tasks-ddl'))"),
    ...statements.map((statement) => client.query(statement)),
  ]);
}

/**
 * Applica il DDL della 0033 in una sola transazione, serializzata dallo stesso advisory lock del file, con
 * `lock_timeout` di 3s come la 0032 (le tabelle sono nuove; il blocco dei tipi della campanella prende anche il
 * lock della 0025). In produzione la applica questo self-heal, al primo avvio dopo il deploy; il file a mano resta
 * la strada di riserva.
 */
export async function runGithubDdl(statements: readonly string[] = GITHUB_DDL): Promise<void> {
  const client = db.$client;
  await client.transaction([
    client.query("SELECT set_config('lock_timeout', '3s', true)"),
    client.query("SELECT pg_advisory_xact_lock(hashtext('unbundle:use-case-github-ddl'))"),
    ...statements.map((statement) => client.query(statement)),
  ]);
}

/**
 * Applica il DDL della 0034 in una sola transazione, serializzata dallo stesso advisory lock del file, con
 * `lock_timeout` di 3s come la 0033. In produzione la applica questo self-heal, al primo avvio dopo il deploy; il
 * file a mano resta la strada di riserva.
 */
export async function runProposalsDdl(statements: readonly string[] = PROPOSALS_DDL): Promise<void> {
  const client = db.$client;
  await client.transaction([
    client.query("SELECT set_config('lock_timeout', '3s', true)"),
    client.query("SELECT pg_advisory_xact_lock(hashtext('unbundle:use-case-proposals-ddl'))"),
    ...statements.map((statement) => client.query(statement)),
  ]);
}

/** Applica il DDL della 0035 in una sola transazione, con lo stesso advisory lock del file e `lock_timeout` di 3s. */
export async function runWorkspaceTeamDdl(statements: readonly string[] = WORKSPACE_TEAM_DDL): Promise<void> {
  const client = db.$client;
  await client.transaction([
    client.query("SELECT set_config('lock_timeout', '3s', true)"),
    client.query("SELECT pg_advisory_xact_lock(hashtext('unbundle:use-case-workspace-team-ddl'))"),
    ...statements.map((statement) => client.query(statement)),
  ]);
}

/**
 * Applica il DDL della 0036 in una sola transazione, con lo stesso advisory lock del file e `lock_timeout` di 3s, come la
 * 0034. In produzione la applica questo self-heal, al primo avvio dopo il deploy; il file a mano resta la strada di
 * riserva.
 */
export async function runEvalsDdl(statements: readonly string[] = EVALS_DDL): Promise<void> {
  const client = db.$client;
  await client.transaction([
    client.query("SELECT set_config('lock_timeout', '3s', true)"),
    client.query("SELECT pg_advisory_xact_lock(hashtext('unbundle:use-case-evals-ddl'))"),
    ...statements.map((statement) => client.query(statement)),
  ]);
}

/**
 * Applica il DDL della 0037 in una sola transazione, con lo stesso advisory lock del file e `lock_timeout` di 3s, come la
 * 0035. In produzione la applica questo self-heal, al primo avvio dopo il deploy; il file a mano resta la strada di
 * riserva.
 */
export async function runExternalBuildersDdl(statements: readonly string[] = EXTERNAL_BUILDERS_DDL): Promise<void> {
  const client = db.$client;
  await client.transaction([
    client.query("SELECT set_config('lock_timeout', '3s', true)"),
    client.query("SELECT pg_advisory_xact_lock(hashtext('unbundle:use-case-external-builders-ddl'))"),
    ...statements.map((statement) => client.query(statement)),
  ]);
}

/**
 * Applica il DDL della 0038 in una sola transazione, con lo stesso advisory lock del file e `lock_timeout` di 3s, come la
 * 0037. In produzione la applica questo self-heal, al primo avvio dopo il deploy; il file a mano resta la strada di
 * riserva. Il blocco della tesi del valore riempie la colonna nuova di `workspaces` solo quando la crea: una volta sola,
 * anche se il self-heal ripassa.
 */
export async function runContextDdl(statements: readonly string[] = CONTEXT_DDL): Promise<void> {
  const client = db.$client;
  await client.transaction([
    client.query("SELECT set_config('lock_timeout', '3s', true)"),
    client.query("SELECT pg_advisory_xact_lock(hashtext('unbundle:context-ddl'))"),
    ...statements.map((statement) => client.query(statement)),
  ]);
}

/**
 * Applica il DDL della 0039 in una sola transazione, con lo stesso advisory lock del file e `lock_timeout` di 3s, come la
 * 0036. In produzione la applica questo self-heal, al primo avvio dopo il deploy; il file a mano resta la strada di
 * riserva.
 */
export async function runMappingBoardDdl(statements: readonly string[] = MAPPING_BOARD_DDL): Promise<void> {
  const client = db.$client;
  await client.transaction([
    client.query("SELECT set_config('lock_timeout', '3s', true)"),
    client.query("SELECT pg_advisory_xact_lock(hashtext('unbundle:mapping-board-ddl'))"),
    ...statements.map((statement) => client.query(statement)),
  ]);
}

/**
 * Applica il DDL della 0040 in una sola transazione, con lo stesso advisory lock del file e `lock_timeout` di 3s, come la
 * 0039. In produzione la applica questo self-heal, al primo avvio dopo il deploy; il file a mano resta la strada di
 * riserva.
 */
export async function runTemplateFilesDdl(statements: readonly string[] = TEMPLATE_FILES_DDL): Promise<void> {
  const client = db.$client;
  await client.transaction([
    client.query("SELECT set_config('lock_timeout', '3s', true)"),
    client.query(`SELECT pg_advisory_xact_lock(hashtext('${TEMPLATE_FILES_ADVISORY_LOCK}'))`),
    ...statements.map((statement) => client.query(statement)),
  ]);
}

/**
 * Applica il DDL della 0041 in una sola transazione, con lo stesso advisory lock del file e `lock_timeout` di 3s, come la
 * 0040. Dentro, prima di allargare la campanella, prende anche il lock della 0025 (sempre dopo il suo, come la 0036). In
 * produzione la applica questo self-heal, al primo avvio dopo il deploy; il file a mano resta la strada di riserva.
 */
export async function runContextWorkDdl(statements: readonly string[] = CONTEXT_WORK_DDL): Promise<void> {
  const client = db.$client;
  await client.transaction([
    client.query("SELECT set_config('lock_timeout', '3s', true)"),
    client.query(`SELECT pg_advisory_xact_lock(hashtext('${CONTEXT_WORK_ADVISORY_LOCK}'))`),
    ...statements.map((statement) => client.query(statement)),
  ]);
}

/**
 * Applica il DDL della 0042 in una sola transazione, con lo stesso advisory lock del file e `lock_timeout` di 3s, come la
 * 0041. In produzione la applica questo self-heal, al primo avvio dopo il deploy; il file a mano resta la strada di
 * riserva.
 */
export async function runCiKeysDdl(statements: readonly string[] = CI_KEYS_DDL): Promise<void> {
  const client = db.$client;
  await client.transaction([
    client.query("SELECT set_config('lock_timeout', '3s', true)"),
    client.query(`SELECT pg_advisory_xact_lock(hashtext('${CI_KEYS_ADVISORY_LOCK}'))`),
    ...statements.map((statement) => client.query(statement)),
  ]);
}

/**
 * Applica il DDL della 0043 in una sola transazione, con lo stesso advisory lock del file e `lock_timeout` di 3s, come la
 * 0042. Il valore nuovo dell'enum non si usa nella stessa transazione (PostgreSQL non lo permette): qui non si usa. In
 * produzione la applica questo self-heal, al primo avvio dopo il deploy; il file a mano resta la strada di riserva.
 */
export async function runCaseOnlyDdl(statements: readonly string[] = CASE_ONLY_DDL): Promise<void> {
  const client = db.$client;
  await client.transaction([
    client.query("SELECT set_config('lock_timeout', '3s', true)"),
    client.query(`SELECT pg_advisory_xact_lock(hashtext('${CASE_ONLY_ADVISORY_LOCK}'))`),
    ...statements.map((statement) => client.query(statement)),
  ]);
}

/**
 * Applica il DDL della 0044 in una sola transazione, con lo stesso advisory lock del file e `lock_timeout` di 3s, come la
 * 0043. In produzione la applica questo self-heal, al primo avvio dopo il deploy; il file a mano resta la strada di
 * riserva.
 */
export async function runAirEmailDdl(statements: readonly string[] = AIR_EMAIL_DDL): Promise<void> {
  const client = db.$client;
  await client.transaction([
    client.query("SELECT set_config('lock_timeout', '3s', true)"),
    client.query(`SELECT pg_advisory_xact_lock(hashtext('${AIR_EMAIL_ADVISORY_LOCK}'))`),
    ...statements.map((statement) => client.query(statement)),
  ]);
}

/**
 * Applica il DDL della 0045 in una sola transazione, con lo stesso advisory lock del file e `lock_timeout` di 3s, come la
 * 0044. Dentro, prima di allargare la campanella, prende anche il lock della 0025 (sempre dopo il suo, come la 0041). In
 * produzione la applica questo self-heal, al primo avvio dopo il deploy; il file a mano resta la strada di riserva.
 */
export async function runEsercizioDdl(statements: readonly string[] = ESERCIZIO_DDL): Promise<void> {
  const client = db.$client;
  await client.transaction([
    client.query("SELECT set_config('lock_timeout', '3s', true)"),
    client.query(`SELECT pg_advisory_xact_lock(hashtext('${ESERCIZIO_ADVISORY_LOCK}'))`),
    ...statements.map((statement) => client.query(statement)),
  ]);
}

/**
 * Applica il DDL della 0046 in una sola transazione, con lo stesso advisory lock del file e `lock_timeout` di 3s, come la
 * 0045. Dentro, prima di allargare la campanella, prende anche il lock della 0025 (sempre dopo il suo, come la 0045). In
 * produzione la applica questo self-heal, al primo avvio dopo il deploy; il file a mano resta la strada di riserva.
 */
export async function runValoreDdl(statements: readonly string[] = VALORE_DDL): Promise<void> {
  const client = db.$client;
  await client.transaction([
    client.query("SELECT set_config('lock_timeout', '3s', true)"),
    client.query(`SELECT pg_advisory_xact_lock(hashtext('${VALORE_ADVISORY_LOCK}'))`),
    ...statements.map((statement) => client.query(statement)),
  ]);
}

async function schemaLooksCurrent(): Promise<boolean> {
  try {
    const result = (await db.execute(sql`
      SELECT (
        to_regtype('public.portfolio_review_status') IS NOT NULL
        AND to_regclass('public.workspace_memberships') IS NOT NULL
        AND to_regclass('public.workspace_invitations') IS NOT NULL
        AND to_regclass('public.workspace_invitation_acceptances') IS NOT NULL
        AND to_regclass('public.workspace_integration_tokens') IS NOT NULL
        AND to_regclass('public.external_contribution_submissions') IS NOT NULL
        AND to_regclass('public.workspace_scoring_models') IS NOT NULL
        AND to_regclass('public.ai_readiness_assessment_templates') IS NOT NULL
        AND to_regclass('public.ai_readiness_assessments') IS NOT NULL
        AND to_regclass('public.ai_readiness_respondents') IS NOT NULL
        AND to_regclass('public.ai_readiness_responses') IS NOT NULL
        AND to_regclass('public.ai_readiness_use_case_submissions') IS NOT NULL
        AND to_regclass('public.ai_readiness_scores') IS NOT NULL
        AND to_regclass('public.ai_readiness_exports') IS NOT NULL
        AND to_regclass('public.ai_readiness_audit_events') IS NOT NULL
        AND to_regclass('public.ai_readiness_insights') IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name = 'workspaces'
            AND column_name IN (
              'esg_enabled',
              'ai_transformation_team_name',
              'whatsapp_webhook_url',
              'unit_terminology',
              'portfolio_share_epoch'
            )
          GROUP BY table_name
          HAVING count(*) = 5
        )
        AND EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name = 'ai_readiness_respondents'
            AND column_name = 'survey_track'
        )
        AND EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name = 'ai_readiness_respondents'
            AND column_name = 'question_scope'
        )
        AND EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name = 'ai_readiness_use_case_submissions'
            AND column_name = 'people_involved'
        )
        AND EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name = 'use_cases'
            AND column_name IN (
              'portfolio_kind',
              'portfolio_review_status',
              'flow_description',
              'human_in_the_loop',
              'data_requirements',
              'sustainability_impact',
              'overall_impact_score',
              'overall_feasibility_score',
              'overall_esg_score',
              'overall_score',
              'custom_scores'
            )
          GROUP BY table_name
          HAVING count(*) = 11
        )
        AND EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name = 'slack_use_case_drafts'
            AND column_name IN (
              'contribution_kind',
              'slack_channel_id',
              'sustainability_impact',
              'reminder_24h_sent_at',
              'abandoned_at'
            )
          GROUP BY table_name
          HAVING count(*) = 5
        )
        AND EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name = 'weekly_signals'
            AND column_name = 'is_read'
        )
        AND EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name = 'slack_installations'
            AND column_name = 'installed_by'
        )
        AND EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name = 'workspace_scoring_models'
            AND column_name IN ('impact_flag_enabled', 'config', 'updated_by_user_id')
          GROUP BY table_name
          HAVING count(*) = 3
        )
        AND ${sql.raw(CONNECTOR_PROBE_SQL)}
        AND ${sql.raw(USE_CASE_HUB_PROBE_SQL)}
        AND ${sql.raw(USE_CASE_VALUE_PROBE_SQL)}
        AND ${sql.raw(USE_CASE_HISTORY_PROBE_SQL)}
        AND ${sql.raw(USE_CASE_REFERENTS_PROBE_SQL)}
        AND ${sql.raw(USE_CASE_ALERTS_PROBE_SQL)}
        AND ${sql.raw(USE_CASE_REFERENT_CHECK_PROBE_SQL)}
        AND ${sql.raw(USE_CASE_REFERENT_BENEFITS_PROBE_SQL)}
        AND ${sql.raw(USE_CASE_REFERENT_THREAD_PROBE_SQL)}
        AND ${sql.raw(PROGRAM_PROBE_SQL)}
        AND ${sql.raw(FACTORY_PROBE_SQL)}
        AND ${sql.raw(CLI_PROBE_SQL)}
        AND ${sql.raw(TASKS_PROBE_SQL)}
        AND ${sql.raw(GITHUB_PROBE_SQL)}
        AND ${sql.raw(PROPOSALS_PROBE_SQL)}
        AND ${sql.raw(WORKSPACE_TEAM_PROBE_SQL)}
        AND ${sql.raw(EVALS_PROBE_SQL)}
        AND ${sql.raw(EXTERNAL_BUILDERS_PROBE_SQL)}
        AND ${sql.raw(CONTEXT_PROBE_SQL)}
        AND ${sql.raw(MAPPING_BOARD_PROBE_SQL)}
        AND ${sql.raw(TEMPLATE_FILES_PROBE_SQL)}
        AND ${sql.raw(CONTEXT_WORK_PROBE_SQL)}
        AND ${sql.raw(CI_KEYS_PROBE_SQL)}
        AND ${sql.raw(CASE_ONLY_PROBE_SQL)}
        AND ${sql.raw(AIR_EMAIL_PROBE_SQL)}
        AND ${sql.raw(ESERCIZIO_PROBE_SQL)}
        AND ${sql.raw(VALORE_PROBE_SQL)}
      ) AS current;
    `)) as unknown as { rows?: Array<{ current?: unknown }> };
    return result.rows?.[0]?.current === true;
  } catch (err) {
    console.warn("[db/ensure-schema] schema probe failed, running self-heal:", err);
    return false;
  }
}

/**
 * Chiamata idempotente e sicura: **la prima invocazione** applica i catch-up,
 * le successive riutilizzano la stessa Promise (anche in caso di errore
 * viene re-triggered al prossimo caller per non restare in uno stato bloccato).
 */
export async function ensureDbSchema(): Promise<void> {
  if (ensureVersionApplied !== ENSURE_VERSION) {
    ensurePromise = null;
    ensureVersionApplied = ENSURE_VERSION;
  }
  if (ensurePromise) {
    // La 0024 era fallita (non fatale): un solo nuovo tentativo alla volta, dopo la pausa.
    if (referentsDdlFailedAt !== null && Date.now() - referentsDdlFailedAt >= REFERENTS_DDL_RETRY_MS) {
      referentsDdlFailedAt = Date.now();
      ensurePromise = ensurePromise.then(runUseCaseReferentsDdlSafely);
    }
    // La 0025 era fallita (non fatale): come la 0024, un tentativo alla volta, dopo la pausa.
    if (alertsDdlFailedAt !== null && Date.now() - alertsDdlFailedAt >= REFERENTS_DDL_RETRY_MS) {
      alertsDdlFailedAt = Date.now();
      ensurePromise = ensurePromise.then(runUseCaseAlertsDdlSafely);
    }
    // La 0026 era fallita (non fatale): come la 0024, un tentativo alla volta, dopo la pausa.
    if (referentCheckDdlFailedAt !== null && Date.now() - referentCheckDdlFailedAt >= REFERENTS_DDL_RETRY_MS) {
      referentCheckDdlFailedAt = Date.now();
      ensurePromise = ensurePromise.then(runUseCaseReferentCheckDdlSafely);
    }
    // La 0027 era fallita (non fatale): come la 0024, un tentativo alla volta, dopo la pausa.
    if (referentBenefitsDdlFailedAt !== null && Date.now() - referentBenefitsDdlFailedAt >= REFERENTS_DDL_RETRY_MS) {
      referentBenefitsDdlFailedAt = Date.now();
      ensurePromise = ensurePromise.then(runUseCaseReferentBenefitsDdlSafely);
    }
    // La 0028 era fallita (non fatale): come la 0024, un tentativo alla volta, dopo la pausa.
    if (referentThreadDdlFailedAt !== null && Date.now() - referentThreadDdlFailedAt >= REFERENTS_DDL_RETRY_MS) {
      referentThreadDdlFailedAt = Date.now();
      ensurePromise = ensurePromise.then(runUseCaseReferentThreadDdlSafely);
    }
    // La 0029 era fallita (non fatale): come la 0024, un tentativo alla volta, dopo la pausa.
    if (programDdlFailedAt !== null && Date.now() - programDdlFailedAt >= REFERENTS_DDL_RETRY_MS) {
      programDdlFailedAt = Date.now();
      ensurePromise = ensurePromise.then(runProgramDdlSafely);
    }
    // La 0030 era fallita (non fatale): come la 0024, un tentativo alla volta, dopo la pausa.
    if (factoryDdlFailedAt !== null && Date.now() - factoryDdlFailedAt >= REFERENTS_DDL_RETRY_MS) {
      factoryDdlFailedAt = Date.now();
      ensurePromise = ensurePromise.then(runFactoryDdlSafely);
    }
    // La 0031 era fallita (non fatale): come la 0024, un tentativo alla volta, dopo la pausa.
    if (cliDdlFailedAt !== null && Date.now() - cliDdlFailedAt >= REFERENTS_DDL_RETRY_MS) {
      cliDdlFailedAt = Date.now();
      ensurePromise = ensurePromise.then(runCliDdlSafely);
    }
    // La 0032 era fallita (non fatale): come la 0024, un tentativo alla volta, dopo la pausa.
    if (tasksDdlFailedAt !== null && Date.now() - tasksDdlFailedAt >= REFERENTS_DDL_RETRY_MS) {
      tasksDdlFailedAt = Date.now();
      ensurePromise = ensurePromise.then(runTasksDdlSafely);
    }
    // La 0033 era fallita (non fatale): come la 0024, un tentativo alla volta, dopo la pausa.
    if (githubDdlFailedAt !== null && Date.now() - githubDdlFailedAt >= REFERENTS_DDL_RETRY_MS) {
      githubDdlFailedAt = Date.now();
      ensurePromise = ensurePromise.then(runGithubDdlSafely);
    }
    // La 0034 era fallita (non fatale): come la 0024, un tentativo alla volta, dopo la pausa.
    if (proposalsDdlFailedAt !== null && Date.now() - proposalsDdlFailedAt >= REFERENTS_DDL_RETRY_MS) {
      proposalsDdlFailedAt = Date.now();
      ensurePromise = ensurePromise.then(runProposalsDdlSafely);
    }
    // La 0035 era fallita (non fatale): come la 0024, un tentativo alla volta, dopo la pausa.
    if (workspaceTeamDdlFailedAt !== null && Date.now() - workspaceTeamDdlFailedAt >= REFERENTS_DDL_RETRY_MS) {
      workspaceTeamDdlFailedAt = Date.now();
      ensurePromise = ensurePromise.then(runWorkspaceTeamDdlSafely);
    }
    // La 0036 era fallita (non fatale): come la 0024, un tentativo alla volta, dopo la pausa.
    if (evalsDdlFailedAt !== null && Date.now() - evalsDdlFailedAt >= REFERENTS_DDL_RETRY_MS) {
      evalsDdlFailedAt = Date.now();
      ensurePromise = ensurePromise.then(runEvalsDdlSafely);
    }
    // La 0037 era fallita (non fatale): come la 0024, un tentativo alla volta, dopo la pausa.
    if (externalBuildersDdlFailedAt !== null && Date.now() - externalBuildersDdlFailedAt >= REFERENTS_DDL_RETRY_MS) {
      externalBuildersDdlFailedAt = Date.now();
      ensurePromise = ensurePromise.then(runExternalBuildersDdlSafely);
    }
    // La 0038 era fallita (non fatale): come la 0024, un tentativo alla volta, dopo la pausa.
    if (contextDdlFailedAt !== null && Date.now() - contextDdlFailedAt >= REFERENTS_DDL_RETRY_MS) {
      contextDdlFailedAt = Date.now();
      ensurePromise = ensurePromise.then(runContextDdlSafely);
    }
    // La 0039 era fallita (non fatale): come la 0024, un tentativo alla volta, dopo la pausa.
    if (mappingBoardDdlFailedAt !== null && Date.now() - mappingBoardDdlFailedAt >= REFERENTS_DDL_RETRY_MS) {
      mappingBoardDdlFailedAt = Date.now();
      ensurePromise = ensurePromise.then(runMappingBoardDdlSafely);
    }
    // La 0040 era fallita (non fatale): come la 0024, un tentativo alla volta, dopo la pausa.
    if (templateFilesDdlFailedAt !== null && Date.now() - templateFilesDdlFailedAt >= REFERENTS_DDL_RETRY_MS) {
      templateFilesDdlFailedAt = Date.now();
      ensurePromise = ensurePromise.then(runTemplateFilesDdlSafely);
    }
    // La 0041 era fallita (non fatale): come la 0024, un tentativo alla volta, dopo la pausa.
    if (contextWorkDdlFailedAt !== null && Date.now() - contextWorkDdlFailedAt >= REFERENTS_DDL_RETRY_MS) {
      contextWorkDdlFailedAt = Date.now();
      ensurePromise = ensurePromise.then(runContextWorkDdlSafely);
    }
    // La 0042 era fallita (non fatale): come la 0024, un tentativo alla volta, dopo la pausa.
    if (ciKeysDdlFailedAt !== null && Date.now() - ciKeysDdlFailedAt >= REFERENTS_DDL_RETRY_MS) {
      ciKeysDdlFailedAt = Date.now();
      ensurePromise = ensurePromise.then(runCiKeysDdlSafely);
    }
    // La 0043 era fallita (non fatale): come la 0024, un tentativo alla volta, dopo la pausa.
    if (caseOnlyDdlFailedAt !== null && Date.now() - caseOnlyDdlFailedAt >= REFERENTS_DDL_RETRY_MS) {
      caseOnlyDdlFailedAt = Date.now();
      ensurePromise = ensurePromise.then(runCaseOnlyDdlSafely);
    }
    // La 0044 era fallita (non fatale): come la 0024, un tentativo alla volta, dopo la pausa.
    if (airEmailDdlFailedAt !== null && Date.now() - airEmailDdlFailedAt >= REFERENTS_DDL_RETRY_MS) {
      airEmailDdlFailedAt = Date.now();
      ensurePromise = ensurePromise.then(runAirEmailDdlSafely);
    }
    // La 0045 era fallita (non fatale): come la 0024, un tentativo alla volta, dopo la pausa.
    if (esercizioDdlFailedAt !== null && Date.now() - esercizioDdlFailedAt >= REFERENTS_DDL_RETRY_MS) {
      esercizioDdlFailedAt = Date.now();
      ensurePromise = ensurePromise.then(runEsercizioDdlSafely);
    }
    // La 0046 era fallita (non fatale): come la 0024, un tentativo alla volta, dopo la pausa.
    if (valoreDdlFailedAt !== null && Date.now() - valoreDdlFailedAt >= REFERENTS_DDL_RETRY_MS) {
      valoreDdlFailedAt = Date.now();
      ensurePromise = ensurePromise.then(runValoreDdlSafely);
    }
    return ensurePromise;
  }
  ensurePromise = (async () => {
    // Nei cold start serverless evitiamo decine di DDL idempotenti se il DB è già allineato.
    if (await schemaLooksCurrent()) return;
    await runOnce();
  })().catch((err) => {
    ensurePromise = null;
    console.error("[db/ensure-schema] self-heal failed:", err);
    throw err;
  });
  return ensurePromise;
}

// ─── Casi d'uso (uc_*): self-heal separato ──────────────────────────
//
// Separato da `runOnce()`/`schemaLooksCurrent()` (PIANO §2.5, D35): un DDL uc che
// fallisce rende «Sezione non disponibile» le sole rotte uc e non tocca
// assessment, portafoglio, Slack e formazione. Lo chiamano solo i moduli
// `queries/uc-*.ts`, e solo con `UC_ENABLED === "true"`: senza flag nessuna
// tabella uc viene creata.
//
// In produzione (`VERCEL_ENV=production`) il self-heal uc è spento, salvo un
// `UC_SCHEMA_SELF_HEAL=on` scritto a mano (`ucSelfHealEnabled`, DESIGN §7.1
// P0-2): l'app esegue solo la sonda e, se lo schema non è aggiornato, la sezione
// risponde 503 finché la 0018 non è applicata a mano (`docs/casi-duso/RUNBOOK.md`).
// Così il DDL uc non parte da una richiesta in produzione.
//
// Regola per il futuro: ogni colonna uc nuova va in `src/lib/uc/ddl.ts`
// (`ADD COLUMN IF NOT EXISTS`), in `UC_ADDITIVE_COLUMNS` e qui in
// `UC_ENSURE_VERSION`. Il probe confronta anche l'impronta del DDL e, in una
// colonna a parte, guarda l'indice unico tra dossier e scheda (versione 2,
// docs/use-case/DESIGN.md §10.4). Con un doppione il DDL salta l'indice e la
// sezione resta disponibile, con il self-heal acceso e spento: conta solo
// `current`. Il log lo dice (`doppioni_dossier`, o `indice_unico_assente` se i
// doppioni non ci sono più e manca solo la 0018 da riapplicare), una volta per
// avvio a freddo. Il self-heal acceso riprova a ogni avvio a freddo solo il
// blocco dell'indice, non tutto il DDL, e un suo errore non spegne la sezione.
//
// Gli import della parte uc stanno qui e non in testa al file: la testa è della
// parte principale (hub, connettore), così le unioni in avanti non si toccano.

import { UC_DOSSIER_DUPLICATES_SQL, UC_UNIQUE_DOSSIER_INDEX_DDL } from "../uc/ddl.ts";
import { errorCodeOf, pgCodeOf, ucLog, ucLogError } from "../uc/log.ts";
import { ucSelfHealEnabled } from "../uc/platform.ts";

/** Incrementa ad ogni modifica al DDL uc: così i worker warm ri-eseguono il controllo. */
const UC_ENSURE_VERSION = 3;

/** La sezione «Casi d'uso» è spenta (`UC_ENABLED` diverso da "true"). */
export class UcSchemaDisabledError extends Error {
  constructor() {
    super("Sezione Casi d'uso disattivata (UC_ENABLED).");
    this.name = "UcSchemaDisabledError";
  }
}

/** Self-heal spento (`UC_SCHEMA_SELF_HEAL=off`) e sonda falsa: lo schema uc si aggiorna a mano. */
export class UcSchemaNotCurrentError extends Error {
  readonly code = "schema_non_aggiornato";
  constructor() {
    super("Schema dei Casi d'uso non aggiornato: applica la migrazione 0018 (self-heal spento).");
    this.name = "UcSchemaNotCurrentError";
  }
}

/** Esito della sonda uc (`UC_PROBE_SQL`). */
export interface UcSchemaState {
  /** Schema allineato al DDL uc: la sezione può servire. */
  current: boolean;
  /** C'è l'indice unico tra dossier e scheda (il DDL lo salta finché c'è un doppione). */
  uniqueIndex: boolean;
}

/** Schema aggiornato ma senza indice unico: doppioni da sistemare, o solo la 0018 da riapplicare. */
export type UcMissingIndexCode = "doppioni_dossier" | "indice_unico_assente";

export interface UcSchemaEnsurerDeps {
  enabled: () => boolean;
  /** Le FK uc puntano a tabelle esistenti: prima si allinea lo schema dell'app. */
  ensureBase: () => Promise<void>;
  probe: () => Promise<UcSchemaState>;
  apply: (statements: readonly string[]) => Promise<void>;
  ddl: readonly string[];
  /** Con lo schema già aggiornato e l'indice unico assente si applica solo questo. Predefinito: `[UC_UNIQUE_DOSSIER_INDEX_DDL]`. */
  indexDdl?: readonly string[];
  /** Falso con il self-heal spento (`ucSelfHealEnabled`): solo la sonda, mai il DDL. Predefinito: acceso. */
  selfHeal?: () => boolean;
  /** Ci sono doppioni? Letta solo con lo schema aggiornato e l'indice assente; un errore vale «sì». Predefinito: sì. */
  duplicates?: () => Promise<boolean>;
  log?: Pick<Console, "warn" | "error">;
  /** Schema aggiornato senza indice unico: la sezione resta disponibile e lo si dice qui. Predefinito: `log.warn`. */
  missingIndex?: (code: UcMissingIndexCode, op: "self_heal" | "sonda") => void;
  /** Il blocco dell'indice da solo è fallito (lock, rete): la sezione resta disponibile. Predefinito: `log.warn`. */
  indexFailed?: (err: unknown) => void;
}

/**
 * Self-heal uc con promessa memoizzata propria; un errore la azzera per il
 * prossimo tentativo. Con il self-heal spento una sonda con `current` falso
 * rifiuta con `UcSchemaNotCurrentError`, senza toccare lo schema, e non si
 * memoizza: dopo l'applicazione manuale della migrazione la richiesta dopo
 * riparte senza deploy.
 *
 * L'indice unico tra dossier e scheda non spegne mai la sezione (DESIGN §10.4):
 * con `current` vero e l'indice assente la promessa si risolve, e si memoizza,
 * dopo una riga di log (`missingIndex`). Il self-heal acceso prova solo il blocco
 * dell'indice (`indexDdl`), che lo crea se i doppioni non ci sono più: tutto il
 * DDL, con i lock su ogni tabella uc, si ripete solo con `current` falso. Se quel
 * blocco fallisce lo dice `indexFailed` e la promessa si risolve lo stesso.
 * «Sonda falsa dopo il DDL» resta solo per uno schema che il DDL non ha allineato.
 */
export function createUcSchemaEnsurer(deps: UcSchemaEnsurerDeps): { ensure: () => Promise<void>; reset: () => void } {
  const log = deps.log ?? console;
  const missingIndex = deps.missingIndex ?? ((code: UcMissingIndexCode) => log.warn(`[db/ensure-schema] uc unique dossier index missing (${code})`));
  const indexFailed = deps.indexFailed ?? ((err: unknown) => log.warn("[db/ensure-schema] uc unique dossier index not applied:", err));
  const indexDdl = deps.indexDdl ?? [UC_UNIQUE_DOSSIER_INDEX_DDL];
  let promise: Promise<void> | null = null;
  return {
    ensure() {
      if (!deps.enabled()) return Promise.reject(new UcSchemaDisabledError());
      if (promise) return promise;
      const selfHeal = deps.selfHeal ? deps.selfHeal() : true;
      const reportMissingIndex = async () => {
        const duplicates = deps.duplicates ? await deps.duplicates().catch(() => true) : true;
        missingIndex(duplicates ? "doppioni_dossier" : "indice_unico_assente", selfHeal ? "self_heal" : "sonda");
      };
      promise = (async () => {
        if (!selfHeal) {
          const state = await deps.probe();
          if (!state.current) throw new UcSchemaNotCurrentError();
          if (!state.uniqueIndex) await reportMissingIndex();
          return;
        }
        await deps.ensureBase();
        const before = await deps.probe();
        if (before.current && before.uniqueIndex) return;
        if (before.current) {
          // Lo schema serve già: solo l'indice, e un suo errore non spegne la sezione.
          const applied = await deps.apply(indexDdl).then(
            () => true,
            (err: unknown) => {
              indexFailed(err);
              return false;
            },
          );
          if (!applied || !(await deps.probe()).uniqueIndex) await reportMissingIndex();
          return;
        }
        await deps.apply(deps.ddl);
        const after = await deps.probe();
        if (!after.current) log.warn("[db/ensure-schema] uc schema probe still false after self-heal");
        else if (!after.uniqueIndex) await reportMissingIndex();
      })().catch((err) => {
        promise = null;
        if (err instanceof UcSchemaNotCurrentError) log.error("[db/ensure-schema] uc schema not current and the uc self-heal is off");
        else log.error("[db/ensure-schema] uc self-heal failed:", err);
        throw err;
      });
      return promise;
    },
    reset() {
      promise = null;
    },
  };
}

/** Sonda uc: schema allineato al DDL corrente (tabelle, funzioni, trigger, CHECK, impronta) e indice unico. */
export async function ucSchemaState(): Promise<UcSchemaState> {
  try {
    const result = (await db.execute(sql.raw(UC_PROBE_SQL))) as unknown as { rows?: Array<{ current?: unknown; unique_index?: unknown }> };
    const row = result.rows?.[0];
    return { current: row?.current === true, uniqueIndex: row?.unique_index === true };
  } catch (err) {
    ucLog({ level: "warn", area: "uc.schema", op: "sonda", code: errorCodeOf(err), pgCode: pgCodeOf(err) });
    return { current: false, uniqueIndex: false };
  }
}

/** Vero se il self-heal uc non ha nulla da fare: schema allineato e indice unico presente. */
export async function ucSchemaLooksCurrent(): Promise<boolean> {
  const state = await ucSchemaState();
  return state.current && state.uniqueIndex;
}

/** Ci sono doppioni tra dossier e scheda (righe complete e incomplete)? Nel dubbio sì: il rimedio è `dossier-dups`. */
export async function ucDossierDuplicates(): Promise<boolean> {
  try {
    const result = (await db.execute(sql.raw(UC_DOSSIER_DUPLICATES_SQL))) as unknown as { rows?: Array<{ duplicates?: unknown }> };
    return result.rows?.[0]?.duplicates !== false;
  } catch (err) {
    ucLog({ level: "warn", area: "uc.schema", op: "doppioni", code: errorCodeOf(err), pgCode: pgCodeOf(err) });
    return true;
  }
}

/**
 * Applica il DDL uc in una sola transazione, serializzata da un advisory lock:
 * o tutto o niente, e due avvii a freddo non si pestano i piedi. Il NOTICE di un
 * indice unico saltato non arriva fin qui: lo dice la sonda dopo il DDL.
 */
export async function runUcOnce(statements: readonly string[] = UC_DDL): Promise<void> {
  const client = db.$client;
  await client.transaction([
    client.query("SELECT pg_advisory_xact_lock(hashtext('unbundle:uc-ddl'))"),
    ...statements.map((statement) => client.query(statement)),
  ]);
}

/** Log del self-heal uc in una riga JSON (P0-6): codici, mai l'errore per esteso. */
const ucSchemaLog: Pick<Console, "warn" | "error"> = {
  warn: () => {
    ucLog({ level: "warn", area: "uc.schema", op: "self_heal", code: "sonda_falsa_dopo_ddl" });
  },
  error: (_message?: unknown, err?: unknown) => {
    if (err === undefined) ucLog({ level: "error", area: "uc.schema", op: "sonda", code: "schema_non_aggiornato" });
    else ucLogError({ area: "uc.schema", op: "self_heal" }, err);
  },
};

const ucEnsurer = createUcSchemaEnsurer({
  enabled: () => process.env.UC_ENABLED === "true",
  ensureBase: ensureDbSchema,
  probe: ucSchemaState,
  apply: runUcOnce,
  ddl: UC_DDL,
  selfHeal: () => ucSelfHealEnabled(process.env),
  duplicates: ucDossierDuplicates,
  log: ucSchemaLog,
  missingIndex: (code, op) => {
    ucLog({ level: "warn", area: "uc.schema", op, code });
  },
  indexFailed: (err) => {
    ucLog({ level: "warn", area: "uc.schema", op: "self_heal", code: "indice_unico_non_applicato", pgCode: pgCodeOf(err) });
  },
});
let ucEnsureVersionApplied = 0;

/**
 * Self-heal delle tabelle uc. Rifiuta con `UcSchemaDisabledError` se la sezione
 * è spenta e con `UcSchemaNotCurrentError` se il self-heal è spento e lo schema
 * non è aggiornato (le rotte uc rispondono 503).
 */
export async function ensureUcSchema(): Promise<void> {
  if (ucEnsureVersionApplied !== UC_ENSURE_VERSION) {
    ucEnsurer.reset();
    ucEnsureVersionApplied = UC_ENSURE_VERSION;
  }
  return ucEnsurer.ensure();
}
