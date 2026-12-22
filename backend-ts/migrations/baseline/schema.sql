--
-- PostgreSQL database dump
--

\restrict Sj7QqR2erQWLQKymfEIiqp8YSDoaNM8JIRQilIsVYiCpM1BBPAazisyFIL3Epm0

-- Dumped from database version 16.15 (Debian 16.15-1.pgdg12+2)
-- Dumped by pg_dump version 16.15 (Debian 16.15-1.pgdg12+2)

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: vector; Type: EXTENSION; Schema: -; Owner: -
--

CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;


--
-- Name: EXTENSION vector; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON EXTENSION vector IS 'vector data type and ivfflat and hnsw access methods';


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: agent_api_keys; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.agent_api_keys (
    key_id character varying(36) NOT NULL,
    name character varying(128) NOT NULL,
    key_hash character varying(64) NOT NULL,
    key_prefix character varying(24) NOT NULL,
    status character varying(16) DEFAULT 'active'::character varying NOT NULL,
    created_by character varying(64),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    revoked_by character varying(64),
    revoked_at timestamp with time zone,
    last_used_at timestamp with time zone
);


--
-- Name: ai_model_keys; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ai_model_keys (
    key_id character varying(36) NOT NULL,
    model_id character varying(36) NOT NULL,
    ciphertext bytea NOT NULL,
    fingerprint character varying(8) NOT NULL,
    status character varying(16) DEFAULT 'active'::character varying NOT NULL,
    created_by character varying(64),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    revoked_by character varying(64),
    revoked_at timestamp with time zone
);


--
-- Name: ai_models; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ai_models (
    model_id character varying(36) NOT NULL,
    model_code character varying(64) NOT NULL,
    provider character varying(32) NOT NULL,
    input_price_per_1m numeric(12,4) DEFAULT '0'::numeric NOT NULL,
    output_price_per_1m numeric(12,4) DEFAULT '0'::numeric NOT NULL,
    currency_code character varying(3),
    daily_budget numeric(12,4),
    status character varying(16) DEFAULT 'active'::character varying NOT NULL,
    fallback_model_id character varying(36),
    created_by character varying(64),
    updated_by character varying(64),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    capability character varying(16) DEFAULT 'chat'::character varying NOT NULL
);


