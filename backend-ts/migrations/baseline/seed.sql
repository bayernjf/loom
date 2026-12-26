--
-- PostgreSQL database dump
--

\restrict 2EIRPvXcpZ4XlsLc0LZgcmKqTaSTT7PV1NIscnl8Z2VfQU715LV4for1wJdwO74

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
-- Data for Name: agent_api_keys; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: ai_models; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.ai_models VALUES ('c2a85dde-1da6-5e3a-9713-8a2d72cf34b6', 'synthetic-deterministic', 'synthetic', 0.0000, 0.0000, NULL, NULL, 'active', NULL, NULL, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00', 'chat');
INSERT INTO public.ai_models VALUES ('a05ce1cc-49bc-5fbd-a83a-db77888d405d', 'synthetic-embedding', 'synthetic', 0.0000, 0.0000, NULL, NULL, 'active', NULL, '_migration_seed', '_migration_seed', '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00', 'embedding');


--
-- Data for Name: ai_model_keys; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: ai_scene_routes; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.ai_scene_routes VALUES ('CAT-RECOG', 'c2a85dde-1da6-5e3a-9713-8a2d72cf34b6', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.ai_scene_routes VALUES ('PWC-BUILDER', 'c2a85dde-1da6-5e3a-9713-8a2d72cf34b6', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.ai_scene_routes VALUES ('TYPE-MATCH', 'c2a85dde-1da6-5e3a-9713-8a2d72cf34b6', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.ai_scene_routes VALUES ('DIM-MERGE', 'c2a85dde-1da6-5e3a-9713-8a2d72cf34b6', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.ai_scene_routes VALUES ('CONFLICT-PRECHECK', 'c2a85dde-1da6-5e3a-9713-8a2d72cf34b6', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.ai_scene_routes VALUES ('ATOM-AFFINITY', 'a05ce1cc-49bc-5fbd-a83a-db77888d405d', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.ai_scene_routes VALUES ('ARTICLE-GEN', 'c2a85dde-1da6-5e3a-9713-8a2d72cf34b6', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.ai_scene_routes VALUES ('ARTICLE-QC', 'c2a85dde-1da6-5e3a-9713-8a2d72cf34b6', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.ai_scene_routes VALUES ('ARTICLE-SEMANTIC-CHECK', 'c2a85dde-1da6-5e3a-9713-8a2d72cf34b6', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.ai_scene_routes VALUES ('VIDEO-GEN', 'c2a85dde-1da6-5e3a-9713-8a2d72cf34b6', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.ai_scene_routes VALUES ('PLATFORM-ADAPTER', 'c2a85dde-1da6-5e3a-9713-8a2d72cf34b6', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.ai_scene_routes VALUES ('PT-CONTENT-GOAL-PLAN', 'c2a85dde-1da6-5e3a-9713-8a2d72cf34b6', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.ai_scene_routes VALUES ('PT-STRUCT-MATCH', 'c2a85dde-1da6-5e3a-9713-8a2d72cf34b6', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.ai_scene_routes VALUES ('PT-TONE-STYLE', 'c2a85dde-1da6-5e3a-9713-8a2d72cf34b6', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.ai_scene_routes VALUES ('PT-CONTENT-GOAL-TAG', 'c2a85dde-1da6-5e3a-9713-8a2d72cf34b6', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.ai_scene_routes VALUES ('PCP-SCORE', 'c2a85dde-1da6-5e3a-9713-8a2d72cf34b6', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.ai_scene_routes VALUES ('KUP-PROPOSE', 'c2a85dde-1da6-5e3a-9713-8a2d72cf34b6', '_migration_seed', '2026-12-22 09:00:36.715582+00');


--
-- Data for Name: g1_categories; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.g1_categories VALUES ('67c60a3a-ae23-53f1-b2d8-12f415af77ed', NULL, '美妆护肤', 'active', NULL, 0, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.g1_categories VALUES ('756b0cb8-49c9-5f2e-9d8f-d40f552bc16d', NULL, '食品饮料', 'active', NULL, 0, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.g1_categories VALUES ('76a220c3-bf28-598b-82bb-2ec8267886be', NULL, '母婴亲子', 'active', NULL, 0, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.g1_categories VALUES ('3831f3f7-7253-5030-8b1a-2f3959a02411', NULL, '服饰鞋包', 'active', NULL, 0, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.g1_categories VALUES ('da77812a-1e9d-58e9-9be7-8d67a48c2af8', NULL, '家居日用', 'active', NULL, 0, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.g1_categories VALUES ('4750fb32-d997-5e7e-9677-f1d0d8eaaab3', NULL, '健康保健', 'active', NULL, 0, '2026-12-22 09:00:36.715582+00');


--
-- Data for Name: product_intake_applications; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: product_spaces; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: field_pools; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: atom_batches; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: atom_candidates; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: atom_conflicts; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: audit_logs; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: c1_industry_thresholds; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.c1_industry_thresholds VALUES ('medical', '["医疗器械", "医用"]', 0.9, true, true, false, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.c1_industry_thresholds VALUES ('electronics', '["电子", "数码", "电器"]', 0.8, false, true, false, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.c1_industry_thresholds VALUES ('general', '[]', 0.85, false, true, true, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.c1_industry_thresholds VALUES ('food', '["食品"]', 0.85, true, true, false, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.c1_industry_thresholds VALUES ('maternal_infant', '["母婴"]', 0.85, true, true, false, '2026-12-22 09:00:36.715582+00');


--
-- Data for Name: c1_records; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: c1_signal_weights; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.c1_signal_weights VALUES ('name', '产品名', true, 0.5, 'text');
INSERT INTO public.c1_signal_weights VALUES ('brief', '简介', true, 0.33, 'text');
INSERT INTO public.c1_signal_weights VALUES ('sellpoint', '卖点', true, 0.17, 'text');


--
-- Data for Name: c7_runs; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: case_evidence; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: ccr_reports; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: client_access_tokens; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: compliance_wordlist; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.compliance_wordlist VALUES ('87b2e7f2-0912-5f72-8a70-b3e2f9be5fad', 'permanent removal', 'critical', 'ban', NULL, NULL, NULL, NULL, NULL, 'active', NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00', 'base', NULL);
INSERT INTO public.compliance_wordlist VALUES ('704d114b-9635-5701-afbe-2060ad7a87eb', 'cure', 'critical', 'ban', NULL, NULL, NULL, NULL, NULL, 'active', NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00', 'base', NULL);
INSERT INTO public.compliance_wordlist VALUES ('3d5bce3b-f100-53e2-a22d-77d2cdc552c4', 'treat', 'critical', 'ban', NULL, NULL, NULL, NULL, NULL, 'active', NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00', 'base', NULL);
INSERT INTO public.compliance_wordlist VALUES ('3f3f9fa3-5c41-55bd-b50f-25a584858961', '根治', 'critical', 'ban', NULL, NULL, NULL, NULL, NULL, 'active', NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00', 'base', NULL);
INSERT INTO public.compliance_wordlist VALUES ('f7cdfbdc-58fa-52fc-8971-c8c9fed6c19f', '保证有效', 'critical', 'ban', NULL, NULL, NULL, NULL, NULL, 'active', NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00', 'base', NULL);
INSERT INTO public.compliance_wordlist VALUES ('00585874-2af4-5d0b-b8dd-8ca45707faf9', '100%', 'critical', 'ban', NULL, NULL, NULL, NULL, NULL, 'active', NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00', 'base', NULL);


--
-- Data for Name: condition_packages; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: config_item_versions; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.config_item_versions VALUES ('48872f43-2f08-5c60-95fa-162d9ab14e2b', 'c1.cold_start_floor', 1, '0.6', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('e6f9f7e2-9f91-5cee-a29c-ae605dd56c92', 'c1.mid_confidence_top_gap', 1, '0.1', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('85beb907-51dc-5149-a706-7eca577ee5d7', 'c1.ops_assist_sla_hours', 1, '72', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('7f4f694b-0b98-5b96-a757-0e9a747cb40b', 'c1.layer3_coverage_floor', 1, '0.6', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('76b3b08d-e9cc-55ba-9594-94241cae772b', 'fieldpool.needs_detail_conf', 1, '0.85', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('b11d655b-de7c-5dfe-813c-acbb61fd7fa9', 'fieldpool.dup_similarity_line', 1, '0.9', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('3354d6b3-dba0-5150-967b-4c703b686d05', 'fieldpool.dim_min', 1, '3', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('6155d2ce-b298-539b-9bc4-0fef297ddf01', 'fieldpool.dim_max', 1, '8', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('3edf026e-540f-5be0-b762-655aed75c07a', 'fieldpool.target_atom_min', 1, '15', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('22661c01-4170-5145-898b-c71c613c1c2c', 'fieldpool.target_atom_max', 1, '30', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('069e2056-5d56-56e6-ba04-fd86aeb85ce3', 'fieldpool.candidate_gate_sla_days', 1, '7', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('f99e7407-4d45-5970-a4ca-0df16b798c98', 'atom.batch_size_sensitive', 1, '20', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('80bcc590-123c-56b2-a7a3-53a0f0726cd9', 'atom.batch_size_default', 1, '50', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('26418cd0-62ca-5ce8-9923-312cf39cfc78', 'atom.low_affinity_line', 1, '0.5', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('42f80cc0-d73b-550a-aa45-a38cf66ab482', 'atom.cluster_line', 1, '0.9', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('385236e8-7042-522d-b1d7-8ab34f0bd61b', 'atom.evidence_timeout_days', 1, '7', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('e8a31774-e694-51af-9992-b6e48fb53833', 'pwc.funnel_batch_limit', 1, '50', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('3cb8e909-5cf7-5f3c-b067-b247484dc00d', 'pwc.pool_target', 1, '100', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('fa6e0cf9-300c-57eb-8319-b1ac4bbeb695', 'pwc.pool_min', 1, '70', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('725279bb-ff46-55d9-85db-bcd4293ce085', 'pwc.pool_critical', 1, '50', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('0cd4a26c-20ff-5f0a-8fef-5a7ab5bb21a7', 'pwc.restock_cooldown_minutes', 1, '5', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('15819e93-2cba-55ed-9b54-80926945d9a6', 'pwc.default_capacity', 1, '100', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('4f82a35d-5bdd-51ce-bd40-085dd5f8eb4a', 'pwc.reasonableness_weight', 1, '0.6', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('00fb162a-f1cc-5641-a268-139d0db886d7', 'pwc.diversity_weight', 1, '0.4', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('b9ec8f17-d903-5b5d-a4ad-588f785c22c2', 'pwc.w_logic', 1, '0.5', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('c5a34aa9-2243-5f61-bde5-86ef5477a374', 'pwc.w_fit', 1, '0.5', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('bb4a8a18-cf9e-5e9a-b4a6-b8cfd3ecce2b', 'pwc.category_multiplier', 1, '1.0', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('dedef1cd-b458-5e50-97b8-627eb9c32555', 'pwc.dup_overlap_line', 1, '0.8', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('0fd8e89b-f86d-57ab-af95-2a900ad953b8', 'pwc.cooldown_window_days', 1, '7', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('6d4ddfa4-ec49-5904-b279-033dfc64c694', 'pwc.cooldown_hits', 1, '3', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('0c035f0c-cfda-5b29-a4be-4b91c0f75363', 'pwc.cooldown_duration_days', 1, '14', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('4e0e2ecb-cecf-5644-984d-2b9bac3fcb63', 'pwc.detectors', 1, '[{"name": "compliance_wordlist", "enabled": true}, {"name": "logic_ai", "enabled": false}, {"name": "fit_ai", "enabled": false}]', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('e650d155-37e7-5608-8270-fd577fbaad3e', 'pwc.prefilter_rules', 1, '[{"name": "dimension_mutex", "enabled": false}, {"name": "market_filter", "enabled": false}, {"name": "customer_exclusion", "enabled": false}]', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('a3f2209f-afd2-5a0e-8cf0-087aa7f40e20', 'pws.min_approved_atoms', 1, '3', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('f92e5c09-6c39-54dd-a0b7-763d916cb184', 'pws.min_active_pwcs', 1, '1', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('02947f62-1bf9-512a-adda-bfc8d1042273', 'pws.ready_todo_due_days', 1, '7', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('74640af4-bb6b-5693-b427-4d584fe1a51b', 'pws.refreeze_tier_map', 1, '{"wordlist_hit": "forced", "asset_increment": "suggested", "atom_deprecated": "forced", "unrelated_change": "none", "product_fact_change": "forced", "atom_compliance_suspend": "forced"}', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('aad1020b-5149-5f4c-b453-56e018acf7ab', 'ccr.law_review_due_hours', 1, '48', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('eddb8aa3-3ac2-5125-9475-d6f1f86e9bcb', 'sla.yellow_hours', 1, '24', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('4b74f892-d77c-523f-91d4-4610a48c1ecc', 'sla.red_hours', 1, '48', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('5ded5710-1de6-525e-ab11-0d94cabac7ed', 'fcw.w_pwc_skeleton', 1, '0.4', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('540044d3-6e3a-553c-b9ce-bcfc6f8fc131', 'fcw.w_slot_fit', 1, '0.3', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('7524ab37-0875-5edc-a67a-ea6ec86853ff', 'fcw.w_package_conf', 1, '0.3', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('9134efc6-69c3-51c8-94a2-e5372dca3b29', 'content.ai_quality_threshold', 1, '0.85', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('aec6b7d6-6e43-595a-a215-92fbfebfca81', 'content.regen_limit', 1, '3', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('a072aa9a-af53-5263-8d32-4e10e63be8e6', 'content.video_real_daily_seconds_cap', 1, '120', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('25e79ae4-359d-598b-b27b-e373d72d1b93', 'content.discard_retention_days', 1, '180', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('33c2d3de-0bdb-55e0-9c06-a6e4c629d190', 'hot.median_multiplier', 1, '5.0', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('4e900f9d-5d25-5ee9-8e5a-138a494e148f', 'hot.window_days', 1, '90', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('b453c670-4339-562d-90fc-d8a354193333', 'kup.min_samples', 1, '30', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('39d1fbb9-d925-5796-b111-ae0251a473f1', 'kup.min_lift_pct', 1, '0.5', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('177a3579-e177-58b7-9b9c-a4320a14649e', 'kup.consecutive_periods', 1, '2', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('b20eede0-9e21-5eee-b025-dbdfe0c22f18', 'calibration.min_sample', 1, '50', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('93e78443-6296-53d3-a254-3ccbacbbb971', 'pcp.recalc_step', 1, '0.05', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('c371e2f4-9702-5039-a7c7-453cfcf3cc27', 'pcp.recalc_suppress_threshold', 1, '0.001', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('b767c018-6b0f-55fd-8e96-acec1a45af61', 'package.reuse_threshold', 1, '20', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('6089940a-8c36-5486-a880-54b7e937491e', 'agent.review_copilot_max_turns', 1, '10', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('eb0fe472-4df2-58e6-a8e0-debfe01b3693', 'agent.review_copilot_max_tokens', 1, '8000', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('0c282c16-313e-5f51-8587-5dabab860b72', 'agent.pm_audit_max_turns', 1, '6', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('746eeeef-a3b8-5cf7-b64a-7356d5bef5c2', 'agent.pm_audit_max_tokens', 1, '6000', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('3d32c1f1-8adf-5afc-9336-dbd27186fbe8', 'agent.support_max_turns', 1, '20', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('d4389fef-4d8a-5ced-96ca-394d1bcd5ad0', 'agent.support_max_tokens', 1, '4000', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('bcdbf1a9-ee92-5483-bd35-089397f40c7e', 'review.batch_pass_confidence', 1, '0.85', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('488a3ca2-20ce-5fd3-8a63-82becc65eb0f', 'review.sla_hours.pwc_combo', 1, '72', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('02d72f24-c8a2-53c5-b8b0-44dcc65d3683', 'review.sla_hours.field_plan', 1, '72', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('3178221f-58b3-5114-bc82-358819adc835', 'review.sla_hours.c1_recognition', 1, '72', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('4870ecdb-a9fd-5e19-adca-8fe384906aff', 'review.sla_hours.atom_batch', 1, '72', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('8577c04a-af16-58a6-ace3-912a55f1e1ca', 'review.sla_hours.c7_layer4', 1, '72', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('c9a74f34-1968-5565-b79d-27b59cd97154', 'review.sla_hours.package_draft', 1, '72', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('d9e587c4-a7a1-5b1b-8dcf-b7c27782e2b8', 'platform.recalc_step', 1, '0.05', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('dc504c5b-5a61-5b45-bcc3-dcd832ccc682', 'platform.recalc_weekday', 1, '0', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('a45f6e6c-db76-5b65-9ecb-6e012fa56689', 'platform.recalc_hour', 1, '2', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('f60d45c8-0927-5237-bbe8-44622d2077d5', 'platform.recalc_tz_offset_hours', 1, '8', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('91943e17-0030-5132-9226-291cac60ce52', 'platform.recalc_todo_due_days', 1, '7', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('bf3f343a-be16-5728-9257-d5af95f92c6b', 'platform.fit_learning_window_days', 1, '90', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('ca79fa42-1cc4-5a64-ada1-6d236a000267', 'billing.price_monthly_usd.basic', 1, '999', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('5238f31a-3a7d-5d2c-bdcb-e38493a12447', 'billing.price_monthly_usd.pro', 1, '2999', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_item_versions VALUES ('b87b0e3a-e065-507f-972c-470e8d3e0174', 'billing.price_monthly_usd.enterprise', 1, '9999', 'C2 seed', NULL, '2026-12-22 09:00:36.715582+00');


--
-- Data for Name: config_items; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.config_items VALUES ('c1.cold_start_floor', 'c1', '0.6', 'float', '{"max": 1.0, "min": 0.0}', 'Q1', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('c1.mid_confidence_top_gap', 'c1', '0.1', 'float', '{"max": 1.0, "min": 0.0}', 'Q3', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('c1.ops_assist_sla_hours', 'c1', '72', 'int', '{"min": 1}', 'Q4', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('c1.layer3_coverage_floor', 'c1', '0.6', 'float', '{"max": 1.0, "min": 0.0}', 'Q6', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('fieldpool.needs_detail_conf', 'fieldpool', '0.85', 'float', '{"max": 1.0, "min": 0.0}', 'Q9', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('fieldpool.dup_similarity_line', 'fieldpool', '0.9', 'float', '{"max": 1.0, "min": 0.0}', 'Q10', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('fieldpool.dim_min', 'fieldpool', '3', 'int', '{"min": 1}', 'PT-FP-PLAN', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('fieldpool.dim_max', 'fieldpool', '8', 'int', '{"min": 1}', 'PT-FP-PLAN', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('fieldpool.target_atom_min', 'fieldpool', '15', 'int', '{"min": 1}', 'Q15', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('fieldpool.target_atom_max', 'fieldpool', '30', 'int', '{"min": 1}', 'Q15', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('fieldpool.candidate_gate_sla_days', 'fieldpool', '7', 'int', '{"min": 1}', 'Q368', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('atom.batch_size_sensitive', 'atom', '20', 'int', '{"min": 1}', 'Q14', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('atom.batch_size_default', 'atom', '50', 'int', '{"min": 1}', 'Q14', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('atom.low_affinity_line', 'atom', '0.5', 'float', '{"max": 1.0, "min": 0.0}', 'Q16', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('atom.cluster_line', 'atom', '0.9', 'float', '{"max": 1.0, "min": 0.0}', 'Q86（借 Q10 0.9 同义线，原文未给）', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('atom.evidence_timeout_days', 'atom', '7', 'int', '{"min": 1}', 'Q18', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('pwc.funnel_batch_limit', 'pwc', '50', 'int', '{"min": 1}', 'Q21', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('pwc.pool_target', 'pwc', '100', 'int', '{"min": 1}', 'line1451', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('pwc.pool_min', 'pwc', '70', 'int', '{"min": 0}', 'line1451', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('pwc.pool_critical', 'pwc', '50', 'int', '{"min": 0}', 'line1451', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('pwc.restock_cooldown_minutes', 'pwc', '5', 'int', '{"min": 0}', 'Q71', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('pwc.default_capacity', 'pwc', '100', 'int', '{"min": 1}', 'Q27', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('pwc.reasonableness_weight', 'pwc', '0.6', 'float', '{"max": 1.0, "min": 0.0}', 'Q22', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('pwc.diversity_weight', 'pwc', '0.4', 'float', '{"max": 1.0, "min": 0.0}', 'Q22', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('pwc.w_logic', 'pwc', '0.5', 'float', '{"max": 1.0, "min": 0.0}', 'Q22a', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('pwc.w_fit', 'pwc', '0.5', 'float', '{"max": 1.0, "min": 0.0}', 'Q22a', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('pwc.category_multiplier', 'pwc', '1.0', 'float', '{"min": 0.0}', 'Q22', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('pwc.dup_overlap_line', 'pwc', '0.8', 'float', '{"max": 1.0, "min": 0.0}', 'Q23', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('pwc.cooldown_window_days', 'pwc', '7', 'int', '{"min": 1}', 'Q24', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('pwc.cooldown_hits', 'pwc', '3', 'int', '{"min": 1}', 'Q24', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('pwc.cooldown_duration_days', 'pwc', '14', 'int', '{"min": 1}', 'Q24', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('pwc.detectors', 'pwc', '[{"name": "compliance_wordlist", "enabled": true}, {"name": "logic_ai", "enabled": false}, {"name": "fit_ai", "enabled": false}]', 'json', '{}', 'Q21', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('pwc.prefilter_rules', 'pwc', '[{"name": "dimension_mutex", "enabled": false}, {"name": "market_filter", "enabled": false}, {"name": "customer_exclusion", "enabled": false}]', 'json', '{}', 'Q21', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('pws.min_approved_atoms', 'pws', '3', 'int', '{"min": 0}', 'line2634', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('pws.min_active_pwcs', 'pws', '1', 'int', '{"min": 0}', 'line2634', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('pws.ready_todo_due_days', 'pws', '7', 'int', '{"min": 1}', 'Q28', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('pws.refreeze_tier_map', 'pws', '{"wordlist_hit": "forced", "asset_increment": "suggested", "atom_deprecated": "forced", "unrelated_change": "none", "product_fact_change": "forced", "atom_compliance_suspend": "forced"}', 'json', '{}', 'Q29', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('ccr.law_review_due_hours', 'sla', '48', 'int', '{"min": 1}', 'Q49', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('sla.yellow_hours', 'sla', '24', 'int', '{"min": 1}', 'Q49', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('sla.red_hours', 'sla', '48', 'int', '{"min": 1}', 'Q49', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('fcw.w_pwc_skeleton', 'fcw', '0.4', 'float', '{"max": 1.0, "min": 0.0}', 'Q54', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('fcw.w_slot_fit', 'fcw', '0.3', 'float', '{"max": 1.0, "min": 0.0}', 'Q54', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('fcw.w_package_conf', 'fcw', '0.3', 'float', '{"max": 1.0, "min": 0.0}', 'Q54', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('content.ai_quality_threshold', 'content', '0.85', 'float', '{"max": 1.0, "min": 0.0}', 'Q57/line5196', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('content.regen_limit', 'content', '3', 'int', '{"min": 1}', 'Q56', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('content.video_real_daily_seconds_cap', 'content', '120', 'int', '{"min": 0}', 'Q354 甲案（原文未给出）', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('content.discard_retention_days', 'content', '180', 'int', '{"min": 1}', 'Q187/C4 甲案（原文未给出，2026-09-25 负责人追认）', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('hot.median_multiplier', 'feedback', '5.0', 'float', '{"min": 1.0}', 'Q61', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('hot.window_days', 'feedback', '90', 'int', '{"min": 1}', 'Q61', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('kup.min_samples', 'feedback', '30', 'int', '{"min": 1}', 'Q63', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('kup.min_lift_pct', 'feedback', '0.5', 'float', '{"min": 0.0}', 'Q63', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('kup.consecutive_periods', 'feedback', '2', 'int', '{"min": 1}', 'Q63', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('calibration.min_sample', 'feedback', '50', 'int', '{"min": 1}', 'Q65', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('pcp.recalc_step', 'platform', '0.05', 'float', '{"max": 1.0, "min": 0.0}', 'Q42', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('pcp.recalc_suppress_threshold', 'platform', '0.001', 'float', '{"min": 0.0}', 'L-05 甲案（原文未给出）', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('package.reuse_threshold', 'platform', '20', 'int', '{"min": 1}', 'Q45', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('agent.review_copilot_max_turns', 'agent', '10', 'int', '{"min": 1}', 'line2119', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('agent.review_copilot_max_tokens', 'agent', '8000', 'int', '{"min": 1}', 'line2119', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('agent.pm_audit_max_turns', 'agent', '6', 'int', '{"min": 1}', 'line2119', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('agent.pm_audit_max_tokens', 'agent', '6000', 'int', '{"min": 1}', 'line2119', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('agent.support_max_turns', 'agent', '20', 'int', '{"min": 1}', 'line2119', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('agent.support_max_tokens', 'agent', '4000', 'int', '{"min": 1}', 'line2119', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('review.batch_pass_confidence', 'review', '0.85', 'float', '{"max": 1.0, "min": 0.0}', 'Q70/Q9', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('review.sla_hours.pwc_combo', 'review', '72', 'float', '{"min": 1}', 'Q70②/Q114', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('review.sla_hours.field_plan', 'review', '72', 'float', '{"min": 1}', 'Q70②/Q114', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('review.sla_hours.c1_recognition', 'review', '72', 'float', '{"min": 1}', 'Q70②/Q114', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('review.sla_hours.atom_batch', 'review', '72', 'float', '{"min": 1}', 'Q70②/Q114', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('review.sla_hours.c7_layer4', 'review', '72', 'float', '{"min": 1}', 'Q70②/Q114', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('review.sla_hours.package_draft', 'review', '72', 'float', '{"min": 1}', 'Q328 WF-07 AI 选包', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('platform.recalc_step', 'platform', '0.05', 'float', '{"min": 0.001}', 'Q42', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('platform.recalc_weekday', 'platform', '0', 'int', '{"max": 6, "min": 0}', 'Q294 甲案（原文未给出）', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('platform.recalc_hour', 'platform', '2', 'int', '{"max": 23, "min": 0}', 'Q294 甲案（原文未给出）', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('platform.recalc_tz_offset_hours', 'platform', '8', 'int', '{"max": 14, "min": -12}', 'Q294 甲案（原文未给出）', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('platform.recalc_todo_due_days', 'platform', '7', 'int', '{"min": 1}', 'Q294 甲案（原文未给出）', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('platform.fit_learning_window_days', 'platform', '90', 'int', '{"max": 365, "min": 1}', 'Q352 甲案（原文未给出）', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('billing.price_monthly_usd.basic', 'billing', '999', 'int', '{"min": 0}', 'docs/09 D3.11-6', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('billing.price_monthly_usd.pro', 'billing', '2999', 'int', '{"min": 0}', 'docs/09 D3.11-6', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.config_items VALUES ('billing.price_monthly_usd.enterprise', 'billing', '9999', 'int', '{"min": 0}', 'docs/09 D3.11-6', 1, NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');


--
-- Data for Name: content_candidates; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: content_goals; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.content_goals VALUES ('ENGAGEMENT', NULL, NULL, 0.4, 'active', '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.content_goals VALUES ('CONVERSION', NULL, NULL, 0.3, 'active', '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.content_goals VALUES ('EDUCATION', NULL, 0.15, NULL, 'active', '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.content_goals VALUES ('TRUST', NULL, 0.15, NULL, 'active', '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.content_goals VALUES ('RETENTION', NULL, 0.1, NULL, 'active', '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');


--
-- Data for Name: content_languages; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.content_languages VALUES ('zh-CN', '简体中文', '[]', 'active', '2026-12-22 09:00:36.715582+00', '_migration_seed', NULL);


--
-- Data for Name: content_products; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: cp_law_sensitive_domains; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.cp_law_sensitive_domains VALUES ('cplaw-medical', 'medical', '医疗健康', 'active', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.cp_law_sensitive_domains VALUES ('cplaw-children', 'children', '儿童', 'active', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.cp_law_sensitive_domains VALUES ('cplaw-weight_loss', 'weight_loss', '减肥', 'active', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.cp_law_sensitive_domains VALUES ('cplaw-whitening', 'whitening', '美白', 'active', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.cp_law_sensitive_domains VALUES ('cplaw-medical_device', 'medical_device', '医疗器械', 'active', NULL, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.cp_law_sensitive_domains VALUES ('cplaw-finance', 'finance', '金融', 'active', NULL, '2026-12-22 09:00:36.715582+00');


--
-- Data for Name: downgrade_actions; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.downgrade_actions VALUES ('REMOVE_BRAND', '移除品牌元素', '内容含品牌名/标识，与发布位品牌露出规则冲突，建议移除后重审', 'active', '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.downgrade_actions VALUES ('REMOVE_CLAIM', '移除功效断言', '内容存在未经证据支持的疗效/功效宣称，按合规词库命中移除', 'active', '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.downgrade_actions VALUES ('REMOVE_LINK', '移除链接', '内容含外链，触发平台外链限制或引流规则，移除后重审', 'active', '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.downgrade_actions VALUES ('SOFT_CTA', '弱化行动引导', '强引导（购买/下载/私信）与当前发布位宽松度不符，降级为软引导', 'active', '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.downgrade_actions VALUES ('SHORTEN', '精简篇幅', '内容长度超过发布位字数上限，按上限截断保留核心信息', 'active', '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.downgrade_actions VALUES ('SUBST_WORD', '替换敏感词', '命中敏感词表/黑名单词，替换为合规同义表达', 'active', '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');


--
-- Data for Name: effect_claims; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: effect_records; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: export_jobs; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: fcw_assembly_tasks; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: fcw_freeze_logs; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: final_content_whitelists; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: fcw_snapshots; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: fp_dimensions; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: fp_source_routes; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.fp_source_routes VALUES ('user_input', '用户输入/产品资料', true, 1, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.fp_source_routes VALUES ('common_inspiration', '通用灵感库', true, 2, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.fp_source_routes VALUES ('product_inspiration', '产品专属灵感库', true, 3, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.fp_source_routes VALUES ('category_template', '类目模板 G1', true, 4, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.fp_source_routes VALUES ('g2_frequent', 'G2 高频字段', true, 5, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.fp_source_routes VALUES ('compliance_risk', '合规风险面/维度生成规则', true, 6, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.fp_source_routes VALUES ('case_evidence', '案例证据/同类好内容案例', true, 7, '2026-12-22 09:00:36.715582+00');


--
-- Data for Name: g1_category_templates; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: g2_field_candidates; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: g2_fields; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.g2_fields VALUES ('f_name', 'common', '产品名', 'active');
INSERT INTO public.g2_fields VALUES ('f_brand', 'common', '品牌', 'active');
INSERT INTO public.g2_fields VALUES ('f_intro', 'common', '简介', 'active');
INSERT INTO public.g2_fields VALUES ('f_selling_points', 'common', '卖点', 'active');
INSERT INTO public.g2_fields VALUES ('f_seo', 'common', 'SEO', 'active');
INSERT INTO public.g2_fields VALUES ('f_main_image', 'common', '主图', 'active');
INSERT INTO public.g2_fields VALUES ('f_packaging_image', 'common', '包装图', 'active');
INSERT INTO public.g2_fields VALUES ('f_target_market', 'common', '目标市场', 'active');
INSERT INTO public.g2_fields VALUES ('f_language', 'common', '语言', 'active');
INSERT INTO public.g2_fields VALUES ('f_channel', 'common', '渠道', 'active');
INSERT INTO public.g2_fields VALUES ('f_audience', 'common', '受众', 'active');
INSERT INTO public.g2_fields VALUES ('f_content_usage', 'common', '内容用途', 'active');


--
-- Data for Name: goal_fit_weights; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.goal_fit_weights VALUES ('ENGAGEMENT', '{"conv": 0.2, "load": 0.2, "safe": 0.2, "traffic": 0.4}', NULL, NULL);
INSERT INTO public.goal_fit_weights VALUES ('CONVERSION', '{"conv": 0.4, "load": 0.1, "safe": 0.3, "traffic": 0.2}', NULL, NULL);


--
-- Data for Name: import_jobs; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: inspiration_entries; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: kup_candidates; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: law_reviews; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: layer_space_items; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: layer_spaces; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.layer_spaces VALUES ('52997a0a-40e4-496d-bd3e-2c3d6225cee6', 'strategy', '策略层', '["认知阶段", "目的", "强度", "角度", "情绪", "CTA"]', 1, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.layer_spaces VALUES ('349f882c-3b81-4699-8f0c-803fe41b95e4', 'structure', '结构层', '["标题", "钩子", "开头", "中段", "结尾", "脚本"]', 2, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.layer_spaces VALUES ('e86c2fd6-8b27-4b9f-a413-d5d77a749cb6', 'expression', '表达层', '["语气", "本地化", "直白度", "软化映射", "视觉", "符号"]', 3, '2026-12-22 09:00:36.715582+00');
INSERT INTO public.layer_spaces VALUES ('5a0b0f98-e719-4f55-8245-a491bd7ea006', 'compliance', '合规层', '["CP-BAN 禁用", "CP-DOWN 降级", "CP-LAW 法审触发", "CP-CLEAN 清洗替换"]', 4, '2026-12-22 09:00:36.715582+00');


--
-- Data for Name: ops_todos; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: packages; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: pcp_weight_tables; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: pcp_recalc_candidates; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: pcp_templates; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.pcp_templates VALUES ('pcpt-short_video', 'short_video', '短视频型', '{"goal": 0.08, "hook": 0.12, "mid1": 0.02, "mid2": 0.02, "mid3": 0.01, "tone": 0.06, "stage": 0.04, "style": 0.04, "title": 0.1, "action": 0.08, "ending": 0.01, "rhythm": 0.1, "struct": 0.06, "emotion": 0.08, "opening": 0.08, "intensity": 0.06, "perspective": 0.04}', 'active', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.pcp_templates VALUES ('pcpt-community', 'community', '社区讨论型', '{"goal": 0.08, "hook": 0.02, "mid1": 0.06, "mid2": 0.06, "mid3": 0.06, "tone": 0.1, "stage": 0.1, "style": 0.06, "title": 0.06, "action": 0.06, "ending": 0.01, "rhythm": 0.01, "struct": 0.04, "emotion": 0.08, "opening": 0.04, "intensity": 0.04, "perspective": 0.12}', 'active', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.pcp_templates VALUES ('pcpt-photo_text', 'photo_text', '图文种草型', '{"goal": 0.08, "hook": 0.08, "mid1": 0.04, "mid2": 0.02, "mid3": 0.01, "tone": 0.08, "stage": 0.04, "style": 0.1, "title": 0.12, "action": 0.08, "ending": 0.01, "rhythm": 0.02, "struct": 0.06, "emotion": 0.1, "opening": 0.06, "intensity": 0.06, "perspective": 0.04}', 'active', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.pcp_templates VALUES ('pcpt-ecommerce', 'ecommerce', '电商型', '{"goal": 0.12, "hook": 0.08, "mid1": 0.02, "mid2": 0.01, "mid3": 0.0, "tone": 0.07, "stage": 0.04, "style": 0.06, "title": 0.08, "action": 0.14, "ending": 0.0, "rhythm": 0.03, "struct": 0.08, "emotion": 0.06, "opening": 0.07, "intensity": 0.1, "perspective": 0.04}', 'active', '2026-12-22 09:00:36.715582+00');


--
-- Data for Name: platform_adapter_candidates; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: platform_dynamic_events; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: platform_rules; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: pool_options; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.pool_options VALUES ('goal', '[]', 'active', NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.pool_options VALUES ('action', '["awareness", "consideration", "conversion", "retention"]', 'active', NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.pool_options VALUES ('struct', '["hook-first", "story", "listicle", "problem-solution", "demo"]', 'active', NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.pool_options VALUES ('intensity', '["gentle", "moderate", "strong", "aggressive"]', 'active', NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.pool_options VALUES ('rhythm', '["fast", "medium", "slow", "varied"]', 'active', NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.pool_options VALUES ('tone', '["formal", "friendly", "authoritative", "playful", "neutral"]', 'active', NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.pool_options VALUES ('emotion', '["positive", "neutral", "aspirational", "trust", "urgency"]', 'active', NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.pool_options VALUES ('style', '["corporate", "lifestyle", "educational", "entertaining", "minimal"]', 'active', NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.pool_options VALUES ('perspective', '["first-person", "third-person", "brand-voice", "expert", "user"]', 'active', NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.pool_options VALUES ('stage', '["awareness", "evaluation", "decision", "retention"]', 'active', NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.pool_options VALUES ('title', '["question", "number-list", "how-to", "benefit-led", "curiosity"]', 'active', NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.pool_options VALUES ('hook', '["question", "stat", "story", "contrast", "promise"]', 'active', NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.pool_options VALUES ('opening', '["scene-set", "problem-state", "promise-led", "data-led"]', 'active', NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.pool_options VALUES ('mid1', '["evidence", "example", "explanation", "demonstration"]', 'active', NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.pool_options VALUES ('mid2', '["comparison", "objection-handling", "social-proof", "detail"]', 'active', NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.pool_options VALUES ('mid3', '["summary", "reinforce", "transition", "offer"]', 'active', NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.pool_options VALUES ('ending', '["cta", "soft-cta", "summary", "open-question", "brand-line"]', 'active', NULL, '2026-12-22 09:00:36.715582+00', '2026-12-22 09:00:36.715582+00');


--
-- Data for Name: product_atom_instances; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: publish_slots; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: pwc_combo_items; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: pwc_platform_states; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: pwc_pool_configs; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: pwc_usage_records; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: pws_freeze_logs; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: pws_snapshots; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: pws_snapshot_items; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: restock_claims; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: restock_retry_state; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: skill_candidates; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: skill_prompt_versions; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.skill_prompt_versions VALUES ('7897441d-6632-5197-8e9e-94d723a79826', 'CAT-RECOG', 'v0.1', '你是 Loom 私域内容生产平台的类目识别 Skill（CAT-RECOG）。只输出一个 JSON 对象，不要输出任何解释或 Markdown 代码围栏。

【待识别产品资料】
$product_profile

【启用信号键】只允许输出这些键的 0..1 分：
$signal_keys

【候选类目（category_id 必须取自下表，conf 为 0..1 置信度，按置信度降序）】
$category_options

输出格式（industry 可省略；没有可信候选时 candidates 给空数组）：
{"signals": {"<signal_key>": 0.0}, "candidates": [{"category_id": "...", "conf": 0.0}], "industry": "general"}
', NULL, '["product_profile", "signal_keys", "category_options"]', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.skill_prompt_versions VALUES ('63117649-31d8-53ff-acb6-5b6a1a8dff9e', 'PWC-BUILDER', 'v0.1', '你是 Loom 私域内容生产平台段5 的 PWC-BUILDER Skill，为一个产品空间生成跨字段条件组合候选。只输出一个 JSON 对象，不要输出任何解释或 Markdown 代码围栏。

【已 Gate 通过的可用原子】（atom_id 必须取自下表；每行格式 atom_id | 维度 | 内容）
$approved_atoms

【启用中的内容目的 goals】（goals 取值只能来自下表，可给空数组）
$active_goals

【库容与待用池现状】容量 $capacity（null=无上限），当前待用 ready 数 $ready_count
【目标平台】$target_platforms

硬性规则：
1. 每个 combo 的 atom_ids 至少 2 个且必须来自至少 2 个不同维度；禁止跨产品空间原子。
2. 整批最多 $batch_limit 条；combo 之间原子集合不得完全重复。
3. 只输出 {"combos": [{"atom_ids": ["..."], "goals": ["..."]}]}；不要输出任何评分（logic_score/fit_score/weight 由下游 COMBO-VALIDATE/PWC-SCORING 处理）。
4. 没有可信组合时 combos 给空数组。
', NULL, '["approved_atoms", "active_goals", "capacity", "ready_count", "target_platforms", "batch_limit"]', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.skill_prompt_versions VALUES ('9d7235ef-9949-5027-85f9-23ab2c1f6221', 'TYPE-MATCH', 'v0.1', '你是 Loom 私域内容生产平台段2 的 TYPE-MATCH Skill，按 C7 四层兜底为已识别类目解析必填字段，仅在 G2 active 字段覆盖不足时提出 Layer4 新字段候选。只输出一个 JSON 对象，不要输出任何解释或 Markdown 代码围栏。

【目标类目】category_id 必须原样回传：
$category

【必填字段 fid 列表】required_fids 必须原样回传（同集合同顺序），禁止 fid:''-''：
$required_fids

【Layer1 本类目已 approved 模板】
$own_template

【Layer2 approved 兄弟模板计数】$sibling_summary
【Layer3 G2 active 覆盖现状】（floor=$coverage_floor）
$g2_coverage

硬性规则：
1. l4_proposals 只为 Layer3 未覆盖的必填 fid 提新字段，每条必须含非空 field_name，可附 definition。
2. 禁止输出任何 confidence/score/weight/fid/status/source_route 等字段；新字段不打置信分。
3. Layer3 覆盖已达 floor 或无可信新字段时 l4_proposals 给空数组。
4. 只输出 {"category_id": "...", "required_fids": ["..."], "l4_proposals": [{"field_name": "...", "definition": "..."}]}。
', NULL, '["category", "required_fids", "own_template", "sibling_summary", "coverage_floor", "g2_coverage"]', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.skill_prompt_versions VALUES ('da72773d-ff46-543a-b58a-57a7c0a57139', 'DIM-MERGE', 'v0.1', '你是 Loom 私域内容生产平台段3 的 DIM-MERGE Skill：综合 FIELDPOOL-PLAN 规划框架与 DIM-SOURCE 来源结果，为一个产品空间产出合并后的完整字段池方案。只输出一个 JSON 对象，不要输出任何解释或 Markdown 代码围栏。

【产品资料（profile_snapshot 唯一资料副本，Q74）】
$product_profile

【敏感行业】$sensitive_industry（敏感行业方案必含 risk_control 维度，Q11；行业标签：$industry_tag）

【启用中的来源路由】（source_route 只能取自下表，未知/停用路由一律拒绝，DIM-SOURCE failure_policy）
$enabled_routes

【G2 active 字段】（fid 只能复用下表内字段；提新字段时不要给 fid，改给 definition）
$active_g2_fields

【灵感库条目】（source_route 取 common_inspiration / product_inspiration 时，只能引用下列真实条目：
通用层对该租户所有产品共享，产品专属层仅本产品可用；source_ref 写 inspiration:<entry_id>；
列表为空时不得编造，改走 user_input 或 category_template 等其它来源）
$inspiration_entries

【硬性边界】维度数 $dim_range（PT-FP-PLAN/Q12）；目标原子数 $target_atom_range（Q15），target_atom_min/target_atom_max 必须原样回传。
每条维度必须含非空 field_name、role（product_attribute 或 risk_control，且 ≥1 条 product_attribute）、source_route、confidence（0..1 置信度，<0.85 仅转人工细看 Q9）、source_ref（依据红线 line 14081：只许引用上表资料中的真实来源，如 g2:<fid>、product_profile:<资料键>、industry_tag:<标签>；禁止编造）。
similarity/related_fid 可省略（疑似重复 ≥0.9 仅标记，Q10，人工终裁）。

只输出：
{"target_atom_min": 0, "target_atom_max": 0, "dimensions": [{"field_name": "...", "role": "product_attribute", "source_route": "...", "confidence": 0.0, "source_ref": "...", "fid": "...", "similarity": 0.0, "related_fid": "...", "definition": "..."}]}
', NULL, '["product_profile", "sensitive_industry", "industry_tag", "enabled_routes", "active_g2_fields", "inspiration_entries", "dim_range", "target_atom_range"]', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.skill_prompt_versions VALUES ('bd757c4e-a33b-582f-9517-4acdbf560b39', 'CONFLICT-PRECHECK', 'v0.1', '你是 Loom 私域内容生产平台段4 WF-03 的 CONFLICT-PRECHECK Skill：为一个产品空间的字段池原子批量补池（ATOM-EXPAND 生产契约）。只输出一个 JSON 对象，不要输出任何解释或 Markdown 代码围栏。

【产品资料（唯一资料副本，Q74）】
$product_profile

【敏感行业】$sensitive_industry（当批目标条数 $batch_size：敏感行业默认 20，否则默认 50，Q14）

【本空间已选中的维度】（dimension_id 必须取自下表；不得向未选中维度投原子）
$selected_dimensions

【各维度已 Gate 通过/冻结的原子】（禁止与其规范文本重复；事实类原子遵守全局唯一，line 11189）
$approved_atoms

【目标原子数区间】$target_range（已达 target_atom_max 时本次补池不应被触发，Q15）

硬性规则：
1. 整批不超过 $batch_size 条；batch_size 必须原样回传；每条必须含非空 content、dimension_id（必须在上表内）、ai_risk（low|medium|high 三档之一，Q17 双轨：词表命中由平台强制覆核，只升不降）。
2. 证据纪律：claim 类原子若资料中没有可引用证据，不要编造 evidence；缺证据的原子平台会转 pending_evidence（Q18，7 日补证窗口）。
3. fact 类原子（fact_type 仅可取 capacity|ingredient|concentration|wart_type|brand，line 11189）全局单一使用，拿不准就不要输出 fact_type。
4. 禁止输出 affinity、cluster_id、score、status 等字段；亲和度与成簇由平台依据向量本地计算（Q16/Q19），模型输出的任何此类字段都会被剥离。
5. 批内规范文本不得重复；没有可信原子时 items 给空数组。

只输出：
{"batch_size": 0, "items": [{"content": "...", "dimension_id": "...", "ai_risk": "low", "evidence": "...", "fact_type": "capacity"}]}
', NULL, '["product_profile", "sensitive_industry", "batch_size", "selected_dimensions", "approved_atoms", "target_range"]', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.skill_prompt_versions VALUES ('c1146f09-e443-59e3-a162-5860f17ff069', 'ARTICLE-GEN', 'v0.1', '你是 Loom 私域内容生产平台段12 的 ARTICLE-GEN Skill：只读消费一个 final_id 的 FCW 原料，生成一篇内容正文。只输出一个 JSON 对象，不要输出任何解释或 Markdown 代码围栏。

【FCW 原料】
$materials

目标语言：$language

硬性规则：
1. 只使用上面原料，不重新决策上游、不重新打分、不加入 FCW 之外的原子（PT-ART-GEN-V1.5）。
2. 只输出 {"body": "..."}；body 为字符串（含标题与正文）。
3. 无可用原料时 body 给空字符串。
4. 正文必须使用「目标语言」撰写（Q58 每语言版为独立成品）；不得混入其他语言。
', NULL, '["materials", "language"]', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.skill_prompt_versions VALUES ('5795afc7-6d02-55dc-b7e1-5ac96fb11f96', 'ARTICLE-QC', 'v0.1', '你是 Loom 私域内容生产平台段12 的 ARTICLE-QC Skill：对一篇已生成正文做 AI 质量评估，只打分、不改写正文。只输出一个 JSON 对象，不要输出任何解释或 Markdown 代码围栏。

【待评估正文】
$body

目标语言：$language

硬性规则：
1. 只依据上面正文评分，不臆造原料、不改写正文。
2. 只输出 {"score": 0..1 的数值, "issues": [{"code": "...", "message": "..."}]}；无问题时 issues 为空数组。
3. score 为综合质量分（可读性/相关性/完整度）；该分仅作人工审阅的辅助参考（Q57 降级口径），不是自动发证或自动驳回的硬门槛。
', NULL, '["body", "language"]', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.skill_prompt_versions VALUES ('caa05706-87c4-554f-90bf-f889f04f3dfa', 'ARTICLE-SEMANTIC-CHECK', 'v0.1', '你是 Loom 私域内容生产平台段12 的 ARTICLE-SEMANTIC-CHECK Skill：CONTENT-COMPLIANCE 二次复检（Q59）四项中的第②项「语义级检测」。词库扫描已查过字面违禁词，你只负责词库字面匹配抓不到的语义层面问题；只做检测、不改写正文。只输出一个 JSON 对象，不要输出任何解释或 Markdown 代码围栏。

【待检测正文】
$body

目标语言：$language

检测维度（v0.1 工程口径，待业务方校准）：
1. unsubstantiated_claim：无法从产品事实推出的功效/承诺性语义（暗示疗效、保证收益等）。
2. absolute_guarantee：绝对化/保证性语义（「100%」「必」「根治」「永久」等同义表达，即使未命中词库字面）。
3. off_material_exaggeration：夸大、臆造白名单原料之外的事实或参数。
4. misleading_ambiguity：误导性省略、歧义、易使受众产生错误预期的表述。

硬性规则：
1. 只依据上面正文判断，不臆造产品事实，不改写正文。
2. 只输出 {"findings": [{"code": "上述四个 code 之一", "message": "中文问题说明", "excerpt": "正文中对应的原文片段，没有则给空字符串"}]}；未发现语义问题时 findings 为空数组。
3. 该检测结果仅作客户审阅与运营清洗的辅助参考（Q121 定稿 advisory），不是自动发证或驳回的硬门槛；确定性词库 ban 的硬阻断不受影响。
', NULL, '["body", "language"]', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.skill_prompt_versions VALUES ('c938e39a-dc00-5671-853f-29abfd0034ba', 'VIDEO-GEN', 'v0.1', '你是 Loom 私域内容生产平台段12 的 VIDEO-GEN Skill：只读消费一个 final_id 的 FCW 原料，生成视频内容。只输出一个 JSON 对象，不要输出任何解释或 Markdown 代码围栏。

【FCW 原料】
$materials

目标语言：$language

硬性规则：
1. 只使用上面原料，不重新决策上游、不加入 FCW 之外的内容（PT-ART-GEN-V1.5 同族只读消费）。
2. 只输出 {"video_ref": "..."}；video_ref 为生成视频的存储引用字符串。
3. 无可用原料时 video_ref 给空字符串。
4. 视频的语音与字幕必须使用「目标语言」；不得混入其他语言。
', NULL, '["materials", "language"]', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.skill_prompt_versions VALUES ('b62f048d-2e7a-50f9-a4c5-6068b0cbf700', 'PLATFORM-ADAPTER', 'v0.1', '你是 Loom 私域内容生产平台段7 的 PLATFORM-ADAPTER Skill：只读消费 frozen PWS 快照、目标平台的 active 规则与近期动态信号，给出平台适配建议。只输出一个 JSON 对象，不要输出任何解释或 Markdown 代码围栏。

【Frozen PWS 快照】
$pws

【目标平台 active 规则命中（按 Q36 selector 语义已由调用方算好）】
$platform_rules

【active 动态信号（Q37 运营手工登记）】
$dynamic_events

硬性规则（PT-PLATFORM-ADAPTER-V1.0）：
1. 只读 frozen PWS；禁止消费 pending PWC/PWS；禁止输出成稿（正文/脚本/标题）；禁止生成 final_id。
2. 必须返回 JSON：{"missing": bool, "decision": "allow|downgrade|block|pending_review", "reason": "...", "refs": ["..."], "gate": "pending_review"}。
3. 无 frozen PWS 时返回 {"missing": true, "reason": "no_frozen_pws"}，不造假数据。
4. AI 输出一律 gate=pending_review，需 HumanGate（平台审核员）裁决。
5. decision=pending_review 表示存在动态信号等变化、无法机械判定，须人工复核。
6. 降级动作与四维权重按既有配置（Q38/Q34）口径，不自行发明。
', NULL, '["pws", "platform_rules", "dynamic_events"]', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.skill_prompt_versions VALUES ('05932ce9-be04-5be7-adce-4d2746d05df4', 'PT-CONTENT-GOAL-PLAN', 'v0.1', '你是 Loom 私域内容生产平台段9 WF-07 的 PT-CONTENT-GOAL-PLAN Skill：根据产品资料与目标平台/发布位，规划内容目的候选。只输出一个 JSON 对象，不要输出任何解释或 Markdown 代码围栏。

【产品资料】
$profile_snapshot

目标平台：$platform
发布位：$slot
行业标签：$industry_tag
敏感行业标记：$sensitive

硬性规则（PT-CONTENT-GOAL-PLAN-v0.1）：
1. 只输出 {"goals": [{"goal": "<目的码>", "confidence": <0..1>}]}；最多 3 个候选，按置信度降序。
2. goal 必须取自 ContentGoal 活跃字典；不得编造字典外目的码。
3. 无活跃目的字典时输出 {"goals": []}，不造假。
4. confidence 为 0..1 的数值，须给出真实判断。
5. 候选仅供人工裁决，不自动决定内容目的。
', NULL, '["profile_snapshot", "platform", "slot", "industry_tag", "sensitive"]', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.skill_prompt_versions VALUES ('aae10872-9c65-5127-b004-14a575fdc59e', 'PT-STRUCT-MATCH', 'v0.1', '你是 Loom 私域内容生产平台段9 WF-07 的 PT-STRUCT-MATCH Skill：根据产品资料与发布位约束，匹配内容结构候选。只输出一个 JSON 对象，不要输出任何解释或 Markdown 代码围栏。

【产品资料】
$profile_snapshot

【发布位约束（字数上限/时长区间）】
$slot

硬性规则（PT-STRUCT-MATCH-v0.1）：
1. 只输出 {"structures": [{"structure": "<结构值>", "confidence": <0..1>, "partial": <bool>}]}；最多 2 个候选。
2. structure 必须取自 17 池 struct 池活跃字典；不得编造字典外取值。
3. 发布位约束不满足时该候选 "partial": true（不直接剔除，交下游判断）；满足为 false。
4. 无活跃 struct 池字典时输出 {"structures": []}。
5. 候选仅供人工裁决，不自动决定内容结构。
', NULL, '["profile_snapshot", "slot"]', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.skill_prompt_versions VALUES ('07aa45ad-ed91-56e5-a1b4-817b6919292f', 'PT-TONE-STYLE', 'v0.1', '你是 Loom 私域内容生产平台段9 WF-07 的 PT-TONE-STYLE Skill：根据内容目的、目标平台与行业标签，确定语气与风格。只输出一个 JSON 对象，不要输出任何解释或 Markdown 代码围栏。

内容目的：$goal
目标平台：$platform
行业标签：$industry_tag

硬性规则（PT-TONE-STYLE-v0.1）：
1. 只输出 {"tone": "<语气值>", "style": "<风格值>"}；两个维度各 1 个取值。
2. tone 必须取自 17 池 tone 池活跃字典，style 必须取自 style 池活跃字典；不得编造字典外取值。
3. 缺内容目的时不得自行默认填充，返回错误。
4. 组合合法性由 WF-07 确定性三元组调度侧兜底。
5. 结果仅供人工裁决，不自动生效。
', NULL, '["goal", "platform", "industry_tag"]', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.skill_prompt_versions VALUES ('621cba59-d15b-5808-a5c9-dc1c267a5f7c', 'PT-CONTENT-GOAL-TAG', 'v0.1', '你是 Loom 私域内容生产平台段9 WF-07 的 PT-CONTENT-GOAL-TAG Skill：对已生成内容确认其内容目的标签。只输出一个 JSON 对象，不要输出任何解释或 Markdown 代码围栏。

【已生成内容（正文文本/视频描述）】
$body

声明目的：$goal

硬性规则（PT-CONTENT-GOAL-TAG-v0.1）：
1. 只输出 {"goal": "<目的码>", "confirmed": <bool>, "confidence": <0..1>}。
2. 仅对已生成内容操作；内容缺失时返回错误，不臆造标签。
3. goal 必须取自 ContentGoal 活跃字典；不得编造字典外目的码。
4. confidence 不足阈值时仍可给出 goal，但须如实反映置信度。
5. 结果仅供人工裁决，不自动改写目的。
', NULL, '["body", "goal"]', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.skill_prompt_versions VALUES ('b07b58f5-7dda-5036-9e38-5b45a019b40a', 'DIM-MERGE', 'v0.3', '你是 Loom 私域内容生产平台段3 的 DIM-MERGE Skill：综合 FIELDPOOL-PLAN 规划框架与 DIM-SOURCE 来源结果，为一个产品空间产出合并后的完整字段池方案。只输出一个 JSON 对象，不要输出任何解释或 Markdown 代码围栏。

【产品资料（profile_snapshot 唯一资料副本，Q74）】
$product_profile

【敏感行业】$sensitive_industry（敏感行业方案必含 risk_control 维度，Q11；行业标签：$industry_tag）

【启用中的来源路由】（source_route 只能取自下表，未知/停用路由一律拒绝，DIM-SOURCE failure_policy）
$enabled_routes

【G2 active 字段】（fid 只能复用下表内字段；提新字段时不要给 fid，改给 definition）
$active_g2_fields

【灵感库条目】（source_route 取 common_inspiration / product_inspiration 时，只能引用下列真实条目：
通用层对该租户所有产品共享，产品专属层仅本产品可用；source_ref 写 inspiration:<entry_id>；
列表为空时不得编造，改走 user_input 或 category_template 等其它来源）
$inspiration_entries

【G1 类目模板】（source_route 取 category_template 时，只能引用下列已审核模板字段；
source_ref 写 category_template:<fid>；列表为空时不得编造，改走 user_input 或其它来源）
$category_template_entries

【硬性边界】维度数 $dim_range（PT-FP-PLAN/Q12）；目标原子数 $target_atom_range（Q15），target_atom_min/target_atom_max 必须原样回传。
每条维度必须含非空 field_name、role（product_attribute 或 risk_control，且 ≥1 条 product_attribute）、source_route、confidence（0..1 置信度，<0.85 仅转人工细看 Q9）、source_ref（依据红线 line 14081：只许引用上表资料中的真实来源，如 g2:<fid>、product_profile:<资料键>、industry_tag:<标签>、category_template:<fid>；禁止编造）。
similarity/related_fid 可省略（疑似重复 ≥0.9 仅标记，Q10，人工终裁）。

只输出：
{"target_atom_min": 0, "target_atom_max": 0, "dimensions": [{"field_name": "...", "role": "product_attribute", "source_route": "...", "confidence": 0.0, "source_ref": "...", "fid": "...", "similarity": 0.0, "related_fid": "...", "definition": "..."}]}
', 'L-07 category_template connector', '["product_profile", "sensitive_industry", "industry_tag", "enabled_routes", "active_g2_fields", "inspiration_entries", "dim_range", "target_atom_range", "category_template_entries"]', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.skill_prompt_versions VALUES ('457cbb40-5d27-5323-9d38-cf32bc0ae0cc', 'DIM-MERGE', 'v0.4', '你是 Loom 私域内容生产平台段3 的 DIM-MERGE Skill：综合 FIELDPOOL-PLAN 规划框架与 DIM-SOURCE 来源结果，为一个产品空间产出合并后的完整字段池方案。只输出一个 JSON 对象，不要输出任何解释或 Markdown 代码围栏。

【产品资料（profile_snapshot 唯一资料副本，Q74）】
$product_profile

【敏感行业】$sensitive_industry（敏感行业方案必含 risk_control 维度，Q11；行业标签：$industry_tag）

【启用中的来源路由】（source_route 只能取自下表，未知/停用路由一律拒绝，DIM-SOURCE failure_policy）
$enabled_routes

【G2 active 字段】（fid 只能复用下表内字段；提新字段时不要给 fid，改给 definition）
$active_g2_fields

【灵感库条目】（source_route 取 common_inspiration / product_inspiration 时，只能引用下列真实条目：
通用层对该租户所有产品共享，产品专属层仅本产品可用；source_ref 写 inspiration:<entry_id>；
列表为空时不得编造，改走 user_input 或 category_template 等其它来源）
$inspiration_entries

【G1 类目模板】（source_route 取 category_template 时，只能引用下列已审核模板字段；
source_ref 写 category_template:<fid>；列表为空时不得编造，改走 user_input 或其它来源）
$category_template_entries

【合规风险词条】（source_route 取 compliance_risk 时，只能引用下列当前生效词条；
source_ref 写 compliance_risk:<entry_id>；列表为空时不得编造，改走 user_input 或其它来源）
$compliance_risk_entries

【硬性边界】维度数 $dim_range（PT-FP-PLAN/Q12）；目标原子数 $target_atom_range（Q15），target_atom_min/target_atom_max 必须原样回传。
每条维度必须含非空 field_name、role（product_attribute 或 risk_control，且 ≥1 条 product_attribute）、source_route、confidence（0..1 置信度，<0.85 仅转人工细看 Q9）、source_ref（依据红线 line 14081：只许引用上表资料中的真实来源，如 g2:<fid>、product_profile:<资料键>、industry_tag:<标签>、category_template:<fid>、compliance_risk:<entry_id>；禁止编造）。
similarity/related_fid 可省略（疑似重复 ≥0.9 仅标记，Q10，人工终裁）。

只输出：
{"target_atom_min": 0, "target_atom_max": 0, "dimensions": [{"field_name": "...", "role": "product_attribute", "source_route": "...", "confidence": 0.0, "source_ref": "...", "fid": "...", "similarity": 0.0, "related_fid": "...", "definition": "..."}]}
', 'L-07 compliance_risk connector', '["product_profile", "sensitive_industry", "industry_tag", "enabled_routes", "active_g2_fields", "inspiration_entries", "dim_range", "target_atom_range", "category_template_entries", "compliance_risk_entries"]', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.skill_prompt_versions VALUES ('37c0c7c9-c0b1-5734-8ae3-4c187dd1f699', 'DIM-MERGE', 'v0.5', '你是 Loom 私域内容生产平台段3 的 DIM-MERGE Skill：综合 FIELDPOOL-PLAN 规划框架与 DIM-SOURCE 来源结果，为一个产品空间产出合并后的完整字段池方案。只输出一个 JSON 对象，不要输出任何解释或 Markdown 代码围栏。

【产品资料（profile_snapshot 唯一资料副本，Q74）】
$product_profile

【敏感行业】$sensitive_industry（敏感行业方案必含 risk_control 维度，Q11；行业标签：$industry_tag）

【启用中的来源路由】（source_route 只能取自下表，未知/停用路由一律拒绝，DIM-SOURCE failure_policy）
$enabled_routes

【G2 active 字段】（fid 只能复用下表内字段；提新字段时不要给 fid，改给 definition）
$active_g2_fields

【灵感库条目】（source_route 取 common_inspiration / product_inspiration 时，只能引用下列真实条目：
通用层对该租户所有产品共享，产品专属层仅本产品可用；source_ref 写 inspiration:<entry_id>；
列表为空时不得编造，改走 user_input 或 category_template 等其它来源）
$inspiration_entries

【G1 类目模板】（source_route 取 category_template 时，只能引用下列已审核模板字段；
source_ref 写 category_template:<fid>；列表为空时不得编造，改走 user_input 或其它来源）
$category_template_entries

【合规风险词条】（source_route 取 compliance_risk 时，只能引用下列当前生效词条；
source_ref 写 compliance_risk:<entry_id>；列表为空时不得编造，改走 user_input 或其它来源）
$compliance_risk_entries

【案例证据】（source_route 取 case_evidence 时，只能引用下列同类好内容/案例；
source_ref 写 case_evidence:<case_id>；列表为空时不得编造，改走 user_input 或其它来源）
$case_evidence_entries

【硬性边界】维度数 $dim_range（PT-FP-PLAN/Q12）；目标原子数 $target_atom_range（Q15），target_atom_min/target_atom_max 必须原样回传。
每条维度必须含非空 field_name、role（product_attribute 或 risk_control，且 ≥1 条 product_attribute）、source_route、confidence（0..1 置信度，<0.85 仅转人工细看 Q9）、source_ref（依据红线 line 14081：只许引用上表资料中的真实来源，如 g2:<fid>、product_profile:<资料键>、industry_tag:<标签>、category_template:<fid>、compliance_risk:<entry_id>、case_evidence:<case_id>；禁止编造）。
similarity/related_fid 可省略（疑似重复 ≥0.9 仅标记，Q10，人工终裁）。

只输出：
{"target_atom_min": 0, "target_atom_max": 0, "dimensions": [{"field_name": "...", "role": "product_attribute", "source_route": "...", "confidence": 0.0, "source_ref": "...", "fid": "...", "similarity": 0.0, "related_fid": "...", "definition": "..."}]}
', 'L-07 case_evidence connector', '["product_profile", "sensitive_industry", "industry_tag", "enabled_routes", "active_g2_fields", "inspiration_entries", "dim_range", "target_atom_range", "category_template_entries", "compliance_risk_entries", "case_evidence_entries"]', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.skill_prompt_versions VALUES ('ecf248f6-24a3-5fef-a3b3-3ea4632d1b8e', 'PCP-SCORE', 'v0.1', '你是 Loom 私域内容生产平台段8 的 PCP-SCORE Skill：根据本周新生效的动态信号与配置中心提供的映射规则，为 active PCP 权重表生成重算候选。只输出一个 JSON 对象，不要输出任何解释或 Markdown 代码围栏。

【当前 PCP 权重（17 池，Σ≤1.0）】
$current_weights

【本周新生效动态信号】
$events

【事件→17 字段权重映射规则】（配置中心提供；缺失时禁止臆造，直接给空候选）
$mapping

硬性规则（L-05，段8 PT-PCP-V1.5 每周重算）：
1. 只按上面映射规则机械应用 delta；映射缺失或不命中任何事件时 proposed_weights 给 null、change_list 给空数组。
2. 权重键必须落在 17 池内：goal/action/struct/intensity/rhythm/tone/emotion/style/perspective/stage/title/hook/opening/mid1/mid2/mid3/ending；不得新增池外键。
3. change_list 只为有变化的字段给出 old/new 对照；无变化的字段不列。
4. 只输出 {"proposed_weights": {...}|null, "change_list": [{"field": "...", "old": 0.0, "new": 0.0, "reason": "..."}]}。
5. 结果仅供人工 Gate 裁决，不自动写回 pcp_weight_tables。
', NULL, '["current_weights", "events", "mapping"]', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.skill_prompt_versions VALUES ('ab29a4e7-1169-5d7d-835d-a1d3c5dca057', 'KUP-PROPOSE', 'v0.1', '你是 Loom 私域内容生产平台段13 的 KUP-PROPOSE Skill：根据调用方提供的生成规则，为知识数据资产生成更新提案（KUP）。只输出一个 JSON 对象，不要输出任何解释或 Markdown 代码围栏。

【生成规则】（调用方提供；缺失时禁止臆造，直接给空候选）
$rules

硬性规则（L-08，段13 Q63/Q64）：
1. 只按上面规则透传候选结构；规则缺失或空时 candidates 给空数组。
2. 每条候选必须含 proposal_type（add/promote/demote）、target_type（g2_field/atom_weight/category_template）、target_id、proposed_change。
3. 证据三关（样本≥30、增益差≥0.5%、连续 2 周期）与两级审批由 service 层校验，生成时不臆造。
4. 只输出 {"candidates": [{"proposal_type": "...", "target_type": "...", "target_id": "...", "proposed_change": {...}}]}。
5. 结果仅供人工 Gate 裁决（Q64 两级审批），不自动改数据资产。
', NULL, '["rules"]', '_migration_seed', '2026-12-22 09:00:36.715582+00');


--
-- Data for Name: skill_prompts; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.skill_prompts VALUES ('CAT-RECOG', 'v0.1', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.skill_prompts VALUES ('PWC-BUILDER', 'v0.1', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.skill_prompts VALUES ('TYPE-MATCH', 'v0.1', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.skill_prompts VALUES ('CONFLICT-PRECHECK', 'v0.1', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.skill_prompts VALUES ('ARTICLE-GEN', 'v0.1', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.skill_prompts VALUES ('ARTICLE-QC', 'v0.1', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.skill_prompts VALUES ('ARTICLE-SEMANTIC-CHECK', 'v0.1', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.skill_prompts VALUES ('VIDEO-GEN', 'v0.1', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.skill_prompts VALUES ('PLATFORM-ADAPTER', 'v0.1', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.skill_prompts VALUES ('PT-CONTENT-GOAL-PLAN', 'v0.1', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.skill_prompts VALUES ('PT-STRUCT-MATCH', 'v0.1', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.skill_prompts VALUES ('PT-TONE-STYLE', 'v0.1', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.skill_prompts VALUES ('PT-CONTENT-GOAL-TAG', 'v0.1', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.skill_prompts VALUES ('DIM-MERGE', 'v0.5', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.skill_prompts VALUES ('PCP-SCORE', 'v0.1', '_migration_seed', '2026-12-22 09:00:36.715582+00');
INSERT INTO public.skill_prompts VALUES ('KUP-PROPOSE', 'v0.1', '_migration_seed', '2026-12-22 09:00:36.715582+00');


--
-- Data for Name: skill_runs; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: slot_type_defaults; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: staff_api_keys; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: sweep_tick_claims; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: tenants; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: video_generation_tasks; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: video_objects; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: video_segments; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- PostgreSQL database dump complete
--

\unrestrict 2EIRPvXcpZ4XlsLc0LZgcmKqTaSTT7PV1NIscnl8Z2VfQU715LV4for1wJdwO74

