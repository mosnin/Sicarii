-- Scalar: complete Supabase/Postgres schema.
-- GENERATED from prisma/schema.prisma by scripts/supabase-sql.mjs. Do not edit
-- by hand: change the schema, then run `node scripts/supabase-sql.mjs`.
-- tests/supabase-sql.test.ts fails when this file and the schema disagree.
--
-- Run it in the Supabase SQL Editor. On a fresh database it builds everything;
-- re-running it is safe, and on a database built from an older copy it adds the
-- tables, indexes, foreign keys and backfillable columns that are missing.
-- Review any required field without a default and plan its backfill separately.
-- It ends by locking every table away from Supabase's Data API roles
-- (scripts/lockdown-sql.mjs).
-- The app generates row ids (uuid) and updatedAt itself, as Prisma expects.

-- gen_random_uuid() lives here (only for rows inserted by hand).
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateExtension
CREATE EXTENSION IF NOT EXISTS "vector";

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "EntityStatus" AS ENUM ('NEW', 'ENRICHED', 'ARCHIVED');
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "ContactStatus" AS ENUM ('NEW', 'ENRICHED', 'CONTACTED', 'REPLIED', 'QUALIFIED', 'WON', 'LOST', 'ARCHIVED');
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "Emaildirection" AS ENUM ('INBOUND', 'OUTBOUND');
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "CallDirection" AS ENUM ('INBOUND', 'OUTBOUND');
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "SocialChannel" AS ENUM ('LINKEDIN', 'X', 'INSTAGRAM', 'FACEBOOK', 'OTHER');
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "SocialDirection" AS ENUM ('INBOUND', 'OUTBOUND');
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "PipelineStage" AS ENUM ('NEW', 'ENRICHED', 'PROSPECTING', 'ENGAGING', 'REPLYING', 'WON', 'LOST');
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "ConversationStatus" AS ENUM ('OPEN', 'AWAITING_REPLY', 'STALLED', 'CLOSED');
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "BreakupDraftStatus" AS ENUM ('PENDING', 'APPROVED', 'SENT', 'DISMISSED');
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "VariantKind" AS ENUM ('SUBJECT', 'OPENER');
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "AutopilotStatus" AS ENUM ('draft', 'approved', 'active', 'paused', 'exhausted', 'completed');
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "AutopilotCategory" AS ENUM ('discovery', 'enrichment', 'outreach', 'other');
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "SignalKind" AS ENUM ('JOB_CHANGE', 'FUNDING', 'HIRING', 'TECH_STACK', 'INTENT', 'REPLY', 'MEETING');
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "MailboxProvider" AS ENUM ('AGENTMAIL', 'GMAIL', 'MICROSOFT', 'SMTP');
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "MailboxStatus" AS ENUM ('ACTIVE', 'PAUSED', 'ERROR');
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "CampaignStatus" AS ENUM ('DRAFT', 'ACTIVE', 'PAUSED', 'ARCHIVED');
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "EnrollmentStatus" AS ENUM ('ACTIVE', 'COMPLETED', 'STOPPED');
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "OutboundKind" AS ENUM ('COLD', 'FOLLOW_UP', 'BREAKUP', 'REPLY', 'LEAD_ANSWER', 'MANUAL');
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "OutboundStatus" AS ENUM ('PENDING_APPROVAL', 'APPROVED', 'HELD', 'SENDING', 'SENT', 'MAYBE_SENT', 'FAILED', 'CANCELLED', 'REJECTED');
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "MailDirection" AS ENUM ('INBOUND', 'OUTBOUND');
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "SuppressionKind" AS ENUM ('EMAIL', 'DOMAIN', 'PHONE');
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- CreateTable
CREATE TABLE IF NOT EXISTS "users" (
    "id" TEXT NOT NULL,
    "clerkId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "firstName" TEXT,
    "lastName" TEXT,
    "imageUrl" TEXT,
    "role" TEXT NOT NULL DEFAULT 'member',
    "accountType" TEXT NOT NULL DEFAULT 'user',
    "workspaceName" TEXT,
    "productContext" TEXT,
    "agentMailApiKey" TEXT,
    "agentPhoneApiKey" TEXT,
    "taskWebhookUrl" TEXT,
    "autoRadar" BOOLEAN NOT NULL DEFAULT true,
    "plan" TEXT NOT NULL DEFAULT 'beta',
    "creditsRemaining" INTEGER NOT NULL DEFAULT 10000,
    "reservedCredits" INTEGER NOT NULL DEFAULT 0,
    "walletState" TEXT NOT NULL DEFAULT 'local',
    "creditsResetAt" TIMESTAMP(3),
    "stripeCustomerId" TEXT,
    "lastSeenAt" TIMESTAMP(3),
    "voiceEnabled" BOOLEAN NOT NULL DEFAULT false,
    "voiceInboundSecret" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "team_members" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'member',
    "clerkMembershipId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "team_members_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "credit_ledger" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "delta" INTEGER NOT NULL,
    "balanceAfter" INTEGER NOT NULL,
    "action" TEXT NOT NULL,
    "ref" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "credit_ledger_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "conversations" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "title" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "conversations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "messages" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "memory_chunks" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "refId" TEXT,
    "content" TEXT NOT NULL,
    "embedding" vector(1536),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "memory_chunks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "api_keys" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "hashedKey" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "last4" TEXT NOT NULL,
    "createdById" TEXT,
    "accessProfile" TEXT NOT NULL DEFAULT 'workspace',
    "projectId" TEXT,
    "expiresAt" TIMESTAMP(3),
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "orbColor" TEXT,

    CONSTRAINT "api_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "entities" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "domain" TEXT,
    "website" TEXT,
    "logoUrl" TEXT,
    "phone" TEXT,
    "industry" TEXT,
    "location" TEXT,
    "lat" DOUBLE PRECISION,
    "lng" DOUBLE PRECISION,
    "geocodedAt" TIMESTAMP(3),
    "description" TEXT,
    "size" TEXT,
    "status" "EntityStatus" NOT NULL DEFAULT 'NEW',
    "source" TEXT,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "notes" TEXT,
    "enrichment" JSONB,
    "sharedFromId" TEXT,
    "enrichmentCorrectedAt" TIMESTAMP(3),
    "emailPattern" TEXT,
    "timezone" TEXT,
    "profiledAt" TIMESTAMP(3),
    "fitScore" INTEGER,
    "fitReasons" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "entities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "geocode_cache" (
    "id" TEXT NOT NULL,
    "query" TEXT NOT NULL,
    "lat" DOUBLE PRECISION,
    "lng" DOUBLE PRECISION,
    "displayName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "geocode_cache_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "contacts" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "entityId" TEXT,
    "name" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "company" TEXT,
    "title" TEXT,
    "website" TEXT,
    "linkedin" TEXT,
    "facebook" TEXT,
    "instagram" TEXT,
    "twitter" TEXT,
    "location" TEXT,
    "imageUrl" TEXT,
    "status" "ContactStatus" NOT NULL DEFAULT 'NEW',
    "source" TEXT,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "notes" TEXT,
    "lastContactedAt" TIMESTAMP(3),
    "enrichment" JSONB,
    "sharedFromId" TEXT,
    "enrichmentCorrectedAt" TIMESTAMP(3),
    "emailStatus" TEXT,
    "emailCheckedAt" TIMESTAMP(3),
    "timezone" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "contacts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "activities" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "contactId" TEXT,
    "entityId" TEXT,
    "kind" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "channel" TEXT,
    "actorId" TEXT,
    "actorLabel" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "activities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "processed_events" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "processed_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "idempotency_keys" (
    "key" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "idempotency_keys_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "revoked_tokens" (
    "jti" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "revoked_tokens_pkey" PRIMARY KEY ("jti")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "contact_emails" (
    "id" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "agentMailMessageId" TEXT,
    "agentMailThreadId" TEXT,
    "direction" "Emaildirection" NOT NULL,
    "fromAddr" TEXT,
    "toAddr" TEXT,
    "subject" TEXT,
    "body" TEXT,
    "savedAsContext" BOOLEAN NOT NULL DEFAULT false,
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contact_emails_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "contact_social_messages" (
    "id" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "channel" "SocialChannel" NOT NULL,
    "direction" "SocialDirection" NOT NULL,
    "body" TEXT NOT NULL,
    "threadRef" TEXT,
    "savedAsContext" BOOLEAN NOT NULL DEFAULT false,
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contact_social_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "contact_calls" (
    "id" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "agentPhoneCallId" TEXT,
    "direction" "CallDirection" NOT NULL,
    "fromNumber" TEXT,
    "toNumber" TEXT,
    "status" TEXT,
    "durationSec" INTEGER,
    "summary" TEXT,
    "transcript" TEXT,
    "recordingUrl" TEXT,
    "savedAsContext" BOOLEAN NOT NULL DEFAULT false,
    "startedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contact_calls_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "intent_monitors" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "query" TEXT NOT NULL,
    "frequency" TEXT NOT NULL DEFAULT 'daily',
    "exaMonitorId" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "autoAdd" BOOLEAN NOT NULL DEFAULT true,
    "autoSeeded" BOOLEAN NOT NULL DEFAULT false,
    "lastRunAt" TIMESTAMP(3),
    "nextRunAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "intent_monitors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "monitor_runs" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "monitorId" TEXT NOT NULL,
    "items" JSONB,
    "found" INTEGER NOT NULL DEFAULT 0,
    "added" INTEGER NOT NULL DEFAULT 0,
    "addedToCrm" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "monitor_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "swarm_runs" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "goal" TEXT NOT NULL,
    "angles" TEXT[],
    "angleSource" TEXT NOT NULL DEFAULT 'derived',
    "found" INTEGER NOT NULL DEFAULT 0,
    "merged" INTEGER NOT NULL DEFAULT 0,
    "added" INTEGER NOT NULL DEFAULT 0,
    "skipped" INTEGER NOT NULL DEFAULT 0,
    "creditsSpent" INTEGER NOT NULL DEFAULT 0,
    "items" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "swarm_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "research_schedules" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "query" TEXT NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'linkup',
    "depth" TEXT NOT NULL DEFAULT 'deep',
    "frequency" TEXT NOT NULL DEFAULT 'daily',
    "targetType" TEXT,
    "targetId" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "lastRunAt" TIMESTAMP(3),
    "nextRunAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "research_schedules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "segments" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "goal" TEXT,
    "source" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "segments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "contact_segments" (
    "id" TEXT NOT NULL,
    "segmentId" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "score" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contact_segments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "pipelines" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "goal" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "pipelines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "opportunity_committees" (
    "entryId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "actorId" TEXT NOT NULL,
    "members" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "opportunity_committees_pkey" PRIMARY KEY ("entryId","revision")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "pipeline_entries" (
    "opportunityKey" TEXT NOT NULL DEFAULT 'primary',
    "opportunityName" TEXT,
    "committeeRevision" INTEGER NOT NULL DEFAULT 0,
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "pipelineId" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "stage" "PipelineStage" NOT NULL DEFAULT 'NEW',
    "dealScore" INTEGER,
    "conversationStatus" "ConversationStatus" NOT NULL DEFAULT 'OPEN',
    "amount" INTEGER,
    "currency" TEXT,
    "lastActivityAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "pipeline_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "breakup_drafts" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "status" "BreakupDraftStatus" NOT NULL DEFAULT 'PENDING',
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "generatedFrom" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMP(3),

    CONSTRAINT "breakup_drafts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "outreach_variants" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "segmentId" TEXT,
    "kind" "VariantKind" NOT NULL,
    "text" TEXT NOT NULL,
    "sends" INTEGER NOT NULL DEFAULT 0,
    "replies" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "outreach_variants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "variant_sends" (
    "id" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "replied" BOOLEAN NOT NULL DEFAULT false,
    "repliedAt" TIMESTAMP(3),

    CONSTRAINT "variant_sends_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "field_provenance" (
    "id" TEXT NOT NULL,
    "recordType" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "field" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "confidence" INTEGER NOT NULL DEFAULT 80,
    "valueSnapshot" TEXT,
    "retrievedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "verifiedAt" TIMESTAMP(3),
    "stale" BOOLEAN NOT NULL DEFAULT false,
    "agentId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "field_provenance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "autopilot_plans" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "cadence" TEXT NOT NULL DEFAULT 'weekly',
    "status" "AutopilotStatus" NOT NULL DEFAULT 'draft',
    "totalCredits" INTEGER NOT NULL,
    "discoveryQuery" TEXT,
    "windowStart" TIMESTAMP(3),
    "windowEnd" TIMESTAMP(3),
    "approvedAt" TIMESTAMP(3),
    "approvedById" TEXT,
    "pausedReason" TEXT,
    "lastRunAt" TIMESTAMP(3),
    "nextRunAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "autopilot_plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "autopilot_allocations" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "category" "AutopilotCategory" NOT NULL,
    "allocated" INTEGER NOT NULL,
    "spent" INTEGER NOT NULL DEFAULT 0,
    "held" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "autopilot_allocations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "autopilot_runs" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "category" "AutopilotCategory" NOT NULL,
    "action" TEXT NOT NULL,
    "creditsSpent" INTEGER NOT NULL DEFAULT 0,
    "ref" TEXT,
    "summary" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "autopilot_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "oauth_clients" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "redirectUris" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "clientType" TEXT NOT NULL DEFAULT 'public',
    "disabledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "oauth_clients_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "oauth_grants" (
    "id" TEXT NOT NULL,
    "clientRowId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "reviewedName" TEXT,
    "documentRevision" TEXT,
    "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "redirectUri" TEXT NOT NULL,
    "resource" TEXT,
    "revokedAt" TIMESTAMP(3),
    "revokedBy" TEXT,
    "revokedReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "oauth_grants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "oauth_auth_codes" (
    "id" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "grantId" TEXT NOT NULL,
    "redirectUri" TEXT NOT NULL,
    "codeChallenge" TEXT NOT NULL,
    "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "resource" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "oauth_auth_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "oauth_tokens" (
    "id" TEXT NOT NULL,
    "grantId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "familyId" TEXT NOT NULL,
    "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "resource" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "rotatedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "lastUsedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "oauth_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "admetos_identities" (
    "id" TEXT NOT NULL,
    "issuer" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "lastSignInAt" TIMESTAMP(3) NOT NULL,
    "erasedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admetos_identities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "admetos_workspaces" (
    "id" TEXT NOT NULL,
    "issuer" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "endedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admetos_workspaces_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "admetos_membership_marks" (
    "id" TEXT NOT NULL,
    "issuer" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admetos_membership_marks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "admetos_agent_blocks" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admetos_agent_blocks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "admetos_retired_keys" (
    "kid" TEXT NOT NULL,
    "retiredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admetos_retired_keys_pkey" PRIMARY KEY ("kid")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "admetos_sessions" (
    "id" TEXT NOT NULL,
    "issuer" TEXT NOT NULL,
    "sid" TEXT,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admetos_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "admetos_logout_tokens" (
    "id" TEXT NOT NULL,
    "issuer" TEXT NOT NULL,
    "jti" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admetos_logout_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "admetos_outbox" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "envelope" JSONB NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "publishedAt" TIMESTAMP(3),
    "droppedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "claimId" TEXT,
    "redrivenAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admetos_outbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "admetos_subscriptions" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "subscriptionId" TEXT NOT NULL,
    "filter" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "sealedSecret" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admetos_subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "admetos_inbound_events" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "subject" TEXT,
    "subjectSeq" INTEGER,
    "outcome" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admetos_inbound_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "admetos_links" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "recordType" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "rel" TEXT NOT NULL,
    "urn" TEXT NOT NULL,
    "is" TEXT,
    "title" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admetos_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "signals" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "contactId" TEXT,
    "entityId" TEXT,
    "kind" "SignalKind" NOT NULL,
    "title" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "detector" TEXT NOT NULL,
    "score" INTEGER NOT NULL,
    "observedAt" TIMESTAMP(3) NOT NULL,
    "verifiedAt" TIMESTAMP(3) NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "signals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "panels" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "definition" JSONB NOT NULL,
    "authorId" TEXT,
    "authorLabel" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "panels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "campaign_responses" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "responseUrn" TEXT NOT NULL,
    "boundEntryId" TEXT,
    "reference" TEXT NOT NULL,
    "policy" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "campaign_responses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "opportunity_reviews" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "entryId" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "decision" TEXT NOT NULL,
    "fit" BOOLEAN NOT NULL,
    "evidence" TEXT,
    "nextStep" TEXT,
    "dueAt" TIMESTAMP(3),
    "objection" TEXT,
    "responseId" TEXT,
    "qualifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "opportunity_reviews_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "scalar_outreach_mailboxes" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "provider" "MailboxProvider" NOT NULL,
    "email" TEXT NOT NULL,
    "displayName" TEXT,
    "credentials" TEXT NOT NULL,
    "status" "MailboxStatus" NOT NULL DEFAULT 'ACTIVE',
    "statusReason" TEXT,
    "dailyCap" INTEGER NOT NULL DEFAULT 30,
    "warmupStartedAt" TIMESTAMP(3),
    "warmupStartSends" INTEGER NOT NULL DEFAULT 5,
    "warmupDailyIncrease" INTEGER NOT NULL DEFAULT 2,
    "campaignIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "syncCursor" TEXT,
    "lastSyncedAt" TIMESTAMP(3),
    "readAttemptAt" TIMESTAMP(3),
    "syncPendingSince" TIMESTAMP(3),
    "syncSince" TIMESTAMP(3),
    "readFailures" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "scalar_outreach_mailboxes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "scalar_inbox_windows" (
    "mailboxId" TEXT NOT NULL,
    "since" TIMESTAMP(3) NOT NULL,
    "through" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "scalar_inbox_windows_pkey" PRIMARY KEY ("mailboxId","since")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "scalar_sales_rotations" (
    "queue" TEXT NOT NULL,
    "afterWorkspaceId" TEXT,
    "turns" BIGINT NOT NULL DEFAULT 0,
    "advancedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "scalar_sales_rotations_pkey" PRIMARY KEY ("queue")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "scalar_sales_mail_waves" (
    "id" TEXT NOT NULL,
    "queue" TEXT NOT NULL,
    "issuer" TEXT NOT NULL,
    "workspaceIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "retryAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "scalar_sales_mail_waves_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "outreach_settings" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "sendingPaused" BOOLEAN NOT NULL DEFAULT false,
    "sendingPausedReason" TEXT,
    "sendingPausedAt" TIMESTAMP(3),
    "maxBounceRate" DOUBLE PRECISION NOT NULL DEFAULT 0.05,
    "autopilot" BOOLEAN NOT NULL DEFAULT false,
    "autopilotSince" TIMESTAMP(3),
    "autopilotBy" TEXT,
    "autopilotIncludeWaiting" BOOLEAN NOT NULL DEFAULT false,
    "maxDailySends" INTEGER NOT NULL DEFAULT 50,
    "sendWindowStart" INTEGER NOT NULL DEFAULT 8,
    "sendWindowEnd" INTEGER NOT NULL DEFAULT 17,
    "sendWindowDays" INTEGER[] DEFAULT ARRAY[1, 2, 3, 4, 5]::INTEGER[],
    "defaultTimezone" TEXT NOT NULL DEFAULT 'America/New_York',
    "sendToRisky" BOOLEAN NOT NULL DEFAULT false,
    "postalAddress" TEXT,
    "optOutLine" TEXT NOT NULL DEFAULT 'If this isn''t relevant, reply "stop" and I won''t write again.',
    "senderCountry" TEXT NOT NULL DEFAULT 'US',
    "allowedLinkDomains" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "allowedPhones" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "sequenceLength" INTEGER NOT NULL DEFAULT 3,
    "followUpDays" INTEGER[] DEFAULT ARRAY[3, 5]::INTEGER[],
    "followUps" BOOLEAN NOT NULL DEFAULT true,
    "requireTip" BOOLEAN NOT NULL DEFAULT true,
    "minFitScore" INTEGER NOT NULL DEFAULT 0,
    "emailRules" TEXT,
    "humanizer" BOOLEAN NOT NULL DEFAULT false,
    "signatureHtml" TEXT,
    "offer" JSONB,
    "handoffUrl" TEXT,
    "formSenders" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "agentAccessEnabled" BOOLEAN NOT NULL DEFAULT true,
    "agentMayBuy" BOOLEAN NOT NULL DEFAULT true,
    "twilioCredentials" TEXT,
    "twilioWebhookKey" TEXT,
    "trainedFromUrl" TEXT,
    "trainedAt" TIMESTAMP(3),
    "confirmedSignals" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "customPlaybooks" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "outreach_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "campaigns" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" "CampaignStatus" NOT NULL DEFAULT 'DRAFT',
    "revision" INTEGER NOT NULL DEFAULT 1,
    "segmentId" TEXT,
    "sequenceLength" INTEGER NOT NULL DEFAULT 3,
    "followUpDays" INTEGER[] DEFAULT ARRAY[3, 5]::INTEGER[],
    "brief" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "campaigns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "scalar_campaign_changes" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "actor" TEXT NOT NULL,
    "previous" "CampaignStatus",
    "status" "CampaignStatus" NOT NULL,
    "fields" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "held" INTEGER NOT NULL DEFAULT 0,
    "cancelled" INTEGER NOT NULL DEFAULT 0,
    "stopped" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "scalar_campaign_changes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "campaign_enrollments" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "status" "EnrollmentStatus" NOT NULL DEFAULT 'ACTIVE',
    "stopReason" TEXT,
    "nextStep" INTEGER NOT NULL DEFAULT 0,
    "nextDueAt" TIMESTAMP(3),
    "lastOfferedAt" TIMESTAMP(3),
    "whyPicked" TEXT,
    "writeAttempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "campaign_enrollments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "outbound_emails" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "campaignId" TEXT,
    "enrollmentId" TEXT,
    "mailboxId" TEXT,
    "kind" "OutboundKind" NOT NULL,
    "step" INTEGER NOT NULL DEFAULT 0,
    "status" "OutboundStatus" NOT NULL DEFAULT 'PENDING_APPROVAL',
    "toAddr" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "whyPicked" TEXT,
    "holdReasons" JSONB,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "notBefore" TIMESTAMP(3),
    "claimedAt" TIMESTAMP(3),
    "lastAttemptAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "providerMessageId" TEXT,
    "threadId" TEXT,
    "inReplyTo" TEXT,
    "error" TEXT,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "reviewRevision" INTEGER NOT NULL DEFAULT 0,
    "approvalStamp" TEXT,
    "leadId" TEXT,
    "deliveryFrom" TEXT,
    "deliveryFooter" TEXT,
    "mirrorPending" BOOLEAN NOT NULL DEFAULT false,
    "mirroredAt" TIMESTAMP(3),

    CONSTRAINT "outbound_emails_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "scalar_mail_decisions" (
    "id" TEXT NOT NULL,
    "emailId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "actor" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "status" "OutboundStatus" NOT NULL,
    "reasonCodes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "sourceIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "scalar_mail_decisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "scalar_outreach_messages" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "mailboxId" TEXT NOT NULL,
    "contactId" TEXT,
    "direction" "MailDirection" NOT NULL,
    "providerMessageId" TEXT NOT NULL,
    "threadId" TEXT,
    "inReplyTo" TEXT,
    "fromAddr" TEXT NOT NULL,
    "toAddr" TEXT,
    "subject" TEXT,
    "body" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "senderDomainVerified" BOOLEAN,
    "headers" JSONB,
    "intent" TEXT,
    "intentReason" TEXT,
    "optOutRule" TEXT,
    "optOutMatch" TEXT,
    "needsHuman" BOOLEAN NOT NULL DEFAULT false,
    "conversationState" TEXT NOT NULL DEFAULT 'open',
    "handledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "scalar_outreach_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "suppressions" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" "SuppressionKind" NOT NULL,
    "value" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "rule" TEXT,
    "matched" TEXT,
    "sourceMessageId" TEXT,
    "undoneAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "suppressions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "meetings" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "contactId" TEXT,
    "title" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3),
    "source" TEXT NOT NULL,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "meetings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "webhook_endpoints" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "secret" TEXT NOT NULL,
    "events" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "webhook_endpoints_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "webhook_deliveries" (
    "id" TEXT NOT NULL,
    "endpointId" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "lastStatus" INTEGER,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "webhook_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "inbound_leads" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "contactId" TEXT,
    "formTool" TEXT,
    "name" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "company" TEXT,
    "message" TEXT,
    "fields" JSONB,
    "sourceMessageId" TEXT,
    "draftRequestedAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'new',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inbound_leads_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "mention_watches" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "term" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'brand',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "lastCheckedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mention_watches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "mentions" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "watchId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "title" TEXT,
    "snippet" TEXT,
    "author" TEXT,
    "publishedAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'new',
    "replyDraft" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mentions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "social_drafts" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "playbook" TEXT,
    "body" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "postedAt" TIMESTAMP(3),
    "postedUrl" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "social_drafts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "text_messages" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "contactId" TEXT,
    "direction" "MailDirection" NOT NULL,
    "phone" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "providerSid" TEXT,
    "error" TEXT,
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "text_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "consent_records" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "channel" TEXT NOT NULL DEFAULT 'sms',
    "state" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "evidence" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "consent_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "agent_call_logs" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "actorId" TEXT,
    "actorLabel" TEXT,
    "tool" TEXT NOT NULL,
    "allowed" BOOLEAN NOT NULL,
    "reason" TEXT,
    "surface" TEXT,
    "outcome" TEXT,
    "durationMs" INTEGER,
    "traceId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_call_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "entity_signals" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "num" DOUBLE PRECISION,
    "text" TEXT,
    "evidence" TEXT,
    "source" TEXT NOT NULL,
    "observedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "entity_signals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "compliance_checks" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "recipient" TEXT NOT NULL,
    "recipientCountry" TEXT,
    "senderCountry" TEXT NOT NULL,
    "verdict" TEXT NOT NULL,
    "reason" TEXT,
    "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "retryAt" TIMESTAMP(3),

    CONSTRAINT "compliance_checks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "scalar_sales_projects" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "requestKey" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "slots" INTEGER NOT NULL DEFAULT 3,
    "initialSlots" INTEGER,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "scalar_sales_projects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "scalar_sales_tasks" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "requestKey" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'ready',
    "owner" TEXT,
    "leaseUntil" TIMESTAMP(3),
    "revision" INTEGER NOT NULL DEFAULT 0,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "result" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "ordinal" INTEGER NOT NULL DEFAULT 0,
    "leaseStartedAt" TIMESTAMP(3),
    "estimateSeconds" INTEGER,
    "check" JSONB,
    "dueAt" TIMESTAMP(3),

    CONSTRAINT "scalar_sales_tasks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "scalar_sales_dependencies" (
    "projectId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "requiredId" TEXT NOT NULL,

    CONSTRAINT "scalar_sales_dependencies_pkey" PRIMARY KEY ("projectId","taskId","requiredId")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "scalar_sales_dispatches" (
    "projectId" TEXT NOT NULL,
    "actorHash" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "signature" TEXT NOT NULL,
    "taskIds" TEXT[],
    "revisions" INTEGER[],
    "expired" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "scalar_sales_dispatches_pkey" PRIMARY KEY ("projectId","actorHash","requestHash")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "scalar_sales_receipts" (
    "id" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "state" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "projectedAt" TIMESTAMP(3),
    "action" TEXT,
    "evidence" TEXT,

    CONSTRAINT "scalar_sales_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "scalar_sales_graph_spaces" (
    "space" TEXT NOT NULL,
    "userId" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "purgeAt" TIMESTAMP(3),
    "lastSyncAt" TIMESTAMP(3),

    CONSTRAINT "scalar_sales_graph_spaces_pkey" PRIMARY KEY ("space")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "scalar_sales_graph_pumps" (
    "id" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "leaseUntil" TIMESTAMP(3) NOT NULL,
    "lastOk" TIMESTAMP(3),
    "lastError" TIMESTAMP(3),
    "failures" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "scalar_sales_graph_pumps_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "scalar_sales_sources" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "statement" TEXT NOT NULL,
    "approvedBy" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "scalar_sales_sources_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "scalar_knowledge_revisions" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "actor" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "document" JSONB NOT NULL,
    "requestKey" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "sourceId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "scalar_knowledge_revisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "scalar_sdr_configs" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "issuer" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "terms" JSONB NOT NULL,
    "planId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "scalar_sdr_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "scalar_sdr_revisions" (
    "id" TEXT NOT NULL,
    "configId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "actor" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "terms" JSONB NOT NULL,
    "planId" TEXT,
    "requestKey" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "scalar_sdr_revisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "scalar_sales_domains" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'requested',
    "requestedBy" TEXT NOT NULL,
    "approvedBy" TEXT,
    "receipt" TEXT,
    "maxCents" INTEGER,
    "registrationStatus" TEXT,
    "registeredUntil" TIMESTAMP(3),
    "autoRenew" BOOLEAN,
    "nextCheckAt" TIMESTAMP(3),
    "statusChecks" INTEGER NOT NULL DEFAULT 0,
    "providerDomainId" TEXT,
    "providerKeyTag" TEXT,
    "approvedUntil" TIMESTAMP(3),
    "provisionStartedAt" TIMESTAMP(3),
    "revision" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "scalar_sales_domains_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "scalar_sales_domain_receipts" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "registrationStatus" TEXT,
    "maxCents" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "scalar_sales_domain_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "scalar_research_policies" (
    "userId" TEXT NOT NULL,
    "dailyMicros" INTEGER,
    "agentDailyMicros" INTEGER NOT NULL DEFAULT 0,
    "maxCallMicros" INTEGER NOT NULL DEFAULT 250000,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "scalar_research_policies_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "scalar_research_requests" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "actorHash" TEXT NOT NULL,
    "delegated" BOOLEAN NOT NULL,
    "operation" TEXT NOT NULL,
    "policyVersion" INTEGER NOT NULL,
    "ceilingMicros" INTEGER NOT NULL,
    "costMicros" INTEGER,
    "state" TEXT NOT NULL,
    "receiptId" TEXT,
    "remoteTaskId" TEXT,
    "startReceiptId" TEXT,
    "workTaskId" TEXT,
    "workRevision" INTEGER,
    "pollAfter" TIMESTAMP(3),
    "polls" INTEGER NOT NULL DEFAULT 0,
    "reason" TEXT,
    "sealedResult" TEXT,
    "purgeAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "scalar_research_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "scalar_research_decisions" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "revision" INTEGER,
    "operation" TEXT,
    "evidence" TEXT,
    "changes" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "scalar_research_decisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "scalar_research_imports" (
    "requestId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "actorId" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "companyId" TEXT,
    "companyRequestId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "scalar_research_imports_pkey" PRIMARY KEY ("requestId","position")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "scalar_account_imports" (
    "requestId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "actorId" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "scalar_account_imports_pkey" PRIMARY KEY ("requestId","position")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "scalar_rate_windows" (
    "bucket" TEXT NOT NULL,
    "untilMs" BIGINT NOT NULL,
    "used" INTEGER NOT NULL,
    "granted" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "scalar_rate_windows_pkey" PRIMARY KEY ("bucket")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "scalar_wallet_transfers" (
    "userId" TEXT NOT NULL,
    "issuer" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "approvedBy" TEXT NOT NULL,
    "credits" INTEGER NOT NULL,
    "ledgerId" TEXT,
    "frozenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "importStartedAt" TIMESTAMP(3),
    "migratedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "scalar_wallet_transfers_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "scalar_sales_meters" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "orgId" TEXT,
    "issuer" TEXT,
    "agentId" TEXT,
    "surface" TEXT NOT NULL,
    "actorHash" TEXT,
    "allocationId" TEXT,
    "requestHash" TEXT,
    "action" TEXT NOT NULL,
    "ceiling" INTEGER NOT NULL,
    "price" INTEGER NOT NULL,
    "units" INTEGER,
    "state" TEXT NOT NULL,
    "holdId" TEXT,
    "ledgerId" TEXT,
    "ref" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "nextCheckAt" TIMESTAMP(3),
    "retries" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "scalar_sales_meters_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "scalar_wallet_funding" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "requestHash" TEXT,
    "validUntil" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "scalar_wallet_funding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "scalar_research_plans" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "issuer" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "specHash" TEXT NOT NULL,
    "spec" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "revision" INTEGER NOT NULL DEFAULT 0,
    "reason" TEXT,
    "projectId" TEXT,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "nextRunAt" TIMESTAMP(3),
    "completed" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "scalar_research_plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "scalar_research_runs" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "lease" TEXT,
    "leaseUntil" TIMESTAMP(3),
    "reason" TEXT,
    "matched" INTEGER NOT NULL DEFAULT 0,
    "companies" INTEGER NOT NULL DEFAULT 0,
    "reviews" INTEGER NOT NULL DEFAULT 0,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "scalar_research_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "scalar_research_steps" (
    "runId" TEXT NOT NULL,
    "slot" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "taskId" TEXT,

    CONSTRAINT "scalar_research_steps_pkey" PRIMARY KEY ("runId","slot")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "scalar_crm_fields" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "recordKind" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "valueType" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "description" TEXT,
    "options" JSONB NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "scalar_crm_fields_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "scalar_crm_field_revisions" (
    "fieldId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "snapshot" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "scalar_crm_field_revisions_pkey" PRIMARY KEY ("fieldId","revision")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "scalar_crm_values" (
    "fieldId" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "recordKind" TEXT NOT NULL,
    "contactId" TEXT,
    "entityId" TEXT,
    "definitionRevision" INTEGER NOT NULL,
    "revision" INTEGER NOT NULL,
    "value" TEXT,
    "number" DECIMAL(32,12),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "scalar_crm_values_pkey" PRIMARY KEY ("fieldId","recordId")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "scalar_crm_changes" (
    "fieldId" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "value" TEXT,
    "definitionRevision" INTEGER NOT NULL,
    "actorId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "batch" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "scalar_crm_changes_pkey" PRIMARY KEY ("fieldId","recordId","revision")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "scalar_crm_views" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "recordKind" TEXT NOT NULL,
    "owner" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "visibility" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "definition" JSONB NOT NULL,
    "presentation" JSONB NOT NULL,
    "changedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "scalar_crm_views_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "scalar_crm_requests" (
    "userId" TEXT NOT NULL,
    "batch" TEXT NOT NULL,
    "digest" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "receipt" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "scalar_crm_requests_pkey" PRIMARY KEY ("userId","batch")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "scalar_workbooks" (
    "queuedMicros" INTEGER NOT NULL DEFAULT 0,
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "recordKind" TEXT NOT NULL,
    "owner" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "visibility" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "scalar_workbooks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "scalar_workbook_versions" (
    "bookId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "definition" JSONB NOT NULL,
    "archived" BOOLEAN NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "scalar_workbook_versions_pkey" PRIMARY KEY ("bookId","revision")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "scalar_workbook_runs" (
    "id" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "actor" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "batch" TEXT NOT NULL,
    "review" TEXT NOT NULL,
    "summary" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "scalar_workbook_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "scalar_workbook_rows" (
    "runId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "recordKind" TEXT NOT NULL,
    "contactId" TEXT,
    "entityId" TEXT,
    "sequence" INTEGER NOT NULL,
    "trail" JSONB NOT NULL,
    "projectId" TEXT,
    "taskId" TEXT,
    "assignment" TEXT,
    "subject" TEXT,

    CONSTRAINT "scalar_workbook_rows_pkey" PRIMARY KEY ("runId","recordId")
);

-- Columns added to tables after they were first created: a no-op on a fresh
-- database, the catch-up on an older one.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "firstName" TEXT;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "lastName" TEXT;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "imageUrl" TEXT;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "role" TEXT NOT NULL DEFAULT 'member';
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "accountType" TEXT NOT NULL DEFAULT 'user';
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "workspaceName" TEXT;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "productContext" TEXT;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "agentMailApiKey" TEXT;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "agentPhoneApiKey" TEXT;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "taskWebhookUrl" TEXT;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "autoRadar" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "plan" TEXT NOT NULL DEFAULT 'beta';
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "creditsRemaining" INTEGER NOT NULL DEFAULT 10000;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "reservedCredits" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "walletState" TEXT NOT NULL DEFAULT 'local';
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "creditsResetAt" TIMESTAMP(3);
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "stripeCustomerId" TEXT;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "lastSeenAt" TIMESTAMP(3);
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "voiceEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "voiceInboundSecret" TEXT;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "team_members" ADD COLUMN IF NOT EXISTS "role" TEXT NOT NULL DEFAULT 'member';
ALTER TABLE "team_members" ADD COLUMN IF NOT EXISTS "clerkMembershipId" TEXT;
ALTER TABLE "team_members" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "credit_ledger" ADD COLUMN IF NOT EXISTS "ref" TEXT;
ALTER TABLE "credit_ledger" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "conversations" ADD COLUMN IF NOT EXISTS "title" TEXT;
ALTER TABLE "conversations" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "memory_chunks" ADD COLUMN IF NOT EXISTS "refId" TEXT;
ALTER TABLE "memory_chunks" ADD COLUMN IF NOT EXISTS "embedding" vector(1536);
ALTER TABLE "memory_chunks" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "createdById" TEXT;
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "accessProfile" TEXT NOT NULL DEFAULT 'workspace';
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "projectId" TEXT;
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "expiresAt" TIMESTAMP(3);
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "lastUsedAt" TIMESTAMP(3);
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "revokedAt" TIMESTAMP(3);
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "orbColor" TEXT;
ALTER TABLE "entities" ADD COLUMN IF NOT EXISTS "domain" TEXT;
ALTER TABLE "entities" ADD COLUMN IF NOT EXISTS "website" TEXT;
ALTER TABLE "entities" ADD COLUMN IF NOT EXISTS "logoUrl" TEXT;
ALTER TABLE "entities" ADD COLUMN IF NOT EXISTS "phone" TEXT;
ALTER TABLE "entities" ADD COLUMN IF NOT EXISTS "industry" TEXT;
ALTER TABLE "entities" ADD COLUMN IF NOT EXISTS "location" TEXT;
ALTER TABLE "entities" ADD COLUMN IF NOT EXISTS "lat" DOUBLE PRECISION;
ALTER TABLE "entities" ADD COLUMN IF NOT EXISTS "lng" DOUBLE PRECISION;
ALTER TABLE "entities" ADD COLUMN IF NOT EXISTS "geocodedAt" TIMESTAMP(3);
ALTER TABLE "entities" ADD COLUMN IF NOT EXISTS "description" TEXT;
ALTER TABLE "entities" ADD COLUMN IF NOT EXISTS "size" TEXT;
ALTER TABLE "entities" ADD COLUMN IF NOT EXISTS "status" "EntityStatus" NOT NULL DEFAULT 'NEW';
ALTER TABLE "entities" ADD COLUMN IF NOT EXISTS "source" TEXT;
ALTER TABLE "entities" ADD COLUMN IF NOT EXISTS "tags" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "entities" ADD COLUMN IF NOT EXISTS "notes" TEXT;
ALTER TABLE "entities" ADD COLUMN IF NOT EXISTS "enrichment" JSONB;
ALTER TABLE "entities" ADD COLUMN IF NOT EXISTS "sharedFromId" TEXT;
ALTER TABLE "entities" ADD COLUMN IF NOT EXISTS "enrichmentCorrectedAt" TIMESTAMP(3);
ALTER TABLE "entities" ADD COLUMN IF NOT EXISTS "emailPattern" TEXT;
ALTER TABLE "entities" ADD COLUMN IF NOT EXISTS "timezone" TEXT;
ALTER TABLE "entities" ADD COLUMN IF NOT EXISTS "profiledAt" TIMESTAMP(3);
ALTER TABLE "entities" ADD COLUMN IF NOT EXISTS "fitScore" INTEGER;
ALTER TABLE "entities" ADD COLUMN IF NOT EXISTS "fitReasons" JSONB;
ALTER TABLE "entities" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "geocode_cache" ADD COLUMN IF NOT EXISTS "lat" DOUBLE PRECISION;
ALTER TABLE "geocode_cache" ADD COLUMN IF NOT EXISTS "lng" DOUBLE PRECISION;
ALTER TABLE "geocode_cache" ADD COLUMN IF NOT EXISTS "displayName" TEXT;
ALTER TABLE "geocode_cache" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "entityId" TEXT;
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "name" TEXT;
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "email" TEXT;
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "phone" TEXT;
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "company" TEXT;
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "title" TEXT;
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "website" TEXT;
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "linkedin" TEXT;
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "facebook" TEXT;
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "instagram" TEXT;
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "twitter" TEXT;
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "location" TEXT;
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "imageUrl" TEXT;
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "status" "ContactStatus" NOT NULL DEFAULT 'NEW';
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "source" TEXT;
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "tags" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "notes" TEXT;
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "lastContactedAt" TIMESTAMP(3);
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "enrichment" JSONB;
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "sharedFromId" TEXT;
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "enrichmentCorrectedAt" TIMESTAMP(3);
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "emailStatus" TEXT;
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "emailCheckedAt" TIMESTAMP(3);
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "timezone" TEXT;
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "activities" ADD COLUMN IF NOT EXISTS "contactId" TEXT;
ALTER TABLE "activities" ADD COLUMN IF NOT EXISTS "entityId" TEXT;
ALTER TABLE "activities" ADD COLUMN IF NOT EXISTS "channel" TEXT;
ALTER TABLE "activities" ADD COLUMN IF NOT EXISTS "actorId" TEXT;
ALTER TABLE "activities" ADD COLUMN IF NOT EXISTS "actorLabel" TEXT;
ALTER TABLE "activities" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "processed_events" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "idempotency_keys" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "revoked_tokens" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "contact_emails" ADD COLUMN IF NOT EXISTS "agentMailMessageId" TEXT;
ALTER TABLE "contact_emails" ADD COLUMN IF NOT EXISTS "agentMailThreadId" TEXT;
ALTER TABLE "contact_emails" ADD COLUMN IF NOT EXISTS "fromAddr" TEXT;
ALTER TABLE "contact_emails" ADD COLUMN IF NOT EXISTS "toAddr" TEXT;
ALTER TABLE "contact_emails" ADD COLUMN IF NOT EXISTS "subject" TEXT;
ALTER TABLE "contact_emails" ADD COLUMN IF NOT EXISTS "body" TEXT;
ALTER TABLE "contact_emails" ADD COLUMN IF NOT EXISTS "savedAsContext" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "contact_emails" ADD COLUMN IF NOT EXISTS "sentAt" TIMESTAMP(3);
ALTER TABLE "contact_emails" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "contact_social_messages" ADD COLUMN IF NOT EXISTS "threadRef" TEXT;
ALTER TABLE "contact_social_messages" ADD COLUMN IF NOT EXISTS "savedAsContext" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "contact_social_messages" ADD COLUMN IF NOT EXISTS "sentAt" TIMESTAMP(3);
ALTER TABLE "contact_social_messages" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "contact_calls" ADD COLUMN IF NOT EXISTS "agentPhoneCallId" TEXT;
ALTER TABLE "contact_calls" ADD COLUMN IF NOT EXISTS "fromNumber" TEXT;
ALTER TABLE "contact_calls" ADD COLUMN IF NOT EXISTS "toNumber" TEXT;
ALTER TABLE "contact_calls" ADD COLUMN IF NOT EXISTS "status" TEXT;
ALTER TABLE "contact_calls" ADD COLUMN IF NOT EXISTS "durationSec" INTEGER;
ALTER TABLE "contact_calls" ADD COLUMN IF NOT EXISTS "summary" TEXT;
ALTER TABLE "contact_calls" ADD COLUMN IF NOT EXISTS "transcript" TEXT;
ALTER TABLE "contact_calls" ADD COLUMN IF NOT EXISTS "recordingUrl" TEXT;
ALTER TABLE "contact_calls" ADD COLUMN IF NOT EXISTS "savedAsContext" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "contact_calls" ADD COLUMN IF NOT EXISTS "startedAt" TIMESTAMP(3);
ALTER TABLE "contact_calls" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "intent_monitors" ADD COLUMN IF NOT EXISTS "frequency" TEXT NOT NULL DEFAULT 'daily';
ALTER TABLE "intent_monitors" ADD COLUMN IF NOT EXISTS "exaMonitorId" TEXT;
ALTER TABLE "intent_monitors" ADD COLUMN IF NOT EXISTS "active" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "intent_monitors" ADD COLUMN IF NOT EXISTS "autoAdd" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "intent_monitors" ADD COLUMN IF NOT EXISTS "autoSeeded" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "intent_monitors" ADD COLUMN IF NOT EXISTS "lastRunAt" TIMESTAMP(3);
ALTER TABLE "intent_monitors" ADD COLUMN IF NOT EXISTS "nextRunAt" TIMESTAMP(3);
ALTER TABLE "intent_monitors" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "monitor_runs" ADD COLUMN IF NOT EXISTS "items" JSONB;
ALTER TABLE "monitor_runs" ADD COLUMN IF NOT EXISTS "found" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "monitor_runs" ADD COLUMN IF NOT EXISTS "added" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "monitor_runs" ADD COLUMN IF NOT EXISTS "addedToCrm" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "monitor_runs" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "swarm_runs" ADD COLUMN IF NOT EXISTS "angles" TEXT[];
ALTER TABLE "swarm_runs" ADD COLUMN IF NOT EXISTS "angleSource" TEXT NOT NULL DEFAULT 'derived';
ALTER TABLE "swarm_runs" ADD COLUMN IF NOT EXISTS "found" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "swarm_runs" ADD COLUMN IF NOT EXISTS "merged" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "swarm_runs" ADD COLUMN IF NOT EXISTS "added" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "swarm_runs" ADD COLUMN IF NOT EXISTS "skipped" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "swarm_runs" ADD COLUMN IF NOT EXISTS "creditsSpent" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "swarm_runs" ADD COLUMN IF NOT EXISTS "items" JSONB;
ALTER TABLE "swarm_runs" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "research_schedules" ADD COLUMN IF NOT EXISTS "provider" TEXT NOT NULL DEFAULT 'linkup';
ALTER TABLE "research_schedules" ADD COLUMN IF NOT EXISTS "depth" TEXT NOT NULL DEFAULT 'deep';
ALTER TABLE "research_schedules" ADD COLUMN IF NOT EXISTS "frequency" TEXT NOT NULL DEFAULT 'daily';
ALTER TABLE "research_schedules" ADD COLUMN IF NOT EXISTS "targetType" TEXT;
ALTER TABLE "research_schedules" ADD COLUMN IF NOT EXISTS "targetId" TEXT;
ALTER TABLE "research_schedules" ADD COLUMN IF NOT EXISTS "active" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "research_schedules" ADD COLUMN IF NOT EXISTS "lastRunAt" TIMESTAMP(3);
ALTER TABLE "research_schedules" ADD COLUMN IF NOT EXISTS "nextRunAt" TIMESTAMP(3);
ALTER TABLE "research_schedules" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "segments" ADD COLUMN IF NOT EXISTS "goal" TEXT;
ALTER TABLE "segments" ADD COLUMN IF NOT EXISTS "source" TEXT;
ALTER TABLE "segments" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "contact_segments" ADD COLUMN IF NOT EXISTS "score" DOUBLE PRECISION;
ALTER TABLE "contact_segments" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "pipelines" ADD COLUMN IF NOT EXISTS "goal" TEXT;
ALTER TABLE "pipelines" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "opportunity_committees" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "pipeline_entries" ADD COLUMN IF NOT EXISTS "opportunityKey" TEXT NOT NULL DEFAULT 'primary';
ALTER TABLE "pipeline_entries" ADD COLUMN IF NOT EXISTS "opportunityName" TEXT;
ALTER TABLE "pipeline_entries" ADD COLUMN IF NOT EXISTS "committeeRevision" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "pipeline_entries" ADD COLUMN IF NOT EXISTS "stage" "PipelineStage" NOT NULL DEFAULT 'NEW';
ALTER TABLE "pipeline_entries" ADD COLUMN IF NOT EXISTS "dealScore" INTEGER;
ALTER TABLE "pipeline_entries" ADD COLUMN IF NOT EXISTS "conversationStatus" "ConversationStatus" NOT NULL DEFAULT 'OPEN';
ALTER TABLE "pipeline_entries" ADD COLUMN IF NOT EXISTS "amount" INTEGER;
ALTER TABLE "pipeline_entries" ADD COLUMN IF NOT EXISTS "currency" TEXT;
ALTER TABLE "pipeline_entries" ADD COLUMN IF NOT EXISTS "lastActivityAt" TIMESTAMP(3);
ALTER TABLE "pipeline_entries" ADD COLUMN IF NOT EXISTS "closedAt" TIMESTAMP(3);
ALTER TABLE "pipeline_entries" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "breakup_drafts" ADD COLUMN IF NOT EXISTS "status" "BreakupDraftStatus" NOT NULL DEFAULT 'PENDING';
ALTER TABLE "breakup_drafts" ADD COLUMN IF NOT EXISTS "generatedFrom" JSONB;
ALTER TABLE "breakup_drafts" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "breakup_drafts" ADD COLUMN IF NOT EXISTS "decidedAt" TIMESTAMP(3);
ALTER TABLE "outreach_variants" ADD COLUMN IF NOT EXISTS "segmentId" TEXT;
ALTER TABLE "outreach_variants" ADD COLUMN IF NOT EXISTS "sends" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "outreach_variants" ADD COLUMN IF NOT EXISTS "replies" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "outreach_variants" ADD COLUMN IF NOT EXISTS "active" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "outreach_variants" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "variant_sends" ADD COLUMN IF NOT EXISTS "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "variant_sends" ADD COLUMN IF NOT EXISTS "replied" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "variant_sends" ADD COLUMN IF NOT EXISTS "repliedAt" TIMESTAMP(3);
ALTER TABLE "field_provenance" ADD COLUMN IF NOT EXISTS "confidence" INTEGER NOT NULL DEFAULT 80;
ALTER TABLE "field_provenance" ADD COLUMN IF NOT EXISTS "valueSnapshot" TEXT;
ALTER TABLE "field_provenance" ADD COLUMN IF NOT EXISTS "retrievedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "field_provenance" ADD COLUMN IF NOT EXISTS "verifiedAt" TIMESTAMP(3);
ALTER TABLE "field_provenance" ADD COLUMN IF NOT EXISTS "stale" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "field_provenance" ADD COLUMN IF NOT EXISTS "agentId" TEXT;
ALTER TABLE "field_provenance" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "autopilot_plans" ADD COLUMN IF NOT EXISTS "cadence" TEXT NOT NULL DEFAULT 'weekly';
ALTER TABLE "autopilot_plans" ADD COLUMN IF NOT EXISTS "status" "AutopilotStatus" NOT NULL DEFAULT 'draft';
ALTER TABLE "autopilot_plans" ADD COLUMN IF NOT EXISTS "discoveryQuery" TEXT;
ALTER TABLE "autopilot_plans" ADD COLUMN IF NOT EXISTS "windowStart" TIMESTAMP(3);
ALTER TABLE "autopilot_plans" ADD COLUMN IF NOT EXISTS "windowEnd" TIMESTAMP(3);
ALTER TABLE "autopilot_plans" ADD COLUMN IF NOT EXISTS "approvedAt" TIMESTAMP(3);
ALTER TABLE "autopilot_plans" ADD COLUMN IF NOT EXISTS "approvedById" TEXT;
ALTER TABLE "autopilot_plans" ADD COLUMN IF NOT EXISTS "pausedReason" TEXT;
ALTER TABLE "autopilot_plans" ADD COLUMN IF NOT EXISTS "lastRunAt" TIMESTAMP(3);
ALTER TABLE "autopilot_plans" ADD COLUMN IF NOT EXISTS "nextRunAt" TIMESTAMP(3);
ALTER TABLE "autopilot_plans" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "autopilot_allocations" ADD COLUMN IF NOT EXISTS "spent" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "autopilot_allocations" ADD COLUMN IF NOT EXISTS "held" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "autopilot_allocations" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "autopilot_runs" ADD COLUMN IF NOT EXISTS "creditsSpent" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "autopilot_runs" ADD COLUMN IF NOT EXISTS "ref" TEXT;
ALTER TABLE "autopilot_runs" ADD COLUMN IF NOT EXISTS "summary" TEXT;
ALTER TABLE "autopilot_runs" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "oauth_clients" ADD COLUMN IF NOT EXISTS "redirectUris" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "oauth_clients" ADD COLUMN IF NOT EXISTS "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "oauth_clients" ADD COLUMN IF NOT EXISTS "clientType" TEXT NOT NULL DEFAULT 'public';
ALTER TABLE "oauth_clients" ADD COLUMN IF NOT EXISTS "disabledAt" TIMESTAMP(3);
ALTER TABLE "oauth_clients" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "oauth_grants" ADD COLUMN IF NOT EXISTS "reviewedName" TEXT;
ALTER TABLE "oauth_grants" ADD COLUMN IF NOT EXISTS "documentRevision" TEXT;
ALTER TABLE "oauth_grants" ADD COLUMN IF NOT EXISTS "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "oauth_grants" ADD COLUMN IF NOT EXISTS "resource" TEXT;
ALTER TABLE "oauth_grants" ADD COLUMN IF NOT EXISTS "revokedAt" TIMESTAMP(3);
ALTER TABLE "oauth_grants" ADD COLUMN IF NOT EXISTS "revokedBy" TEXT;
ALTER TABLE "oauth_grants" ADD COLUMN IF NOT EXISTS "revokedReason" TEXT;
ALTER TABLE "oauth_grants" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "oauth_auth_codes" ADD COLUMN IF NOT EXISTS "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "oauth_auth_codes" ADD COLUMN IF NOT EXISTS "resource" TEXT;
ALTER TABLE "oauth_auth_codes" ADD COLUMN IF NOT EXISTS "consumedAt" TIMESTAMP(3);
ALTER TABLE "oauth_auth_codes" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "oauth_tokens" ADD COLUMN IF NOT EXISTS "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "oauth_tokens" ADD COLUMN IF NOT EXISTS "resource" TEXT;
ALTER TABLE "oauth_tokens" ADD COLUMN IF NOT EXISTS "rotatedAt" TIMESTAMP(3);
ALTER TABLE "oauth_tokens" ADD COLUMN IF NOT EXISTS "revokedAt" TIMESTAMP(3);
ALTER TABLE "oauth_tokens" ADD COLUMN IF NOT EXISTS "lastUsedAt" TIMESTAMP(3);
ALTER TABLE "oauth_tokens" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "admetos_identities" ADD COLUMN IF NOT EXISTS "erasedAt" TIMESTAMP(3);
ALTER TABLE "admetos_identities" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "admetos_workspaces" ADD COLUMN IF NOT EXISTS "endedAt" TIMESTAMP(3);
ALTER TABLE "admetos_workspaces" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "admetos_membership_marks" ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "admetos_agent_blocks" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "admetos_retired_keys" ADD COLUMN IF NOT EXISTS "retiredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "admetos_sessions" ADD COLUMN IF NOT EXISTS "sid" TEXT;
ALTER TABLE "admetos_sessions" ADD COLUMN IF NOT EXISTS "revokedAt" TIMESTAMP(3);
ALTER TABLE "admetos_sessions" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "admetos_logout_tokens" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "admetos_outbox" ADD COLUMN IF NOT EXISTS "attempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "admetos_outbox" ADD COLUMN IF NOT EXISTS "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "admetos_outbox" ADD COLUMN IF NOT EXISTS "publishedAt" TIMESTAMP(3);
ALTER TABLE "admetos_outbox" ADD COLUMN IF NOT EXISTS "droppedAt" TIMESTAMP(3);
ALTER TABLE "admetos_outbox" ADD COLUMN IF NOT EXISTS "lastError" TEXT;
ALTER TABLE "admetos_outbox" ADD COLUMN IF NOT EXISTS "claimId" TEXT;
ALTER TABLE "admetos_outbox" ADD COLUMN IF NOT EXISTS "redrivenAt" TIMESTAMP(3);
ALTER TABLE "admetos_outbox" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "admetos_subscriptions" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "admetos_inbound_events" ADD COLUMN IF NOT EXISTS "subject" TEXT;
ALTER TABLE "admetos_inbound_events" ADD COLUMN IF NOT EXISTS "subjectSeq" INTEGER;
ALTER TABLE "admetos_inbound_events" ADD COLUMN IF NOT EXISTS "outcome" JSONB;
ALTER TABLE "admetos_inbound_events" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "admetos_links" ADD COLUMN IF NOT EXISTS "is" TEXT;
ALTER TABLE "admetos_links" ADD COLUMN IF NOT EXISTS "title" TEXT;
ALTER TABLE "admetos_links" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "signals" ADD COLUMN IF NOT EXISTS "contactId" TEXT;
ALTER TABLE "signals" ADD COLUMN IF NOT EXISTS "entityId" TEXT;
ALTER TABLE "signals" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "panels" ADD COLUMN IF NOT EXISTS "authorId" TEXT;
ALTER TABLE "panels" ADD COLUMN IF NOT EXISTS "authorLabel" TEXT;
ALTER TABLE "panels" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "campaign_responses" ADD COLUMN IF NOT EXISTS "boundEntryId" TEXT;
ALTER TABLE "campaign_responses" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "opportunity_reviews" ADD COLUMN IF NOT EXISTS "evidence" TEXT;
ALTER TABLE "opportunity_reviews" ADD COLUMN IF NOT EXISTS "nextStep" TEXT;
ALTER TABLE "opportunity_reviews" ADD COLUMN IF NOT EXISTS "dueAt" TIMESTAMP(3);
ALTER TABLE "opportunity_reviews" ADD COLUMN IF NOT EXISTS "objection" TEXT;
ALTER TABLE "opportunity_reviews" ADD COLUMN IF NOT EXISTS "responseId" TEXT;
ALTER TABLE "opportunity_reviews" ADD COLUMN IF NOT EXISTS "qualifiedAt" TIMESTAMP(3);
ALTER TABLE "opportunity_reviews" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "scalar_outreach_mailboxes" ADD COLUMN IF NOT EXISTS "displayName" TEXT;
ALTER TABLE "scalar_outreach_mailboxes" ADD COLUMN IF NOT EXISTS "status" "MailboxStatus" NOT NULL DEFAULT 'ACTIVE';
ALTER TABLE "scalar_outreach_mailboxes" ADD COLUMN IF NOT EXISTS "statusReason" TEXT;
ALTER TABLE "scalar_outreach_mailboxes" ADD COLUMN IF NOT EXISTS "dailyCap" INTEGER NOT NULL DEFAULT 30;
ALTER TABLE "scalar_outreach_mailboxes" ADD COLUMN IF NOT EXISTS "warmupStartedAt" TIMESTAMP(3);
ALTER TABLE "scalar_outreach_mailboxes" ADD COLUMN IF NOT EXISTS "warmupStartSends" INTEGER NOT NULL DEFAULT 5;
ALTER TABLE "scalar_outreach_mailboxes" ADD COLUMN IF NOT EXISTS "warmupDailyIncrease" INTEGER NOT NULL DEFAULT 2;
ALTER TABLE "scalar_outreach_mailboxes" ADD COLUMN IF NOT EXISTS "campaignIds" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "scalar_outreach_mailboxes" ADD COLUMN IF NOT EXISTS "syncCursor" TEXT;
ALTER TABLE "scalar_outreach_mailboxes" ADD COLUMN IF NOT EXISTS "lastSyncedAt" TIMESTAMP(3);
ALTER TABLE "scalar_outreach_mailboxes" ADD COLUMN IF NOT EXISTS "readAttemptAt" TIMESTAMP(3);
ALTER TABLE "scalar_outreach_mailboxes" ADD COLUMN IF NOT EXISTS "syncPendingSince" TIMESTAMP(3);
ALTER TABLE "scalar_outreach_mailboxes" ADD COLUMN IF NOT EXISTS "syncSince" TIMESTAMP(3);
ALTER TABLE "scalar_outreach_mailboxes" ADD COLUMN IF NOT EXISTS "readFailures" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "scalar_outreach_mailboxes" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "scalar_sales_rotations" ADD COLUMN IF NOT EXISTS "afterWorkspaceId" TEXT;
ALTER TABLE "scalar_sales_rotations" ADD COLUMN IF NOT EXISTS "turns" BIGINT NOT NULL DEFAULT 0;
ALTER TABLE "scalar_sales_rotations" ADD COLUMN IF NOT EXISTS "advancedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "scalar_sales_mail_waves" ADD COLUMN IF NOT EXISTS "workspaceIds" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "outreach_settings" ADD COLUMN IF NOT EXISTS "sendingPaused" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "outreach_settings" ADD COLUMN IF NOT EXISTS "sendingPausedReason" TEXT;
ALTER TABLE "outreach_settings" ADD COLUMN IF NOT EXISTS "sendingPausedAt" TIMESTAMP(3);
ALTER TABLE "outreach_settings" ADD COLUMN IF NOT EXISTS "maxBounceRate" DOUBLE PRECISION NOT NULL DEFAULT 0.05;
ALTER TABLE "outreach_settings" ADD COLUMN IF NOT EXISTS "autopilot" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "outreach_settings" ADD COLUMN IF NOT EXISTS "autopilotSince" TIMESTAMP(3);
ALTER TABLE "outreach_settings" ADD COLUMN IF NOT EXISTS "autopilotBy" TEXT;
ALTER TABLE "outreach_settings" ADD COLUMN IF NOT EXISTS "autopilotIncludeWaiting" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "outreach_settings" ADD COLUMN IF NOT EXISTS "maxDailySends" INTEGER NOT NULL DEFAULT 50;
ALTER TABLE "outreach_settings" ADD COLUMN IF NOT EXISTS "sendWindowStart" INTEGER NOT NULL DEFAULT 8;
ALTER TABLE "outreach_settings" ADD COLUMN IF NOT EXISTS "sendWindowEnd" INTEGER NOT NULL DEFAULT 17;
ALTER TABLE "outreach_settings" ADD COLUMN IF NOT EXISTS "sendWindowDays" INTEGER[] DEFAULT ARRAY[1, 2, 3, 4, 5]::INTEGER[];
ALTER TABLE "outreach_settings" ADD COLUMN IF NOT EXISTS "defaultTimezone" TEXT NOT NULL DEFAULT 'America/New_York';
ALTER TABLE "outreach_settings" ADD COLUMN IF NOT EXISTS "sendToRisky" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "outreach_settings" ADD COLUMN IF NOT EXISTS "postalAddress" TEXT;
ALTER TABLE "outreach_settings" ADD COLUMN IF NOT EXISTS "optOutLine" TEXT NOT NULL DEFAULT 'If this isn''t relevant, reply "stop" and I won''t write again.';
ALTER TABLE "outreach_settings" ADD COLUMN IF NOT EXISTS "senderCountry" TEXT NOT NULL DEFAULT 'US';
ALTER TABLE "outreach_settings" ADD COLUMN IF NOT EXISTS "allowedLinkDomains" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "outreach_settings" ADD COLUMN IF NOT EXISTS "allowedPhones" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "outreach_settings" ADD COLUMN IF NOT EXISTS "sequenceLength" INTEGER NOT NULL DEFAULT 3;
ALTER TABLE "outreach_settings" ADD COLUMN IF NOT EXISTS "followUpDays" INTEGER[] DEFAULT ARRAY[3, 5]::INTEGER[];
ALTER TABLE "outreach_settings" ADD COLUMN IF NOT EXISTS "followUps" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "outreach_settings" ADD COLUMN IF NOT EXISTS "requireTip" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "outreach_settings" ADD COLUMN IF NOT EXISTS "minFitScore" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "outreach_settings" ADD COLUMN IF NOT EXISTS "emailRules" TEXT;
ALTER TABLE "outreach_settings" ADD COLUMN IF NOT EXISTS "humanizer" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "outreach_settings" ADD COLUMN IF NOT EXISTS "signatureHtml" TEXT;
ALTER TABLE "outreach_settings" ADD COLUMN IF NOT EXISTS "offer" JSONB;
ALTER TABLE "outreach_settings" ADD COLUMN IF NOT EXISTS "handoffUrl" TEXT;
ALTER TABLE "outreach_settings" ADD COLUMN IF NOT EXISTS "formSenders" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "outreach_settings" ADD COLUMN IF NOT EXISTS "agentAccessEnabled" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "outreach_settings" ADD COLUMN IF NOT EXISTS "agentMayBuy" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "outreach_settings" ADD COLUMN IF NOT EXISTS "twilioCredentials" TEXT;
ALTER TABLE "outreach_settings" ADD COLUMN IF NOT EXISTS "twilioWebhookKey" TEXT;
ALTER TABLE "outreach_settings" ADD COLUMN IF NOT EXISTS "trainedFromUrl" TEXT;
ALTER TABLE "outreach_settings" ADD COLUMN IF NOT EXISTS "trainedAt" TIMESTAMP(3);
ALTER TABLE "outreach_settings" ADD COLUMN IF NOT EXISTS "confirmedSignals" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "outreach_settings" ADD COLUMN IF NOT EXISTS "customPlaybooks" JSONB;
ALTER TABLE "outreach_settings" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "status" "CampaignStatus" NOT NULL DEFAULT 'DRAFT';
ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "revision" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "segmentId" TEXT;
ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "sequenceLength" INTEGER NOT NULL DEFAULT 3;
ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "followUpDays" INTEGER[] DEFAULT ARRAY[3, 5]::INTEGER[];
ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "brief" TEXT;
ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "scalar_campaign_changes" ADD COLUMN IF NOT EXISTS "previous" "CampaignStatus";
ALTER TABLE "scalar_campaign_changes" ADD COLUMN IF NOT EXISTS "fields" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "scalar_campaign_changes" ADD COLUMN IF NOT EXISTS "held" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "scalar_campaign_changes" ADD COLUMN IF NOT EXISTS "cancelled" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "scalar_campaign_changes" ADD COLUMN IF NOT EXISTS "stopped" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "scalar_campaign_changes" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "campaign_enrollments" ADD COLUMN IF NOT EXISTS "status" "EnrollmentStatus" NOT NULL DEFAULT 'ACTIVE';
ALTER TABLE "campaign_enrollments" ADD COLUMN IF NOT EXISTS "stopReason" TEXT;
ALTER TABLE "campaign_enrollments" ADD COLUMN IF NOT EXISTS "nextStep" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "campaign_enrollments" ADD COLUMN IF NOT EXISTS "nextDueAt" TIMESTAMP(3);
ALTER TABLE "campaign_enrollments" ADD COLUMN IF NOT EXISTS "lastOfferedAt" TIMESTAMP(3);
ALTER TABLE "campaign_enrollments" ADD COLUMN IF NOT EXISTS "whyPicked" TEXT;
ALTER TABLE "campaign_enrollments" ADD COLUMN IF NOT EXISTS "writeAttempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "campaign_enrollments" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "outbound_emails" ADD COLUMN IF NOT EXISTS "campaignId" TEXT;
ALTER TABLE "outbound_emails" ADD COLUMN IF NOT EXISTS "enrollmentId" TEXT;
ALTER TABLE "outbound_emails" ADD COLUMN IF NOT EXISTS "mailboxId" TEXT;
ALTER TABLE "outbound_emails" ADD COLUMN IF NOT EXISTS "step" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "outbound_emails" ADD COLUMN IF NOT EXISTS "status" "OutboundStatus" NOT NULL DEFAULT 'PENDING_APPROVAL';
ALTER TABLE "outbound_emails" ADD COLUMN IF NOT EXISTS "whyPicked" TEXT;
ALTER TABLE "outbound_emails" ADD COLUMN IF NOT EXISTS "holdReasons" JSONB;
ALTER TABLE "outbound_emails" ADD COLUMN IF NOT EXISTS "approvedBy" TEXT;
ALTER TABLE "outbound_emails" ADD COLUMN IF NOT EXISTS "approvedAt" TIMESTAMP(3);
ALTER TABLE "outbound_emails" ADD COLUMN IF NOT EXISTS "notBefore" TIMESTAMP(3);
ALTER TABLE "outbound_emails" ADD COLUMN IF NOT EXISTS "claimedAt" TIMESTAMP(3);
ALTER TABLE "outbound_emails" ADD COLUMN IF NOT EXISTS "lastAttemptAt" TIMESTAMP(3);
ALTER TABLE "outbound_emails" ADD COLUMN IF NOT EXISTS "sentAt" TIMESTAMP(3);
ALTER TABLE "outbound_emails" ADD COLUMN IF NOT EXISTS "providerMessageId" TEXT;
ALTER TABLE "outbound_emails" ADD COLUMN IF NOT EXISTS "threadId" TEXT;
ALTER TABLE "outbound_emails" ADD COLUMN IF NOT EXISTS "inReplyTo" TEXT;
ALTER TABLE "outbound_emails" ADD COLUMN IF NOT EXISTS "error" TEXT;
ALTER TABLE "outbound_emails" ADD COLUMN IF NOT EXISTS "createdBy" TEXT;
ALTER TABLE "outbound_emails" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "outbound_emails" ADD COLUMN IF NOT EXISTS "reviewRevision" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "outbound_emails" ADD COLUMN IF NOT EXISTS "approvalStamp" TEXT;
ALTER TABLE "outbound_emails" ADD COLUMN IF NOT EXISTS "leadId" TEXT;
ALTER TABLE "outbound_emails" ADD COLUMN IF NOT EXISTS "deliveryFrom" TEXT;
ALTER TABLE "outbound_emails" ADD COLUMN IF NOT EXISTS "deliveryFooter" TEXT;
ALTER TABLE "outbound_emails" ADD COLUMN IF NOT EXISTS "mirrorPending" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "outbound_emails" ADD COLUMN IF NOT EXISTS "mirroredAt" TIMESTAMP(3);
ALTER TABLE "scalar_mail_decisions" ADD COLUMN IF NOT EXISTS "reasonCodes" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "scalar_mail_decisions" ADD COLUMN IF NOT EXISTS "sourceIds" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "scalar_mail_decisions" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "scalar_outreach_messages" ADD COLUMN IF NOT EXISTS "contactId" TEXT;
ALTER TABLE "scalar_outreach_messages" ADD COLUMN IF NOT EXISTS "threadId" TEXT;
ALTER TABLE "scalar_outreach_messages" ADD COLUMN IF NOT EXISTS "inReplyTo" TEXT;
ALTER TABLE "scalar_outreach_messages" ADD COLUMN IF NOT EXISTS "toAddr" TEXT;
ALTER TABLE "scalar_outreach_messages" ADD COLUMN IF NOT EXISTS "subject" TEXT;
ALTER TABLE "scalar_outreach_messages" ADD COLUMN IF NOT EXISTS "body" TEXT;
ALTER TABLE "scalar_outreach_messages" ADD COLUMN IF NOT EXISTS "senderDomainVerified" BOOLEAN;
ALTER TABLE "scalar_outreach_messages" ADD COLUMN IF NOT EXISTS "headers" JSONB;
ALTER TABLE "scalar_outreach_messages" ADD COLUMN IF NOT EXISTS "intent" TEXT;
ALTER TABLE "scalar_outreach_messages" ADD COLUMN IF NOT EXISTS "intentReason" TEXT;
ALTER TABLE "scalar_outreach_messages" ADD COLUMN IF NOT EXISTS "optOutRule" TEXT;
ALTER TABLE "scalar_outreach_messages" ADD COLUMN IF NOT EXISTS "optOutMatch" TEXT;
ALTER TABLE "scalar_outreach_messages" ADD COLUMN IF NOT EXISTS "needsHuman" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "scalar_outreach_messages" ADD COLUMN IF NOT EXISTS "conversationState" TEXT NOT NULL DEFAULT 'open';
ALTER TABLE "scalar_outreach_messages" ADD COLUMN IF NOT EXISTS "handledAt" TIMESTAMP(3);
ALTER TABLE "scalar_outreach_messages" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "suppressions" ADD COLUMN IF NOT EXISTS "rule" TEXT;
ALTER TABLE "suppressions" ADD COLUMN IF NOT EXISTS "matched" TEXT;
ALTER TABLE "suppressions" ADD COLUMN IF NOT EXISTS "sourceMessageId" TEXT;
ALTER TABLE "suppressions" ADD COLUMN IF NOT EXISTS "undoneAt" TIMESTAMP(3);
ALTER TABLE "suppressions" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "meetings" ADD COLUMN IF NOT EXISTS "contactId" TEXT;
ALTER TABLE "meetings" ADD COLUMN IF NOT EXISTS "endsAt" TIMESTAMP(3);
ALTER TABLE "meetings" ADD COLUMN IF NOT EXISTS "notes" TEXT;
ALTER TABLE "meetings" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "webhook_endpoints" ADD COLUMN IF NOT EXISTS "events" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "webhook_endpoints" ADD COLUMN IF NOT EXISTS "active" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "webhook_endpoints" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "webhook_deliveries" ADD COLUMN IF NOT EXISTS "attempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "webhook_deliveries" ADD COLUMN IF NOT EXISTS "nextAttemptAt" TIMESTAMP(3);
ALTER TABLE "webhook_deliveries" ADD COLUMN IF NOT EXISTS "deliveredAt" TIMESTAMP(3);
ALTER TABLE "webhook_deliveries" ADD COLUMN IF NOT EXISTS "lastStatus" INTEGER;
ALTER TABLE "webhook_deliveries" ADD COLUMN IF NOT EXISTS "lastError" TEXT;
ALTER TABLE "webhook_deliveries" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "inbound_leads" ADD COLUMN IF NOT EXISTS "contactId" TEXT;
ALTER TABLE "inbound_leads" ADD COLUMN IF NOT EXISTS "formTool" TEXT;
ALTER TABLE "inbound_leads" ADD COLUMN IF NOT EXISTS "name" TEXT;
ALTER TABLE "inbound_leads" ADD COLUMN IF NOT EXISTS "email" TEXT;
ALTER TABLE "inbound_leads" ADD COLUMN IF NOT EXISTS "phone" TEXT;
ALTER TABLE "inbound_leads" ADD COLUMN IF NOT EXISTS "company" TEXT;
ALTER TABLE "inbound_leads" ADD COLUMN IF NOT EXISTS "message" TEXT;
ALTER TABLE "inbound_leads" ADD COLUMN IF NOT EXISTS "fields" JSONB;
ALTER TABLE "inbound_leads" ADD COLUMN IF NOT EXISTS "sourceMessageId" TEXT;
ALTER TABLE "inbound_leads" ADD COLUMN IF NOT EXISTS "draftRequestedAt" TIMESTAMP(3);
ALTER TABLE "inbound_leads" ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'new';
ALTER TABLE "inbound_leads" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "mention_watches" ADD COLUMN IF NOT EXISTS "kind" TEXT NOT NULL DEFAULT 'brand';
ALTER TABLE "mention_watches" ADD COLUMN IF NOT EXISTS "active" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "mention_watches" ADD COLUMN IF NOT EXISTS "lastCheckedAt" TIMESTAMP(3);
ALTER TABLE "mention_watches" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "mentions" ADD COLUMN IF NOT EXISTS "title" TEXT;
ALTER TABLE "mentions" ADD COLUMN IF NOT EXISTS "snippet" TEXT;
ALTER TABLE "mentions" ADD COLUMN IF NOT EXISTS "author" TEXT;
ALTER TABLE "mentions" ADD COLUMN IF NOT EXISTS "publishedAt" TIMESTAMP(3);
ALTER TABLE "mentions" ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'new';
ALTER TABLE "mentions" ADD COLUMN IF NOT EXISTS "replyDraft" TEXT;
ALTER TABLE "mentions" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "social_drafts" ADD COLUMN IF NOT EXISTS "playbook" TEXT;
ALTER TABLE "social_drafts" ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'draft';
ALTER TABLE "social_drafts" ADD COLUMN IF NOT EXISTS "postedAt" TIMESTAMP(3);
ALTER TABLE "social_drafts" ADD COLUMN IF NOT EXISTS "postedUrl" TEXT;
ALTER TABLE "social_drafts" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "text_messages" ADD COLUMN IF NOT EXISTS "contactId" TEXT;
ALTER TABLE "text_messages" ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'draft';
ALTER TABLE "text_messages" ADD COLUMN IF NOT EXISTS "providerSid" TEXT;
ALTER TABLE "text_messages" ADD COLUMN IF NOT EXISTS "error" TEXT;
ALTER TABLE "text_messages" ADD COLUMN IF NOT EXISTS "sentAt" TIMESTAMP(3);
ALTER TABLE "text_messages" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "consent_records" ADD COLUMN IF NOT EXISTS "channel" TEXT NOT NULL DEFAULT 'sms';
ALTER TABLE "consent_records" ADD COLUMN IF NOT EXISTS "evidence" TEXT;
ALTER TABLE "consent_records" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "agent_call_logs" ADD COLUMN IF NOT EXISTS "actorId" TEXT;
ALTER TABLE "agent_call_logs" ADD COLUMN IF NOT EXISTS "actorLabel" TEXT;
ALTER TABLE "agent_call_logs" ADD COLUMN IF NOT EXISTS "reason" TEXT;
ALTER TABLE "agent_call_logs" ADD COLUMN IF NOT EXISTS "surface" TEXT;
ALTER TABLE "agent_call_logs" ADD COLUMN IF NOT EXISTS "outcome" TEXT;
ALTER TABLE "agent_call_logs" ADD COLUMN IF NOT EXISTS "durationMs" INTEGER;
ALTER TABLE "agent_call_logs" ADD COLUMN IF NOT EXISTS "traceId" TEXT;
ALTER TABLE "agent_call_logs" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "entity_signals" ADD COLUMN IF NOT EXISTS "num" DOUBLE PRECISION;
ALTER TABLE "entity_signals" ADD COLUMN IF NOT EXISTS "text" TEXT;
ALTER TABLE "entity_signals" ADD COLUMN IF NOT EXISTS "evidence" TEXT;
ALTER TABLE "entity_signals" ADD COLUMN IF NOT EXISTS "observedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "compliance_checks" ADD COLUMN IF NOT EXISTS "recipientCountry" TEXT;
ALTER TABLE "compliance_checks" ADD COLUMN IF NOT EXISTS "reason" TEXT;
ALTER TABLE "compliance_checks" ADD COLUMN IF NOT EXISTS "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "compliance_checks" ADD COLUMN IF NOT EXISTS "retryAt" TIMESTAMP(3);
ALTER TABLE "scalar_sales_projects" ADD COLUMN IF NOT EXISTS "paused" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "scalar_sales_projects" ADD COLUMN IF NOT EXISTS "slots" INTEGER NOT NULL DEFAULT 3;
ALTER TABLE "scalar_sales_projects" ADD COLUMN IF NOT EXISTS "initialSlots" INTEGER;
ALTER TABLE "scalar_sales_projects" ADD COLUMN IF NOT EXISTS "revision" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "scalar_sales_projects" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "scalar_sales_tasks" ADD COLUMN IF NOT EXISTS "state" TEXT NOT NULL DEFAULT 'ready';
ALTER TABLE "scalar_sales_tasks" ADD COLUMN IF NOT EXISTS "owner" TEXT;
ALTER TABLE "scalar_sales_tasks" ADD COLUMN IF NOT EXISTS "leaseUntil" TIMESTAMP(3);
ALTER TABLE "scalar_sales_tasks" ADD COLUMN IF NOT EXISTS "revision" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "scalar_sales_tasks" ADD COLUMN IF NOT EXISTS "attempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "scalar_sales_tasks" ADD COLUMN IF NOT EXISTS "result" TEXT;
ALTER TABLE "scalar_sales_tasks" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "scalar_sales_tasks" ADD COLUMN IF NOT EXISTS "ordinal" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "scalar_sales_tasks" ADD COLUMN IF NOT EXISTS "leaseStartedAt" TIMESTAMP(3);
ALTER TABLE "scalar_sales_tasks" ADD COLUMN IF NOT EXISTS "estimateSeconds" INTEGER;
ALTER TABLE "scalar_sales_tasks" ADD COLUMN IF NOT EXISTS "check" JSONB;
ALTER TABLE "scalar_sales_tasks" ADD COLUMN IF NOT EXISTS "dueAt" TIMESTAMP(3);
ALTER TABLE "scalar_sales_dispatches" ADD COLUMN IF NOT EXISTS "taskIds" TEXT[];
ALTER TABLE "scalar_sales_dispatches" ADD COLUMN IF NOT EXISTS "revisions" INTEGER[];
ALTER TABLE "scalar_sales_dispatches" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "scalar_sales_receipts" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "scalar_sales_receipts" ADD COLUMN IF NOT EXISTS "projectedAt" TIMESTAMP(3);
ALTER TABLE "scalar_sales_receipts" ADD COLUMN IF NOT EXISTS "action" TEXT;
ALTER TABLE "scalar_sales_receipts" ADD COLUMN IF NOT EXISTS "evidence" TEXT;
ALTER TABLE "scalar_sales_graph_spaces" ADD COLUMN IF NOT EXISTS "userId" TEXT;
ALTER TABLE "scalar_sales_graph_spaces" ADD COLUMN IF NOT EXISTS "enabled" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "scalar_sales_graph_spaces" ADD COLUMN IF NOT EXISTS "revision" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "scalar_sales_graph_spaces" ADD COLUMN IF NOT EXISTS "purgeAt" TIMESTAMP(3);
ALTER TABLE "scalar_sales_graph_spaces" ADD COLUMN IF NOT EXISTS "lastSyncAt" TIMESTAMP(3);
ALTER TABLE "scalar_sales_graph_pumps" ADD COLUMN IF NOT EXISTS "lastOk" TIMESTAMP(3);
ALTER TABLE "scalar_sales_graph_pumps" ADD COLUMN IF NOT EXISTS "lastError" TIMESTAMP(3);
ALTER TABLE "scalar_sales_graph_pumps" ADD COLUMN IF NOT EXISTS "failures" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "scalar_sales_sources" ADD COLUMN IF NOT EXISTS "revokedAt" TIMESTAMP(3);
ALTER TABLE "scalar_sales_sources" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "scalar_knowledge_revisions" ADD COLUMN IF NOT EXISTS "sourceId" TEXT;
ALTER TABLE "scalar_knowledge_revisions" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "scalar_sdr_configs" ADD COLUMN IF NOT EXISTS "planId" TEXT;
ALTER TABLE "scalar_sdr_configs" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "scalar_sdr_revisions" ADD COLUMN IF NOT EXISTS "planId" TEXT;
ALTER TABLE "scalar_sdr_revisions" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "scalar_sales_domains" ADD COLUMN IF NOT EXISTS "state" TEXT NOT NULL DEFAULT 'requested';
ALTER TABLE "scalar_sales_domains" ADD COLUMN IF NOT EXISTS "approvedBy" TEXT;
ALTER TABLE "scalar_sales_domains" ADD COLUMN IF NOT EXISTS "receipt" TEXT;
ALTER TABLE "scalar_sales_domains" ADD COLUMN IF NOT EXISTS "maxCents" INTEGER;
ALTER TABLE "scalar_sales_domains" ADD COLUMN IF NOT EXISTS "registrationStatus" TEXT;
ALTER TABLE "scalar_sales_domains" ADD COLUMN IF NOT EXISTS "registeredUntil" TIMESTAMP(3);
ALTER TABLE "scalar_sales_domains" ADD COLUMN IF NOT EXISTS "autoRenew" BOOLEAN;
ALTER TABLE "scalar_sales_domains" ADD COLUMN IF NOT EXISTS "nextCheckAt" TIMESTAMP(3);
ALTER TABLE "scalar_sales_domains" ADD COLUMN IF NOT EXISTS "statusChecks" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "scalar_sales_domains" ADD COLUMN IF NOT EXISTS "providerDomainId" TEXT;
ALTER TABLE "scalar_sales_domains" ADD COLUMN IF NOT EXISTS "providerKeyTag" TEXT;
ALTER TABLE "scalar_sales_domains" ADD COLUMN IF NOT EXISTS "approvedUntil" TIMESTAMP(3);
ALTER TABLE "scalar_sales_domains" ADD COLUMN IF NOT EXISTS "provisionStartedAt" TIMESTAMP(3);
ALTER TABLE "scalar_sales_domains" ADD COLUMN IF NOT EXISTS "revision" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "scalar_sales_domains" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "scalar_sales_domain_receipts" ADD COLUMN IF NOT EXISTS "registrationStatus" TEXT;
ALTER TABLE "scalar_sales_domain_receipts" ADD COLUMN IF NOT EXISTS "maxCents" INTEGER;
ALTER TABLE "scalar_sales_domain_receipts" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "scalar_research_policies" ADD COLUMN IF NOT EXISTS "dailyMicros" INTEGER;
ALTER TABLE "scalar_research_policies" ADD COLUMN IF NOT EXISTS "agentDailyMicros" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "scalar_research_policies" ADD COLUMN IF NOT EXISTS "maxCallMicros" INTEGER NOT NULL DEFAULT 250000;
ALTER TABLE "scalar_research_policies" ADD COLUMN IF NOT EXISTS "revision" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "scalar_research_requests" ADD COLUMN IF NOT EXISTS "costMicros" INTEGER;
ALTER TABLE "scalar_research_requests" ADD COLUMN IF NOT EXISTS "receiptId" TEXT;
ALTER TABLE "scalar_research_requests" ADD COLUMN IF NOT EXISTS "remoteTaskId" TEXT;
ALTER TABLE "scalar_research_requests" ADD COLUMN IF NOT EXISTS "startReceiptId" TEXT;
ALTER TABLE "scalar_research_requests" ADD COLUMN IF NOT EXISTS "workTaskId" TEXT;
ALTER TABLE "scalar_research_requests" ADD COLUMN IF NOT EXISTS "workRevision" INTEGER;
ALTER TABLE "scalar_research_requests" ADD COLUMN IF NOT EXISTS "pollAfter" TIMESTAMP(3);
ALTER TABLE "scalar_research_requests" ADD COLUMN IF NOT EXISTS "polls" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "scalar_research_requests" ADD COLUMN IF NOT EXISTS "reason" TEXT;
ALTER TABLE "scalar_research_requests" ADD COLUMN IF NOT EXISTS "sealedResult" TEXT;
ALTER TABLE "scalar_research_requests" ADD COLUMN IF NOT EXISTS "purgeAt" TIMESTAMP(3);
ALTER TABLE "scalar_research_requests" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "scalar_research_decisions" ADD COLUMN IF NOT EXISTS "revision" INTEGER;
ALTER TABLE "scalar_research_decisions" ADD COLUMN IF NOT EXISTS "operation" TEXT;
ALTER TABLE "scalar_research_decisions" ADD COLUMN IF NOT EXISTS "evidence" TEXT;
ALTER TABLE "scalar_research_decisions" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "scalar_research_imports" ADD COLUMN IF NOT EXISTS "companyId" TEXT;
ALTER TABLE "scalar_research_imports" ADD COLUMN IF NOT EXISTS "companyRequestId" TEXT;
ALTER TABLE "scalar_research_imports" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "scalar_account_imports" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "scalar_rate_windows" ADD COLUMN IF NOT EXISTS "granted" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "scalar_wallet_transfers" ADD COLUMN IF NOT EXISTS "ledgerId" TEXT;
ALTER TABLE "scalar_wallet_transfers" ADD COLUMN IF NOT EXISTS "frozenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "scalar_wallet_transfers" ADD COLUMN IF NOT EXISTS "importStartedAt" TIMESTAMP(3);
ALTER TABLE "scalar_wallet_transfers" ADD COLUMN IF NOT EXISTS "migratedAt" TIMESTAMP(3);
ALTER TABLE "scalar_sales_meters" ADD COLUMN IF NOT EXISTS "orgId" TEXT;
ALTER TABLE "scalar_sales_meters" ADD COLUMN IF NOT EXISTS "issuer" TEXT;
ALTER TABLE "scalar_sales_meters" ADD COLUMN IF NOT EXISTS "agentId" TEXT;
ALTER TABLE "scalar_sales_meters" ADD COLUMN IF NOT EXISTS "actorHash" TEXT;
ALTER TABLE "scalar_sales_meters" ADD COLUMN IF NOT EXISTS "allocationId" TEXT;
ALTER TABLE "scalar_sales_meters" ADD COLUMN IF NOT EXISTS "requestHash" TEXT;
ALTER TABLE "scalar_sales_meters" ADD COLUMN IF NOT EXISTS "units" INTEGER;
ALTER TABLE "scalar_sales_meters" ADD COLUMN IF NOT EXISTS "holdId" TEXT;
ALTER TABLE "scalar_sales_meters" ADD COLUMN IF NOT EXISTS "ledgerId" TEXT;
ALTER TABLE "scalar_sales_meters" ADD COLUMN IF NOT EXISTS "ref" TEXT;
ALTER TABLE "scalar_sales_meters" ADD COLUMN IF NOT EXISTS "nextCheckAt" TIMESTAMP(3);
ALTER TABLE "scalar_sales_meters" ADD COLUMN IF NOT EXISTS "retries" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "scalar_sales_meters" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "scalar_wallet_funding" ADD COLUMN IF NOT EXISTS "requestHash" TEXT;
ALTER TABLE "scalar_wallet_funding" ADD COLUMN IF NOT EXISTS "validUntil" TIMESTAMP(3);
ALTER TABLE "scalar_wallet_funding" ADD COLUMN IF NOT EXISTS "closedAt" TIMESTAMP(3);
ALTER TABLE "scalar_wallet_funding" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "scalar_research_plans" ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'draft';
ALTER TABLE "scalar_research_plans" ADD COLUMN IF NOT EXISTS "revision" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "scalar_research_plans" ADD COLUMN IF NOT EXISTS "reason" TEXT;
ALTER TABLE "scalar_research_plans" ADD COLUMN IF NOT EXISTS "projectId" TEXT;
ALTER TABLE "scalar_research_plans" ADD COLUMN IF NOT EXISTS "approvedBy" TEXT;
ALTER TABLE "scalar_research_plans" ADD COLUMN IF NOT EXISTS "approvedAt" TIMESTAMP(3);
ALTER TABLE "scalar_research_plans" ADD COLUMN IF NOT EXISTS "expiresAt" TIMESTAMP(3);
ALTER TABLE "scalar_research_plans" ADD COLUMN IF NOT EXISTS "nextRunAt" TIMESTAMP(3);
ALTER TABLE "scalar_research_plans" ADD COLUMN IF NOT EXISTS "completed" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "scalar_research_plans" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "scalar_research_runs" ADD COLUMN IF NOT EXISTS "lease" TEXT;
ALTER TABLE "scalar_research_runs" ADD COLUMN IF NOT EXISTS "leaseUntil" TIMESTAMP(3);
ALTER TABLE "scalar_research_runs" ADD COLUMN IF NOT EXISTS "reason" TEXT;
ALTER TABLE "scalar_research_runs" ADD COLUMN IF NOT EXISTS "matched" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "scalar_research_runs" ADD COLUMN IF NOT EXISTS "companies" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "scalar_research_runs" ADD COLUMN IF NOT EXISTS "reviews" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "scalar_research_runs" ADD COLUMN IF NOT EXISTS "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "scalar_research_runs" ADD COLUMN IF NOT EXISTS "finishedAt" TIMESTAMP(3);
ALTER TABLE "scalar_research_steps" ADD COLUMN IF NOT EXISTS "taskId" TEXT;
ALTER TABLE "scalar_crm_fields" ADD COLUMN IF NOT EXISTS "description" TEXT;
ALTER TABLE "scalar_crm_fields" ADD COLUMN IF NOT EXISTS "revision" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "scalar_crm_fields" ADD COLUMN IF NOT EXISTS "archivedAt" TIMESTAMP(3);
ALTER TABLE "scalar_crm_fields" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "scalar_crm_field_revisions" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "scalar_crm_values" ADD COLUMN IF NOT EXISTS "contactId" TEXT;
ALTER TABLE "scalar_crm_values" ADD COLUMN IF NOT EXISTS "entityId" TEXT;
ALTER TABLE "scalar_crm_values" ADD COLUMN IF NOT EXISTS "value" TEXT;
ALTER TABLE "scalar_crm_values" ADD COLUMN IF NOT EXISTS "number" DECIMAL(32,12);
ALTER TABLE "scalar_crm_changes" ADD COLUMN IF NOT EXISTS "value" TEXT;
ALTER TABLE "scalar_crm_changes" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "scalar_crm_views" ADD COLUMN IF NOT EXISTS "revision" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "scalar_crm_views" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "scalar_crm_requests" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "scalar_workbooks" ADD COLUMN IF NOT EXISTS "queuedMicros" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "scalar_workbooks" ADD COLUMN IF NOT EXISTS "revision" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "scalar_workbooks" ADD COLUMN IF NOT EXISTS "archivedAt" TIMESTAMP(3);
ALTER TABLE "scalar_workbooks" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "scalar_workbook_versions" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "scalar_workbook_runs" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "scalar_workbook_rows" ADD COLUMN IF NOT EXISTS "contactId" TEXT;
ALTER TABLE "scalar_workbook_rows" ADD COLUMN IF NOT EXISTS "entityId" TEXT;
ALTER TABLE "scalar_workbook_rows" ADD COLUMN IF NOT EXISTS "projectId" TEXT;
ALTER TABLE "scalar_workbook_rows" ADD COLUMN IF NOT EXISTS "taskId" TEXT;
ALTER TABLE "scalar_workbook_rows" ADD COLUMN IF NOT EXISTS "assignment" TEXT;
ALTER TABLE "scalar_workbook_rows" ADD COLUMN IF NOT EXISTS "subject" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "users_clerkId_key" ON "users"("clerkId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "users_voiceInboundSecret_idx" ON "users"("voiceInboundSecret");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "team_members_clerkMembershipId_key" ON "team_members"("clerkMembershipId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "team_members_userId_idx" ON "team_members"("userId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "team_members_workspaceId_userId_key" ON "team_members"("workspaceId", "userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "credit_ledger_userId_createdAt_idx" ON "credit_ledger"("userId", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "conversations_userId_idx" ON "conversations"("userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "messages_conversationId_idx" ON "messages"("conversationId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "memory_chunks_userId_idx" ON "memory_chunks"("userId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "api_keys_hashedKey_key" ON "api_keys"("hashedKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "api_keys_userId_idx" ON "api_keys"("userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "api_keys_expiresAt_id_idx" ON "api_keys"("expiresAt", "id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "entities_userId_idx" ON "entities"("userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "entities_userId_status_idx" ON "entities"("userId", "status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "entities_userId_updatedAt_idx" ON "entities"("userId", "updatedAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "entities_userId_createdAt_idx" ON "entities"("userId", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "entities_userId_domain_idx" ON "entities"("userId", "domain");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "entities_id_userId_key" ON "entities"("id", "userId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "geocode_cache_query_key" ON "geocode_cache"("query");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "contacts_userId_idx" ON "contacts"("userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "contacts_userId_status_idx" ON "contacts"("userId", "status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "contacts_userId_status_lastContactedAt_idx" ON "contacts"("userId", "status", "lastContactedAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "contacts_entityId_idx" ON "contacts"("entityId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "contacts_userId_updatedAt_idx" ON "contacts"("userId", "updatedAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "contacts_userId_createdAt_idx" ON "contacts"("userId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "contacts_id_userId_key" ON "contacts"("id", "userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "activities_userId_createdAt_idx" ON "activities"("userId", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "activities_contactId_createdAt_idx" ON "activities"("contactId", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "activities_entityId_createdAt_idx" ON "activities"("entityId", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "processed_events_createdAt_idx" ON "processed_events"("createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "idempotency_keys_createdAt_idx" ON "idempotency_keys"("createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "revoked_tokens_expiresAt_idx" ON "revoked_tokens"("expiresAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "contact_emails_contactId_idx" ON "contact_emails"("contactId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "contact_emails_agentMailThreadId_idx" ON "contact_emails"("agentMailThreadId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "contact_social_messages_contactId_createdAt_idx" ON "contact_social_messages"("contactId", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "contact_calls_contactId_idx" ON "contact_calls"("contactId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "contact_calls_agentPhoneCallId_idx" ON "contact_calls"("agentPhoneCallId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "intent_monitors_userId_idx" ON "intent_monitors"("userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "intent_monitors_active_nextRunAt_idx" ON "intent_monitors"("active", "nextRunAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "intent_monitors_exaMonitorId_idx" ON "intent_monitors"("exaMonitorId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "monitor_runs_monitorId_idx" ON "monitor_runs"("monitorId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "monitor_runs_userId_idx" ON "monitor_runs"("userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "swarm_runs_userId_createdAt_idx" ON "swarm_runs"("userId", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "research_schedules_userId_idx" ON "research_schedules"("userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "research_schedules_active_nextRunAt_idx" ON "research_schedules"("active", "nextRunAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "segments_userId_idx" ON "segments"("userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "contact_segments_contactId_idx" ON "contact_segments"("contactId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "contact_segments_segmentId_contactId_key" ON "contact_segments"("segmentId", "contactId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "pipelines_userId_idx" ON "pipelines"("userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "pipeline_entries_userId_idx" ON "pipeline_entries"("userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "pipeline_entries_contactId_idx" ON "pipeline_entries"("contactId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "pipeline_entries_pipelineId_stage_idx" ON "pipeline_entries"("pipelineId", "stage");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "pipeline_entries_pipelineId_contactId_opportunityKey_key" ON "pipeline_entries"("pipelineId", "contactId", "opportunityKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "breakup_drafts_userId_status_idx" ON "breakup_drafts"("userId", "status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "breakup_drafts_userId_status_createdAt_idx" ON "breakup_drafts"("userId", "status", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "breakup_drafts_contactId_idx" ON "breakup_drafts"("contactId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "outreach_variants_userId_kind_segmentId_active_idx" ON "outreach_variants"("userId", "kind", "segmentId", "active");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "variant_sends_contactId_replied_sentAt_idx" ON "variant_sends"("contactId", "replied", "sentAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "variant_sends_variantId_idx" ON "variant_sends"("variantId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "field_provenance_recordType_recordId_idx" ON "field_provenance"("recordType", "recordId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "field_provenance_retrievedAt_idx" ON "field_provenance"("retrievedAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "field_provenance_stale_idx" ON "field_provenance"("stale");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "field_provenance_recordType_recordId_field_key" ON "field_provenance"("recordType", "recordId", "field");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "autopilot_plans_userId_idx" ON "autopilot_plans"("userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "autopilot_plans_status_nextRunAt_idx" ON "autopilot_plans"("status", "nextRunAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "autopilot_allocations_planId_category_key" ON "autopilot_allocations"("planId", "category");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "autopilot_runs_planId_createdAt_idx" ON "autopilot_runs"("planId", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "autopilot_runs_userId_idx" ON "autopilot_runs"("userId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "oauth_clients_clientId_key" ON "oauth_clients"("clientId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "oauth_grants_userId_idx" ON "oauth_grants"("userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "oauth_grants_accountId_idx" ON "oauth_grants"("accountId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "oauth_grants_clientRowId_idx" ON "oauth_grants"("clientRowId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "oauth_grants_accountId_revokedAt_createdAt_id_idx" ON "oauth_grants"("accountId", "revokedAt", "createdAt", "id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "oauth_grants_userId_accountId_revokedAt_createdAt_id_idx" ON "oauth_grants"("userId", "accountId", "revokedAt", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "oauth_auth_codes_codeHash_key" ON "oauth_auth_codes"("codeHash");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "oauth_auth_codes_grantId_idx" ON "oauth_auth_codes"("grantId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "oauth_auth_codes_expiresAt_idx" ON "oauth_auth_codes"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "oauth_tokens_tokenHash_key" ON "oauth_tokens"("tokenHash");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "oauth_tokens_grantId_idx" ON "oauth_tokens"("grantId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "oauth_tokens_familyId_idx" ON "oauth_tokens"("familyId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "oauth_tokens_expiresAt_idx" ON "oauth_tokens"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "admetos_identities_issuer_subject_key" ON "admetos_identities"("issuer", "subject");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "admetos_identities_userId_issuer_key" ON "admetos_identities"("userId", "issuer");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "admetos_workspaces_workspaceId_key" ON "admetos_workspaces"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "admetos_workspaces_issuer_orgId_key" ON "admetos_workspaces"("issuer", "orgId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "admetos_membership_marks_issuer_orgId_subject_key" ON "admetos_membership_marks"("issuer", "orgId", "subject");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "admetos_agent_blocks_workspaceId_agentId_key" ON "admetos_agent_blocks"("workspaceId", "agentId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "admetos_sessions_issuer_sid_idx" ON "admetos_sessions"("issuer", "sid");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "admetos_sessions_userId_idx" ON "admetos_sessions"("userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "admetos_sessions_workspaceId_idx" ON "admetos_sessions"("workspaceId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "admetos_logout_tokens_expiresAt_idx" ON "admetos_logout_tokens"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "admetos_logout_tokens_issuer_jti_key" ON "admetos_logout_tokens"("issuer", "jti");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "admetos_outbox_publishedAt_droppedAt_nextAttemptAt_idx" ON "admetos_outbox"("publishedAt", "droppedAt", "nextAttemptAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "admetos_outbox_droppedAt_idx" ON "admetos_outbox"("droppedAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "admetos_outbox_orgId_publishedAt_droppedAt_createdAt_idx" ON "admetos_outbox"("orgId", "publishedAt", "droppedAt", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "admetos_subscriptions_subscriptionId_key" ON "admetos_subscriptions"("subscriptionId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "admetos_subscriptions_orgId_idx" ON "admetos_subscriptions"("orgId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "admetos_inbound_events_createdAt_idx" ON "admetos_inbound_events"("createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "admetos_inbound_events_orgId_subject_subjectSeq_idx" ON "admetos_inbound_events"("orgId", "subject", "subjectSeq");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "admetos_inbound_events_orgId_eventId_key" ON "admetos_inbound_events"("orgId", "eventId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "admetos_links_recordType_recordId_idx" ON "admetos_links"("recordType", "recordId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "admetos_links_userId_recordType_rel_urn_key" ON "admetos_links"("userId", "recordType", "rel", "urn");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "signals_userId_observedAt_idx" ON "signals"("userId", "observedAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "signals_userId_kind_observedAt_idx" ON "signals"("userId", "kind", "observedAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "signals_contactId_observedAt_idx" ON "signals"("contactId", "observedAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "signals_entityId_observedAt_idx" ON "signals"("entityId", "observedAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "signals_userId_dedupeKey_key" ON "signals"("userId", "dedupeKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "panels_userId_createdAt_idx" ON "panels"("userId", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "campaign_responses_userId_contactId_occurredAt_idx" ON "campaign_responses"("userId", "contactId", "occurredAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "campaign_responses_contactId_idx" ON "campaign_responses"("contactId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "campaign_responses_userId_responseUrn_key" ON "campaign_responses"("userId", "responseUrn");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "opportunity_reviews_userId_contactId_objection_idx" ON "opportunity_reviews"("userId", "contactId", "objection");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "opportunity_reviews_userId_contactId_evidence_idx" ON "opportunity_reviews"("userId", "contactId", "evidence");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "opportunity_reviews_userId_responseId_idx" ON "opportunity_reviews"("userId", "responseId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "opportunity_reviews_entryId_revision_key" ON "opportunity_reviews"("entryId", "revision");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_outreach_mailboxes_userId_status_idx" ON "scalar_outreach_mailboxes"("userId", "status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_outreach_mailboxes_status_readAttemptAt_id_idx" ON "scalar_outreach_mailboxes"("status", "readAttemptAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_outreach_mailboxes_userId_email_key" ON "scalar_outreach_mailboxes"("userId", "email");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_sales_mail_waves_queue_issuer_retryAt_id_idx" ON "scalar_sales_mail_waves"("queue", "issuer", "retryAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "outreach_settings_userId_key" ON "outreach_settings"("userId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "outreach_settings_twilioWebhookKey_key" ON "outreach_settings"("twilioWebhookKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "campaigns_userId_status_idx" ON "campaigns"("userId", "status");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_campaign_changes_campaignId_revision_key" ON "scalar_campaign_changes"("campaignId", "revision");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "campaign_enrollments_userId_status_nextDueAt_idx" ON "campaign_enrollments"("userId", "status", "nextDueAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "campaign_enrollments_contactId_idx" ON "campaign_enrollments"("contactId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "campaign_enrollments_campaignId_contactId_key" ON "campaign_enrollments"("campaignId", "contactId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "outbound_emails_userId_status_createdAt_idx" ON "outbound_emails"("userId", "status", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "outbound_review_queue" ON "outbound_emails"("userId", "status", "createdAt", "id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "outbound_sent_queue" ON "outbound_emails"("userId", "status", "sentAt", "id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "outbound_emails_leadId_idx" ON "outbound_emails"("leadId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "outbound_history_queue" ON "outbound_emails"("mirrorPending", "updatedAt", "id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "outbound_emails_status_notBefore_idx" ON "outbound_emails"("status", "notBefore");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "outbound_emails_contactId_idx" ON "outbound_emails"("contactId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "outbound_emails_mailboxId_sentAt_idx" ON "outbound_emails"("mailboxId", "sentAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "outbound_cohort_sends" ON "outbound_emails"("userId", "campaignId", "kind", "status", "step", "sentAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "outbound_campaign_review" ON "outbound_emails"("userId", "campaignId", "createdAt", "id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "outbound_emails_campaignId_contactId_sentAt_idx" ON "outbound_emails"("campaignId", "contactId", "sentAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "outbound_emails_providerMessageId_idx" ON "outbound_emails" USING HASH ("providerMessageId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "outbound_emails_enrollmentId_idx" ON "outbound_emails"("enrollmentId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_mail_decisions_emailId_revision_key" ON "scalar_mail_decisions"("emailId", "revision");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_outreach_messages_userId_direction_receivedAt_idx" ON "scalar_outreach_messages"("userId", "direction", "receivedAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_outreach_messages_userId_needsHuman_idx" ON "scalar_outreach_messages"("userId", "needsHuman");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_outreach_messages_contactId_idx" ON "scalar_outreach_messages"("contactId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_outreach_messages_threadId_idx" ON "scalar_outreach_messages"("threadId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_outreach_messages_inReplyTo_idx" ON "scalar_outreach_messages" USING HASH ("inReplyTo");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_outreach_messages_fromAddr_idx" ON "scalar_outreach_messages" USING HASH ("fromAddr");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_outreach_messages_userId_direction_intent_idx" ON "scalar_outreach_messages"("userId", "direction", "intent");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_outreach_messages_mailboxId_providerMessageId_key" ON "scalar_outreach_messages"("mailboxId", "providerMessageId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "suppressions_userId_createdAt_idx" ON "suppressions"("userId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "suppressions_userId_kind_value_key" ON "suppressions"("userId", "kind", "value");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "meetings_userId_startsAt_idx" ON "meetings"("userId", "startsAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "webhook_endpoints_userId_idx" ON "webhook_endpoints"("userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "webhook_deliveries_deliveredAt_nextAttemptAt_idx" ON "webhook_deliveries"("deliveredAt", "nextAttemptAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "webhook_deliveries_endpointId_createdAt_idx" ON "webhook_deliveries"("endpointId", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "inbound_leads_userId_createdAt_idx" ON "inbound_leads"("userId", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "inbound_leads_userId_draftRequestedAt_idx" ON "inbound_leads"("userId", "draftRequestedAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "inbound_leads_userId_sourceMessageId_idx" ON "inbound_leads"("userId", "sourceMessageId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "mention_watches_userId_term_key" ON "mention_watches"("userId", "term");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "mentions_userId_status_createdAt_idx" ON "mentions"("userId", "status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "mentions_userId_url_key" ON "mentions"("userId", "url");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "social_drafts_userId_status_idx" ON "social_drafts"("userId", "status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "text_messages_userId_createdAt_idx" ON "text_messages"("userId", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "text_messages_userId_phone_idx" ON "text_messages"("userId", "phone");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "consent_records_userId_phone_channel_createdAt_idx" ON "consent_records"("userId", "phone", "channel", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "agent_call_logs_userId_createdAt_idx" ON "agent_call_logs"("userId", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "entity_signals_userId_code_num_idx" ON "entity_signals"("userId", "code", "num");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "entity_signals_entityId_code_observedAt_idx" ON "entity_signals"("entityId", "code", "observedAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "compliance_checks_userId_recipient_senderCountry_key" ON "compliance_checks"("userId", "recipient", "senderCountry");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_sales_projects_userId_updatedAt_idx" ON "scalar_sales_projects"("userId", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_sales_projects_id_userId_key" ON "scalar_sales_projects"("id", "userId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_sales_projects_userId_requestKey_key" ON "scalar_sales_projects"("userId", "requestKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_sales_tasks_projectId_ordinal_id_idx" ON "scalar_sales_tasks"("projectId", "ordinal", "id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_sales_tasks_projectId_state_ordinal_id_idx" ON "scalar_sales_tasks"("projectId", "state", "ordinal", "id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_sales_tasks_projectId_state_kind_ordinal_id_idx" ON "scalar_sales_tasks"("projectId", "state", "kind", "ordinal", "id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_sales_tasks_projectId_state_leaseUntil_idx" ON "scalar_sales_tasks"("projectId", "state", "leaseUntil");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_sales_tasks_state_leaseUntil_id_idx" ON "scalar_sales_tasks"("state", "leaseUntil", "id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_sales_tasks_projectId_id_key" ON "scalar_sales_tasks"("projectId", "id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_sales_tasks_projectId_requestKey_key" ON "scalar_sales_tasks"("projectId", "requestKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_sales_dependencies_projectId_requiredId_taskId_idx" ON "scalar_sales_dependencies"("projectId", "requiredId", "taskId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_sales_receipts_projectedAt_createdAt_idx" ON "scalar_sales_receipts"("projectedAt", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_sales_receipts_taskId_revision_key" ON "scalar_sales_receipts"("taskId", "revision");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_sales_graph_spaces_userId_key" ON "scalar_sales_graph_spaces"("userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_sales_graph_spaces_purgeAt_idx" ON "scalar_sales_graph_spaces"("purgeAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_sales_sources_userId_revokedAt_expiresAt_idx" ON "scalar_sales_sources"("userId", "revokedAt", "expiresAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_sales_sources_userId_createdAt_id_idx" ON "scalar_sales_sources"("userId", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_knowledge_revisions_userId_revision_key" ON "scalar_knowledge_revisions"("userId", "revision");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_knowledge_revisions_userId_requestKey_key" ON "scalar_knowledge_revisions"("userId", "requestKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_sdr_configs_userId_state_createdAt_id_idx" ON "scalar_sdr_configs"("userId", "state", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_sdr_configs_id_userId_key" ON "scalar_sdr_configs"("id", "userId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_sdr_configs_planId_userId_issuer_orgId_key" ON "scalar_sdr_configs"("planId", "userId", "issuer", "orgId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_sdr_revisions_userId_planId_idx" ON "scalar_sdr_revisions"("userId", "planId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_sdr_revisions_configId_revision_key" ON "scalar_sdr_revisions"("configId", "revision");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_sdr_revisions_userId_requestKey_key" ON "scalar_sdr_revisions"("userId", "requestKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_sales_domains_userId_state_idx" ON "scalar_sales_domains"("userId", "state");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_sales_domains_userId_domain_idx" ON "scalar_sales_domains"("userId", "domain");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_sales_domains_userId_createdAt_id_idx" ON "scalar_sales_domains"("userId", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_sales_domains_userId_address_key" ON "scalar_sales_domains"("userId", "address");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_sales_domain_receipts_requestId_revision_key" ON "scalar_sales_domain_receipts"("requestId", "revision");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_research_requests_userId_createdAt_idx" ON "scalar_research_requests"("userId", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_research_requests_userId_state_idx" ON "scalar_research_requests"("userId", "state");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_research_requests_purgeAt_idx" ON "scalar_research_requests"("purgeAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_research_requests_pollAfter_idx" ON "scalar_research_requests"("pollAfter");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_research_requests_userId_keyHash_key" ON "scalar_research_requests"("userId", "keyHash");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_research_requests_userId_receiptId_key" ON "scalar_research_requests"("userId", "receiptId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_research_requests_userId_remoteTaskId_key" ON "scalar_research_requests"("userId", "remoteTaskId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_research_requests_userId_startReceiptId_key" ON "scalar_research_requests"("userId", "startReceiptId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_research_requests_workTaskId_workRevision_key" ON "scalar_research_requests"("workTaskId", "workRevision");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_research_decisions_userId_createdAt_idx" ON "scalar_research_decisions"("userId", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_account_imports_entityId_idx" ON "scalar_account_imports"("entityId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_rate_windows_untilMs_idx" ON "scalar_rate_windows"("untilMs");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_wallet_transfers_ledgerId_key" ON "scalar_wallet_transfers"("ledgerId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_wallet_transfers_issuer_orgId_key" ON "scalar_wallet_transfers"("issuer", "orgId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_sales_meters_holdId_key" ON "scalar_sales_meters"("holdId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_sales_meters_ledgerId_key" ON "scalar_sales_meters"("ledgerId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_sales_meters_userId_createdAt_id_idx" ON "scalar_sales_meters"("userId", "createdAt", "id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_sales_meters_userId_state_idx" ON "scalar_sales_meters"("userId", "state");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_sales_meters_state_nextCheckAt_idx" ON "scalar_sales_meters"("state", "nextCheckAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_sales_meters_state_expiresAt_idx" ON "scalar_sales_meters"("state", "expiresAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_sales_meters_userId_state_updatedAt_idx" ON "scalar_sales_meters"("userId", "state", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_sales_meters_userId_requestHash_key" ON "scalar_sales_meters"("userId", "requestHash");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_wallet_funding_requestHash_key" ON "scalar_wallet_funding"("requestHash");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_wallet_funding_userId_closedAt_idx" ON "scalar_wallet_funding"("userId", "closedAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_research_plans_projectId_key" ON "scalar_research_plans"("projectId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_research_plans_status_nextRunAt_id_idx" ON "scalar_research_plans"("status", "nextRunAt", "id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_research_plans_userId_createdAt_id_idx" ON "scalar_research_plans"("userId", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_research_plans_id_userId_issuer_orgId_key" ON "scalar_research_plans"("id", "userId", "issuer", "orgId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_research_plans_userId_keyHash_key" ON "scalar_research_plans"("userId", "keyHash");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_research_runs_planId_ordinal_key" ON "scalar_research_runs"("planId", "ordinal");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_research_steps_requestId_key" ON "scalar_research_steps"("requestId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_research_steps_taskId_key" ON "scalar_research_steps"("taskId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_crm_fields_userId_recordKind_archivedAt_idx" ON "scalar_crm_fields"("userId", "recordKind", "archivedAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_crm_fields_id_userId_recordKind_key" ON "scalar_crm_fields"("id", "userId", "recordKind");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_crm_fields_userId_recordKind_key_key" ON "scalar_crm_fields"("userId", "recordKind", "key");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_crm_values_contactId_userId_idx" ON "scalar_crm_values"("contactId", "userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_crm_values_entityId_userId_idx" ON "scalar_crm_values"("entityId", "userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_crm_values_fieldId_number_recordId_idx" ON "scalar_crm_values"("fieldId", "number", "recordId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_crm_views_userId_recordKind_owner_id_idx" ON "scalar_crm_views"("userId", "recordKind", "owner", "id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_crm_views_userId_recordKind_visibility_id_idx" ON "scalar_crm_views"("userId", "recordKind", "visibility", "id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_crm_requests_userId_createdAt_idx" ON "scalar_crm_requests"("userId", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_workbooks_userId_recordKind_owner_id_idx" ON "scalar_workbooks"("userId", "recordKind", "owner", "id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_workbooks_userId_recordKind_visibility_id_idx" ON "scalar_workbooks"("userId", "recordKind", "visibility", "id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_workbooks_id_userId_key" ON "scalar_workbooks"("id", "userId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_workbook_versions_bookId_userId_revision_key" ON "scalar_workbook_versions"("bookId", "userId", "revision");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_workbook_runs_bookId_revision_action_idx" ON "scalar_workbook_runs"("bookId", "revision", "action");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_workbook_runs_bookId_createdAt_id_idx" ON "scalar_workbook_runs"("bookId", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_workbook_runs_userId_batch_key" ON "scalar_workbook_runs"("userId", "batch");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_workbook_runs_id_userId_key" ON "scalar_workbook_runs"("id", "userId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_workbook_rows_taskId_key" ON "scalar_workbook_rows"("taskId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "scalar_workbook_rows_assignment_key" ON "scalar_workbook_rows"("assignment");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_workbook_rows_projectId_userId_idx" ON "scalar_workbook_rows"("projectId", "userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_workbook_rows_contactId_userId_idx" ON "scalar_workbook_rows"("contactId", "userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "scalar_workbook_rows_entityId_userId_idx" ON "scalar_workbook_rows"("entityId", "userId");

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "team_members" ADD CONSTRAINT "team_members_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "team_members" ADD CONSTRAINT "team_members_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "credit_ledger" ADD CONSTRAINT "credit_ledger_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "conversations" ADD CONSTRAINT "conversations_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "messages" ADD CONSTRAINT "messages_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "memory_chunks" ADD CONSTRAINT "memory_chunks_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "entities" ADD CONSTRAINT "entities_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "contacts" ADD CONSTRAINT "contacts_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "contacts" ADD CONSTRAINT "contacts_entityId_fkey" FOREIGN KEY ("entityId") REFERENCES "entities"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "activities" ADD CONSTRAINT "activities_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "activities" ADD CONSTRAINT "activities_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "contacts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "activities" ADD CONSTRAINT "activities_entityId_fkey" FOREIGN KEY ("entityId") REFERENCES "entities"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "contact_emails" ADD CONSTRAINT "contact_emails_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "contacts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "contact_social_messages" ADD CONSTRAINT "contact_social_messages_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "contacts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "contact_calls" ADD CONSTRAINT "contact_calls_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "contacts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "intent_monitors" ADD CONSTRAINT "intent_monitors_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "monitor_runs" ADD CONSTRAINT "monitor_runs_monitorId_fkey" FOREIGN KEY ("monitorId") REFERENCES "intent_monitors"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "swarm_runs" ADD CONSTRAINT "swarm_runs_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "research_schedules" ADD CONSTRAINT "research_schedules_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "segments" ADD CONSTRAINT "segments_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "contact_segments" ADD CONSTRAINT "contact_segments_segmentId_fkey" FOREIGN KEY ("segmentId") REFERENCES "segments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "contact_segments" ADD CONSTRAINT "contact_segments_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "contacts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "pipelines" ADD CONSTRAINT "pipelines_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "opportunity_committees" ADD CONSTRAINT "opportunity_committees_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "pipeline_entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "pipeline_entries" ADD CONSTRAINT "pipeline_entries_pipelineId_fkey" FOREIGN KEY ("pipelineId") REFERENCES "pipelines"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "pipeline_entries" ADD CONSTRAINT "pipeline_entries_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "contacts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "breakup_drafts" ADD CONSTRAINT "breakup_drafts_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "breakup_drafts" ADD CONSTRAINT "breakup_drafts_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "contacts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "outreach_variants" ADD CONSTRAINT "outreach_variants_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "outreach_variants" ADD CONSTRAINT "outreach_variants_segmentId_fkey" FOREIGN KEY ("segmentId") REFERENCES "segments"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "variant_sends" ADD CONSTRAINT "variant_sends_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "outreach_variants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "variant_sends" ADD CONSTRAINT "variant_sends_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "contacts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "autopilot_plans" ADD CONSTRAINT "autopilot_plans_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "autopilot_allocations" ADD CONSTRAINT "autopilot_allocations_planId_fkey" FOREIGN KEY ("planId") REFERENCES "autopilot_plans"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "autopilot_runs" ADD CONSTRAINT "autopilot_runs_planId_fkey" FOREIGN KEY ("planId") REFERENCES "autopilot_plans"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "oauth_grants" ADD CONSTRAINT "oauth_grants_clientRowId_fkey" FOREIGN KEY ("clientRowId") REFERENCES "oauth_clients"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "oauth_grants" ADD CONSTRAINT "oauth_grants_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "oauth_grants" ADD CONSTRAINT "oauth_grants_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "oauth_auth_codes" ADD CONSTRAINT "oauth_auth_codes_grantId_fkey" FOREIGN KEY ("grantId") REFERENCES "oauth_grants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "oauth_tokens" ADD CONSTRAINT "oauth_tokens_grantId_fkey" FOREIGN KEY ("grantId") REFERENCES "oauth_grants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "admetos_identities" ADD CONSTRAINT "admetos_identities_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "admetos_workspaces" ADD CONSTRAINT "admetos_workspaces_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "admetos_sessions" ADD CONSTRAINT "admetos_sessions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "admetos_sessions" ADD CONSTRAINT "admetos_sessions_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "signals" ADD CONSTRAINT "signals_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "signals" ADD CONSTRAINT "signals_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "contacts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "signals" ADD CONSTRAINT "signals_entityId_fkey" FOREIGN KEY ("entityId") REFERENCES "entities"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "panels" ADD CONSTRAINT "panels_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "campaign_responses" ADD CONSTRAINT "campaign_responses_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "contacts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "opportunity_reviews" ADD CONSTRAINT "opportunity_reviews_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "pipeline_entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_outreach_mailboxes" ADD CONSTRAINT "scalar_outreach_mailboxes_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_inbox_windows" ADD CONSTRAINT "scalar_inbox_windows_mailboxId_fkey" FOREIGN KEY ("mailboxId") REFERENCES "scalar_outreach_mailboxes"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "outreach_settings" ADD CONSTRAINT "outreach_settings_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_campaign_changes" ADD CONSTRAINT "scalar_campaign_changes_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "campaign_enrollments" ADD CONSTRAINT "campaign_enrollments_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "campaign_enrollments" ADD CONSTRAINT "campaign_enrollments_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "contacts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "outbound_emails" ADD CONSTRAINT "outbound_emails_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "outbound_emails" ADD CONSTRAINT "outbound_emails_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "contacts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "outbound_emails" ADD CONSTRAINT "outbound_emails_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "campaigns"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "outbound_emails" ADD CONSTRAINT "outbound_emails_enrollmentId_fkey" FOREIGN KEY ("enrollmentId") REFERENCES "campaign_enrollments"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "outbound_emails" ADD CONSTRAINT "outbound_emails_mailboxId_fkey" FOREIGN KEY ("mailboxId") REFERENCES "scalar_outreach_mailboxes"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "outbound_emails" ADD CONSTRAINT "outbound_emails_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "inbound_leads"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_mail_decisions" ADD CONSTRAINT "scalar_mail_decisions_emailId_fkey" FOREIGN KEY ("emailId") REFERENCES "outbound_emails"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_outreach_messages" ADD CONSTRAINT "scalar_outreach_messages_mailboxId_fkey" FOREIGN KEY ("mailboxId") REFERENCES "scalar_outreach_mailboxes"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_endpointId_fkey" FOREIGN KEY ("endpointId") REFERENCES "webhook_endpoints"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "mentions" ADD CONSTRAINT "mentions_watchId_fkey" FOREIGN KEY ("watchId") REFERENCES "mention_watches"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_sales_projects" ADD CONSTRAINT "scalar_sales_projects_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_sales_tasks" ADD CONSTRAINT "scalar_sales_tasks_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "scalar_sales_projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_sales_dependencies" ADD CONSTRAINT "scalar_sales_dependencies_projectId_taskId_fkey" FOREIGN KEY ("projectId", "taskId") REFERENCES "scalar_sales_tasks"("projectId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_sales_dependencies" ADD CONSTRAINT "scalar_sales_dependencies_projectId_requiredId_fkey" FOREIGN KEY ("projectId", "requiredId") REFERENCES "scalar_sales_tasks"("projectId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_sales_dispatches" ADD CONSTRAINT "scalar_sales_dispatches_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "scalar_sales_projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_sales_receipts" ADD CONSTRAINT "scalar_sales_receipts_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "scalar_sales_tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_sales_graph_spaces" ADD CONSTRAINT "scalar_sales_graph_spaces_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_sales_sources" ADD CONSTRAINT "scalar_sales_sources_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_knowledge_revisions" ADD CONSTRAINT "scalar_knowledge_revisions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_sdr_configs" ADD CONSTRAINT "scalar_sdr_configs_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_sdr_configs" ADD CONSTRAINT "scalar_sdr_configs_planId_userId_issuer_orgId_fkey" FOREIGN KEY ("planId", "userId", "issuer", "orgId") REFERENCES "scalar_research_plans"("id", "userId", "issuer", "orgId") ON DELETE NO ACTION ON UPDATE NO ACTION;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_sdr_revisions" ADD CONSTRAINT "scalar_sdr_revisions_configId_userId_fkey" FOREIGN KEY ("configId", "userId") REFERENCES "scalar_sdr_configs"("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_sales_domains" ADD CONSTRAINT "scalar_sales_domains_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_sales_domain_receipts" ADD CONSTRAINT "scalar_sales_domain_receipts_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "scalar_sales_domains"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_research_policies" ADD CONSTRAINT "scalar_research_policies_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_research_requests" ADD CONSTRAINT "scalar_research_requests_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_research_decisions" ADD CONSTRAINT "scalar_research_decisions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_research_imports" ADD CONSTRAINT "scalar_research_imports_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "scalar_research_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_account_imports" ADD CONSTRAINT "scalar_account_imports_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "scalar_research_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_wallet_transfers" ADD CONSTRAINT "scalar_wallet_transfers_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_sales_meters" ADD CONSTRAINT "scalar_sales_meters_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_wallet_funding" ADD CONSTRAINT "scalar_wallet_funding_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_research_plans" ADD CONSTRAINT "scalar_research_plans_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_research_plans" ADD CONSTRAINT "scalar_research_plans_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "scalar_sales_projects"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_research_runs" ADD CONSTRAINT "scalar_research_runs_planId_fkey" FOREIGN KEY ("planId") REFERENCES "scalar_research_plans"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_research_steps" ADD CONSTRAINT "scalar_research_steps_runId_fkey" FOREIGN KEY ("runId") REFERENCES "scalar_research_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_research_steps" ADD CONSTRAINT "scalar_research_steps_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "scalar_research_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_research_steps" ADD CONSTRAINT "scalar_research_steps_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "scalar_sales_tasks"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_crm_fields" ADD CONSTRAINT "scalar_crm_fields_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_crm_field_revisions" ADD CONSTRAINT "scalar_crm_field_revisions_fieldId_fkey" FOREIGN KEY ("fieldId") REFERENCES "scalar_crm_fields"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_crm_values" ADD CONSTRAINT "scalar_crm_values_fieldId_userId_recordKind_fkey" FOREIGN KEY ("fieldId", "userId", "recordKind") REFERENCES "scalar_crm_fields"("id", "userId", "recordKind") ON DELETE CASCADE ON UPDATE RESTRICT;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_crm_values" ADD CONSTRAINT "scalar_crm_values_contactId_userId_fkey" FOREIGN KEY ("contactId", "userId") REFERENCES "contacts"("id", "userId") ON DELETE CASCADE ON UPDATE RESTRICT;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_crm_values" ADD CONSTRAINT "scalar_crm_values_entityId_userId_fkey" FOREIGN KEY ("entityId", "userId") REFERENCES "entities"("id", "userId") ON DELETE CASCADE ON UPDATE RESTRICT;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_crm_changes" ADD CONSTRAINT "scalar_crm_changes_fieldId_recordId_fkey" FOREIGN KEY ("fieldId", "recordId") REFERENCES "scalar_crm_values"("fieldId", "recordId") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_crm_changes" ADD CONSTRAINT "scalar_crm_changes_fieldId_definitionRevision_fkey" FOREIGN KEY ("fieldId", "definitionRevision") REFERENCES "scalar_crm_field_revisions"("fieldId", "revision") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_crm_views" ADD CONSTRAINT "scalar_crm_views_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_crm_requests" ADD CONSTRAINT "scalar_crm_requests_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_workbooks" ADD CONSTRAINT "scalar_workbooks_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_workbook_versions" ADD CONSTRAINT "scalar_workbook_versions_bookId_userId_fkey" FOREIGN KEY ("bookId", "userId") REFERENCES "scalar_workbooks"("id", "userId") ON DELETE CASCADE ON UPDATE RESTRICT;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_workbook_runs" ADD CONSTRAINT "scalar_workbook_runs_bookId_userId_revision_fkey" FOREIGN KEY ("bookId", "userId", "revision") REFERENCES "scalar_workbook_versions"("bookId", "userId", "revision") ON DELETE CASCADE ON UPDATE RESTRICT;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_workbook_rows" ADD CONSTRAINT "scalar_workbook_rows_runId_userId_fkey" FOREIGN KEY ("runId", "userId") REFERENCES "scalar_workbook_runs"("id", "userId") ON DELETE CASCADE ON UPDATE RESTRICT;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_workbook_rows" ADD CONSTRAINT "scalar_workbook_rows_contactId_userId_fkey" FOREIGN KEY ("contactId", "userId") REFERENCES "contacts"("id", "userId") ON DELETE CASCADE ON UPDATE RESTRICT;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_workbook_rows" ADD CONSTRAINT "scalar_workbook_rows_entityId_userId_fkey" FOREIGN KEY ("entityId", "userId") REFERENCES "entities"("id", "userId") ON DELETE CASCADE ON UPDATE RESTRICT;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_workbook_rows" ADD CONSTRAINT "scalar_workbook_rows_projectId_userId_fkey" FOREIGN KEY ("projectId", "userId") REFERENCES "scalar_sales_projects"("id", "userId") ON DELETE CASCADE ON UPDATE RESTRICT;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "scalar_workbook_rows" ADD CONSTRAINT "scalar_workbook_rows_projectId_taskId_fkey" FOREIGN KEY ("projectId", "taskId") REFERENCES "scalar_sales_tasks"("projectId", "id") ON DELETE CASCADE ON UPDATE RESTRICT;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- Keep the old pair restriction until the purchase key is ready.
DO $deal_index$
DECLARE
  checked record;
BEGIN
  IF to_regclass(format('%I."pipeline_entries_pipelineId_contactId_key"',current_schema())) IS NOT NULL THEN
    -- Block concurrent DDL while verifying the index identities and swapping.
    PERFORM set_config('lock_timeout','3s',true);
    LOCK TABLE "pipeline_entries" IN SHARE UPDATE EXCLUSIVE MODE;
  END IF;
  FOR checked IN WITH objects AS (
    SELECT to_regclass(format('%I.pipeline_entries',current_schema())) AS target,
      to_regclass(format('%I."pipeline_entries_pipelineId_contactId_opportunityKey_key"',current_schema())) AS replacement,
      to_regclass(format('%I."pipeline_entries_pipelineId_contactId_key"',current_schema())) AS previous
  )
  SELECT EXISTS (
    SELECT FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class ix ON ix.oid=i.indexrelid
    JOIN pg_catalog.pg_am am ON am.oid=ix.relam
    WHERE i.indrelid=target AND i.indexrelid=replacement
      AND i.indisvalid AND i.indisready AND i.indislive AND i.indisunique AND i.indimmediate
      AND NOT i.indisprimary AND NOT i.indisexclusion
      AND am.amname='btree' AND i.indpred IS NULL AND i.indexprs IS NULL
      AND i.indnatts=3 AND i.indnkeyatts=3
      AND ARRAY(
        SELECT a.attname::text
        FROM unnest(i.indkey) WITH ORDINALITY AS k(num,pos)
        JOIN pg_catalog.pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=k.num
        JOIN pg_catalog.pg_opclass op ON op.oid=i.indclass[k.pos::int-1]
        WHERE a.attnotnull AND a.atttypid='text'::regtype
          AND op.opcdefault AND op.opcintype=a.atttypid
          AND i.indcollation[k.pos::int-1]=a.attcollation AND i.indoption[k.pos::int-1]=0
        ORDER BY k.pos
      ) = ARRAY['pipelineId', 'contactId', 'opportunityKey']::text[]
  ) AS valid,
    previous IS NOT NULL AS legacy,
    EXISTS (
    SELECT FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class ix ON ix.oid=i.indexrelid
    JOIN pg_catalog.pg_am am ON am.oid=ix.relam
    WHERE i.indrelid=target AND i.indexrelid=previous
      AND i.indisvalid AND i.indisready AND i.indislive AND i.indisunique AND i.indimmediate
      AND NOT i.indisprimary AND NOT i.indisexclusion
      AND am.amname='btree' AND i.indpred IS NULL AND i.indexprs IS NULL
      AND i.indnatts=2 AND i.indnkeyatts=2
      AND ARRAY(
        SELECT a.attname::text
        FROM unnest(i.indkey) WITH ORDINALITY AS k(num,pos)
        JOIN pg_catalog.pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=k.num
        JOIN pg_catalog.pg_opclass op ON op.oid=i.indclass[k.pos::int-1]
        WHERE a.attnotnull AND a.atttypid='text'::regtype
          AND op.opcdefault AND op.opcintype=a.atttypid
          AND i.indcollation[k.pos::int-1]=a.attcollation AND i.indoption[k.pos::int-1]=0
        ORDER BY k.pos
      ) = ARRAY['pipelineId', 'contactId']::text[]
  ) AS original,
    EXISTS (
      SELECT FROM pg_catalog.pg_attribute a
      JOIN pg_catalog.pg_attrdef d ON d.adrelid=target AND d.adnum=a.attnum
      WHERE a.attrelid=target AND a.attname='opportunityKey'
        AND pg_catalog.pg_get_expr(d.adbin,d.adrelid) = '''primary''::text'
    ) AS import_default
  FROM objects LOOP
    IF NOT checked.valid OR NOT checked.import_default THEN
      RAISE EXCEPTION 'The opportunity key or legacy import default is unavailable. Keep the previous index.';
    END IF;
    IF checked.legacy THEN
      IF NOT checked.original THEN
        RAISE EXCEPTION 'Unexpected legacy opportunity index. Inspect it before proceeding.';
      END IF;
      EXECUTE format('DROP INDEX %I.%I',current_schema(),'pipeline_entries_pipelineId_contactId_key');
    END IF;
  END LOOP;
END $deal_index$;

-- Vector similarity index for memory recall. Without it every agent turn scans
-- the user's memory_chunks sequentially. Raw pgvector SQL, not in schema.prisma:
-- a plain `prisma db push` drops it, `pnpm db:deploy` keeps it. HNSW over
-- ivfflat: better recall, no list tuning, and it holds up under inserts.
-- recallMemory() orders by the cosine operator, hence vector_cosine_ops.
CREATE INDEX IF NOT EXISTS "memory_chunks_embedding_hnsw_idx"
  ON "memory_chunks" USING hnsw ("embedding" vector_cosine_ops);

CREATE INDEX IF NOT EXISTS "scalar_dispatch_order_v1" ON "outbound_emails" (
    "userId",
    (GREATEST("createdAt","approvedAt","notBefore","lastAttemptAt") -
      CASE WHEN kind IN ('REPLY','LEAD_ANSWER') AND
        ("lastAttemptAt" IS NULL OR "lastAttemptAt"<"approvedAt")
        THEN interval '10 minutes' ELSE interval '0 minutes' END),
    "lastAttemptAt" NULLS FIRST, "createdAt", id
  ) WHERE status='APPROVED' AND "claimedAt" IS NULL AND "sentAt" IS NULL;
CREATE INDEX IF NOT EXISTS "scalar_campaign_order_v1" ON "campaign_enrollments" (
    "userId", (GREATEST("lastOfferedAt","nextDueAt","createdAt")), id
  ) WHERE status='ACTIVE';
CREATE INDEX IF NOT EXISTS "scalar_workspace_order_v1" ON "admetos_workspaces" (issuer,"workspaceId") WHERE "endedAt" IS NULL;
DO $check$
DECLARE target text;
BEGIN
  FOREACH target IN ARRAY ARRAY['scalar_dispatch_order_v1','scalar_campaign_order_v1','scalar_workspace_order_v1'] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_index WHERE indexrelid=to_regclass(target) AND indisready AND indisvalid
    ) THEN
      RAISE EXCEPTION 'Queue index % is unavailable. Check its build before continuing.',target;
    END IF;
  END LOOP;
END $check$;
DO $$ BEGIN
  ALTER TABLE "scalar_workbook_rows" ADD CONSTRAINT "scalar_workbook_assignment_v1" CHECK (num_nonnulls("taskId","projectId",assignment,subject) IN (0,4));
EXCEPTION WHEN duplicate_object THEN null; END $$;
DO $$ BEGIN
  ALTER TABLE "scalar_workbook_rows" ADD CONSTRAINT "scalar_workbook_row_target_v1" CHECK (("recordKind" = 'contact' AND "contactId" IS NOT NULL AND "contactId" = "recordId" AND "entityId" IS NULL)
         OR ("recordKind" = 'company' AND "entityId" IS NOT NULL AND "entityId" = "recordId" AND "contactId" IS NULL));
EXCEPTION WHEN duplicate_object THEN null; END $$;
DO $$ BEGIN
  ALTER TABLE "scalar_workbooks" ADD CONSTRAINT "scalar_workbook_visibility_v1" CHECK (visibility IN ('PRIVATE', 'WORKSPACE'));
EXCEPTION WHEN duplicate_object THEN null; END $$;
DO $$ BEGIN
  ALTER TABLE "scalar_crm_values" ADD CONSTRAINT "scalar_crm_value_target_v1" CHECK (("recordKind" = 'contact' AND "contactId" IS NOT NULL AND "contactId" = "recordId" AND "entityId" IS NULL)
        OR ("recordKind" = 'company' AND "entityId" IS NOT NULL AND "entityId" = "recordId" AND "contactId" IS NULL));
EXCEPTION WHEN duplicate_object THEN null; END $$;
DO $$ BEGIN
  ALTER TABLE "scalar_crm_views" ADD CONSTRAINT "scalar_crm_view_visibility_v1" CHECK (visibility IN ('PRIVATE', 'WORKSPACE'));
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- Row level security on every table, with no policies: the Data API roles
-- (anon, authenticated) read and write nothing. Prisma connects as the tables' owner,
-- which RLS does not apply to (never FORCE it, or Prisma is locked out too).
ALTER TABLE "users" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "team_members" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "credit_ledger" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "conversations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "messages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "memory_chunks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "api_keys" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "entities" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "geocode_cache" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "contacts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "activities" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "processed_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "idempotency_keys" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "revoked_tokens" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "contact_emails" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "contact_social_messages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "contact_calls" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "intent_monitors" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "monitor_runs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "swarm_runs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "research_schedules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "segments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "contact_segments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pipelines" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "opportunity_committees" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pipeline_entries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "breakup_drafts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "outreach_variants" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "variant_sends" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "field_provenance" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "autopilot_plans" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "autopilot_allocations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "autopilot_runs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "oauth_clients" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "oauth_grants" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "oauth_auth_codes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "oauth_tokens" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "admetos_identities" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "admetos_workspaces" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "admetos_membership_marks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "admetos_agent_blocks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "admetos_retired_keys" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "admetos_sessions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "admetos_logout_tokens" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "admetos_outbox" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "admetos_subscriptions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "admetos_inbound_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "admetos_links" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "signals" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "panels" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "campaign_responses" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "opportunity_reviews" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scalar_outreach_mailboxes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scalar_inbox_windows" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scalar_sales_rotations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scalar_sales_mail_waves" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "outreach_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "campaigns" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scalar_campaign_changes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "campaign_enrollments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "outbound_emails" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scalar_mail_decisions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scalar_outreach_messages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "suppressions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "meetings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "webhook_endpoints" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "webhook_deliveries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "inbound_leads" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "mention_watches" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "mentions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "social_drafts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "text_messages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "consent_records" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "agent_call_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "entity_signals" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "compliance_checks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scalar_sales_projects" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scalar_sales_tasks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scalar_sales_dependencies" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scalar_sales_dispatches" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scalar_sales_receipts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scalar_sales_graph_spaces" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scalar_sales_graph_pumps" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scalar_sales_sources" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scalar_knowledge_revisions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scalar_sdr_configs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scalar_sdr_revisions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scalar_sales_domains" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scalar_sales_domain_receipts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scalar_research_policies" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scalar_research_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scalar_research_decisions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scalar_research_imports" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scalar_account_imports" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scalar_rate_windows" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scalar_wallet_transfers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scalar_sales_meters" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scalar_wallet_funding" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scalar_research_plans" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scalar_research_runs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scalar_research_steps" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scalar_crm_fields" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scalar_crm_field_revisions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scalar_crm_values" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scalar_crm_changes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scalar_crm_views" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scalar_crm_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scalar_workbooks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scalar_workbook_versions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scalar_workbook_runs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scalar_workbook_rows" ENABLE ROW LEVEL SECURITY;

-- Any other table this role owns in public, so none is ever left open.
DO $$
DECLARE t regclass;
BEGIN
  FOR t IN SELECT c.oid::regclass FROM pg_class c
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
      AND c.relowner = (SELECT oid FROM pg_roles WHERE rolname = current_user)
      AND NOT c.relrowsecurity
  LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;

-- And no grants for those roles to fall back on, now or for new objects.
-- Skipped for a role this database does not have (plain Postgres, not Supabase).
-- Functions: only this role's own (Prisma creates none; an extension's
-- functions belong to the extension's owner, and revoking them only warns),
-- and from PUBLIC too, which every role holds EXECUTE through by default.
DO $$
DECLARE r text;
DECLARE f regprocedure;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r);
    EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', r);
    EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', r);
    FOR f IN SELECT p.oid FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proowner = (SELECT oid FROM pg_roles WHERE rolname = current_user) LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r);
    END LOOP;
    EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', r);
    EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', r);
    EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM %I', r);
  END LOOP;
  FOR f IN SELECT p.oid FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proowner = (SELECT oid FROM pg_roles WHERE rolname = current_user) LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
END $$;