--
-- Name: ai_scene_routes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ai_scene_routes (
    scene character varying(64) NOT NULL,
    model_id character varying(36) NOT NULL,
    updated_by character varying(64),
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: atom_batches; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.atom_batches (
    batch_id character varying(36) NOT NULL,
    tenant_id character varying(36) NOT NULL,
    product_space_id character varying(36) NOT NULL,
    pool_id character varying(36) NOT NULL,
    batch_size integer NOT NULL,
    source character varying(8) NOT NULL,
    sensitive_snapshot boolean NOT NULL,
    submitted_by character varying(64),
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: atom_candidates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.atom_candidates (
    candidate_id character varying(36) NOT NULL,
    tenant_id character varying(36) NOT NULL,
    batch_id character varying(36) NOT NULL,
    product_space_id character varying(36) NOT NULL,
    pool_id character varying(36) NOT NULL,
    dimension_id character varying(36),
    fid character varying(64),
    content text NOT NULL,
    normalized character varying(512) NOT NULL,
    fact_type character varying(16),
    risk_level character varying(8) NOT NULL,
    risk_source character varying(16) NOT NULL,
    matched_words jsonb NOT NULL,
    affinity double precision,
    low_affinity boolean NOT NULL,
    evidence text,
    evidence_due_at timestamp with time zone,
    cluster_id character varying(36),
    aliases jsonb NOT NULL,
    alias_of character varying(36),
    status character varying(24) NOT NULL,
    reject_reason text,
    submitted_by character varying(64),
    decided_by character varying(64),
    approved_atom_id character varying(36),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    decided_at timestamp with time zone,
    embedding public.vector(1536)
);


--
-- Name: atom_conflicts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.atom_conflicts (
    conflict_id character varying(36) NOT NULL,
    candidate_id character varying(36) NOT NULL,
    type character varying(32) NOT NULL,
    status character varying(16) NOT NULL,
    detail jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    resolved_at timestamp with time zone
);


--
-- Name: audit_logs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.audit_logs (
    id character varying(36) NOT NULL,
    tenant_id character varying(36) NOT NULL,
    actor_id character varying(64),
    actor_roles jsonb,
    action character varying(64) NOT NULL,
    entity_type character varying(64) NOT NULL,
    entity_id character varying(36) NOT NULL,
    detail jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: c1_industry_thresholds; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.c1_industry_thresholds (
    industry character varying(64) NOT NULL,
    keywords jsonb NOT NULL,
    threshold double precision NOT NULL,
    sensitive boolean NOT NULL,
    enabled boolean NOT NULL,
    is_default boolean NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: c1_records; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.c1_records (
    record_id character varying(36) NOT NULL,
    tenant_id character varying(36) NOT NULL,
    intake_id character varying(36) NOT NULL,
    signals jsonb NOT NULL,
    conf double precision NOT NULL,
    industry character varying(64) NOT NULL,
    branch character varying(32) NOT NULL,
    top_candidates jsonb NOT NULL,
    top_gap double precision,
    selected_category_id character varying(36),
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: c1_signal_weights; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.c1_signal_weights (
    signal character varying(32) NOT NULL,
    signal_name character varying(64) NOT NULL,
    enabled boolean NOT NULL,
    weight double precision NOT NULL,
    scoring_method character varying(128)
);


--
-- Name: c7_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.c7_runs (
    run_id character varying(36) NOT NULL,
    tenant_id character varying(36) NOT NULL,
    intake_id character varying(36) NOT NULL,
    category_id character varying(36) NOT NULL,
    layer integer NOT NULL,
    field_list jsonb NOT NULL,
    detail jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: case_evidence; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.case_evidence (
    case_id character varying(36) NOT NULL,
    tenant_id character varying(36) NOT NULL,
    product_space_id character varying(36),
    title character varying(255) NOT NULL,
    content text NOT NULL,
    source_url character varying(500),
    enabled boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone
);


--
-- Name: ccr_reports; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ccr_reports (
    ccr_id character varying(36) NOT NULL,
    tenant_id character varying(36) NOT NULL,
    product_space_id character varying(36) NOT NULL,
    pws_id character varying(36) NOT NULL,
    country character varying(8),
    status character varying(24) NOT NULL,
    block_required boolean NOT NULL,
    hits jsonb NOT NULL,
    wordlist_context jsonb NOT NULL,
    run_by character varying(64),
    decided_by character varying(64),
    decided_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: client_access_tokens; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.client_access_tokens (
    token_id character varying(36) NOT NULL,
    tenant_id character varying(64) NOT NULL,
    client_name character varying(128) NOT NULL,
    key_hash character varying(64) NOT NULL,
    key_prefix character varying(24) NOT NULL,
    status character varying(16) DEFAULT 'active'::character varying NOT NULL,
    created_by character varying(64),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    revoked_by character varying(64),
    revoked_at timestamp with time zone,
    last_used_at timestamp with time zone
);


--
-- Name: compliance_wordlist; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.compliance_wordlist (
    entry_id character varying(36) NOT NULL,
    word character varying(128) NOT NULL,
    level character varying(8) NOT NULL,
    action character varying(16) NOT NULL,
    downgrade_target character varying(128),
    country character varying(8),
    industry character varying(64),
    effective_from timestamp with time zone,
    effective_until timestamp with time zone,
    status character varying(16) NOT NULL,
    created_by character varying(64),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    layer character varying(8) DEFAULT 'base'::character varying NOT NULL,
    activated_at timestamp with time zone
);


--
-- Name: condition_packages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.condition_packages (
    pwc_id character varying(36) NOT NULL,
    tenant_id character varying(36) NOT NULL,
    product_space_id character varying(36) NOT NULL,
    weight double precision,
    goals jsonb NOT NULL,
    strategy_refs jsonb NOT NULL,
    structure_refs jsonb NOT NULL,
    expression_refs jsonb NOT NULL,
    compliance_result jsonb NOT NULL,
    score double precision,
    score_detail jsonb NOT NULL,
    score_incomplete boolean NOT NULL,
    source character varying(8) NOT NULL,
    dup_of character varying(36),
    is_backup boolean NOT NULL,
    gate_status character varying(8) NOT NULL,
    status character varying(16) NOT NULL,
    reject_reason text,
    usage_count integer NOT NULL,
    high_reuse boolean NOT NULL,
    is_hot boolean NOT NULL,
    hot_at timestamp with time zone,
    submitted_by character varying(64),
    decided_by character varying(64),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    decided_at timestamp with time zone
);


--
-- Name: config_item_versions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.config_item_versions (
    version_id character varying(36) NOT NULL,
    key character varying(128) NOT NULL,
    version integer NOT NULL,
    value jsonb NOT NULL,
    change_note character varying(255),
    changed_by character varying(36),
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: config_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.config_items (
    key character varying(128) NOT NULL,
    category character varying(64) NOT NULL,
    value jsonb NOT NULL,
    value_type character varying(16) NOT NULL,
    validation jsonb,
    source_ref character varying(64) NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    updated_by character varying(36),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: content_candidates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.content_candidates (
    candidate_id character varying(36) NOT NULL,
    product_id character varying(64) NOT NULL,
    channel character varying(32) NOT NULL,
    content_type character varying(32) NOT NULL,
    body jsonb NOT NULL,
    evidence_refs jsonb NOT NULL,
    status character varying(16) DEFAULT 'pending_review'::character varying NOT NULL,
    idempotency_key character varying(128),
    final_body jsonb,
    review_note text,
    reviewed_by character varying(64),
    reviewed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: content_goals; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.content_goals (
    code character varying(16) NOT NULL,
    color character varying(16),
    ratio_min double precision,
    ratio_max double precision,
    status character varying(16) DEFAULT 'active'::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: content_languages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.content_languages (
    code character varying(16) NOT NULL,
    name character varying(64) NOT NULL,
    markets jsonb NOT NULL,
    status character varying(16) DEFAULT 'active'::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_by character varying(64),
    updated_at timestamp with time zone
);


--
-- Name: content_products; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.content_products (
    content_id character varying(36) NOT NULL,
    tenant_id character varying(36) NOT NULL,
    product_space_id character varying(36) NOT NULL,
    final_id character varying(36) NOT NULL,
    goal character varying(32) NOT NULL,
    platform character varying(32) NOT NULL,
    slot_id character varying(36),
    country character varying(8),
    kind character varying(16) DEFAULT 'article'::character varying NOT NULL,
    language character varying(16) DEFAULT 'zh-CN'::character varying NOT NULL,
    body text,
    review_hits jsonb NOT NULL,
    status character varying(32) DEFAULT 'draft'::character varying NOT NULL,
    reject_reason text,
    regenerate_count integer DEFAULT 0 NOT NULL,
    created_by character varying(64),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    quality_score double precision,
    quality_issues jsonb,
    discard_reason text,
    published_url text,
    platform_post_id character varying(128),
    published_at timestamp with time zone
);


--
-- Name: cp_law_sensitive_domains; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cp_law_sensitive_domains (
    domain_id character varying(36) NOT NULL,
    code character varying(64) NOT NULL,
    name character varying(128) NOT NULL,
    status character varying(16) DEFAULT 'active'::character varying NOT NULL,
    created_by character varying(64),
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: downgrade_actions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.downgrade_actions (
    code character varying(32) NOT NULL,
    name character varying(64),
    why character varying(256),
    status character varying(16) DEFAULT 'active'::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: effect_claims; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.effect_claims (
    external_content_id character varying(36) NOT NULL,
    content_id character varying(36) NOT NULL,
    claimed_by character varying(64) NOT NULL,
    claimed_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone
);


--
-- Name: effect_records; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.effect_records (
    record_id character varying(36) NOT NULL,
    source character varying(64) NOT NULL,
    external_content_id character varying(36) NOT NULL,
    matched_content_id character varying(36),
    tenant_id character varying(36),
    platform_post_id text NOT NULL,
    captured_at timestamp with time zone NOT NULL,
    metrics jsonb,
    status character varying(16) DEFAULT 'orphan'::character varying NOT NULL,
    received_by character varying(64),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    claimed_by character varying(64),
    claimed_at timestamp with time zone
);


--
-- Name: export_jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.export_jobs (
    job_id character varying(36) NOT NULL,
    tenant_id character varying(36) NOT NULL,
    product_space_id character varying(36),
    format character varying(8) NOT NULL,
    status character varying(16) DEFAULT 'completed'::character varying NOT NULL,
    row_count integer DEFAULT 0 NOT NULL,
    file_name character varying(128) NOT NULL,
    requested_by character varying(64) NOT NULL,
    error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    completed_at timestamp with time zone
);


--
-- Name: fcw_assembly_tasks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fcw_assembly_tasks (
    task_id character varying(36) NOT NULL,
    tenant_id character varying(36) NOT NULL,
    product_space_id character varying(36) NOT NULL,
    pws_id character varying(36) NOT NULL,
    platform character varying(32) NOT NULL,
    goal character varying(32) NOT NULL,
    country character varying(8),
    requested_count integer NOT NULL,
    slot_ids jsonb NOT NULL,
    status character varying(16) NOT NULL,
    results jsonb NOT NULL,
    created_by character varying(64) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    completed_at timestamp with time zone
);


--
-- Name: fcw_freeze_logs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fcw_freeze_logs (
    log_id character varying(36) NOT NULL,
    tenant_id character varying(36) NOT NULL,
    product_space_id character varying(36) NOT NULL,
    final_id character varying(36) NOT NULL,
    event character varying(24) NOT NULL,
    reason_code character varying(48),
    detail jsonb,
    actor_id character varying(64),
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: fcw_snapshots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fcw_snapshots (
    snapshot_id character varying(36) NOT NULL,
    final_id character varying(36) NOT NULL,
    tenant_id character varying(36) NOT NULL,
    product_space_id character varying(36) NOT NULL,
    version character varying(16) NOT NULL,
    status character varying(16) NOT NULL,
    is_active boolean NOT NULL,
    platform character varying(32) NOT NULL,
    slot_id character varying(36) NOT NULL,
    goal character varying(32) NOT NULL,
    country character varying(8),
    snapshot jsonb NOT NULL,
    created_by character varying(64),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    revoked_by character varying(64),
    revoked_at timestamp with time zone,
    revoke_reason text
);


--
-- Name: field_pools; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.field_pools (
    pool_id character varying(36) NOT NULL,
    tenant_id character varying(36) NOT NULL,
    product_space_id character varying(36) NOT NULL,
    gate character varying(16) NOT NULL,
    compliant boolean NOT NULL,
    violations jsonb NOT NULL,
    target_atom_min integer NOT NULL,
    target_atom_max integer NOT NULL,
    submitted_by character varying(64),
    decided_by character varying(64),
    reject_reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    decided_at timestamp with time zone
);


--
-- Name: final_content_whitelists; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.final_content_whitelists (
    final_id character varying(36) NOT NULL,
    task_id character varying(36),
    tenant_id character varying(36) NOT NULL,
    product_space_id character varying(36) NOT NULL,
    pws_id character varying(36) NOT NULL,
    pwc_id character varying(36) NOT NULL,
    pcp_id character varying(36) NOT NULL,
    csp_package_id character varying(36) NOT NULL,
    cstp_package_id character varying(36) NOT NULL,
    cep_package_id character varying(36) NOT NULL,
    ccr_report_id character varying(36),
    law_review_id character varying(36),
    platform character varying(32) NOT NULL,
    slot_id character varying(36) NOT NULL,
    goal character varying(32) NOT NULL,
    country character varying(8),
    score double precision,
    score_detail jsonb NOT NULL,
    score_incomplete boolean DEFAULT false NOT NULL,
    guards jsonb NOT NULL,
    guards_passed boolean NOT NULL,
    publish_status character varying(16) DEFAULT 'published'::character varying NOT NULL,
    issued_by character varying(64) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    published_at timestamp with time zone,
    updated_at timestamp with time zone
);


--
-- Name: fp_dimensions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fp_dimensions (
    dimension_id character varying(36) NOT NULL,
    pool_id character varying(36) NOT NULL,
    role character varying(32) NOT NULL,
    source_route character varying(32) NOT NULL,
    source_ref text NOT NULL,
    field_name character varying(128) NOT NULL,
    definition text,
    fid character varying(64),
    candidate_id character varying(36),
    confidence double precision NOT NULL,
    needs_detail boolean NOT NULL,
    dup boolean NOT NULL,
    related_fid character varying(64),
    status character varying(16) NOT NULL,
    sort_order integer NOT NULL
);


--
-- Name: fp_source_routes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fp_source_routes (
    route character varying(32) NOT NULL,
    name character varying(64) NOT NULL,
    enabled boolean NOT NULL,
    sort_order integer NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: g1_categories; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.g1_categories (
    category_id character varying(36) NOT NULL,
    parent_id character varying(36),
    name character varying(128) NOT NULL,
    status character varying(16) NOT NULL,
    merged_into character varying(36),
    product_count integer NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: g1_category_templates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.g1_category_templates (
    category_id character varying(36) NOT NULL,
    field_list jsonb NOT NULL,
    status character varying(16) NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: g2_field_candidates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.g2_field_candidates (
    candidate_id character varying(36) NOT NULL,
    tenant_id character varying(36),
    field_name character varying(128) NOT NULL,
    definition text,
    source_layer character varying(32) NOT NULL,
    source_route character varying(32),
    confidence double precision,
    dup boolean NOT NULL,
    related_fid character varying(64),
    status character varying(32) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: g2_fields; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.g2_fields (
    fid character varying(64) NOT NULL,
    cat character varying(32) NOT NULL,
    field_name character varying(128) NOT NULL,
    status character varying(32) DEFAULT 'active'::character varying NOT NULL
);


--
-- Name: goal_fit_weights; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.goal_fit_weights (
    goal character varying(32) NOT NULL,
    weights jsonb NOT NULL,
    updated_by character varying(64),
    updated_at timestamp with time zone
);


--
-- Name: import_jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.import_jobs (
    job_id character varying(36) NOT NULL,
    tenant_id character varying(36) NOT NULL,
    content_id character varying(36) NOT NULL,
    format character varying(8) NOT NULL,
    payload text NOT NULL,
    filename character varying(128),
    status character varying(16) DEFAULT 'completed'::character varying NOT NULL,
    received integer DEFAULT 0 NOT NULL,
    matched integer DEFAULT 0 NOT NULL,
    orphan integer DEFAULT 0 NOT NULL,
    upserted integer DEFAULT 0 NOT NULL,
    row_count integer DEFAULT 0 NOT NULL,
    requested_by character varying(64) NOT NULL,
    error text,
    errors text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    completed_at timestamp with time zone
);


--
-- Name: inspiration_entries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.inspiration_entries (
    entry_id character varying(36) NOT NULL,
    tenant_id character varying(36) NOT NULL,
    layer character varying(16) NOT NULL,
    product_space_id character varying(36),
    content text NOT NULL,
    tags jsonb NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    usage_count integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone
);


--
-- Name: kup_candidates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.kup_candidates (
    candidate_id character varying(36) NOT NULL,
    proposal_type character varying(16) NOT NULL,
    target_type character varying(32) NOT NULL,
    target_id character varying(36) NOT NULL,
    tenant_id character varying(36),
    product_space_id character varying(36),
    proposed_change jsonb NOT NULL,
    reason text,
    evidence jsonb,
    confidence double precision,
    status character varying(16) DEFAULT 'pending'::character varying NOT NULL,
    approval_level character varying(32) NOT NULL,
    expected_effect jsonb,
    rollback_point jsonb,
    reconciliation_due_at timestamp with time zone,
    reconciled_outcome character varying(16),
    rejected_reason text,
    created_by character varying(64),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    approved_by character varying(64),
    approved_at timestamp with time zone,
    rejected_by character varying(64),
    rejected_at timestamp with time zone,
    reconciled_at timestamp with time zone
);


--
-- Name: law_reviews; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.law_reviews (
    law_review_id character varying(36) NOT NULL,
    tenant_id character varying(36) NOT NULL,
    product_space_id character varying(36) NOT NULL,
    pws_id character varying(36) NOT NULL,
    domain character varying(64) NOT NULL,
    status character varying(16) DEFAULT 'pending'::character varying NOT NULL,
    conclusion text,
    decided_by character varying(64),
    decided_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: layer_space_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.layer_space_items (
    item_id character varying(36) NOT NULL,
    layer_id character varying(36) NOT NULL,
    dimension character varying(64) NOT NULL,
    name character varying(128) NOT NULL,
    status character varying(16) NOT NULL,
    created_by character varying(64),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone
);


--
-- Name: layer_spaces; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.layer_spaces (
    layer_id character varying(36) NOT NULL,
    code character varying(16) NOT NULL,
    name character varying(64) NOT NULL,
    dimensions jsonb NOT NULL,
    sort_order integer NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: ops_todos; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ops_todos (
    todo_id character varying(36) NOT NULL,
    tenant_id character varying(36) NOT NULL,
    todo_type character varying(32) NOT NULL,
    entity_type character varying(64) NOT NULL,
    entity_id character varying(36) NOT NULL,
    status character varying(16) NOT NULL,
    assignee_role character varying(32) NOT NULL,
    detail jsonb,
    due_at timestamp with time zone NOT NULL,
    escalated_at timestamp with time zone,
    resolved_at timestamp with time zone,
    resolution character varying(32),
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: packages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.packages (
    package_id character varying(36) NOT NULL,
    kind character varying(8) NOT NULL,
    tenant_id character varying(36) NOT NULL,
    product_space_id character varying(36) NOT NULL,
    platform character varying(32) NOT NULL,
    goal character varying(32) NOT NULL,
    payload jsonb NOT NULL,
    conf double precision,
    gate character varying(16) DEFAULT 'approved'::character varying NOT NULL,
    status character varying(16) DEFAULT 'active'::character varying NOT NULL,
    usage_count integer DEFAULT 0 NOT NULL,
    created_by character varying(64),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone
);


--
-- Name: pcp_recalc_candidates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.pcp_recalc_candidates (
    candidate_id character varying(36) NOT NULL,
    pcp_id character varying(36) NOT NULL,
    tenant_id character varying(36) NOT NULL,
    product_space_id character varying(36) NOT NULL,
    platform character varying(32) NOT NULL,
    source character varying(8) NOT NULL,
    proposed_weights jsonb NOT NULL,
    change_list jsonb NOT NULL,
    status character varying(16) NOT NULL,
    rejected_reason character varying(512),
    created_by character varying(64),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    approved_by character varying(64),
    approved_at timestamp with time zone,
    rejected_by character varying(64),
    rejected_at timestamp with time zone
);


--
-- Name: pcp_templates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.pcp_templates (
    template_id character varying(36) NOT NULL,
    code character varying(32) NOT NULL,
    name character varying(64) NOT NULL,
    weights jsonb NOT NULL,
    status character varying(16) DEFAULT 'active'::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: pcp_weight_tables; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.pcp_weight_tables (
    pcp_id character varying(36) NOT NULL,
    tenant_id character varying(36) NOT NULL,
    product_space_id character varying(36) NOT NULL,
    platform character varying(32) NOT NULL,
    template_code character varying(32),
    weights jsonb NOT NULL,
    status character varying(16) DEFAULT 'active'::character varying NOT NULL,
    created_by character varying(64),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone
);


--
-- Name: platform_adapter_candidates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.platform_adapter_candidates (
    candidate_id character varying(36) NOT NULL,
    pws_snapshot_id character varying(36) NOT NULL,
    platform character varying(32) NOT NULL,
    slot_type character varying(32) NOT NULL,
    slot_id character varying(36),
    coalesce_slot_id character varying(36) NOT NULL,
    country character varying(8),
    source character varying(16) NOT NULL,
    decision character varying(24),
    reason character varying(256) NOT NULL,
    refs jsonb NOT NULL,
    missing boolean NOT NULL,
    status character varying(16) NOT NULL,
    rejected_reason character varying(512),
    created_by character varying(64),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    approved_by character varying(64),
    approved_at timestamp with time zone,
    rejected_by character varying(64),
    rejected_at timestamp with time zone
);


--
-- Name: platform_dynamic_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.platform_dynamic_events (
    event_id character varying(36) NOT NULL,
    platform character varying(32) NOT NULL,
    slot_id character varying(36),
    event_type character varying(64) NOT NULL,
    severity character varying(16) NOT NULL,
    effective_start timestamp with time zone NOT NULL,
    effective_end timestamp with time zone,
    note character varying(512),
    status character varying(16) NOT NULL,
    created_by character varying(64),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone
);


--
-- Name: platform_rules; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.platform_rules (
    rule_id character varying(36) NOT NULL,
    selector_level character varying(24) NOT NULL,
    platform character varying(32),
    slot_type character varying(32),
    slot_id character varying(36),
    country character varying(8),
    effect character varying(16) NOT NULL,
    note character varying(512),
    status character varying(16) DEFAULT 'active'::character varying NOT NULL,
    created_by character varying(64),
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: pool_options; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.pool_options (
    pool character varying(32) NOT NULL,
    options jsonb NOT NULL,
    status character varying(16) DEFAULT 'active'::character varying NOT NULL,
    updated_by character varying(64),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: product_atom_instances; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.product_atom_instances (
    atom_id character varying(36) NOT NULL,
    tenant_id character varying(36) NOT NULL,
    product_space_id character varying(36) NOT NULL,
    pool_id character varying(36) NOT NULL,
    candidate_id character varying(36) NOT NULL,
    dimension_id character varying(36),
    fid character varying(64),
    content text NOT NULL,
    normalized character varying(512) NOT NULL,
    fact_type character varying(16),
    aliases jsonb NOT NULL,
    risk_level character varying(8) NOT NULL,
    risk_source character varying(16) NOT NULL,
    affinity double precision,
    evidence text,
    status character varying(24) NOT NULL,
    reference_count integer NOT NULL,
    created_by character varying(64),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    status_changed_at timestamp with time zone DEFAULT now() NOT NULL,
    embedding public.vector(1536)
);


--
-- Name: product_intake_applications; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.product_intake_applications (
    intake_id character varying(36) NOT NULL,
    tenant_id character varying(36) NOT NULL,
    status character varying(32) NOT NULL,
    profile jsonb NOT NULL,
    category_pending_id character varying(36),
    created_by character varying(64),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: product_spaces; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.product_spaces (
    product_space_id character varying(36) NOT NULL,
    tenant_id character varying(36) NOT NULL,
    intake_id character varying(36) NOT NULL,
    category_node_id character varying(36),
    industry_tag character varying(64),
    sensitive_industry boolean DEFAULT false NOT NULL,
    lifecycle character varying(16) DEFAULT 'modeling'::character varying NOT NULL,
    active_pws_id character varying(36),
    business_owner character varying(64),
    profile_snapshot jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    target_languages jsonb
);


--
-- Name: publish_slots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.publish_slots (
    slot_id character varying(36) NOT NULL,
    platform character varying(32) NOT NULL,
    code character varying(64) NOT NULL,
    name character varying(128) NOT NULL,
    slot_type character varying(32) NOT NULL,
    chars_max integer,
    dur_min integer,
    dur_max integer,
    traffic double precision DEFAULT '0'::double precision NOT NULL,
    safe double precision DEFAULT '0'::double precision NOT NULL,
    conv double precision DEFAULT '0'::double precision NOT NULL,
    load double precision DEFAULT '0'::double precision NOT NULL,
    score_source character varying(16) DEFAULT 'manual_eval'::character varying NOT NULL,
    risk character varying(16),
    gate character varying(16) DEFAULT 'approved'::character varying NOT NULL,
    source_url character varying(512),
    status character varying(16) DEFAULT 'active'::character varying NOT NULL,
    created_by character varying(64),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone
);


--
-- Name: pwc_combo_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.pwc_combo_items (
    item_id character varying(36) NOT NULL,
    pwc_id character varying(36) NOT NULL,
    atom_id character varying(36) NOT NULL,
    dimension_id character varying(36),
    fid character varying(64)
);


--
-- Name: pwc_platform_states; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.pwc_platform_states (
    state_id character varying(36) NOT NULL,
    pwc_id character varying(36) NOT NULL,
    platform character varying(32) NOT NULL,
    state character varying(16) NOT NULL,
    cooldown_until timestamp with time zone,
    last_used_at timestamp with time zone
);


--
-- Name: pwc_pool_configs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.pwc_pool_configs (
    product_space_id character varying(36) NOT NULL,
    capacity integer,
    target_platforms jsonb NOT NULL,
    high_reuse_n integer,
    updated_by character varying(64),
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: pwc_usage_records; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.pwc_usage_records (
    record_id character varying(36) NOT NULL,
    tenant_id character varying(36) NOT NULL,
    pwc_id character varying(36) NOT NULL,
    platform character varying(32) NOT NULL,
    account character varying(128) NOT NULL,
    slot character varying(64) NOT NULL,
    used_by character varying(64),
    used_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: pws_freeze_logs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.pws_freeze_logs (
    log_id character varying(36) NOT NULL,
    tenant_id character varying(36) NOT NULL,
    product_space_id character varying(36) NOT NULL,
    pws_id character varying(36),
    event character varying(24) NOT NULL,
    tier character varying(16),
    reason_code character varying(48),
    detail jsonb,
    actor_id character varying(64),
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: pws_snapshot_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.pws_snapshot_items (
    item_id character varying(36) NOT NULL,
    pws_id character varying(36) NOT NULL,
    kind character varying(8) NOT NULL,
    ref_id character varying(36) NOT NULL,
    dimension_id character varying(36),
    seq integer NOT NULL,
    payload jsonb NOT NULL
);


--
-- Name: pws_snapshots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.pws_snapshots (
    pws_id character varying(36) NOT NULL,
    tenant_id character varying(36) NOT NULL,
    product_space_id character varying(36) NOT NULL,
    version character varying(16) NOT NULL,
    status character varying(16) NOT NULL,
    is_active boolean NOT NULL,
    pool_id character varying(36),
    fingerprint character varying(64) NOT NULL,
    snapshot jsonb NOT NULL,
    readiness jsonb NOT NULL,
    refreeze_tier character varying(16),
    reason_code character varying(48),
    superseded_by character varying(36),
    created_by character varying(64),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    revoked_by character varying(64),
    revoked_at timestamp with time zone,
    revoke_reason text
);


--
-- Name: restock_claims; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.restock_claims (
    request_id character varying(36) NOT NULL,
    fence integer NOT NULL,
    claimed_by character varying(64),
    claimed_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: restock_retry_state; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.restock_retry_state (
    request_id character varying(36) NOT NULL,
    attempts integer NOT NULL,
    next_attempt_at timestamp with time zone NOT NULL,
    last_reason character varying(64) NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: skill_candidates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.skill_candidates (
    candidate_id character varying(36) NOT NULL,
    run_id character varying(36) NOT NULL,
    candidate_index integer NOT NULL,
    skill_id character varying(64) NOT NULL,
    wf_id character varying(16) NOT NULL,
    tenant_id character varying(36),
    product_space_id character varying(36),
    target_type character varying(32) NOT NULL,
    payload jsonb NOT NULL,
    state character varying(16) NOT NULL,
    applied_refs jsonb,
    human_modified boolean DEFAULT false NOT NULL,
    review_note text,
    reviewed_by character varying(64),
    reviewed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    intake_id character varying(36)
);


--
-- Name: skill_prompt_versions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.skill_prompt_versions (
    version_id character varying(36) NOT NULL,
    skill_id character varying(64) NOT NULL,
    version character varying(16) NOT NULL,
    template text NOT NULL,
    change_note text,
    variables jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_by character varying(64),
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: skill_prompts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.skill_prompts (
    skill_id character varying(64) NOT NULL,
    current_version character varying(16) NOT NULL,
    updated_by character varying(64),
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: skill_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.skill_runs (
    run_id character varying(36) NOT NULL,
    skill_id character varying(64) NOT NULL,
    wf_id character varying(16),
    tenant_id character varying(36),
    product_space_id character varying(36),
    status character varying(16) NOT NULL,
    source character varying(16) NOT NULL,
    input jsonb,
    output jsonb,
    input_tokens integer,
    output_tokens integer,
    confidence double precision,
    error text,
    created_by character varying(64),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    intake_id character varying(36),
    model_id character varying(36),
    input_cost numeric(12,6),
    output_cost numeric(12,6),
    currency_code character varying(3)
);


--
-- Name: TABLE skill_runs; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.skill_runs IS 'SkillRunLog append-only; history must never be mutated (PT-COMPLIANCE-V2.0)';


--
-- Name: slot_type_defaults; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.slot_type_defaults (
    slot_type character varying(32) NOT NULL,
    daily_limit_min integer,
    daily_limit_max integer,
    defaults jsonb NOT NULL,
    updated_by character varying(64),
    updated_at timestamp with time zone
);


--
-- Name: staff_api_keys; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.staff_api_keys (
    key_id character varying(36) NOT NULL,
    staff_id character varying(64) NOT NULL,
    staff_name character varying(128) NOT NULL,
    roles jsonb NOT NULL,
    key_hash character varying(64) NOT NULL,
    key_prefix character varying(24) NOT NULL,
    status character varying(16) DEFAULT 'active'::character varying NOT NULL,
    created_by character varying(64),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    revoked_by character varying(64),
    revoked_at timestamp with time zone,
    last_used_at timestamp with time zone
);


--
-- Name: sweep_tick_claims; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sweep_tick_claims (
    lock_name character varying(64) NOT NULL,
    fence integer NOT NULL,
    claimed_by character varying(64),
    claimed_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: tenants; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tenants (
    tenant_id character varying(64) NOT NULL,
    name character varying(128),
    plan character varying(16) DEFAULT 'trial'::character varying NOT NULL,
    status character varying(16) DEFAULT 'trial'::character varying NOT NULL,
    monthly_token_quota integer,
    detail jsonb NOT NULL,
    created_by character varying(64),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    plan_changed_by character varying(64),
    plan_changed_at timestamp with time zone,
    paused_by character varying(64),
    paused_at timestamp with time zone
);


--
-- Name: video_generation_tasks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.video_generation_tasks (
    task_id character varying(36) NOT NULL,
    content_id character varying(36) NOT NULL,
    final_id character varying(36) NOT NULL,
    tenant_id character varying(36) NOT NULL,
    provider character varying(32) NOT NULL,
    model_code character varying(64) NOT NULL,
    mode character varying(16) DEFAULT 'text'::character varying NOT NULL,
    prompt text NOT NULL,
    seconds integer DEFAULT 5 NOT NULL,
    size character varying(16) DEFAULT '720P'::character varying NOT NULL,
    aspect_ratio character varying(8) DEFAULT '16:9'::character varying NOT NULL,
    status character varying(16) DEFAULT 'pending_approval'::character varying NOT NULL,
    vendor_video_id character varying(64),
    vendor_task_id character varying(64),
    url text,
    error text,
    polls integer DEFAULT 0 NOT NULL,
    created_by character varying(64),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    approved_by character varying(64),
    approved_at timestamp with time zone,
    last_polled_at timestamp with time zone,
    finished_at timestamp with time zone,
    updated_at timestamp with time zone
);


--
-- Name: video_objects; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.video_objects (
    object_id character varying(36) NOT NULL,
    content_id character varying(36) NOT NULL,
    bucket character varying(64) NOT NULL,
    object_key character varying(512) NOT NULL,
    size_bytes integer,
    content_type character varying(64),
    source character varying(16) DEFAULT 'upload'::character varying NOT NULL,
    created_by character varying(64),
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: video_segments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.video_segments (
    segment_id character varying(36) NOT NULL,
    content_id character varying(36) NOT NULL,
    seq integer NOT NULL,
    start_ms integer,
    end_ms integer,
    type character varying(16) DEFAULT 'body'::character varying NOT NULL,
    source_leaf character varying(128),
    text text NOT NULL,
    created_by character varying(64),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_by character varying(64),
    updated_at timestamp with time zone
);


--
-- Name: agent_api_keys agent_api_keys_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_api_keys
    ADD CONSTRAINT agent_api_keys_pkey PRIMARY KEY (key_id);


--
-- Name: ai_model_keys ai_model_keys_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_model_keys
    ADD CONSTRAINT ai_model_keys_pkey PRIMARY KEY (key_id);


--
-- Name: ai_models ai_models_model_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_models
    ADD CONSTRAINT ai_models_model_code_key UNIQUE (model_code);


--
-- Name: ai_models ai_models_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_models
    ADD CONSTRAINT ai_models_pkey PRIMARY KEY (model_id);


--
-- Name: ai_scene_routes ai_scene_routes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_scene_routes
    ADD CONSTRAINT ai_scene_routes_pkey PRIMARY KEY (scene);


--
-- Name: atom_batches atom_batches_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.atom_batches
    ADD CONSTRAINT atom_batches_pkey PRIMARY KEY (batch_id);


--
-- Name: atom_candidates atom_candidates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.atom_candidates
    ADD CONSTRAINT atom_candidates_pkey PRIMARY KEY (candidate_id);


--
-- Name: atom_conflicts atom_conflicts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.atom_conflicts
    ADD CONSTRAINT atom_conflicts_pkey PRIMARY KEY (conflict_id);


--
-- Name: audit_logs audit_logs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_logs
    ADD CONSTRAINT audit_logs_pkey PRIMARY KEY (id);


--
-- Name: c1_industry_thresholds c1_industry_thresholds_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.c1_industry_thresholds
    ADD CONSTRAINT c1_industry_thresholds_pkey PRIMARY KEY (industry);


--
-- Name: c1_records c1_records_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.c1_records
    ADD CONSTRAINT c1_records_pkey PRIMARY KEY (record_id);


--
-- Name: c1_signal_weights c1_signal_weights_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.c1_signal_weights
    ADD CONSTRAINT c1_signal_weights_pkey PRIMARY KEY (signal);


--
-- Name: c7_runs c7_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.c7_runs
    ADD CONSTRAINT c7_runs_pkey PRIMARY KEY (run_id);


--
-- Name: case_evidence case_evidence_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.case_evidence
    ADD CONSTRAINT case_evidence_pkey PRIMARY KEY (case_id);


--
-- Name: ccr_reports ccr_reports_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ccr_reports
    ADD CONSTRAINT ccr_reports_pkey PRIMARY KEY (ccr_id);


--
-- Name: client_access_tokens client_access_tokens_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.client_access_tokens
    ADD CONSTRAINT client_access_tokens_pkey PRIMARY KEY (token_id);


--
-- Name: compliance_wordlist compliance_wordlist_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.compliance_wordlist
    ADD CONSTRAINT compliance_wordlist_pkey PRIMARY KEY (entry_id);


--
-- Name: condition_packages condition_packages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.condition_packages
    ADD CONSTRAINT condition_packages_pkey PRIMARY KEY (pwc_id);


--
-- Name: config_item_versions config_item_versions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.config_item_versions
    ADD CONSTRAINT config_item_versions_pkey PRIMARY KEY (version_id);


--
-- Name: config_items config_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.config_items
    ADD CONSTRAINT config_items_pkey PRIMARY KEY (key);


--
-- Name: content_candidates content_candidates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.content_candidates
    ADD CONSTRAINT content_candidates_pkey PRIMARY KEY (candidate_id);


--
-- Name: content_goals content_goals_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.content_goals
    ADD CONSTRAINT content_goals_pkey PRIMARY KEY (code);


--
-- Name: content_languages content_languages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.content_languages
    ADD CONSTRAINT content_languages_pkey PRIMARY KEY (code);


--
-- Name: content_products content_products_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.content_products
    ADD CONSTRAINT content_products_pkey PRIMARY KEY (content_id);


--
-- Name: cp_law_sensitive_domains cp_law_sensitive_domains_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cp_law_sensitive_domains
    ADD CONSTRAINT cp_law_sensitive_domains_pkey PRIMARY KEY (domain_id);


--
-- Name: downgrade_actions downgrade_actions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.downgrade_actions
    ADD CONSTRAINT downgrade_actions_pkey PRIMARY KEY (code);


--
-- Name: effect_claims effect_claims_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.effect_claims
    ADD CONSTRAINT effect_claims_pkey PRIMARY KEY (external_content_id);


--
-- Name: effect_records effect_records_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.effect_records
    ADD CONSTRAINT effect_records_pkey PRIMARY KEY (record_id);


--
-- Name: export_jobs export_jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.export_jobs
    ADD CONSTRAINT export_jobs_pkey PRIMARY KEY (job_id);


--
-- Name: fcw_assembly_tasks fcw_assembly_tasks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fcw_assembly_tasks
    ADD CONSTRAINT fcw_assembly_tasks_pkey PRIMARY KEY (task_id);


--
-- Name: fcw_freeze_logs fcw_freeze_logs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fcw_freeze_logs
    ADD CONSTRAINT fcw_freeze_logs_pkey PRIMARY KEY (log_id);


--
-- Name: fcw_snapshots fcw_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fcw_snapshots
    ADD CONSTRAINT fcw_snapshots_pkey PRIMARY KEY (snapshot_id);


--
-- Name: field_pools field_pools_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.field_pools
    ADD CONSTRAINT field_pools_pkey PRIMARY KEY (pool_id);


--
-- Name: final_content_whitelists final_content_whitelists_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.final_content_whitelists
    ADD CONSTRAINT final_content_whitelists_pkey PRIMARY KEY (final_id);


--
-- Name: fp_dimensions fp_dimensions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fp_dimensions
    ADD CONSTRAINT fp_dimensions_pkey PRIMARY KEY (dimension_id);


--
-- Name: fp_source_routes fp_source_routes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fp_source_routes
    ADD CONSTRAINT fp_source_routes_pkey PRIMARY KEY (route);


--
-- Name: g1_categories g1_categories_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.g1_categories
    ADD CONSTRAINT g1_categories_pkey PRIMARY KEY (category_id);


--
-- Name: g1_category_templates g1_category_templates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.g1_category_templates
    ADD CONSTRAINT g1_category_templates_pkey PRIMARY KEY (category_id);


--
-- Name: g2_field_candidates g2_field_candidates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.g2_field_candidates
    ADD CONSTRAINT g2_field_candidates_pkey PRIMARY KEY (candidate_id);


--
-- Name: g2_fields g2_fields_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.g2_fields
    ADD CONSTRAINT g2_fields_pkey PRIMARY KEY (fid);


--
-- Name: goal_fit_weights goal_fit_weights_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.goal_fit_weights
    ADD CONSTRAINT goal_fit_weights_pkey PRIMARY KEY (goal);


--
-- Name: import_jobs import_jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.import_jobs
    ADD CONSTRAINT import_jobs_pkey PRIMARY KEY (job_id);


--
-- Name: inspiration_entries inspiration_entries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inspiration_entries
    ADD CONSTRAINT inspiration_entries_pkey PRIMARY KEY (entry_id);


--
-- Name: kup_candidates kup_candidates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kup_candidates
    ADD CONSTRAINT kup_candidates_pkey PRIMARY KEY (candidate_id);


--
-- Name: law_reviews law_reviews_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.law_reviews
    ADD CONSTRAINT law_reviews_pkey PRIMARY KEY (law_review_id);


--
-- Name: layer_space_items layer_space_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.layer_space_items
    ADD CONSTRAINT layer_space_items_pkey PRIMARY KEY (item_id);


--
-- Name: layer_spaces layer_spaces_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.layer_spaces
    ADD CONSTRAINT layer_spaces_code_key UNIQUE (code);


--
-- Name: layer_spaces layer_spaces_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.layer_spaces
    ADD CONSTRAINT layer_spaces_pkey PRIMARY KEY (layer_id);


--
-- Name: ops_todos ops_todos_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ops_todos
    ADD CONSTRAINT ops_todos_pkey PRIMARY KEY (todo_id);


--
-- Name: packages packages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.packages
    ADD CONSTRAINT packages_pkey PRIMARY KEY (package_id);


--
-- Name: pcp_recalc_candidates pcp_recalc_candidates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pcp_recalc_candidates
    ADD CONSTRAINT pcp_recalc_candidates_pkey PRIMARY KEY (candidate_id);


--
-- Name: pcp_templates pcp_templates_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pcp_templates
    ADD CONSTRAINT pcp_templates_code_key UNIQUE (code);


--
-- Name: pcp_templates pcp_templates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pcp_templates
    ADD CONSTRAINT pcp_templates_pkey PRIMARY KEY (template_id);


--
-- Name: pcp_weight_tables pcp_weight_tables_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pcp_weight_tables
    ADD CONSTRAINT pcp_weight_tables_pkey PRIMARY KEY (pcp_id);


--
-- Name: platform_adapter_candidates platform_adapter_candidates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.platform_adapter_candidates
    ADD CONSTRAINT platform_adapter_candidates_pkey PRIMARY KEY (candidate_id);


--
-- Name: platform_dynamic_events platform_dynamic_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.platform_dynamic_events
    ADD CONSTRAINT platform_dynamic_events_pkey PRIMARY KEY (event_id);


--
-- Name: platform_rules platform_rules_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.platform_rules
    ADD CONSTRAINT platform_rules_pkey PRIMARY KEY (rule_id);


--
-- Name: pool_options pool_options_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pool_options
    ADD CONSTRAINT pool_options_pkey PRIMARY KEY (pool);


--
-- Name: product_atom_instances product_atom_instances_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_atom_instances
    ADD CONSTRAINT product_atom_instances_pkey PRIMARY KEY (atom_id);


--
-- Name: product_intake_applications product_intake_applications_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_intake_applications
    ADD CONSTRAINT product_intake_applications_pkey PRIMARY KEY (intake_id);


--
-- Name: product_spaces product_spaces_intake_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_spaces
    ADD CONSTRAINT product_spaces_intake_id_key UNIQUE (intake_id);


--
-- Name: product_spaces product_spaces_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_spaces
    ADD CONSTRAINT product_spaces_pkey PRIMARY KEY (product_space_id);


--
-- Name: publish_slots publish_slots_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.publish_slots
    ADD CONSTRAINT publish_slots_code_key UNIQUE (code);


--
-- Name: publish_slots publish_slots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.publish_slots
    ADD CONSTRAINT publish_slots_pkey PRIMARY KEY (slot_id);


--
-- Name: pwc_combo_items pwc_combo_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pwc_combo_items
    ADD CONSTRAINT pwc_combo_items_pkey PRIMARY KEY (item_id);


--
-- Name: pwc_platform_states pwc_platform_states_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pwc_platform_states
    ADD CONSTRAINT pwc_platform_states_pkey PRIMARY KEY (state_id);


--
-- Name: pwc_pool_configs pwc_pool_configs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pwc_pool_configs
    ADD CONSTRAINT pwc_pool_configs_pkey PRIMARY KEY (product_space_id);


--
-- Name: pwc_usage_records pwc_usage_records_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pwc_usage_records
    ADD CONSTRAINT pwc_usage_records_pkey PRIMARY KEY (record_id);


--
-- Name: pws_freeze_logs pws_freeze_logs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pws_freeze_logs
    ADD CONSTRAINT pws_freeze_logs_pkey PRIMARY KEY (log_id);


--
-- Name: pws_snapshot_items pws_snapshot_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pws_snapshot_items
    ADD CONSTRAINT pws_snapshot_items_pkey PRIMARY KEY (item_id);


--
-- Name: pws_snapshots pws_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pws_snapshots
    ADD CONSTRAINT pws_snapshots_pkey PRIMARY KEY (pws_id);


--
-- Name: restock_claims restock_claims_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.restock_claims
    ADD CONSTRAINT restock_claims_pkey PRIMARY KEY (request_id);


--
-- Name: restock_retry_state restock_retry_state_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.restock_retry_state
    ADD CONSTRAINT restock_retry_state_pkey PRIMARY KEY (request_id);


--
-- Name: skill_candidates skill_candidates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.skill_candidates
    ADD CONSTRAINT skill_candidates_pkey PRIMARY KEY (candidate_id);


--
-- Name: skill_prompt_versions skill_prompt_versions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.skill_prompt_versions
    ADD CONSTRAINT skill_prompt_versions_pkey PRIMARY KEY (version_id);


--
-- Name: skill_prompts skill_prompts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.skill_prompts
    ADD CONSTRAINT skill_prompts_pkey PRIMARY KEY (skill_id);


--
-- Name: skill_runs skill_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.skill_runs
    ADD CONSTRAINT skill_runs_pkey PRIMARY KEY (run_id);


--
-- Name: slot_type_defaults slot_type_defaults_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.slot_type_defaults
    ADD CONSTRAINT slot_type_defaults_pkey PRIMARY KEY (slot_type);


--
-- Name: staff_api_keys staff_api_keys_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.staff_api_keys
    ADD CONSTRAINT staff_api_keys_pkey PRIMARY KEY (key_id);


--
-- Name: sweep_tick_claims sweep_tick_claims_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sweep_tick_claims
    ADD CONSTRAINT sweep_tick_claims_pkey PRIMARY KEY (lock_name);


--
-- Name: tenants tenants_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenants
    ADD CONSTRAINT tenants_pkey PRIMARY KEY (tenant_id);


--
-- Name: agent_api_keys uq_agent_api_key_hash; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_api_keys
    ADD CONSTRAINT uq_agent_api_key_hash UNIQUE (key_hash);


--
-- Name: atom_candidates uq_atom_candidate_batch_dedup; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.atom_candidates
    ADD CONSTRAINT uq_atom_candidate_batch_dedup UNIQUE (batch_id, normalized);


--
-- Name: g2_field_candidates uq_candidate_source_name; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.g2_field_candidates
    ADD CONSTRAINT uq_candidate_source_name UNIQUE (source_layer, field_name);


--
-- Name: client_access_tokens uq_client_access_token_hash; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.client_access_tokens
    ADD CONSTRAINT uq_client_access_token_hash UNIQUE (key_hash);


--
-- Name: config_item_versions uq_config_version_key_version; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.config_item_versions
    ADD CONSTRAINT uq_config_version_key_version UNIQUE (key, version);


--
-- Name: content_candidates uq_content_candidates_idempotency_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.content_candidates
    ADD CONSTRAINT uq_content_candidates_idempotency_key UNIQUE (idempotency_key);


--
-- Name: fcw_snapshots uq_fcw_final_version; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fcw_snapshots
    ADD CONSTRAINT uq_fcw_final_version UNIQUE (final_id, version);


--
-- Name: final_content_whitelists uq_fcw_same_issue; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.final_content_whitelists
    ADD CONSTRAINT uq_fcw_same_issue UNIQUE (pws_id, pwc_id, platform, slot_id);


--
-- Name: field_pools uq_field_pool_product_space; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.field_pools
    ADD CONSTRAINT uq_field_pool_product_space UNIQUE (product_space_id);


--
-- Name: law_reviews uq_law_review_pws; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.law_reviews
    ADD CONSTRAINT uq_law_review_pws UNIQUE (pws_id);


--
-- Name: layer_space_items uq_layer_space_item_identity; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.layer_space_items
    ADD CONSTRAINT uq_layer_space_item_identity UNIQUE (layer_id, dimension, name);


--
-- Name: pcp_weight_tables uq_pcp_ps_platform; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pcp_weight_tables
    ADD CONSTRAINT uq_pcp_ps_platform UNIQUE (product_space_id, platform);


--
-- Name: product_atom_instances uq_product_fact_atom_value; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_atom_instances
    ADD CONSTRAINT uq_product_fact_atom_value UNIQUE (fact_type, normalized);


--
-- Name: pwc_combo_items uq_pwc_combo_atom; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pwc_combo_items
    ADD CONSTRAINT uq_pwc_combo_atom UNIQUE (pwc_id, atom_id);


--
-- Name: pwc_platform_states uq_pwc_platform_state; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pwc_platform_states
    ADD CONSTRAINT uq_pwc_platform_state UNIQUE (pwc_id, platform);


--
-- Name: pwc_usage_records uq_pwc_usage_platform_account_slot; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pwc_usage_records
    ADD CONSTRAINT uq_pwc_usage_platform_account_slot UNIQUE (pwc_id, platform, account, slot);


--
-- Name: pws_snapshot_items uq_pws_item_ref; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pws_snapshot_items
    ADD CONSTRAINT uq_pws_item_ref UNIQUE (pws_id, kind, ref_id);


--
-- Name: pws_snapshots uq_pws_ps_version; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pws_snapshots
    ADD CONSTRAINT uq_pws_ps_version UNIQUE (product_space_id, version);


--
-- Name: skill_candidates uq_skill_candidate_run_index; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.skill_candidates
    ADD CONSTRAINT uq_skill_candidate_run_index UNIQUE (run_id, candidate_index);


--
-- Name: skill_prompt_versions uq_skill_prompt_version; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.skill_prompt_versions
    ADD CONSTRAINT uq_skill_prompt_version UNIQUE (skill_id, version);


--
-- Name: staff_api_keys uq_staff_api_key_hash; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.staff_api_keys
    ADD CONSTRAINT uq_staff_api_key_hash UNIQUE (key_hash);


--
-- Name: video_generation_tasks video_generation_tasks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.video_generation_tasks
    ADD CONSTRAINT video_generation_tasks_pkey PRIMARY KEY (task_id);


--
-- Name: video_objects video_objects_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.video_objects
    ADD CONSTRAINT video_objects_pkey PRIMARY KEY (object_id);


--
-- Name: video_segments video_segments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.video_segments
    ADD CONSTRAINT video_segments_pkey PRIMARY KEY (segment_id);


--
-- Name: ix_agent_api_keys_key_hash; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_agent_api_keys_key_hash ON public.agent_api_keys USING btree (key_hash);


--
-- Name: ix_ai_model_keys_model_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_ai_model_keys_model_id ON public.ai_model_keys USING btree (model_id);


--
-- Name: ix_atom_batches_product_space_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_atom_batches_product_space_id ON public.atom_batches USING btree (product_space_id);


--
-- Name: ix_atom_batches_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_atom_batches_tenant_id ON public.atom_batches USING btree (tenant_id);


--
-- Name: ix_atom_candidates_batch_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_atom_candidates_batch_id ON public.atom_candidates USING btree (batch_id);


--
-- Name: ix_atom_candidates_cluster_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_atom_candidates_cluster_id ON public.atom_candidates USING btree (cluster_id);


--
-- Name: ix_atom_candidates_dimension_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_atom_candidates_dimension_id ON public.atom_candidates USING btree (dimension_id);


--
-- Name: ix_atom_candidates_fact_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_atom_candidates_fact_type ON public.atom_candidates USING btree (fact_type);


--
-- Name: ix_atom_candidates_pool_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_atom_candidates_pool_id ON public.atom_candidates USING btree (pool_id);


--
-- Name: ix_atom_candidates_product_space_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_atom_candidates_product_space_id ON public.atom_candidates USING btree (product_space_id);


--
-- Name: ix_atom_candidates_risk_level; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_atom_candidates_risk_level ON public.atom_candidates USING btree (risk_level);


--
-- Name: ix_atom_candidates_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_atom_candidates_status ON public.atom_candidates USING btree (status);


--
-- Name: ix_atom_candidates_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_atom_candidates_tenant_id ON public.atom_candidates USING btree (tenant_id);


--
-- Name: ix_atom_conflicts_candidate_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_atom_conflicts_candidate_id ON public.atom_conflicts USING btree (candidate_id);


--
-- Name: ix_audit_entity; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_audit_entity ON public.audit_logs USING btree (entity_id);


--
-- Name: ix_audit_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_audit_tenant ON public.audit_logs USING btree (tenant_id);


--
-- Name: ix_c1_records_intake_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_c1_records_intake_id ON public.c1_records USING btree (intake_id);


--
-- Name: ix_c1_records_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_c1_records_tenant_id ON public.c1_records USING btree (tenant_id);


--
-- Name: ix_c7_runs_intake_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_c7_runs_intake_id ON public.c7_runs USING btree (intake_id);


--
-- Name: ix_c7_runs_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_c7_runs_tenant_id ON public.c7_runs USING btree (tenant_id);


--
-- Name: ix_case_evidence_product_space_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_case_evidence_product_space_id ON public.case_evidence USING btree (product_space_id);


--
-- Name: ix_case_evidence_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_case_evidence_tenant_id ON public.case_evidence USING btree (tenant_id);


--
-- Name: ix_ccr_reports_country; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_ccr_reports_country ON public.ccr_reports USING btree (country);


--
-- Name: ix_ccr_reports_product_space_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_ccr_reports_product_space_id ON public.ccr_reports USING btree (product_space_id);


--
-- Name: ix_ccr_reports_pws_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_ccr_reports_pws_id ON public.ccr_reports USING btree (pws_id);


--
-- Name: ix_ccr_reports_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_ccr_reports_status ON public.ccr_reports USING btree (status);


--
-- Name: ix_ccr_reports_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_ccr_reports_tenant_id ON public.ccr_reports USING btree (tenant_id);


--
-- Name: ix_client_access_tokens_key_hash; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_client_access_tokens_key_hash ON public.client_access_tokens USING btree (key_hash);


--
-- Name: ix_client_access_tokens_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_client_access_tokens_tenant_id ON public.client_access_tokens USING btree (tenant_id);


--
-- Name: ix_compliance_wordlist_country; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_compliance_wordlist_country ON public.compliance_wordlist USING btree (country);


--
-- Name: ix_compliance_wordlist_industry; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_compliance_wordlist_industry ON public.compliance_wordlist USING btree (industry);


--
-- Name: ix_compliance_wordlist_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_compliance_wordlist_status ON public.compliance_wordlist USING btree (status);


--
-- Name: ix_compliance_wordlist_word; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_compliance_wordlist_word ON public.compliance_wordlist USING btree (word);


--
-- Name: ix_condition_packages_gate_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_condition_packages_gate_status ON public.condition_packages USING btree (gate_status);


--
-- Name: ix_condition_packages_product_space_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_condition_packages_product_space_id ON public.condition_packages USING btree (product_space_id);


--
-- Name: ix_condition_packages_score; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_condition_packages_score ON public.condition_packages USING btree (score);


--
-- Name: ix_condition_packages_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_condition_packages_status ON public.condition_packages USING btree (status);


--
-- Name: ix_condition_packages_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_condition_packages_tenant_id ON public.condition_packages USING btree (tenant_id);


--
-- Name: ix_config_item_versions_key; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_config_item_versions_key ON public.config_item_versions USING btree (key);


--
-- Name: ix_config_items_category; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_config_items_category ON public.config_items USING btree (category);


--
-- Name: ix_content_candidates_product_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_content_candidates_product_id ON public.content_candidates USING btree (product_id);


--
-- Name: ix_content_candidates_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_content_candidates_status ON public.content_candidates USING btree (status);


--
-- Name: ix_content_products_final; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_content_products_final ON public.content_products USING btree (final_id);


--
-- Name: ix_content_products_ps; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_content_products_ps ON public.content_products USING btree (product_space_id);


--
-- Name: ix_content_products_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_content_products_status ON public.content_products USING btree (status);


--
-- Name: ix_content_products_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_content_products_tenant ON public.content_products USING btree (tenant_id);


--
-- Name: ix_cp_law_sensitive_domains_code; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ix_cp_law_sensitive_domains_code ON public.cp_law_sensitive_domains USING btree (code);


--
-- Name: ix_downgrade_actions_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_downgrade_actions_status ON public.downgrade_actions USING btree (status);


--
-- Name: ix_effect_records_matched_series; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_effect_records_matched_series ON public.effect_records USING btree (matched_content_id, captured_at);


--
-- Name: ix_effect_records_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_effect_records_status ON public.effect_records USING btree (status);


--
-- Name: ix_effect_records_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_effect_records_tenant_id ON public.effect_records USING btree (tenant_id);


--
-- Name: ix_export_jobs_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_export_jobs_tenant_id ON public.export_jobs USING btree (tenant_id);


--
-- Name: ix_fcw_assembly_tasks_product_space_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_fcw_assembly_tasks_product_space_id ON public.fcw_assembly_tasks USING btree (product_space_id);


--
-- Name: ix_fcw_assembly_tasks_pws_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_fcw_assembly_tasks_pws_id ON public.fcw_assembly_tasks USING btree (pws_id);


--
-- Name: ix_fcw_assembly_tasks_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_fcw_assembly_tasks_status ON public.fcw_assembly_tasks USING btree (status);


--
-- Name: ix_fcw_assembly_tasks_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_fcw_assembly_tasks_tenant_id ON public.fcw_assembly_tasks USING btree (tenant_id);


--
-- Name: ix_fcw_freeze_logs_final_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_fcw_freeze_logs_final_id ON public.fcw_freeze_logs USING btree (final_id);


--
-- Name: ix_fcw_freeze_logs_product_space_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_fcw_freeze_logs_product_space_id ON public.fcw_freeze_logs USING btree (product_space_id);


--
-- Name: ix_fcw_freeze_logs_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_fcw_freeze_logs_tenant_id ON public.fcw_freeze_logs USING btree (tenant_id);


--
-- Name: ix_fcw_snapshots_final_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_fcw_snapshots_final_id ON public.fcw_snapshots USING btree (final_id);


--
-- Name: ix_fcw_snapshots_is_active; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_fcw_snapshots_is_active ON public.fcw_snapshots USING btree (is_active);


--
-- Name: ix_fcw_snapshots_product_space_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_fcw_snapshots_product_space_id ON public.fcw_snapshots USING btree (product_space_id);


--
-- Name: ix_fcw_snapshots_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_fcw_snapshots_status ON public.fcw_snapshots USING btree (status);


--
-- Name: ix_fcw_snapshots_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_fcw_snapshots_tenant_id ON public.fcw_snapshots USING btree (tenant_id);


--
-- Name: ix_field_pools_gate; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_field_pools_gate ON public.field_pools USING btree (gate);


--
-- Name: ix_field_pools_product_space_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_field_pools_product_space_id ON public.field_pools USING btree (product_space_id);


--
-- Name: ix_field_pools_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_field_pools_tenant_id ON public.field_pools USING btree (tenant_id);


--
-- Name: ix_final_content_whitelists_country; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_final_content_whitelists_country ON public.final_content_whitelists USING btree (country);


--
-- Name: ix_final_content_whitelists_goal; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_final_content_whitelists_goal ON public.final_content_whitelists USING btree (goal);


--
-- Name: ix_final_content_whitelists_platform; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_final_content_whitelists_platform ON public.final_content_whitelists USING btree (platform);


--
-- Name: ix_final_content_whitelists_product_space_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_final_content_whitelists_product_space_id ON public.final_content_whitelists USING btree (product_space_id);


--
-- Name: ix_final_content_whitelists_publish_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_final_content_whitelists_publish_status ON public.final_content_whitelists USING btree (publish_status);


--
-- Name: ix_final_content_whitelists_pws_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_final_content_whitelists_pws_id ON public.final_content_whitelists USING btree (pws_id);


--
-- Name: ix_final_content_whitelists_slot_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_final_content_whitelists_slot_id ON public.final_content_whitelists USING btree (slot_id);


--
-- Name: ix_final_content_whitelists_task_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_final_content_whitelists_task_id ON public.final_content_whitelists USING btree (task_id);


--
-- Name: ix_final_content_whitelists_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_final_content_whitelists_tenant_id ON public.final_content_whitelists USING btree (tenant_id);


--
-- Name: ix_fp_dimensions_fid; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_fp_dimensions_fid ON public.fp_dimensions USING btree (fid);


--
-- Name: ix_fp_dimensions_pool_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_fp_dimensions_pool_id ON public.fp_dimensions USING btree (pool_id);


--
-- Name: ix_fp_dimensions_role; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_fp_dimensions_role ON public.fp_dimensions USING btree (role);


--
-- Name: ix_fp_dimensions_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_fp_dimensions_status ON public.fp_dimensions USING btree (status);


--
-- Name: ix_g1_categories_parent_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_g1_categories_parent_id ON public.g1_categories USING btree (parent_id);


--
-- Name: ix_g1_categories_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_g1_categories_status ON public.g1_categories USING btree (status);


--
-- Name: ix_g2_field_candidates_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_g2_field_candidates_status ON public.g2_field_candidates USING btree (status);


--
-- Name: ix_g2_field_candidates_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_g2_field_candidates_tenant_id ON public.g2_field_candidates USING btree (tenant_id);


--
-- Name: ix_g2_fields_cat; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_g2_fields_cat ON public.g2_fields USING btree (cat);


--
-- Name: ix_import_jobs_content_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_import_jobs_content_id ON public.import_jobs USING btree (content_id);


--
-- Name: ix_import_jobs_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_import_jobs_tenant_id ON public.import_jobs USING btree (tenant_id);


--
-- Name: ix_inspiration_entries_layer; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_inspiration_entries_layer ON public.inspiration_entries USING btree (layer);


--
-- Name: ix_inspiration_entries_product_space_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_inspiration_entries_product_space_id ON public.inspiration_entries USING btree (product_space_id);


--
-- Name: ix_inspiration_entries_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_inspiration_entries_tenant_id ON public.inspiration_entries USING btree (tenant_id);


--
-- Name: ix_intakes_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_intakes_status ON public.product_intake_applications USING btree (status);


--
-- Name: ix_intakes_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_intakes_tenant ON public.product_intake_applications USING btree (tenant_id);


--
-- Name: ix_kup_candidates_product_space_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_kup_candidates_product_space_id ON public.kup_candidates USING btree (product_space_id);


--
-- Name: ix_kup_candidates_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_kup_candidates_status ON public.kup_candidates USING btree (status);


--
-- Name: ix_kup_candidates_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_kup_candidates_tenant_id ON public.kup_candidates USING btree (tenant_id);


--
-- Name: ix_law_reviews_product_space_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_law_reviews_product_space_id ON public.law_reviews USING btree (product_space_id);


--
-- Name: ix_law_reviews_pws_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_law_reviews_pws_id ON public.law_reviews USING btree (pws_id);


--
-- Name: ix_law_reviews_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_law_reviews_status ON public.law_reviews USING btree (status);


--
-- Name: ix_law_reviews_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_law_reviews_tenant_id ON public.law_reviews USING btree (tenant_id);


--
-- Name: ix_layer_space_items_layer_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_layer_space_items_layer_id ON public.layer_space_items USING btree (layer_id);


--
-- Name: ix_ops_todos_entity_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_ops_todos_entity_id ON public.ops_todos USING btree (entity_id);


--
-- Name: ix_ops_todos_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_ops_todos_status ON public.ops_todos USING btree (status);


--
-- Name: ix_ops_todos_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_ops_todos_tenant_id ON public.ops_todos USING btree (tenant_id);


--
-- Name: ix_packages_goal; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_packages_goal ON public.packages USING btree (goal);


--
-- Name: ix_packages_kind; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_packages_kind ON public.packages USING btree (kind);


--
-- Name: ix_packages_platform; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_packages_platform ON public.packages USING btree (platform);


--
-- Name: ix_packages_product_space_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_packages_product_space_id ON public.packages USING btree (product_space_id);


--
-- Name: ix_packages_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_packages_tenant_id ON public.packages USING btree (tenant_id);


--
-- Name: ix_pcp_recalc_candidates_pcp_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_pcp_recalc_candidates_pcp_id ON public.pcp_recalc_candidates USING btree (pcp_id);


--
-- Name: ix_pcp_recalc_candidates_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_pcp_recalc_candidates_status ON public.pcp_recalc_candidates USING btree (status);


--
-- Name: ix_pcp_recalc_candidates_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_pcp_recalc_candidates_tenant_id ON public.pcp_recalc_candidates USING btree (tenant_id);


--
-- Name: ix_pcp_weight_tables_platform; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_pcp_weight_tables_platform ON public.pcp_weight_tables USING btree (platform);


--
-- Name: ix_pcp_weight_tables_product_space_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_pcp_weight_tables_product_space_id ON public.pcp_weight_tables USING btree (product_space_id);


--
-- Name: ix_pcp_weight_tables_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_pcp_weight_tables_tenant_id ON public.pcp_weight_tables USING btree (tenant_id);


--
-- Name: ix_platform_adapter_candidates_pws; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_platform_adapter_candidates_pws ON public.platform_adapter_candidates USING btree (pws_snapshot_id);


--
-- Name: ix_platform_adapter_candidates_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_platform_adapter_candidates_status ON public.platform_adapter_candidates USING btree (status);


--
-- Name: ix_platform_dynamic_events_platform; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_platform_dynamic_events_platform ON public.platform_dynamic_events USING btree (platform);


--
-- Name: ix_platform_dynamic_events_slot_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_platform_dynamic_events_slot_id ON public.platform_dynamic_events USING btree (slot_id);


--
-- Name: ix_platform_rules_platform; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_platform_rules_platform ON public.platform_rules USING btree (platform);


--
-- Name: ix_platform_rules_selector_level; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_platform_rules_selector_level ON public.platform_rules USING btree (selector_level);


--
-- Name: ix_platform_rules_slot_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_platform_rules_slot_id ON public.platform_rules USING btree (slot_id);


--
-- Name: ix_platform_rules_slot_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_platform_rules_slot_type ON public.platform_rules USING btree (slot_type);


--
-- Name: ix_pool_options_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_pool_options_status ON public.pool_options USING btree (status);


--
-- Name: ix_product_atom_instances_fact_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_product_atom_instances_fact_type ON public.product_atom_instances USING btree (fact_type);


--
-- Name: ix_product_atom_instances_pool_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_product_atom_instances_pool_id ON public.product_atom_instances USING btree (pool_id);


--
-- Name: ix_product_atom_instances_product_space_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_product_atom_instances_product_space_id ON public.product_atom_instances USING btree (product_space_id);


--
-- Name: ix_product_atom_instances_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_product_atom_instances_status ON public.product_atom_instances USING btree (status);


--
-- Name: ix_product_atom_instances_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_product_atom_instances_tenant_id ON public.product_atom_instances USING btree (tenant_id);


--
-- Name: ix_publish_slots_platform; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_publish_slots_platform ON public.publish_slots USING btree (platform);


--
-- Name: ix_publish_slots_slot_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_publish_slots_slot_type ON public.publish_slots USING btree (slot_type);


--
-- Name: ix_pwc_combo_items_pwc_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_pwc_combo_items_pwc_id ON public.pwc_combo_items USING btree (pwc_id);


--
-- Name: ix_pwc_platform_states_pwc_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_pwc_platform_states_pwc_id ON public.pwc_platform_states USING btree (pwc_id);


--
-- Name: ix_pwc_usage_records_platform; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_pwc_usage_records_platform ON public.pwc_usage_records USING btree (platform);


--
-- Name: ix_pwc_usage_records_pwc_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_pwc_usage_records_pwc_id ON public.pwc_usage_records USING btree (pwc_id);


--
-- Name: ix_pwc_usage_records_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_pwc_usage_records_tenant_id ON public.pwc_usage_records USING btree (tenant_id);


--
-- Name: ix_pwc_usage_records_used_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_pwc_usage_records_used_at ON public.pwc_usage_records USING btree (used_at);


--
-- Name: ix_pws_freeze_logs_product_space_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_pws_freeze_logs_product_space_id ON public.pws_freeze_logs USING btree (product_space_id);


--
-- Name: ix_pws_freeze_logs_pws_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_pws_freeze_logs_pws_id ON public.pws_freeze_logs USING btree (pws_id);


--
-- Name: ix_pws_freeze_logs_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_pws_freeze_logs_tenant_id ON public.pws_freeze_logs USING btree (tenant_id);


--
-- Name: ix_pws_snapshot_items_pws_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_pws_snapshot_items_pws_id ON public.pws_snapshot_items USING btree (pws_id);


--
-- Name: ix_pws_snapshots_fingerprint; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_pws_snapshots_fingerprint ON public.pws_snapshots USING btree (fingerprint);


--
-- Name: ix_pws_snapshots_is_active; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_pws_snapshots_is_active ON public.pws_snapshots USING btree (is_active);


--
-- Name: ix_pws_snapshots_product_space_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_pws_snapshots_product_space_id ON public.pws_snapshots USING btree (product_space_id);


--
-- Name: ix_pws_snapshots_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_pws_snapshots_status ON public.pws_snapshots USING btree (status);


--
-- Name: ix_pws_snapshots_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_pws_snapshots_tenant_id ON public.pws_snapshots USING btree (tenant_id);


--
-- Name: ix_restock_retry_state_next_attempt_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_restock_retry_state_next_attempt_at ON public.restock_retry_state USING btree (next_attempt_at);


--
-- Name: ix_skill_candidates_intake_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_skill_candidates_intake_id ON public.skill_candidates USING btree (intake_id);


--
-- Name: ix_skill_candidates_product_space_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_skill_candidates_product_space_id ON public.skill_candidates USING btree (product_space_id);


--
-- Name: ix_skill_candidates_run_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_skill_candidates_run_id ON public.skill_candidates USING btree (run_id);


--
-- Name: ix_skill_candidates_skill_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_skill_candidates_skill_id ON public.skill_candidates USING btree (skill_id);


--
-- Name: ix_skill_candidates_state; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_skill_candidates_state ON public.skill_candidates USING btree (state);


--
-- Name: ix_skill_candidates_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_skill_candidates_tenant_id ON public.skill_candidates USING btree (tenant_id);


--
-- Name: ix_skill_prompt_versions_skill_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_skill_prompt_versions_skill_id ON public.skill_prompt_versions USING btree (skill_id);


--
-- Name: ix_skill_runs_created_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_skill_runs_created_at ON public.skill_runs USING btree (created_at);


--
-- Name: ix_skill_runs_intake_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_skill_runs_intake_id ON public.skill_runs USING btree (intake_id);


--
-- Name: ix_skill_runs_model_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_skill_runs_model_id ON public.skill_runs USING btree (model_id);


--
-- Name: ix_skill_runs_product_space_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_skill_runs_product_space_id ON public.skill_runs USING btree (product_space_id);


--
-- Name: ix_skill_runs_skill_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_skill_runs_skill_id ON public.skill_runs USING btree (skill_id);


--
-- Name: ix_skill_runs_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_skill_runs_status ON public.skill_runs USING btree (status);


--
-- Name: ix_skill_runs_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_skill_runs_tenant_id ON public.skill_runs USING btree (tenant_id);


--
-- Name: ix_spaces_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_spaces_tenant ON public.product_spaces USING btree (tenant_id);


--
-- Name: ix_staff_api_keys_key_hash; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_staff_api_keys_key_hash ON public.staff_api_keys USING btree (key_hash);


--
-- Name: ix_staff_api_keys_staff_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_staff_api_keys_staff_id ON public.staff_api_keys USING btree (staff_id);


--
-- Name: ix_tenants_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_tenants_status ON public.tenants USING btree (status);


--
-- Name: ix_video_generation_tasks_content_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_video_generation_tasks_content_id ON public.video_generation_tasks USING btree (content_id);


--
-- Name: ix_video_generation_tasks_final_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_video_generation_tasks_final_id ON public.video_generation_tasks USING btree (final_id);


--
-- Name: ix_video_generation_tasks_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_video_generation_tasks_status ON public.video_generation_tasks USING btree (status);


--
-- Name: ix_video_generation_tasks_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_video_generation_tasks_tenant_id ON public.video_generation_tasks USING btree (tenant_id);


--
-- Name: ix_video_objects_content_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_video_objects_content_id ON public.video_objects USING btree (content_id);


--
-- Name: ix_video_segments_content_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_video_segments_content_id ON public.video_segments USING btree (content_id);


--
-- Name: uq_content_final_language_kind; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_content_final_language_kind ON public.content_products USING btree (final_id, language, kind) WHERE ((status)::text <> 'discarded'::text);


--
-- Name: uq_effect_content_captured; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_effect_content_captured ON public.effect_records USING btree (external_content_id, captured_at);


--
-- Name: uq_packages_active_triple; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_packages_active_triple ON public.packages USING btree (product_space_id, platform, goal, kind) WHERE ((status)::text = 'active'::text);


--
-- Name: uq_pcp_recalc_pending; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_pcp_recalc_pending ON public.pcp_recalc_candidates USING btree (pcp_id) WHERE ((status)::text = 'pending'::text);


--
-- Name: uq_platform_adapter_pending; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_platform_adapter_pending ON public.platform_adapter_candidates USING btree (pws_snapshot_id, platform, slot_type, coalesce_slot_id) WHERE ((status)::text = 'pending'::text);


--
-- Name: uq_video_task_one_open_per_content; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_video_task_one_open_per_content ON public.video_generation_tasks USING btree (content_id) WHERE ((status)::text = ANY (ARRAY[('pending_approval'::character varying)::text, ('submitted'::character varying)::text]));


--
-- Name: ai_model_keys ai_model_keys_model_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_model_keys
    ADD CONSTRAINT ai_model_keys_model_id_fkey FOREIGN KEY (model_id) REFERENCES public.ai_models(model_id);


--
-- Name: ai_models ai_models_fallback_model_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_models
    ADD CONSTRAINT ai_models_fallback_model_id_fkey FOREIGN KEY (fallback_model_id) REFERENCES public.ai_models(model_id);


--
-- Name: ai_scene_routes ai_scene_routes_model_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_scene_routes
    ADD CONSTRAINT ai_scene_routes_model_id_fkey FOREIGN KEY (model_id) REFERENCES public.ai_models(model_id);


--
-- Name: atom_batches atom_batches_pool_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.atom_batches
    ADD CONSTRAINT atom_batches_pool_id_fkey FOREIGN KEY (pool_id) REFERENCES public.field_pools(pool_id);


--
-- Name: atom_batches atom_batches_product_space_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.atom_batches
    ADD CONSTRAINT atom_batches_product_space_id_fkey FOREIGN KEY (product_space_id) REFERENCES public.product_spaces(product_space_id);


--
-- Name: atom_candidates atom_candidates_batch_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.atom_candidates
    ADD CONSTRAINT atom_candidates_batch_id_fkey FOREIGN KEY (batch_id) REFERENCES public.atom_batches(batch_id);


--
-- Name: atom_candidates atom_candidates_pool_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.atom_candidates
    ADD CONSTRAINT atom_candidates_pool_id_fkey FOREIGN KEY (pool_id) REFERENCES public.field_pools(pool_id);


--
-- Name: atom_candidates atom_candidates_product_space_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.atom_candidates
    ADD CONSTRAINT atom_candidates_product_space_id_fkey FOREIGN KEY (product_space_id) REFERENCES public.product_spaces(product_space_id);


--
-- Name: atom_conflicts atom_conflicts_candidate_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.atom_conflicts
    ADD CONSTRAINT atom_conflicts_candidate_id_fkey FOREIGN KEY (candidate_id) REFERENCES public.atom_candidates(candidate_id);


--
-- Name: c1_records c1_records_intake_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.c1_records
    ADD CONSTRAINT c1_records_intake_id_fkey FOREIGN KEY (intake_id) REFERENCES public.product_intake_applications(intake_id);


--
-- Name: condition_packages condition_packages_dup_of_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.condition_packages
    ADD CONSTRAINT condition_packages_dup_of_fkey FOREIGN KEY (dup_of) REFERENCES public.condition_packages(pwc_id);


--
-- Name: condition_packages condition_packages_product_space_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.condition_packages
    ADD CONSTRAINT condition_packages_product_space_id_fkey FOREIGN KEY (product_space_id) REFERENCES public.product_spaces(product_space_id);


--
-- Name: fcw_snapshots fcw_snapshots_final_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fcw_snapshots
    ADD CONSTRAINT fcw_snapshots_final_id_fkey FOREIGN KEY (final_id) REFERENCES public.final_content_whitelists(final_id);


--
-- Name: field_pools field_pools_product_space_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.field_pools
    ADD CONSTRAINT field_pools_product_space_id_fkey FOREIGN KEY (product_space_id) REFERENCES public.product_spaces(product_space_id);


--
-- Name: effect_claims fk_effect_claims_content; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.effect_claims
    ADD CONSTRAINT fk_effect_claims_content FOREIGN KEY (content_id) REFERENCES public.content_products(content_id);


--
-- Name: effect_records fk_effect_records_content; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.effect_records
    ADD CONSTRAINT fk_effect_records_content FOREIGN KEY (matched_content_id) REFERENCES public.content_products(content_id);


--
-- Name: product_spaces fk_product_spaces_active_pws_id; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_spaces
    ADD CONSTRAINT fk_product_spaces_active_pws_id FOREIGN KEY (active_pws_id) REFERENCES public.pws_snapshots(pws_id);


--
-- Name: product_spaces fk_product_spaces_category_node_id; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_spaces
    ADD CONSTRAINT fk_product_spaces_category_node_id FOREIGN KEY (category_node_id) REFERENCES public.g1_categories(category_id);


--
-- Name: fp_dimensions fp_dimensions_pool_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fp_dimensions
    ADD CONSTRAINT fp_dimensions_pool_id_fkey FOREIGN KEY (pool_id) REFERENCES public.field_pools(pool_id);


--
-- Name: g1_categories g1_categories_merged_into_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.g1_categories
    ADD CONSTRAINT g1_categories_merged_into_fkey FOREIGN KEY (merged_into) REFERENCES public.g1_categories(category_id);


--
-- Name: g1_categories g1_categories_parent_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.g1_categories
    ADD CONSTRAINT g1_categories_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES public.g1_categories(category_id);


--
-- Name: g1_category_templates g1_category_templates_category_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.g1_category_templates
    ADD CONSTRAINT g1_category_templates_category_id_fkey FOREIGN KEY (category_id) REFERENCES public.g1_categories(category_id);


--
-- Name: pcp_recalc_candidates pcp_recalc_candidates_pcp_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pcp_recalc_candidates
    ADD CONSTRAINT pcp_recalc_candidates_pcp_id_fkey FOREIGN KEY (pcp_id) REFERENCES public.pcp_weight_tables(pcp_id) ON DELETE CASCADE;


--
-- Name: product_atom_instances product_atom_instances_candidate_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_atom_instances
    ADD CONSTRAINT product_atom_instances_candidate_id_fkey FOREIGN KEY (candidate_id) REFERENCES public.atom_candidates(candidate_id);


--
-- Name: product_atom_instances product_atom_instances_pool_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_atom_instances
    ADD CONSTRAINT product_atom_instances_pool_id_fkey FOREIGN KEY (pool_id) REFERENCES public.field_pools(pool_id);


--
-- Name: product_atom_instances product_atom_instances_product_space_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_atom_instances
    ADD CONSTRAINT product_atom_instances_product_space_id_fkey FOREIGN KEY (product_space_id) REFERENCES public.product_spaces(product_space_id);


--
-- Name: product_spaces product_spaces_intake_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_spaces
    ADD CONSTRAINT product_spaces_intake_id_fkey FOREIGN KEY (intake_id) REFERENCES public.product_intake_applications(intake_id);


--
-- Name: pwc_combo_items pwc_combo_items_atom_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pwc_combo_items
    ADD CONSTRAINT pwc_combo_items_atom_id_fkey FOREIGN KEY (atom_id) REFERENCES public.product_atom_instances(atom_id);


--
-- Name: pwc_combo_items pwc_combo_items_pwc_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pwc_combo_items
    ADD CONSTRAINT pwc_combo_items_pwc_id_fkey FOREIGN KEY (pwc_id) REFERENCES public.condition_packages(pwc_id);


--
-- Name: pwc_platform_states pwc_platform_states_pwc_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pwc_platform_states
    ADD CONSTRAINT pwc_platform_states_pwc_id_fkey FOREIGN KEY (pwc_id) REFERENCES public.condition_packages(pwc_id);


--
-- Name: pwc_pool_configs pwc_pool_configs_product_space_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pwc_pool_configs
    ADD CONSTRAINT pwc_pool_configs_product_space_id_fkey FOREIGN KEY (product_space_id) REFERENCES public.product_spaces(product_space_id);


--
-- Name: pwc_usage_records pwc_usage_records_pwc_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pwc_usage_records
    ADD CONSTRAINT pwc_usage_records_pwc_id_fkey FOREIGN KEY (pwc_id) REFERENCES public.condition_packages(pwc_id);


--
-- Name: pws_snapshot_items pws_snapshot_items_pws_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pws_snapshot_items
    ADD CONSTRAINT pws_snapshot_items_pws_id_fkey FOREIGN KEY (pws_id) REFERENCES public.pws_snapshots(pws_id);


--
-- Name: pws_snapshots pws_snapshots_product_space_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pws_snapshots
    ADD CONSTRAINT pws_snapshots_product_space_id_fkey FOREIGN KEY (product_space_id) REFERENCES public.product_spaces(product_space_id);


--
-- PostgreSQL database dump complete
--

\unrestrict Sj7QqR2erQWLQKymfEIiqp8YSDoaNM8JIRQilIsVYiCpM1BBPAazisyFIL3Epm0

