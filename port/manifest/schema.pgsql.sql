--
-- PostgreSQL database dump
--

\restrict oJG1PIgdoqvK6qWCQeW27dffndcf6SzuZYnZylW4jZBVfRLxWISx0w1zBF56FmZ

-- Dumped from database version 17.11 (Debian 17.11-1.pgdg13+2)
-- Dumped by pg_dump version 17.11 (Debian 17.11-1.pgdg13+2)

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: account_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.account_events (
    id bigint NOT NULL,
    user_id bigint,
    email character varying(255),
    event character varying(40) NOT NULL,
    method character varying(20),
    meta json,
    staff_id bigint,
    staff_name character varying(255),
    impersonation_session_id bigint,
    ip character varying(45),
    user_agent character varying(255),
    request_id character varying(36),
    created_at timestamp(0) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    country character varying(2)
);


--
-- Name: account_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.account_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: account_events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.account_events_id_seq OWNED BY public.account_events.id;


--
-- Name: activities; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.activities (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    user_id bigint,
    machine_id bigint,
    action character varying(60) NOT NULL,
    subject character varying(200),
    meta json,
    created_at timestamp(0) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    impersonation_session_id bigint,
    actor_name character varying(255),
    actor_email character varying(255),
    source character varying(20),
    ip character varying(45),
    user_agent character varying(255),
    request_id character varying(36)
);


--
-- Name: activities_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.activities_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: activities_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.activities_id_seq OWNED BY public.activities.id;


--
-- Name: admin_actions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.admin_actions (
    id bigint NOT NULL,
    admin_id bigint,
    action character varying(60) NOT NULL,
    target_type character varying(30),
    target_id bigint,
    meta json,
    created_at timestamp(0) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    impersonation_session_id bigint,
    ip character varying(45),
    user_agent character varying(255),
    target_label character varying(160),
    admin_name character varying(255),
    admin_email character varying(255)
);


--
-- Name: admin_actions_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.admin_actions_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: admin_actions_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.admin_actions_id_seq OWNED BY public.admin_actions.id;


--
-- Name: agent_fixes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.agent_fixes (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    machine_id bigint NOT NULL,
    service_key character varying(255),
    service_name character varying(255),
    user_id bigint,
    source character varying(40) DEFAULT 'manual'::character varying NOT NULL,
    note text,
    state character varying(20) DEFAULT 'investigating'::character varying NOT NULL,
    title character varying(160),
    cause text,
    explanation text,
    confidence character varying(10),
    evidence json,
    actions json,
    results json,
    model character varying(80),
    error text,
    decided_by bigint,
    decided_at timestamp(0) without time zone,
    finished_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: agent_fixes_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.agent_fixes_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: agent_fixes_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.agent_fixes_id_seq OWNED BY public.agent_fixes.id;


--
-- Name: agent_task_queue; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.agent_task_queue (
    id bigint NOT NULL,
    agent_task_id bigint NOT NULL,
    user_id bigint,
    turn character varying(32) NOT NULL,
    notes text,
    after_run_id bigint,
    not_before timestamp(0) without time zone,
    quiet boolean DEFAULT false NOT NULL,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: agent_task_queue_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.agent_task_queue_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: agent_task_queue_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.agent_task_queue_id_seq OWNED BY public.agent_task_queue.id;


--
-- Name: agent_tasks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.agent_tasks (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    user_id bigint,
    workflow_id bigint NOT NULL,
    machine_id bigint NOT NULL,
    service character varying(255) NOT NULL,
    title character varying(160) NOT NULL,
    prompt text NOT NULL,
    agent character varying(20) DEFAULT 'claude'::character varying NOT NULL,
    model character varying(80),
    repo character varying(200),
    branch character varying(200) DEFAULT 'main'::character varying NOT NULL,
    pull_request boolean DEFAULT true NOT NULL,
    agents smallint DEFAULT '1'::smallint NOT NULL,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    context json
);


--
-- Name: agent_tasks_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.agent_tasks_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: agent_tasks_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.agent_tasks_id_seq OWNED BY public.agent_tasks.id;


--
-- Name: app_deploy_hooks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.app_deploy_hooks (
    id bigint NOT NULL,
    machine_id bigint NOT NULL,
    service character varying(63) NOT NULL,
    token_hash character varying(64) NOT NULL,
    hint character varying(8) NOT NULL,
    user_id bigint,
    last_used_at timestamp(0) without time zone,
    last_trigger character varying(16),
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: app_deploy_hooks_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.app_deploy_hooks_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: app_deploy_hooks_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.app_deploy_hooks_id_seq OWNED BY public.app_deploy_hooks.id;


--
-- Name: app_installs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.app_installs (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    machine_id bigint,
    user_id bigint,
    daemon_job_id uuid,
    template character varying(255) NOT NULL,
    source character varying(16) NOT NULL,
    created_at timestamp(0) without time zone NOT NULL
);


--
-- Name: app_installs_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.app_installs_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: app_installs_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.app_installs_id_seq OWNED BY public.app_installs.id;


--
-- Name: app_elastic_nodes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.app_elastic_nodes (
    id bigint NOT NULL,
    machine_id bigint,
    service character varying(120) NOT NULL,
    integration_id bigint NOT NULL,
    integration_operation_id bigint,
    node_machine_id bigint,
    server_id character varying(120) NOT NULL,
    name character varying(120) NOT NULL,
    location character varying(80) NOT NULL,
    server_type character varying(80) NOT NULL,
    hourly_cost numeric(10,4),
    currency character varying(8),
    state character varying(24) DEFAULT 'provisioning'::character varying NOT NULL,
    error character varying(500),
    failed_at timestamp(0) without time zone,
    idle_since timestamp(0) without time zone,
    ready_at timestamp(0) without time zone,
    terminated_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: app_elastic_nodes_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.app_elastic_nodes_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: app_elastic_nodes_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.app_elastic_nodes_id_seq OWNED BY public.app_elastic_nodes.id;


--
-- Name: app_load_balancers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.app_load_balancers (
    id bigint NOT NULL,
    machine_id bigint,
    workspace_id bigint,
    service character varying(255) NOT NULL,
    driver character varying(60) DEFAULT 'entry_proxy'::character varying NOT NULL,
    mode character varying(40),
    integration_id bigint,
    external_id character varying(255),
    pool_id character varying(255),
    monitor_id character varying(255),
    region character varying(80),
    hostname character varying(255),
    address character varying(255),
    origins json,
    config json,
    secrets text,
    state character varying(24) DEFAULT 'idle'::character varying NOT NULL,
    error character varying(500),
    synced_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: app_load_balancers_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.app_load_balancers_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: app_load_balancers_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.app_load_balancers_id_seq OWNED BY public.app_load_balancers.id;


--
-- Name: app_remotes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.app_remotes (
    id bigint NOT NULL,
    machine_id bigint NOT NULL,
    service character varying(255) NOT NULL,
    node_machine_id bigint NOT NULL,
    commit character varying(64),
    release_id uuid,
    replicas smallint DEFAULT '0'::smallint NOT NULL,
    target smallint DEFAULT '0'::smallint NOT NULL,
    ports json,
    pending_ports json,
    old_ports json,
    state character varying(20) DEFAULT 'starting'::character varying NOT NULL,
    job_id uuid,
    proxy_owed boolean DEFAULT false NOT NULL,
    error character varying(500),
    failed_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: app_remotes_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.app_remotes_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: app_remotes_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.app_remotes_id_seq OWNED BY public.app_remotes.id;


--
-- Name: app_scaling_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.app_scaling_events (
    id bigint NOT NULL,
    machine_id bigint NOT NULL,
    service character varying(255) NOT NULL,
    action character varying(20) NOT NULL,
    from_replicas smallint NOT NULL,
    to_replicas smallint NOT NULL,
    reason character varying(500) NOT NULL,
    reason_parts json,
    metrics json,
    daemon_job_id uuid,
    user_id bigint,
    repeats integer DEFAULT 1 NOT NULL,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: app_scaling_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.app_scaling_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: app_scaling_events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.app_scaling_events_id_seq OWNED BY public.app_scaling_events.id;


--
-- Name: backup_destinations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.backup_destinations (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    name character varying(60) NOT NULL,
    type character varying(16) NOT NULL,
    settings text,
    machine_id bigint,
    private_key text,
    public_key text,
    host_key character varying(1000),
    status character varying(16) DEFAULT 'ready'::character varying NOT NULL,
    status_message character varying(500),
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: backup_destinations_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.backup_destinations_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: backup_destinations_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.backup_destinations_id_seq OWNED BY public.backup_destinations.id;


--
-- Name: backups; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.backups (
    id bigint NOT NULL,
    machine_id bigint NOT NULL,
    backup_destination_id bigint,
    daemon_job_id uuid,
    service character varying(255) NOT NULL,
    service_name character varying(255) NOT NULL,
    trigger character varying(16) NOT NULL,
    state character varying(16) DEFAULT 'queued'::character varying NOT NULL,
    bytes bigint,
    location character varying(1000),
    error character varying(1000),
    finished_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    snapshot character varying(80),
    restore_job_id uuid,
    restore_state character varying(16),
    restore_error character varying(1000),
    restored_at timestamp(0) without time zone,
    keep smallint,
    failed_after_snapshot boolean DEFAULT false NOT NULL
);


--
-- Name: backups_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.backups_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: backups_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.backups_id_seq OWNED BY public.backups.id;


--
-- Name: cache; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cache (
    key character varying(255) NOT NULL,
    value text NOT NULL,
    expiration bigint NOT NULL
);


--
-- Name: cache_locks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cache_locks (
    key character varying(255) NOT NULL,
    owner character varying(255) NOT NULL,
    expiration bigint NOT NULL
);


--
-- Name: chat_identities; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_identities (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    user_id bigint NOT NULL,
    chat character varying(20) NOT NULL,
    external_id character varying(64) NOT NULL,
    external_name character varying(120),
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: chat_identities_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.chat_identities_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: chat_identities_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.chat_identities_id_seq OWNED BY public.chat_identities.id;


--
-- Name: chat_posts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_posts (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    integration_id bigint,
    chat character varying(20) NOT NULL,
    destination character varying(100) NOT NULL,
    message_id character varying(100),
    thread character varying(200),
    event character varying(60) NOT NULL,
    subject character varying(200) NOT NULL,
    state character varying(20) NOT NULL,
    context json,
    error character varying(300),
    resolved_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: chat_posts_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.chat_posts_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: chat_posts_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.chat_posts_id_seq OWNED BY public.chat_posts.id;


--
-- Name: container_images; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.container_images (
    id bigint NOT NULL,
    machine_id bigint NOT NULL,
    container character varying(255) NOT NULL,
    service_key character varying(160) NOT NULL,
    image character varying(512) NOT NULL,
    image_id character varying(80),
    state character varying(16) NOT NULL,
    remote_digest character varying(80),
    error character varying(300),
    checked_at timestamp(0) without time zone,
    available_since timestamp(0) without time zone,
    scanned_at timestamp(0) without time zone,
    scan_job_id character varying(36),
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: container_images_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.container_images_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: container_images_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.container_images_id_seq OWNED BY public.container_images.id;


--
-- Name: container_registries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.container_registries (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    host character varying(253) NOT NULL,
    username character varying(255) NOT NULL,
    password text NOT NULL,
    user_id bigint,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    integration_id bigint
);


--
-- Name: container_registries_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.container_registries_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: container_registries_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.container_registries_id_seq OWNED BY public.container_registries.id;


--
-- Name: daemon_enrolments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.daemon_enrolments (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    machine_id bigint,
    token_hash character varying(64) NOT NULL,
    expires_at timestamp(0) without time zone NOT NULL,
    used_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    user_id bigint,
    impersonation_session_id bigint,
    machine_policy_id bigint,
    metadata json,
    hosted_by character varying(40)
);


--
-- Name: daemon_enrolments_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.daemon_enrolments_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: daemon_enrolments_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.daemon_enrolments_id_seq OWNED BY public.daemon_enrolments.id;


--
-- Name: daemon_jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.daemon_jobs (
    id uuid NOT NULL,
    machine_id bigint NOT NULL,
    user_id bigint,
    kind character varying(40) NOT NULL,
    service character varying(80),
    state character varying(30) DEFAULT 'queued'::character varying NOT NULL,
    phase character varying(80),
    progress smallint,
    log json,
    result json,
    error json,
    finished_at timestamp(6) without time zone,
    created_at timestamp(6) without time zone,
    updated_at timestamp(6) without time zone,
    command text,
    workflow_run_id bigint,
    workflow_node character varying(64),
    impersonation_session_id bigint,
    "then" json,
    mcp_call_id uuid,
    agent_fix_id bigint,
    trigger character varying(16),
    held boolean DEFAULT false NOT NULL,
    acknowledged_at timestamp(0) without time zone
);


--
-- Name: daemon_releases; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.daemon_releases (
    id bigint NOT NULL,
    version character varying(40) NOT NULL,
    arch character varying(16) NOT NULL,
    channel character varying(16) NOT NULL,
    sha256 character varying(64) NOT NULL,
    signature text NOT NULL,
    min_from character varying(40),
    notes_url character varying(255),
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: daemon_releases_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.daemon_releases_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: daemon_releases_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.daemon_releases_id_seq OWNED BY public.daemon_releases.id;


--
-- Name: deploy_sources; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.deploy_sources (
    id bigint NOT NULL,
    token character varying(64) NOT NULL,
    workspace_id bigint NOT NULL,
    user_id bigint,
    filename character varying(255) NOT NULL,
    size bigint NOT NULL,
    received bigint DEFAULT '0'::bigint NOT NULL,
    status character varying(20) DEFAULT 'uploading'::character varying NOT NULL,
    commit character varying(40),
    files integer,
    detection json,
    expires_at timestamp(0) without time zone NOT NULL,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: deploy_sources_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.deploy_sources_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: deploy_sources_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.deploy_sources_id_seq OWNED BY public.deploy_sources.id;


--
-- Name: docker_hub_apps; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.docker_hub_apps (
    id bigint NOT NULL,
    machine_id bigint NOT NULL,
    service character varying(63) NOT NULL,
    integration_id bigint,
    repository character varying(255) NOT NULL,
    tag character varying(128) NOT NULL,
    digest character varying(71),
    redeploy_on_push boolean DEFAULT false NOT NULL,
    push_user_id bigint,
    hook_key character varying(64),
    hook_token text,
    first_delivery_at timestamp(0) without time zone,
    last_delivery_at timestamp(0) without time zone,
    last_push_at timestamp(0) without time zone,
    last_push_digest character varying(71),
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: docker_hub_apps_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.docker_hub_apps_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: docker_hub_apps_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.docker_hub_apps_id_seq OWNED BY public.docker_hub_apps.id;


--
-- Name: email_campaign_sends; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.email_campaign_sends (
    id bigint NOT NULL,
    campaign character varying(40) NOT NULL,
    email character varying(255) NOT NULL,
    sent_at timestamp(0) without time zone NOT NULL
);


--
-- Name: email_campaign_sends_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.email_campaign_sends_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: email_campaign_sends_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.email_campaign_sends_id_seq OWNED BY public.email_campaign_sends.id;


--
-- Name: email_unsubscribes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.email_unsubscribes (
    id bigint NOT NULL,
    email character varying(255) NOT NULL,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: email_unsubscribes_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.email_unsubscribes_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: email_unsubscribes_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.email_unsubscribes_id_seq OWNED BY public.email_unsubscribes.id;


--
-- Name: external_service_links; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.external_service_links (
    id bigint NOT NULL,
    external_service_id bigint NOT NULL,
    machine_id bigint NOT NULL,
    service character varying(255) NOT NULL,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: external_service_links_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.external_service_links_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: external_service_links_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.external_service_links_id_seq OWNED BY public.external_service_links.id;


--
-- Name: external_services; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.external_services (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    name character varying(80) NOT NULL,
    kind character varying(20) NOT NULL,
    provider character varying(80),
    logo character varying(60),
    icon_path character varying(255),
    url character varying(2048),
    notes text,
    monitor_id bigint,
    integration_id bigint,
    resource character varying(255),
    created_by bigint,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    host character varying(255),
    port integer,
    username character varying(255),
    password text,
    access_key character varying(255),
    secret_key text
);


--
-- Name: external_services_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.external_services_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: external_services_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.external_services_id_seq OWNED BY public.external_services.id;


--
-- Name: failed_jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.failed_jobs (
    id bigint NOT NULL,
    uuid character varying(255) NOT NULL,
    connection character varying(255) NOT NULL,
    queue character varying(255) NOT NULL,
    payload text NOT NULL,
    exception text NOT NULL,
    failed_at timestamp(0) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);


--
-- Name: failed_jobs_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.failed_jobs_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: failed_jobs_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.failed_jobs_id_seq OWNED BY public.failed_jobs.id;


--
-- Name: github_app_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.github_app_settings (
    id bigint NOT NULL,
    app_id character varying(32) NOT NULL,
    slug character varying(255) NOT NULL,
    name character varying(255),
    owner_login character varying(255),
    html_url character varying(255),
    client_id character varying(255) NOT NULL,
    client_secret text NOT NULL,
    private_key text NOT NULL,
    webhook_secret text,
    created_by bigint,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: github_app_settings_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.github_app_settings_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: github_app_settings_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.github_app_settings_id_seq OWNED BY public.github_app_settings.id;


--
-- Name: github_installations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.github_installations (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    installation_id bigint NOT NULL,
    account_login character varying(255) NOT NULL,
    account_type character varying(255),
    connected_by bigint,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    repository_ids json
);


--
-- Name: github_installations_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.github_installations_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: github_installations_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.github_installations_id_seq OWNED BY public.github_installations.id;


--
-- Name: gitlab_project_hooks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.gitlab_project_hooks (
    id bigint NOT NULL,
    uuid uuid NOT NULL,
    integration_id bigint NOT NULL,
    project_id bigint NOT NULL,
    project character varying(255) NOT NULL,
    hook_id bigint NOT NULL,
    secret text NOT NULL,
    last_push_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: gitlab_project_hooks_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.gitlab_project_hooks_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: gitlab_project_hooks_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.gitlab_project_hooks_id_seq OWNED BY public.gitlab_project_hooks.id;


--
-- Name: image_vulnerabilities; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.image_vulnerabilities (
    id bigint NOT NULL,
    machine_id bigint NOT NULL,
    vulnerability_id bigint NOT NULL,
    image_id character varying(80) NOT NULL,
    image character varying(512) NOT NULL,
    source character varying(200) NOT NULL,
    installed character varying(128),
    fixed_in character varying(128),
    detected_at timestamp(0) without time zone NOT NULL,
    resolved_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: image_vulnerabilities_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.image_vulnerabilities_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: image_vulnerabilities_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.image_vulnerabilities_id_seq OWNED BY public.image_vulnerabilities.id;


--
-- Name: impersonation_sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.impersonation_sessions (
    id bigint NOT NULL,
    admin_id bigint,
    user_id bigint,
    admin_name character varying(255) NOT NULL,
    admin_email character varying(255) NOT NULL,
    user_name character varying(255) NOT NULL,
    user_email character varying(255) NOT NULL,
    reason character varying(500) NOT NULL,
    ip character varying(45),
    user_agent character varying(255),
    started_at timestamp(0) without time zone NOT NULL,
    last_seen_at timestamp(0) without time zone NOT NULL,
    ended_at timestamp(0) without time zone,
    ended_how character varying(20)
);


--
-- Name: impersonation_sessions_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.impersonation_sessions_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: impersonation_sessions_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.impersonation_sessions_id_seq OWNED BY public.impersonation_sessions.id;


--
-- Name: impersonation_views; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.impersonation_views (
    id bigint NOT NULL,
    impersonation_session_id bigint NOT NULL,
    route character varying(120) NOT NULL,
    parameters json,
    created_at timestamp(0) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);


--
-- Name: impersonation_views_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.impersonation_views_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: impersonation_views_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.impersonation_views_id_seq OWNED BY public.impersonation_views.id;


--
-- Name: import_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.import_items (
    id bigint NOT NULL,
    import_id bigint NOT NULL,
    key character varying(160) NOT NULL,
    project_id bigint,
    environment_id bigint,
    project_node_id bigint,
    service character varying(63),
    daemon_job_id character varying(36),
    state character varying(16) NOT NULL,
    error text,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    data_state character varying(16),
    data_job_id character varying(36),
    data_note text,
    data_at timestamp(0) without time zone,
    data_adopted character varying(191)
);


--
-- Name: import_items_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.import_items_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: import_items_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.import_items_id_seq OWNED BY public.import_items.id;


--
-- Name: imports; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.imports (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    user_id bigint,
    machine_id bigint,
    platform character varying(16) NOT NULL,
    source character varying(16) NOT NULL,
    label character varying(255) NOT NULL,
    status character varying(16) NOT NULL,
    error text,
    error_field character varying(32),
    version character varying(40),
    credentials text,
    snapshot text,
    read_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    moved_at timestamp(0) without time zone
);


--
-- Name: imports_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.imports_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: imports_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.imports_id_seq OWNED BY public.imports.id;


--
-- Name: install_identity; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.install_identity (
    id smallint NOT NULL,
    install_id uuid NOT NULL,
    created_at timestamp(0) without time zone,
    set_up_at timestamp(0) without time zone,
    backup_time character varying(5) DEFAULT '03:17'::character varying NOT NULL,
    backup_weekday smallint,
    backup_keep smallint DEFAULT '14'::smallint NOT NULL,
    backup_destination_id bigint,
    backup_offsite_keep smallint DEFAULT '14'::smallint NOT NULL,
    backup_public_key character varying(64),
    backup_public_key_pending character varying(64),
    backup_offsite_since timestamp(0) without time zone,
    backup_offsite_at timestamp(0) without time zone,
    backup_offsite_failed_at timestamp(0) without time zone,
    backup_offsite_error character varying(500)
);


--
-- Name: integration_apps; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.integration_apps (
    id bigint NOT NULL,
    integration_id bigint NOT NULL,
    machine_id bigint NOT NULL,
    service character varying(120) NOT NULL,
    settings json,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: integration_apps_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.integration_apps_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: integration_apps_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.integration_apps_id_seq OWNED BY public.integration_apps.id;


--
-- Name: integration_buckets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.integration_buckets (
    id bigint NOT NULL,
    integration_id bigint NOT NULL,
    backup_destination_id bigint,
    bucket character varying(63) NOT NULL,
    bucket_id character varying(64),
    endpoint character varying(253) NOT NULL,
    region character varying(40),
    location character varying(40),
    jurisdiction character varying(16),
    key_id character varying(100),
    key_kind character varying(16),
    keep_days smallint,
    state character varying(16) DEFAULT 'ready'::character varying NOT NULL,
    error text,
    pending json,
    usage json,
    usage_error character varying(500),
    usage_checked_at timestamp(0) without time zone,
    created_by bigint,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: integration_buckets_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.integration_buckets_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: integration_buckets_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.integration_buckets_id_seq OWNED BY public.integration_buckets.id;


--
-- Name: integration_dns_records; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.integration_dns_records (
    id bigint NOT NULL,
    integration_id bigint NOT NULL,
    machine_id bigint NOT NULL,
    service character varying(63) NOT NULL,
    zone_id character varying(64) NOT NULL,
    zone_name character varying(253) NOT NULL,
    hostname character varying(253) NOT NULL,
    record_id character varying(64),
    type character varying(10),
    content character varying(255),
    proxied boolean DEFAULT false NOT NULL,
    created_record boolean DEFAULT false NOT NULL,
    status character varying(20) DEFAULT 'pending'::character varying NOT NULL,
    error text,
    warning text,
    synced_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: integration_dns_records_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.integration_dns_records_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: integration_dns_records_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.integration_dns_records_id_seq OWNED BY public.integration_dns_records.id;


--
-- Name: integration_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.integration_events (
    id bigint NOT NULL,
    integration_id bigint NOT NULL,
    integration_incident_id bigint,
    action character varying(20) NOT NULL,
    subject character varying(200) NOT NULL,
    payload json,
    state character varying(20) DEFAULT 'queued'::character varying NOT NULL,
    attempts smallint DEFAULT '0'::smallint NOT NULL,
    error text,
    result json,
    next_attempt_at timestamp(0) without time zone,
    sent_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: integration_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.integration_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: integration_events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.integration_events_id_seq OWNED BY public.integration_events.id;


--
-- Name: integration_incidents; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.integration_incidents (
    id bigint NOT NULL,
    integration_id bigint NOT NULL,
    key character varying(120) NOT NULL,
    open_key character varying(120),
    kind character varying(20) NOT NULL,
    monitor_incident_id bigint,
    machine_id bigint,
    title character varying(200) NOT NULL,
    external_id character varying(64),
    external_key character varying(40),
    external_url character varying(500),
    opened_at timestamp(0) without time zone NOT NULL,
    resolved_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: integration_incidents_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.integration_incidents_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: integration_incidents_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.integration_incidents_id_seq OWNED BY public.integration_incidents.id;


--
-- Name: integration_operations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.integration_operations (
    id bigint NOT NULL,
    integration_id bigint NOT NULL,
    machine_id bigint,
    user_id bigint,
    kind character varying(40) NOT NULL,
    server_id character varying(64),
    state character varying(20) DEFAULT 'queued'::character varying NOT NULL,
    step character varying(40),
    input json,
    result json,
    action_id character varying(255),
    checks integer DEFAULT 0 NOT NULL,
    error text,
    step_started_at timestamp(0) without time zone,
    finished_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: integration_operations_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.integration_operations_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: integration_operations_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.integration_operations_id_seq OWNED BY public.integration_operations.id;


--
-- Name: integration_servers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.integration_servers (
    id bigint NOT NULL,
    integration_id bigint NOT NULL,
    machine_id bigint,
    daemon_enrolment_id bigint,
    server_id character varying(64) NOT NULL,
    name character varying(120) NOT NULL,
    details json,
    synced_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: integration_servers_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.integration_servers_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: integration_servers_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.integration_servers_id_seq OWNED BY public.integration_servers.id;


--
-- Name: integrations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.integrations (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    provider character varying(40) NOT NULL,
    label character varying(80) NOT NULL,
    credentials text NOT NULL,
    fingerprint character varying(64) NOT NULL,
    meta json,
    status character varying(20) DEFAULT 'connected'::character varying NOT NULL,
    last_checked_at timestamp(0) without time zone,
    last_error text,
    created_by bigint,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    settings json
);


--
-- Name: integrations_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.integrations_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: integrations_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.integrations_id_seq OWNED BY public.integrations.id;


--
-- Name: job_batches; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.job_batches (
    id character varying(255) NOT NULL,
    name character varying(255) NOT NULL,
    total_jobs integer NOT NULL,
    pending_jobs integer NOT NULL,
    failed_jobs integer NOT NULL,
    failed_job_ids text NOT NULL,
    options text,
    cancelled_at integer,
    created_at integer NOT NULL,
    finished_at integer
);


--
-- Name: jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.jobs (
    id bigint NOT NULL,
    queue character varying(255) NOT NULL,
    payload text NOT NULL,
    attempts smallint NOT NULL,
    reserved_at integer,
    available_at integer NOT NULL,
    created_at integer NOT NULL
);


--
-- Name: jobs_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.jobs_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: jobs_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.jobs_id_seq OWNED BY public.jobs.id;


--
-- Name: kysely_migration; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.kysely_migration (
    name character varying(255) NOT NULL,
    "timestamp" character varying(255) NOT NULL
);


--
-- Name: kysely_migration_lock; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.kysely_migration_lock (
    id character varying(255) NOT NULL,
    is_locked integer DEFAULT 0 NOT NULL
);


--
-- Name: log_counts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.log_count_hours (
    machine_id bigint NOT NULL,
    hour bigint NOT NULL,
    service character varying(200) NOT NULL,
    level character varying(10) NOT NULL,
    n bigint NOT NULL
);

CREATE TABLE public.log_counts (
    machine_id bigint NOT NULL,
    minute bigint NOT NULL,
    service character varying(200) NOT NULL,
    level character varying(10) NOT NULL,
    n integer NOT NULL
);


--
-- Name: log_entries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.log_entries (
    id bigint NOT NULL,
    machine_id bigint NOT NULL,
    service_key character varying(300) NOT NULL,
    service character varying(200) NOT NULL,
    logged_at bigint NOT NULL,
    level character varying(5) NOT NULL,
    stream character varying(7) NOT NULL,
    message text NOT NULL
);


--
-- Name: log_entries_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.log_entries_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: log_entries_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.log_entries_id_seq OWNED BY public.log_entries.id;


--
-- Name: machine_move_apps; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.machine_move_apps (
    id bigint NOT NULL,
    machine_move_id bigint NOT NULL,
    name character varying(63) NOT NULL,
    source character varying(10) NOT NULL,
    state character varying(20) NOT NULL,
    deploy_job_id uuid,
    removals json,
    error text,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: machine_move_apps_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.machine_move_apps_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: machine_move_apps_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.machine_move_apps_id_seq OWNED BY public.machine_move_apps.id;


--
-- Name: machine_move_copies; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.machine_move_copies (
    id bigint NOT NULL,
    machine_move_app_id bigint NOT NULL,
    service character varying(255) NOT NULL,
    container character varying(255) NOT NULL,
    method character varying(20) NOT NULL,
    state character varying(20) NOT NULL,
    round smallint DEFAULT '1'::smallint NOT NULL,
    backup_job_id uuid,
    restore_job_id uuid,
    snapshot character varying(80),
    received character varying(500),
    bytes bigint,
    error text,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: machine_move_copies_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.machine_move_copies_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: machine_move_copies_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.machine_move_copies_id_seq OWNED BY public.machine_move_copies.id;


--
-- Name: machine_moves; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.machine_moves (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    from_machine_id bigint NOT NULL,
    to_machine_id bigint NOT NULL,
    user_id bigint,
    state character varying(20) NOT NULL,
    mode character varying(10) DEFAULT 'apps'::character varying NOT NULL,
    clone json,
    active_from bigint,
    round smallint DEFAULT '1'::smallint NOT NULL,
    error text,
    private_key text,
    public_key text,
    host_key character varying(1000),
    receiver_state character varying(20),
    receiver_job_id uuid,
    receiver_tries smallint DEFAULT '0'::smallint NOT NULL,
    stopped json,
    destination_stopped json,
    handover json,
    firewall json,
    tunnel json,
    tunnel_token text,
    switched_at timestamp(0) without time zone,
    finished_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: machine_moves_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.machine_moves_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: machine_moves_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.machine_moves_id_seq OWNED BY public.machine_moves.id;


--
-- Name: machine_package_updates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.machine_package_updates (
    id bigint NOT NULL,
    machine_id bigint NOT NULL,
    name character varying(200) NOT NULL,
    arch character varying(40),
    installed character varying(128),
    candidate character varying(128) NOT NULL,
    security boolean DEFAULT false NOT NULL,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    services json
);


--
-- Name: machine_package_updates_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.machine_package_updates_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: machine_package_updates_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.machine_package_updates_id_seq OWNED BY public.machine_package_updates.id;


--
-- Name: machine_policies; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.machine_policies (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    name character varying(60) NOT NULL,
    is_default boolean DEFAULT false NOT NULL,
    discovery boolean DEFAULT true NOT NULL,
    logs boolean DEFAULT true NOT NULL,
    log_ip_masking character varying(10) DEFAULT 'off'::character varying NOT NULL,
    security_watch boolean DEFAULT true NOT NULL,
    status_page_new boolean DEFAULT false NOT NULL,
    updates character varying(12) DEFAULT 'automatic'::character varying NOT NULL,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    pinned_version character varying(40),
    applies_to json,
    error_reports boolean DEFAULT true NOT NULL,
    "position" integer DEFAULT 0 NOT NULL,
    protected_services json,
    docker_cleanup boolean DEFAULT true NOT NULL
);


--
-- Name: machine_policies_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.machine_policies_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: machine_policies_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.machine_policies_id_seq OWNED BY public.machine_policies.id;


--
-- Name: machine_readmes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.machine_readmes (
    id bigint NOT NULL,
    machine_id bigint NOT NULL,
    state character varying(16) DEFAULT 'writing'::character varying NOT NULL,
    facts_hash character varying(64),
    sections json,
    source character varying(16),
    model character varying(120),
    reason character varying(16),
    requested_at timestamp(0) without time zone,
    generated_at timestamp(0) without time zone,
    seen_by json,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: machine_readmes_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.machine_readmes_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: machine_readmes_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.machine_readmes_id_seq OWNED BY public.machine_readmes.id;


--
-- Name: machine_samples; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.machine_samples (
    id bigint NOT NULL,
    machine_id bigint NOT NULL,
    ts bigint NOT NULL,
    samples smallint DEFAULT '0'::smallint NOT NULL,
    cpu double precision,
    cpu_max double precision,
    mem_used bigint,
    mem_max bigint,
    disk_percent smallint,
    load_1 double precision,
    load_5 double precision,
    load_15 double precision,
    processes integer,
    net_rx bigint,
    net_tx bigint
);


--
-- Name: machine_samples_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.machine_samples_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: machine_samples_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.machine_samples_id_seq OWNED BY public.machine_samples.id;


--
-- Name: machine_ssh_access; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.machine_ssh_access (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    machine_id bigint NOT NULL,
    user_id bigint,
    email character varying(255),
    name character varying(255),
    external boolean DEFAULT false NOT NULL,
    login character varying(32) NOT NULL,
    public_key text,
    key_type character varying(40),
    fingerprint character varying(80),
    key_comment character varying(120),
    state character varying(20) NOT NULL,
    note character varying(300),
    decided_by_id bigint,
    requested_at timestamp(0) without time zone,
    decided_at timestamp(0) without time zone,
    added_at timestamp(0) without time zone,
    expires_at timestamp(0) without time zone,
    removed_by_id bigint,
    removed_at timestamp(0) without time zone,
    job_id uuid,
    error character varying(500),
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: machine_ssh_access_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.machine_ssh_access_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: machine_ssh_access_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.machine_ssh_access_id_seq OWNED BY public.machine_ssh_access.id;


--
-- Name: machine_vulnerabilities; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.machine_vulnerabilities (
    id bigint NOT NULL,
    machine_id bigint NOT NULL,
    vulnerability_id bigint NOT NULL,
    source character varying(200) NOT NULL,
    packages json NOT NULL,
    installed character varying(128),
    fixed_by character varying(128),
    detected_at timestamp(0) without time zone NOT NULL,
    resolved_at timestamp(0) without time zone,
    notified_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: machine_vulnerabilities_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.machine_vulnerabilities_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: machine_vulnerabilities_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.machine_vulnerabilities_id_seq OWNED BY public.machine_vulnerabilities.id;


--
-- Name: machines; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.machines (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    name character varying(255) NOT NULL,
    ip_address character varying(45) NOT NULL,
    provider character varying(255) NOT NULL,
    environment character varying(255) NOT NULL,
    services_count smallint DEFAULT '0'::smallint NOT NULL,
    memory_used_mb integer,
    cpu_percent smallint,
    last_backup_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    uid uuid,
    certificate_serial character varying(255),
    daemon_version character varying(255),
    last_seen_at timestamp(0) without time zone,
    disconnected_at timestamp(0) without time zone,
    facts json,
    inventory json,
    inventory_scanned_at timestamp(0) without time zone,
    service_stats json,
    backup_destination_id bigint,
    backup_schedule character varying(16) DEFAULT 'off'::character varying NOT NULL,
    disks json,
    disk_percent smallint,
    alert_state json,
    maintenance_until timestamp(0) without time zone,
    maintenance_reason character varying(200),
    maintenance_public boolean DEFAULT true NOT NULL,
    service_labels json,
    icon_path character varying(255),
    service_icons json,
    app_settings json,
    hidden_services json,
    rescan_wanted_at timestamp(0) without time zone,
    connected_at timestamp(0) without time zone,
    log_muted_services json,
    log_ip_masking character varying(8),
    log_skip json,
    machine_policy_id bigint,
    policy_pending boolean DEFAULT false NOT NULL,
    provider_manual boolean DEFAULT false NOT NULL,
    region character varying(60),
    region_manual boolean DEFAULT false NOT NULL,
    tier character varying(60),
    updates_checked_at timestamp(0) without time zone,
    updates_count integer DEFAULT 0 NOT NULL,
    security_updates_count integer DEFAULT 0 NOT NULL,
    reboot_required boolean DEFAULT false NOT NULL,
    held_packages json,
    os_release json,
    updates_complete boolean DEFAULT true NOT NULL,
    tunnel json,
    hosted_by character varying(40),
    vulns_scanned_at timestamp(0) without time zone,
    proxy character varying(16),
    traffic json,
    traffic_sites json,
    load_1 double precision,
    load_5 double precision,
    load_15 double precision,
    processes integer,
    net_rx_rate bigint,
    net_tx_rate bigint,
    net_rx_bytes bigint,
    net_tx_bytes bigint,
    telemetry_ts bigint,
    restarts json,
    other_processes json,
    backup_keep smallint DEFAULT '7'::smallint NOT NULL,
    backup_kept_from json,
    deploy_secrets boolean DEFAULT false NOT NULL,
    deploy_secrets_path boolean DEFAULT false NOT NULL,
    protected_services json
);


--
-- Name: machines_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.machines_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: machines_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.machines_id_seq OWNED BY public.machines.id;


--
-- Name: mail_failures; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mail_failures (
    id bigint NOT NULL,
    mailer character varying(40) NOT NULL,
    error text NOT NULL,
    created_at timestamp(0) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);


--
-- Name: mail_failures_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.mail_failures_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: mail_failures_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.mail_failures_id_seq OWNED BY public.mail_failures.id;


--
-- Name: maintenance_windows; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.maintenance_windows (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    machine_id bigint NOT NULL,
    created_by bigint,
    starts_at timestamp(0) without time zone NOT NULL,
    ends_at timestamp(0) without time zone NOT NULL,
    reason character varying(200),
    public boolean DEFAULT true NOT NULL,
    action character varying(20) DEFAULT 'none'::character varying NOT NULL,
    state character varying(20) DEFAULT 'scheduled'::character varying NOT NULL,
    phase character varying(20),
    job_id uuid,
    started_at timestamp(0) without time zone,
    finished_at timestamp(0) without time zone,
    outcome character varying(300),
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: maintenance_windows_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.maintenance_windows_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: maintenance_windows_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.maintenance_windows_id_seq OWNED BY public.maintenance_windows.id;


--
-- Name: mcp_call_packs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mcp_call_packs (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    period character varying(7) NOT NULL,
    calls integer NOT NULL,
    amount integer DEFAULT 0 NOT NULL,
    created_at timestamp(0) without time zone
);


--
-- Name: mcp_call_packs_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.mcp_call_packs_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: mcp_call_packs_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.mcp_call_packs_id_seq OWNED BY public.mcp_call_packs.id;


--
-- Name: mcp_oauth_clients; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mcp_oauth_clients (
    id bigint NOT NULL,
    client_id character varying(64) NOT NULL,
    name character varying(120) NOT NULL,
    redirect_uris json NOT NULL,
    client_uri character varying(300),
    software_id character varying(120),
    created_ip character varying(45),
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: mcp_oauth_clients_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.mcp_oauth_clients_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: mcp_oauth_clients_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.mcp_oauth_clients_id_seq OWNED BY public.mcp_oauth_clients.id;


--
-- Name: mcp_oauth_codes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mcp_oauth_codes (
    id bigint NOT NULL,
    code_hash character(64) NOT NULL,
    mcp_oauth_client_id bigint NOT NULL,
    user_id bigint NOT NULL,
    workspace_id bigint,
    redirect_uri text NOT NULL,
    code_challenge character varying(128) NOT NULL,
    scopes json NOT NULL,
    resource character varying(300) NOT NULL,
    expires_at timestamp(0) without time zone NOT NULL,
    used_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    audience character varying(16) DEFAULT 'workspace'::character varying NOT NULL,
    redirect_uri_sent boolean DEFAULT false NOT NULL,
    mcp_token_id bigint
);


--
-- Name: mcp_oauth_codes_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.mcp_oauth_codes_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: mcp_oauth_codes_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.mcp_oauth_codes_id_seq OWNED BY public.mcp_oauth_codes.id;


--
-- Name: mcp_tokens; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mcp_tokens (
    id bigint NOT NULL,
    workspace_id bigint,
    user_id bigint NOT NULL,
    mcp_oauth_client_id bigint,
    kind character varying(10) NOT NULL,
    name character varying(120) NOT NULL,
    scopes json NOT NULL,
    token_hash character(64) NOT NULL,
    token_prefix character varying(16) NOT NULL,
    refresh_hash character(64),
    expires_at timestamp(0) without time zone,
    refresh_expires_at timestamp(0) without time zone,
    last_used_at timestamp(0) without time zone,
    last_used_ip character varying(45),
    revoked_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    audience character varying(16) DEFAULT 'workspace'::character varying NOT NULL
);


--
-- Name: mcp_tokens_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.mcp_tokens_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: mcp_tokens_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.mcp_tokens_id_seq OWNED BY public.mcp_tokens.id;


--
-- Name: mcp_tool_calls; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mcp_tool_calls (
    id bigint NOT NULL,
    workspace_id bigint,
    user_id bigint,
    mcp_token_id bigint,
    tool character varying(64) NOT NULL,
    arguments json,
    ok boolean NOT NULL,
    error character varying(500),
    duration_ms integer DEFAULT 0 NOT NULL,
    created_at timestamp(0) without time zone,
    via character varying(8) DEFAULT 'mcp'::character varying NOT NULL,
    status smallint,
    call_id uuid
);


--
-- Name: mcp_tool_calls_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.mcp_tool_calls_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: mcp_tool_calls_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.mcp_tool_calls_id_seq OWNED BY public.mcp_tool_calls.id;


--
-- Name: mcp_usage; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mcp_usage (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    period character varying(7) NOT NULL,
    calls integer DEFAULT 0 NOT NULL,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: mcp_usage_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.mcp_usage_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: mcp_usage_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.mcp_usage_id_seq OWNED BY public.mcp_usage.id;


--
-- Name: migrations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.migrations (
    id integer NOT NULL,
    migration character varying(255) NOT NULL,
    batch integer NOT NULL
);


--
-- Name: migrations_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.migrations_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: migrations_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.migrations_id_seq OWNED BY public.migrations.id;


--
-- Name: monitor_checks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.monitor_checks (
    id bigint NOT NULL,
    monitor_id bigint NOT NULL,
    checked_at timestamp(0) without time zone NOT NULL,
    ok boolean NOT NULL,
    response_ms integer,
    status_code smallint,
    error character varying(300)
);


--
-- Name: monitor_checks_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.monitor_checks_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: monitor_checks_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.monitor_checks_id_seq OWNED BY public.monitor_checks.id;


--
-- Name: monitor_incidents; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.monitor_incidents (
    id bigint NOT NULL,
    monitor_id bigint NOT NULL,
    started_at timestamp(0) without time zone NOT NULL,
    resolved_at timestamp(0) without time zone,
    cause character varying(300) NOT NULL
);


--
-- Name: monitor_incidents_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.monitor_incidents_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: monitor_incidents_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.monitor_incidents_id_seq OWNED BY public.monitor_incidents.id;


--
-- Name: monitors; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.monitors (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    machine_id bigint,
    name character varying(80) NOT NULL,
    type character varying(10) NOT NULL,
    url character varying(2048),
    host character varying(255),
    port integer,
    interval_seconds integer DEFAULT 60 NOT NULL,
    timeout_seconds integer DEFAULT 10 NOT NULL,
    expected_status smallint,
    keyword character varying(200),
    paused boolean DEFAULT false NOT NULL,
    alerts boolean DEFAULT true NOT NULL,
    status character varying(10) DEFAULT 'pending'::character varying NOT NULL,
    failures integer DEFAULT 0 NOT NULL,
    next_check_at timestamp(0) without time zone,
    last_checked_at timestamp(0) without time zone,
    last_response_ms integer,
    last_error character varying(300),
    status_changed_at timestamp(0) without time zone,
    ssl_expires_at timestamp(0) without time zone,
    ssl_checked_at timestamp(0) without time zone,
    ssl_alerted_at timestamp(0) without time zone,
    daily json,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    muted_until timestamp(0) without time zone
);


--
-- Name: monitors_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.monitors_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: monitors_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.monitors_id_seq OWNED BY public.monitors.id;


--
-- Name: netbird_peers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.netbird_peers (
    id bigint NOT NULL,
    integration_id bigint NOT NULL,
    machine_id bigint,
    peer_id character varying(64) NOT NULL,
    name character varying(255) NOT NULL,
    hostname character varying(255) NOT NULL,
    ip character varying(45),
    ipv6 character varying(45),
    dns_label character varying(255),
    os character varying(40),
    version character varying(80),
    groups json,
    connection_ip character varying(45),
    connected boolean,
    linked_by character varying(20),
    created_at_peer timestamp(0) without time zone,
    last_seen_at timestamp(0) without time zone,
    synced_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: netbird_peers_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.netbird_peers_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: netbird_peers_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.netbird_peers_id_seq OWNED BY public.netbird_peers.id;


--
-- Name: package_rollout_machines; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.package_rollout_machines (
    id bigint NOT NULL,
    package_rollout_id bigint NOT NULL,
    machine_id bigint NOT NULL,
    "position" integer DEFAULT 0 NOT NULL,
    job_id uuid,
    reboot_job_id uuid,
    state character varying(12) DEFAULT 'pending'::character varying NOT NULL,
    outcome text,
    installed json,
    started_at timestamp(0) without time zone,
    finished_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    held_back json,
    restarts json
);


--
-- Name: package_rollout_machines_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.package_rollout_machines_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: package_rollout_machines_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.package_rollout_machines_id_seq OWNED BY public.package_rollout_machines.id;


--
-- Name: package_rollouts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.package_rollouts (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    created_by bigint,
    name character varying(200) NOT NULL,
    packages json NOT NULL,
    mode character varying(10) DEFAULT 'latest'::character varying NOT NULL,
    allow_downgrade boolean DEFAULT false NOT NULL,
    batch_size integer,
    stop_on_failure boolean DEFAULT true NOT NULL,
    reboot character varying(12) DEFAULT 'never'::character varying NOT NULL,
    scheduled_for timestamp(0) without time zone,
    state character varying(12) DEFAULT 'pending'::character varying NOT NULL,
    started_at timestamp(0) without time zone,
    finished_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: package_rollouts_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.package_rollouts_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: package_rollouts_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.package_rollouts_id_seq OWNED BY public.package_rollouts.id;


--
-- Name: panel_updates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.panel_updates (
    id bigint NOT NULL,
    version character varying(40) NOT NULL,
    from_version character varying(40) NOT NULL,
    status character varying(16) DEFAULT 'requested'::character varying NOT NULL,
    workspace_id bigint,
    requested_by bigint,
    error character varying(500),
    started_at timestamp(0) without time zone,
    finished_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    run_at timestamp(0) without time zone
);


--
-- Name: panel_updates_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.panel_updates_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: panel_updates_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.panel_updates_id_seq OWNED BY public.panel_updates.id;


--
-- Name: passkeys; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.passkeys (
    id bigint NOT NULL,
    user_id bigint NOT NULL,
    name character varying(255) NOT NULL,
    credential_id character varying(255) NOT NULL,
    credential json NOT NULL,
    last_used_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: passkeys_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.passkeys_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: passkeys_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.passkeys_id_seq OWNED BY public.passkeys.id;


--
-- Name: password_reset_tokens; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.password_reset_tokens (
    email character varying(255) NOT NULL,
    token character varying(255) NOT NULL,
    created_at timestamp(0) without time zone
);


--
-- Name: project_environments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.project_environments (
    id bigint NOT NULL,
    project_id bigint NOT NULL,
    name character varying(40) NOT NULL,
    "position" smallint DEFAULT '0'::smallint NOT NULL,
    source_id bigint,
    refresh character varying(8),
    refreshed_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    pull_request integer,
    head character varying(40),
    removing_at timestamp(0) without time zone
);


--
-- Name: project_environments_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.project_environments_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: project_environments_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.project_environments_id_seq OWNED BY public.project_environments.id;


--
-- Name: project_links; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.project_links (
    id bigint NOT NULL,
    project_id bigint NOT NULL,
    app_node_id bigint NOT NULL,
    resource_node_id bigint NOT NULL,
    env json,
    state character varying(16) DEFAULT 'pending'::character varying NOT NULL,
    error character varying(500),
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: project_links_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.project_links_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: project_links_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.project_links_id_seq OWNED BY public.project_links.id;


--
-- Name: project_machines; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.project_machines (
    id bigint NOT NULL,
    project_id bigint NOT NULL,
    machine_id bigint NOT NULL,
    host smallint NOT NULL,
    listen_port integer NOT NULL,
    public_key character varying(64),
    state character varying(16) DEFAULT 'pending'::character varying NOT NULL,
    error character varying(500),
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: project_machines_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.project_machines_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: project_machines_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.project_machines_id_seq OWNED BY public.project_machines.id;


--
-- Name: project_nodes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.project_nodes (
    id bigint NOT NULL,
    project_id bigint NOT NULL,
    machine_id bigint NOT NULL,
    name character varying(63) NOT NULL,
    kind character varying(16) NOT NULL,
    template character varying(63),
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    environment_id bigint,
    origin_id bigint,
    data_state character varying(12),
    data_error character varying(500),
    data_job_id uuid,
    data_at timestamp(0) without time zone,
    removing_at timestamp(0) without time zone
);


--
-- Name: project_nodes_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.project_nodes_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: project_nodes_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.project_nodes_id_seq OWNED BY public.project_nodes.id;


--
-- Name: projects; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.projects (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    uid character varying(12) NOT NULL,
    name character varying(80) NOT NULL,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    previews json
);


--
-- Name: projects_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.projects_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: projects_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.projects_id_seq OWNED BY public.projects.id;


--
-- Name: pulse_aggregates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.pulse_aggregates (
    id bigint NOT NULL,
    bucket integer NOT NULL,
    period integer NOT NULL,
    type character varying(255) NOT NULL,
    key text NOT NULL,
    key_hash uuid GENERATED ALWAYS AS ((md5(key))::uuid) STORED NOT NULL,
    aggregate character varying(255) NOT NULL,
    value numeric(20,2) NOT NULL,
    count integer
);


--
-- Name: pulse_aggregates_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.pulse_aggregates_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: pulse_aggregates_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.pulse_aggregates_id_seq OWNED BY public.pulse_aggregates.id;


--
-- Name: pulse_entries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.pulse_entries (
    id bigint NOT NULL,
    "timestamp" integer NOT NULL,
    type character varying(255) NOT NULL,
    key text NOT NULL,
    key_hash uuid GENERATED ALWAYS AS ((md5(key))::uuid) STORED NOT NULL,
    value bigint
);


--
-- Name: pulse_entries_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.pulse_entries_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: pulse_entries_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.pulse_entries_id_seq OWNED BY public.pulse_entries.id;


--
-- Name: pulse_values; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.pulse_values (
    id bigint NOT NULL,
    "timestamp" integer NOT NULL,
    type character varying(255) NOT NULL,
    key text NOT NULL,
    key_hash uuid GENERATED ALWAYS AS ((md5(key))::uuid) STORED NOT NULL,
    value text NOT NULL
);


--
-- Name: pulse_values_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.pulse_values_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: pulse_values_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.pulse_values_id_seq OWNED BY public.pulse_values.id;


--
-- Name: railway_services; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.railway_services (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    integration_id bigint NOT NULL,
    external_service_id bigint NOT NULL,
    railway_workspace_id character varying(64),
    project_id character varying(64) NOT NULL,
    project_name character varying(255) NOT NULL,
    environment_id character varying(64) NOT NULL,
    environment_name character varying(255) NOT NULL,
    service_id character varying(64) NOT NULL,
    service_name character varying(255) NOT NULL,
    details json,
    metrics json,
    cost json,
    sync_error text,
    synced_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: railway_services_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.railway_services_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: railway_services_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.railway_services_id_seq OWNED BY public.railway_services.id;


--
-- Name: saved_views; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.saved_views (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    user_id bigint NOT NULL,
    page character varying(40) NOT NULL,
    name character varying(60) NOT NULL,
    filters json NOT NULL,
    "position" integer DEFAULT 0 NOT NULL,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: saved_views_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.saved_views_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: saved_views_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.saved_views_id_seq OWNED BY public.saved_views.id;


--
-- Name: scim_group_members; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scim_group_members (
    scim_group_id bigint NOT NULL,
    scim_user_id bigint NOT NULL,
    created_at timestamp(0) without time zone
);


--
-- Name: scim_groups; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scim_groups (
    id bigint NOT NULL,
    uuid uuid NOT NULL,
    workspace_id bigint NOT NULL,
    external_id character varying(255),
    display_name character varying(255) NOT NULL,
    display_name_key character varying(255) NOT NULL,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: scim_users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scim_users (
    id bigint NOT NULL,
    uuid uuid NOT NULL,
    workspace_id bigint NOT NULL,
    user_id bigint NOT NULL,
    external_id character varying(255),
    user_name character varying(255) NOT NULL,
    user_name_key character varying(255) NOT NULL,
    active boolean DEFAULT true NOT NULL,
    created_user boolean DEFAULT false NOT NULL,
    resource json,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: service_groups; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.service_groups (
    id bigint NOT NULL,
    name character varying(60) NOT NULL,
    services json NOT NULL,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    icon_path character varying(255),
    workspace_id bigint NOT NULL
);


--
-- Name: scim_groups_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.scim_groups_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: scim_users_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.scim_users_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: service_groups_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.service_groups_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: scim_groups_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.scim_groups_id_seq OWNED BY public.scim_groups.id;


--
-- Name: scim_users_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.scim_users_id_seq OWNED BY public.scim_users.id;


--
-- Name: service_groups_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.service_groups_id_seq OWNED BY public.service_groups.id;


--
-- Name: service_samples; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.service_samples (
    id bigint NOT NULL,
    machine_id bigint NOT NULL,
    service character varying(300) NOT NULL,
    ts bigint NOT NULL,
    cpu double precision,
    mem_used bigint,
    net_rx bigint,
    net_tx bigint,
    pids integer
);


--
-- Name: service_samples_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.service_samples_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: service_samples_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.service_samples_id_seq OWNED BY public.service_samples.id;


--
-- Name: sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sessions (
    id character varying(255) NOT NULL,
    user_id bigint,
    ip_address character varying(45),
    user_agent text,
    payload text NOT NULL,
    last_activity integer NOT NULL
);


--
-- Name: slack_messages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.slack_messages (
    id bigint NOT NULL,
    chat_post_id bigint NOT NULL,
    integration_id bigint NOT NULL,
    channel character varying(40) NOT NULL,
    ts character varying(40) NOT NULL,
    kind character varying(20) NOT NULL,
    payload json NOT NULL,
    notes json,
    job_id uuid,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: slack_messages_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.slack_messages_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: slack_messages_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.slack_messages_id_seq OWNED BY public.slack_messages.id;


--
-- Name: social_accounts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.social_accounts (
    id bigint NOT NULL,
    user_id bigint NOT NULL,
    provider character varying(255) NOT NULL,
    provider_id character varying(255) NOT NULL,
    email character varying(255),
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: social_accounts_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.social_accounts_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: social_accounts_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.social_accounts_id_seq OWNED BY public.social_accounts.id;


--
-- Name: sso_identities; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sso_identities (
    id bigint NOT NULL,
    connection_id bigint NOT NULL,
    user_id bigint NOT NULL,
    subject character varying(255) NOT NULL,
    email character varying(255) NOT NULL,
    last_login_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: sso_identities_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.sso_identities_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: sso_identities_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.sso_identities_id_seq OWNED BY public.sso_identities.id;


--
-- Name: sso_sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sso_sessions (
    id bigint NOT NULL,
    connection_id bigint NOT NULL,
    user_id bigint NOT NULL,
    session_id character varying(255) NOT NULL,
    saml_name_id character varying(500),
    saml_name_id_format character varying(255),
    saml_session_index character varying(255),
    oidc_sid character varying(255),
    oidc_sub character varying(255),
    id_token text,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: sso_sessions_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.sso_sessions_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: sso_sessions_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.sso_sessions_id_seq OWNED BY public.sso_sessions.id;


--
-- Name: status_incident_updates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.status_incident_updates (
    id bigint NOT NULL,
    status_incident_id bigint NOT NULL,
    state character varying(20) NOT NULL,
    message text NOT NULL,
    user_id bigint,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: status_incident_updates_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.status_incident_updates_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: status_incident_updates_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.status_incident_updates_id_seq OWNED BY public.status_incident_updates.id;


--
-- Name: status_incidents; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.status_incidents (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    machine_id bigint,
    title character varying(120) NOT NULL,
    impact character varying(20) NOT NULL,
    state character varying(20) NOT NULL,
    user_id bigint,
    started_at timestamp(0) without time zone NOT NULL,
    resolved_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: status_incidents_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.status_incidents_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: status_incidents_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.status_incidents_id_seq OWNED BY public.status_incidents.id;


--
-- Name: status_pages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.status_pages (
    id bigint NOT NULL,
    machine_id bigint NOT NULL,
    slug character varying(60) NOT NULL,
    enabled boolean DEFAULT false NOT NULL,
    public boolean DEFAULT true NOT NULL,
    title character varying(80),
    description character varying(280),
    services json,
    include_new boolean DEFAULT false NOT NULL,
    show_uptime boolean DEFAULT true NOT NULL,
    notice character varying(500),
    notice_kind character varying(20),
    uptime json,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    page_title character varying(120),
    icon_path character varying(255),
    favicon_path character varying(255)
);


--
-- Name: status_pages_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.status_pages_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: status_pages_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.status_pages_id_seq OWNED BY public.status_pages.id;


--
-- Name: status_subscribers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.status_subscribers (
    id bigint NOT NULL,
    subscribable_type character varying(255) NOT NULL,
    subscribable_id bigint NOT NULL,
    email character varying(255) NOT NULL,
    token character varying(64) NOT NULL,
    confirmed_at timestamp(0) without time zone,
    confirm_sent_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: status_subscribers_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.status_subscribers_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: status_subscribers_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.status_subscribers_id_seq OWNED BY public.status_subscribers.id;


--
-- Name: taggables; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.taggables (
    tag_id bigint NOT NULL,
    taggable_type character varying(30) NOT NULL,
    taggable_id bigint NOT NULL
);


--
-- Name: tags; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tags (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    name character varying(141) NOT NULL,
    key character varying(141) NOT NULL,
    color character varying(20) DEFAULT 'gray'::character varying NOT NULL,
    description character varying(200),
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: tags_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.tags_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: tags_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.tags_id_seq OWNED BY public.tags.id;


--
-- Name: tailscale_changes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tailscale_changes (
    id bigint NOT NULL,
    integration_id bigint NOT NULL,
    machine_id bigint NOT NULL,
    user_id bigint,
    kind character varying(20) NOT NULL,
    state character varying(20) DEFAULT 'running'::character varying NOT NULL,
    step character varying(20) NOT NULL,
    manual boolean DEFAULT false NOT NULL,
    hostname character varying(63) NOT NULL,
    tags json,
    key_id character varying(64),
    key_expires_at timestamp(0) without time zone,
    job_id uuid,
    device_id character varying(64),
    result json,
    error text,
    checks integer DEFAULT 0 NOT NULL,
    step_started_at timestamp(0) without time zone,
    finished_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: tailscale_changes_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.tailscale_changes_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: tailscale_changes_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.tailscale_changes_id_seq OWNED BY public.tailscale_changes.id;


--
-- Name: tailscale_devices; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tailscale_devices (
    id bigint NOT NULL,
    integration_id bigint NOT NULL,
    machine_id bigint,
    device_id character varying(64) NOT NULL,
    name character varying(255) NOT NULL,
    hostname character varying(255) NOT NULL,
    addresses json,
    tags json,
    os character varying(40),
    client_version character varying(80),
    authorized boolean DEFAULT true NOT NULL,
    external boolean DEFAULT false NOT NULL,
    connected boolean,
    endpoints json,
    linked_by character varying(20),
    created_at_tailnet timestamp(0) without time zone,
    last_seen_at timestamp(0) without time zone,
    synced_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: tailscale_devices_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.tailscale_devices_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: tailscale_devices_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.tailscale_devices_id_seq OWNED BY public.tailscale_devices.id;


--
-- Name: telegram_bots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.telegram_bots (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    hook uuid NOT NULL,
    secret text NOT NULL,
    token_hash character varying(64) NOT NULL,
    username character varying(64),
    state character varying(20) NOT NULL,
    error character varying(300),
    last_update_id bigint,
    registered_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: telegram_bots_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.telegram_bots_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: telegram_bots_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.telegram_bots_id_seq OWNED BY public.telegram_bots.id;


--
-- Name: theme_shares; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.theme_shares (
    id bigint NOT NULL,
    token character varying(32) NOT NULL,
    workspace_id bigint NOT NULL,
    user_id bigint,
    name character varying(80) NOT NULL,
    css text NOT NULL,
    imports integer DEFAULT 0 NOT NULL,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: theme_shares_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.theme_shares_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: theme_shares_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.theme_shares_id_seq OWNED BY public.theme_shares.id;


--
-- Name: traffic_rollups; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.traffic_rollups (
    id bigint NOT NULL,
    machine_id bigint NOT NULL,
    site character varying(120) NOT NULL,
    bucket bigint NOT NULL,
    seconds integer NOT NULL,
    requests bigint DEFAULT '0'::bigint NOT NULL,
    status_2xx bigint DEFAULT '0'::bigint NOT NULL,
    status_3xx bigint DEFAULT '0'::bigint NOT NULL,
    status_4xx bigint DEFAULT '0'::bigint NOT NULL,
    status_5xx bigint DEFAULT '0'::bigint NOT NULL,
    bytes bigint DEFAULT '0'::bigint NOT NULL,
    p50_ms double precision,
    p95_ms double precision,
    visitors bigint DEFAULT '0'::bigint NOT NULL,
    paths text,
    referrers text,
    rolled boolean DEFAULT false NOT NULL
);


--
-- Name: traffic_rollups_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.traffic_rollups_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: traffic_rollups_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.traffic_rollups_id_seq OWNED BY public.traffic_rollups.id;


--
-- Name: user_notes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_notes (
    id bigint NOT NULL,
    user_id bigint NOT NULL,
    author_id bigint,
    author_name character varying(255),
    body text NOT NULL,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: user_notes_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.user_notes_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: user_notes_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.user_notes_id_seq OWNED BY public.user_notes.id;


--
-- Name: user_workspace; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_workspace (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    user_id bigint NOT NULL,
    role character varying(255) DEFAULT 'member'::character varying NOT NULL,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    onboarding_dismissed_at timestamp(0) without time zone,
    pinned_at timestamp(0) without time zone,
    alert_emails character varying(10) DEFAULT 'all'::character varying NOT NULL,
    weekly_summary boolean DEFAULT true NOT NULL,
    custom_role_id bigint
);


--
-- Name: user_workspace_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.user_workspace_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: user_workspace_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.user_workspace_id_seq OWNED BY public.user_workspace.id;


--
-- Name: users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.users (
    id bigint NOT NULL,
    name character varying(255) NOT NULL,
    email character varying(255) NOT NULL,
    email_verified_at timestamp(0) without time zone,
    password character varying(255) NOT NULL,
    remember_token character varying(100),
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    two_factor_secret text,
    two_factor_recovery_codes text,
    two_factor_confirmed_at timestamp(0) without time zone,
    avatar_path character varying(255),
    mcp_terms_accepted_at timestamp(0) without time zone,
    is_admin boolean DEFAULT false NOT NULL,
    suspended_at timestamp(0) without time zone,
    suspended_reason character varying(500),
    early_access_at timestamp(0) without time zone,
    locale character varying(8),
    password_set_at timestamp(0) without time zone,
    signup_source json,
    trial_used_at timestamp(0) without time zone,
    nav_layout character varying(16),
    integrations_promo_seen_at timestamp(0) without time zone,
    sessions_ended_at bigint,
    appearance character varying(16),
    appearance_version integer DEFAULT 0 NOT NULL,
    marketing_emails_at timestamp(0) without time zone,
    blur_ips boolean DEFAULT false NOT NULL,
    dashboard_design character varying(16)
);


--
-- Name: users_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.users_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: users_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.users_id_seq OWNED BY public.users.id;


--
-- Name: vulnerabilities; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.vulnerabilities (
    id bigint NOT NULL,
    cve character varying(80) NOT NULL,
    title character varying(300),
    summary text,
    severity character varying(10) DEFAULT 'unknown'::character varying NOT NULL,
    severity_by character varying(10),
    cvss numeric(3,1),
    epss numeric(6,5),
    exploited boolean DEFAULT false NOT NULL,
    exploited_since date,
    ransomware boolean DEFAULT false NOT NULL,
    published_at timestamp(0) without time zone,
    sources json,
    advisories json,
    "references" json,
    products json,
    nvd_checked_at timestamp(0) without time zone,
    epss_checked_at timestamp(0) without time zone,
    announced_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: vulnerabilities_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.vulnerabilities_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: vulnerabilities_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.vulnerabilities_id_seq OWNED BY public.vulnerabilities.id;


--
-- Name: workflow_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workflow_runs (
    id bigint NOT NULL,
    workflow_id bigint NOT NULL,
    user_id bigint,
    state character varying(12) DEFAULT 'running'::character varying NOT NULL,
    trigger json NOT NULL,
    graph json NOT NULL,
    steps json NOT NULL,
    frontier json NOT NULL,
    logs json NOT NULL,
    started_at timestamp(0) without time zone NOT NULL,
    finished_at timestamp(0) without time zone,
    wake_at timestamp(0) without time zone,
    impersonation_session_id bigint,
    host_control boolean DEFAULT true NOT NULL,
    agent json
);


--
-- Name: workflow_runs_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.workflow_runs_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: workflow_runs_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.workflow_runs_id_seq OWNED BY public.workflow_runs.id;


--
-- Name: workflows; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workflows (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    run_as bigint,
    name character varying(80) NOT NULL,
    description character varying(280),
    enabled boolean DEFAULT false NOT NULL,
    trigger character varying(40) DEFAULT 'manual'::character varying NOT NULL,
    graph json NOT NULL,
    webhook_hash character varying(64),
    webhook_token text,
    next_run_at timestamp(0) without time zone,
    last_run_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    internal boolean DEFAULT false NOT NULL,
    host_control boolean DEFAULT true NOT NULL,
    agent_access character varying(8) DEFAULT 'off'::character varying NOT NULL
);


--
-- Name: workflows_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.workflows_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: workflows_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.workflows_id_seq OWNED BY public.workflows.id;


--
-- Name: workspace_ai_keys; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workspace_ai_keys (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    provider character varying(20) NOT NULL,
    key text NOT NULL,
    hint character varying(12) NOT NULL,
    model character varying(80),
    user_id bigint,
    verified_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    base_url character varying(255)
);


--
-- Name: workspace_ai_keys_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.workspace_ai_keys_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: workspace_ai_keys_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.workspace_ai_keys_id_seq OWNED BY public.workspace_ai_keys.id;


--
-- Name: workspace_ai_models; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workspace_ai_models (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    feature character varying(20) NOT NULL,
    provider character varying(20) NOT NULL,
    model character varying(120) NOT NULL,
    user_id bigint,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: workspace_ai_models_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.workspace_ai_models_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: workspace_ai_models_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.workspace_ai_models_id_seq OWNED BY public.workspace_ai_models.id;


--
-- Name: workspace_ai_usage; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workspace_ai_usage (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    day date NOT NULL,
    provider character varying(20) NOT NULL,
    model character varying(120) NOT NULL,
    feature character varying(20) NOT NULL,
    requests integer DEFAULT 0 NOT NULL,
    input_tokens bigint DEFAULT '0'::bigint NOT NULL,
    output_tokens bigint DEFAULT '0'::bigint NOT NULL,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: workspace_ai_usage_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.workspace_ai_usage_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: workspace_ai_usage_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.workspace_ai_usage_id_seq OWNED BY public.workspace_ai_usage.id;


--
-- Name: workspace_custom_roles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workspace_custom_roles (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    name character varying(40) NOT NULL,
    description character varying(160),
    permissions json NOT NULL,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: workspace_custom_roles_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.workspace_custom_roles_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: workspace_custom_roles_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.workspace_custom_roles_id_seq OWNED BY public.workspace_custom_roles.id;


--
-- Name: workspace_domains; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workspace_domains (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    purpose character varying(12) NOT NULL,
    hostname character varying(255),
    path character varying(60),
    status_page_slug character varying(60),
    cloudflare_id character varying(64),
    state character varying(12) DEFAULT 'pending'::character varying NOT NULL,
    ssl_state character varying(40),
    verification json,
    error text,
    verified_at timestamp(0) without time zone,
    checked_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: workspace_domains_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.workspace_domains_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: workspace_domains_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.workspace_domains_id_seq OWNED BY public.workspace_domains.id;


--
-- Name: workspace_email_domains; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workspace_email_domains (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    domain character varying(253) NOT NULL,
    token character varying(64) NOT NULL,
    verified_at timestamp(0) without time zone,
    checked_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: workspace_email_domains_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.workspace_email_domains_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: workspace_email_domains_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.workspace_email_domains_id_seq OWNED BY public.workspace_email_domains.id;


--
-- Name: workspace_invitations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workspace_invitations (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    email character varying(255) NOT NULL,
    role character varying(255) NOT NULL,
    token character varying(64) NOT NULL,
    invited_by bigint,
    expires_at timestamp(0) without time zone NOT NULL,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    custom_role_id bigint,
    impersonation_session_id bigint
);


--
-- Name: workspace_invitations_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.workspace_invitations_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: workspace_invitations_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.workspace_invitations_id_seq OWNED BY public.workspace_invitations.id;


--
-- Name: workspace_join_requests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workspace_join_requests (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    user_id bigint NOT NULL,
    domain character varying(253),
    state character varying(16) DEFAULT 'pending'::character varying NOT NULL,
    decided_by bigint,
    decided_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: workspace_join_requests_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.workspace_join_requests_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: workspace_join_requests_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.workspace_join_requests_id_seq OWNED BY public.workspace_join_requests.id;


--
-- Name: workspace_log_stores; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workspace_log_stores (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    driver character varying(10) DEFAULT 'pgsql'::character varying NOT NULL,
    host character varying(255) NOT NULL,
    port integer DEFAULT 5432 NOT NULL,
    database character varying(120) NOT NULL,
    username character varying(120) NOT NULL,
    password text NOT NULL,
    enabled boolean DEFAULT false NOT NULL,
    prune boolean DEFAULT true NOT NULL,
    status character varying(12) DEFAULT 'ok'::character varying NOT NULL,
    last_error text,
    last_ok_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: workspace_log_stores_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.workspace_log_stores_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: workspace_log_stores_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.workspace_log_stores_id_seq OWNED BY public.workspace_log_stores.id;


--
-- Name: workspace_scim_tokens; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workspace_scim_tokens (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    name character varying(80) NOT NULL,
    token_hash character varying(64) NOT NULL,
    token_prefix character varying(16) NOT NULL,
    last_used_at timestamp(0) without time zone,
    last_used_ip character varying(45),
    created_by bigint,
    revoked_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    ceiling json
);


--
-- Name: workspace_sso_connections; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workspace_sso_connections (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    uid character varying(32) NOT NULL,
    type character varying(8) NOT NULL,
    name character varying(80) NOT NULL,
    enabled boolean DEFAULT false NOT NULL,
    issuer character varying(500),
    client_id character varying(500),
    client_secret text,
    scopes character varying(500) DEFAULT 'openid email profile'::character varying NOT NULL,
    discovery json,
    discovery_fetched_at timestamp(0) without time zone,
    jwks json,
    jwks_fetched_at timestamp(0) without time zone,
    idp_entity_id character varying(500),
    idp_sso_url character varying(1000),
    idp_certificates json,
    idp_metadata_url character varying(1000),
    sign_requests boolean DEFAULT false NOT NULL,
    want_assertions_signed boolean DEFAULT true NOT NULL,
    sp_certificate text,
    sp_private_key text,
    email_attribute character varying(255),
    name_attribute character varying(255),
    allow_idp_initiated boolean DEFAULT false NOT NULL,
    default_role character varying(16) DEFAULT 'member'::character varying NOT NULL,
    default_custom_role_id bigint,
    group_attribute character varying(255) DEFAULT 'groups'::character varying NOT NULL,
    sync_roles boolean DEFAULT false NOT NULL,
    tested_at timestamp(0) without time zone,
    last_used_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    sp_encryption_certificate text,
    sp_encryption_private_key text,
    sp_encryption_next_certificate text,
    sp_encryption_next_private_key text,
    require_encrypted_assertions boolean DEFAULT true NOT NULL,
    idp_slo_url character varying(1000),
    idp_metadata_slo_url character varying(1000),
    idp_slo_response_url character varying(1000),
    idp_metadata_refreshed_at timestamp(0) without time zone,
    idp_metadata_error character varying(500),
    shared_redirect_uri boolean DEFAULT false NOT NULL,
    ceiling json,
    proved_trust json
);


--
-- Name: workspace_sso_connections_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.workspace_sso_connections_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: workspace_sso_connections_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.workspace_sso_connections_id_seq OWNED BY public.workspace_sso_connections.id;


--
-- Name: workspace_sso_role_mappings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workspace_sso_role_mappings (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    "group" character varying(255) NOT NULL,
    role character varying(16) NOT NULL,
    custom_role_id bigint,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: workspace_sso_role_mappings_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.workspace_sso_role_mappings_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: workspace_sso_role_mappings_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.workspace_sso_role_mappings_id_seq OWNED BY public.workspace_sso_role_mappings.id;


--
-- Name: workspace_sso_connection_domains; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workspace_sso_connection_domains (
    id bigint NOT NULL,
    connection_id bigint NOT NULL,
    email_domain_id bigint NOT NULL,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: workspace_sso_connection_domains_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.workspace_sso_connection_domains_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: workspace_sso_connection_domains_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.workspace_sso_connection_domains_id_seq OWNED BY public.workspace_sso_connection_domains.id;


--
-- Name: workspace_status_pages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workspace_status_pages (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    slug character varying(60) NOT NULL,
    enabled boolean DEFAULT false NOT NULL,
    public boolean DEFAULT true NOT NULL,
    title character varying(80),
    description character varying(280),
    notice text,
    notice_kind character varying(16),
    show_uptime boolean DEFAULT true NOT NULL,
    machines json,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    monitors json,
    new_machines character varying(16) DEFAULT 'machine'::character varying NOT NULL,
    layout json,
    page_title character varying(120),
    icon_path character varying(255),
    favicon_path character varying(255),
    tags json
);


--
-- Name: workspace_scim_tokens_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.workspace_scim_tokens_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: workspace_status_pages_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.workspace_status_pages_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: workspace_scim_tokens_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.workspace_scim_tokens_id_seq OWNED BY public.workspace_scim_tokens.id;


--
-- Name: workspace_status_pages_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.workspace_status_pages_id_seq OWNED BY public.workspace_status_pages.id;


--
-- Name: workspace_visits; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workspace_visits (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    user_id bigint NOT NULL,
    day date NOT NULL,
    source character varying(16) DEFAULT 'panel'::character varying NOT NULL
);


--
-- Name: workspace_visits_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.workspace_visits_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: workspace_visits_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.workspace_visits_id_seq OWNED BY public.workspace_visits.id;


--
-- Name: workspaces; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workspaces (
    id bigint NOT NULL,
    owner_id bigint NOT NULL,
    name character varying(255) NOT NULL,
    slug character varying(32) NOT NULL,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    plan character varying(255),
    billing_interval character varying(255),
    trial_ends_at timestamp(0) without time zone,
    logo_path character varying(255),
    alert_email boolean DEFAULT true NOT NULL,
    alert_webhook_url text,
    summary_sent_at timestamp(0) without time zone,
    plan_source character varying(16),
    manual_plan_until timestamp(0) without time zone,
    machine_limit_override integer,
    plan_note character varying(200),
    dismissed_issues json,
    require_two_factor boolean DEFAULT false NOT NULL,
    mcp_call_limit_override integer,
    plan_grace_until timestamp(0) without time zone,
    followup_sent_at timestamp(0) without time zone,
    company_legal_name character varying(255),
    company_number character varying(255),
    company_tax_id character varying(255),
    company_address text,
    company_country character varying(255),
    company_contact_name character varying(255),
    company_contact_title character varying(255),
    company_contact_email character varying(255),
    connect_nudge_sent_at timestamp(0) without time zone,
    alert_muted json,
    welcome json,
    onboarded_at timestamp(0) without time zone,
    trial_plan character varying(255),
    trial_reminded_3d_at timestamp(0) without time zone,
    trial_reminded_1d_at timestamp(0) without time zone,
    trial_ended_emailed_at timestamp(0) without time zone,
    trial_emails_off_at timestamp(0) without time zone,
    trial_last_ends_at timestamp(0) without time zone,
    theme_css text,
    theme_draft_css text,
    theme_draft_user_id bigint,
    theme_published_at timestamp(0) without time zone,
    domain_join character varying(16) DEFAULT 'off'::character varying NOT NULL,
    domain_join_role character varying(16) DEFAULT 'member'::character varying NOT NULL,
    domain_join_custom_role_id bigint,
    require_google_sign_in boolean DEFAULT false NOT NULL,
    alert_telegram_chat character varying(64),
    alert_telegram_token text,
    code_repository json,
    require_sso boolean DEFAULT false NOT NULL,
    scim_default_role character varying(16) DEFAULT 'member'::character varying NOT NULL,
    scim_default_custom_role_id bigint
);


--
-- Name: workspaces_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.workspaces_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: workspaces_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.workspaces_id_seq OWNED BY public.workspaces.id;


--
-- Name: account_events id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.account_events ALTER COLUMN id SET DEFAULT nextval('public.account_events_id_seq'::regclass);


--
-- Name: activities id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.activities ALTER COLUMN id SET DEFAULT nextval('public.activities_id_seq'::regclass);


--
-- Name: admin_actions id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admin_actions ALTER COLUMN id SET DEFAULT nextval('public.admin_actions_id_seq'::regclass);


--
-- Name: agent_fixes id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_fixes ALTER COLUMN id SET DEFAULT nextval('public.agent_fixes_id_seq'::regclass);


--
-- Name: agent_task_queue id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_task_queue ALTER COLUMN id SET DEFAULT nextval('public.agent_task_queue_id_seq'::regclass);


--
-- Name: agent_tasks id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_tasks ALTER COLUMN id SET DEFAULT nextval('public.agent_tasks_id_seq'::regclass);


--
-- Name: app_deploy_hooks id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_deploy_hooks ALTER COLUMN id SET DEFAULT nextval('public.app_deploy_hooks_id_seq'::regclass);


--
-- Name: app_installs id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_installs ALTER COLUMN id SET DEFAULT nextval('public.app_installs_id_seq'::regclass);


--
-- Name: app_elastic_nodes id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_elastic_nodes ALTER COLUMN id SET DEFAULT nextval('public.app_elastic_nodes_id_seq'::regclass);


--
-- Name: app_load_balancers id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_load_balancers ALTER COLUMN id SET DEFAULT nextval('public.app_load_balancers_id_seq'::regclass);


--
-- Name: app_remotes id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_remotes ALTER COLUMN id SET DEFAULT nextval('public.app_remotes_id_seq'::regclass);


--
-- Name: app_scaling_events id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_scaling_events ALTER COLUMN id SET DEFAULT nextval('public.app_scaling_events_id_seq'::regclass);


--
-- Name: backup_destinations id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.backup_destinations ALTER COLUMN id SET DEFAULT nextval('public.backup_destinations_id_seq'::regclass);


--
-- Name: backups id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.backups ALTER COLUMN id SET DEFAULT nextval('public.backups_id_seq'::regclass);


--
-- Name: chat_identities id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_identities ALTER COLUMN id SET DEFAULT nextval('public.chat_identities_id_seq'::regclass);


--
-- Name: chat_posts id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_posts ALTER COLUMN id SET DEFAULT nextval('public.chat_posts_id_seq'::regclass);


--
-- Name: container_images id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.container_images ALTER COLUMN id SET DEFAULT nextval('public.container_images_id_seq'::regclass);


--
-- Name: container_registries id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.container_registries ALTER COLUMN id SET DEFAULT nextval('public.container_registries_id_seq'::regclass);


--
-- Name: daemon_enrolments id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.daemon_enrolments ALTER COLUMN id SET DEFAULT nextval('public.daemon_enrolments_id_seq'::regclass);


--
-- Name: daemon_releases id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.daemon_releases ALTER COLUMN id SET DEFAULT nextval('public.daemon_releases_id_seq'::regclass);


--
-- Name: deploy_sources id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.deploy_sources ALTER COLUMN id SET DEFAULT nextval('public.deploy_sources_id_seq'::regclass);


--
-- Name: docker_hub_apps id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.docker_hub_apps ALTER COLUMN id SET DEFAULT nextval('public.docker_hub_apps_id_seq'::regclass);


--
-- Name: email_campaign_sends id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_campaign_sends ALTER COLUMN id SET DEFAULT nextval('public.email_campaign_sends_id_seq'::regclass);


--
-- Name: email_unsubscribes id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_unsubscribes ALTER COLUMN id SET DEFAULT nextval('public.email_unsubscribes_id_seq'::regclass);


--
-- Name: external_service_links id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.external_service_links ALTER COLUMN id SET DEFAULT nextval('public.external_service_links_id_seq'::regclass);


--
-- Name: external_services id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.external_services ALTER COLUMN id SET DEFAULT nextval('public.external_services_id_seq'::regclass);


--
-- Name: failed_jobs id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.failed_jobs ALTER COLUMN id SET DEFAULT nextval('public.failed_jobs_id_seq'::regclass);


--
-- Name: github_app_settings id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.github_app_settings ALTER COLUMN id SET DEFAULT nextval('public.github_app_settings_id_seq'::regclass);


--
-- Name: github_installations id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.github_installations ALTER COLUMN id SET DEFAULT nextval('public.github_installations_id_seq'::regclass);


--
-- Name: gitlab_project_hooks id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.gitlab_project_hooks ALTER COLUMN id SET DEFAULT nextval('public.gitlab_project_hooks_id_seq'::regclass);


--
-- Name: image_vulnerabilities id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.image_vulnerabilities ALTER COLUMN id SET DEFAULT nextval('public.image_vulnerabilities_id_seq'::regclass);


--
-- Name: impersonation_sessions id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.impersonation_sessions ALTER COLUMN id SET DEFAULT nextval('public.impersonation_sessions_id_seq'::regclass);


--
-- Name: impersonation_views id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.impersonation_views ALTER COLUMN id SET DEFAULT nextval('public.impersonation_views_id_seq'::regclass);


--
-- Name: import_items id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.import_items ALTER COLUMN id SET DEFAULT nextval('public.import_items_id_seq'::regclass);


--
-- Name: imports id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.imports ALTER COLUMN id SET DEFAULT nextval('public.imports_id_seq'::regclass);


--
-- Name: integration_apps id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integration_apps ALTER COLUMN id SET DEFAULT nextval('public.integration_apps_id_seq'::regclass);


--
-- Name: integration_buckets id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integration_buckets ALTER COLUMN id SET DEFAULT nextval('public.integration_buckets_id_seq'::regclass);


--
-- Name: integration_dns_records id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integration_dns_records ALTER COLUMN id SET DEFAULT nextval('public.integration_dns_records_id_seq'::regclass);


--
-- Name: integration_events id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integration_events ALTER COLUMN id SET DEFAULT nextval('public.integration_events_id_seq'::regclass);


--
-- Name: integration_incidents id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integration_incidents ALTER COLUMN id SET DEFAULT nextval('public.integration_incidents_id_seq'::regclass);


--
-- Name: integration_operations id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integration_operations ALTER COLUMN id SET DEFAULT nextval('public.integration_operations_id_seq'::regclass);


--
-- Name: integration_servers id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integration_servers ALTER COLUMN id SET DEFAULT nextval('public.integration_servers_id_seq'::regclass);


--
-- Name: integrations id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integrations ALTER COLUMN id SET DEFAULT nextval('public.integrations_id_seq'::regclass);


--
-- Name: jobs id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.jobs ALTER COLUMN id SET DEFAULT nextval('public.jobs_id_seq'::regclass);


--
-- Name: log_entries id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.log_entries ALTER COLUMN id SET DEFAULT nextval('public.log_entries_id_seq'::regclass);


--
-- Name: machine_move_apps id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_move_apps ALTER COLUMN id SET DEFAULT nextval('public.machine_move_apps_id_seq'::regclass);


--
-- Name: machine_move_copies id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_move_copies ALTER COLUMN id SET DEFAULT nextval('public.machine_move_copies_id_seq'::regclass);


--
-- Name: machine_moves id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_moves ALTER COLUMN id SET DEFAULT nextval('public.machine_moves_id_seq'::regclass);


--
-- Name: machine_package_updates id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_package_updates ALTER COLUMN id SET DEFAULT nextval('public.machine_package_updates_id_seq'::regclass);


--
-- Name: machine_policies id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_policies ALTER COLUMN id SET DEFAULT nextval('public.machine_policies_id_seq'::regclass);


--
-- Name: machine_readmes id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_readmes ALTER COLUMN id SET DEFAULT nextval('public.machine_readmes_id_seq'::regclass);


--
-- Name: machine_samples id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_samples ALTER COLUMN id SET DEFAULT nextval('public.machine_samples_id_seq'::regclass);


--
-- Name: machine_ssh_access id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_ssh_access ALTER COLUMN id SET DEFAULT nextval('public.machine_ssh_access_id_seq'::regclass);


--
-- Name: machine_vulnerabilities id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_vulnerabilities ALTER COLUMN id SET DEFAULT nextval('public.machine_vulnerabilities_id_seq'::regclass);


--
-- Name: machines id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machines ALTER COLUMN id SET DEFAULT nextval('public.machines_id_seq'::regclass);


--
-- Name: mail_failures id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mail_failures ALTER COLUMN id SET DEFAULT nextval('public.mail_failures_id_seq'::regclass);


--
-- Name: maintenance_windows id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.maintenance_windows ALTER COLUMN id SET DEFAULT nextval('public.maintenance_windows_id_seq'::regclass);


--
-- Name: mcp_call_packs id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_call_packs ALTER COLUMN id SET DEFAULT nextval('public.mcp_call_packs_id_seq'::regclass);


--
-- Name: mcp_oauth_clients id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_oauth_clients ALTER COLUMN id SET DEFAULT nextval('public.mcp_oauth_clients_id_seq'::regclass);


--
-- Name: mcp_oauth_codes id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_oauth_codes ALTER COLUMN id SET DEFAULT nextval('public.mcp_oauth_codes_id_seq'::regclass);


--
-- Name: mcp_tokens id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_tokens ALTER COLUMN id SET DEFAULT nextval('public.mcp_tokens_id_seq'::regclass);


--
-- Name: mcp_tool_calls id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_tool_calls ALTER COLUMN id SET DEFAULT nextval('public.mcp_tool_calls_id_seq'::regclass);


--
-- Name: mcp_usage id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_usage ALTER COLUMN id SET DEFAULT nextval('public.mcp_usage_id_seq'::regclass);


--
-- Name: migrations id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.migrations ALTER COLUMN id SET DEFAULT nextval('public.migrations_id_seq'::regclass);


--
-- Name: monitor_checks id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.monitor_checks ALTER COLUMN id SET DEFAULT nextval('public.monitor_checks_id_seq'::regclass);


--
-- Name: monitor_incidents id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.monitor_incidents ALTER COLUMN id SET DEFAULT nextval('public.monitor_incidents_id_seq'::regclass);


--
-- Name: monitors id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.monitors ALTER COLUMN id SET DEFAULT nextval('public.monitors_id_seq'::regclass);


--
-- Name: netbird_peers id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.netbird_peers ALTER COLUMN id SET DEFAULT nextval('public.netbird_peers_id_seq'::regclass);


--
-- Name: package_rollout_machines id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.package_rollout_machines ALTER COLUMN id SET DEFAULT nextval('public.package_rollout_machines_id_seq'::regclass);


--
-- Name: package_rollouts id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.package_rollouts ALTER COLUMN id SET DEFAULT nextval('public.package_rollouts_id_seq'::regclass);


--
-- Name: panel_updates id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.panel_updates ALTER COLUMN id SET DEFAULT nextval('public.panel_updates_id_seq'::regclass);


--
-- Name: passkeys id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.passkeys ALTER COLUMN id SET DEFAULT nextval('public.passkeys_id_seq'::regclass);


--
-- Name: project_environments id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_environments ALTER COLUMN id SET DEFAULT nextval('public.project_environments_id_seq'::regclass);


--
-- Name: project_links id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_links ALTER COLUMN id SET DEFAULT nextval('public.project_links_id_seq'::regclass);


--
-- Name: project_machines id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_machines ALTER COLUMN id SET DEFAULT nextval('public.project_machines_id_seq'::regclass);


--
-- Name: project_nodes id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_nodes ALTER COLUMN id SET DEFAULT nextval('public.project_nodes_id_seq'::regclass);


--
-- Name: projects id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.projects ALTER COLUMN id SET DEFAULT nextval('public.projects_id_seq'::regclass);


--
-- Name: pulse_aggregates id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pulse_aggregates ALTER COLUMN id SET DEFAULT nextval('public.pulse_aggregates_id_seq'::regclass);


--
-- Name: pulse_entries id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pulse_entries ALTER COLUMN id SET DEFAULT nextval('public.pulse_entries_id_seq'::regclass);


--
-- Name: pulse_values id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pulse_values ALTER COLUMN id SET DEFAULT nextval('public.pulse_values_id_seq'::regclass);


--
-- Name: railway_services id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.railway_services ALTER COLUMN id SET DEFAULT nextval('public.railway_services_id_seq'::regclass);


--
-- Name: saved_views id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.saved_views ALTER COLUMN id SET DEFAULT nextval('public.saved_views_id_seq'::regclass);


--
-- Name: scim_groups id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scim_groups ALTER COLUMN id SET DEFAULT nextval('public.scim_groups_id_seq'::regclass);


--
-- Name: scim_users id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scim_users ALTER COLUMN id SET DEFAULT nextval('public.scim_users_id_seq'::regclass);


--
-- Name: service_groups id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_groups ALTER COLUMN id SET DEFAULT nextval('public.service_groups_id_seq'::regclass);


--
-- Name: service_samples id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_samples ALTER COLUMN id SET DEFAULT nextval('public.service_samples_id_seq'::regclass);


--
-- Name: slack_messages id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.slack_messages ALTER COLUMN id SET DEFAULT nextval('public.slack_messages_id_seq'::regclass);


--
-- Name: social_accounts id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.social_accounts ALTER COLUMN id SET DEFAULT nextval('public.social_accounts_id_seq'::regclass);


--
-- Name: sso_identities id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sso_identities ALTER COLUMN id SET DEFAULT nextval('public.sso_identities_id_seq'::regclass);


--
-- Name: sso_sessions id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sso_sessions ALTER COLUMN id SET DEFAULT nextval('public.sso_sessions_id_seq'::regclass);


--
-- Name: status_incident_updates id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.status_incident_updates ALTER COLUMN id SET DEFAULT nextval('public.status_incident_updates_id_seq'::regclass);


--
-- Name: status_incidents id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.status_incidents ALTER COLUMN id SET DEFAULT nextval('public.status_incidents_id_seq'::regclass);


--
-- Name: status_pages id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.status_pages ALTER COLUMN id SET DEFAULT nextval('public.status_pages_id_seq'::regclass);


--
-- Name: status_subscribers id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.status_subscribers ALTER COLUMN id SET DEFAULT nextval('public.status_subscribers_id_seq'::regclass);


--
-- Name: tags id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tags ALTER COLUMN id SET DEFAULT nextval('public.tags_id_seq'::regclass);


--
-- Name: tailscale_changes id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tailscale_changes ALTER COLUMN id SET DEFAULT nextval('public.tailscale_changes_id_seq'::regclass);


--
-- Name: tailscale_devices id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tailscale_devices ALTER COLUMN id SET DEFAULT nextval('public.tailscale_devices_id_seq'::regclass);


--
-- Name: telegram_bots id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.telegram_bots ALTER COLUMN id SET DEFAULT nextval('public.telegram_bots_id_seq'::regclass);


--
-- Name: theme_shares id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.theme_shares ALTER COLUMN id SET DEFAULT nextval('public.theme_shares_id_seq'::regclass);


--
-- Name: traffic_rollups id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.traffic_rollups ALTER COLUMN id SET DEFAULT nextval('public.traffic_rollups_id_seq'::regclass);


--
-- Name: user_notes id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_notes ALTER COLUMN id SET DEFAULT nextval('public.user_notes_id_seq'::regclass);


--
-- Name: user_workspace id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_workspace ALTER COLUMN id SET DEFAULT nextval('public.user_workspace_id_seq'::regclass);


--
-- Name: users id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users ALTER COLUMN id SET DEFAULT nextval('public.users_id_seq'::regclass);


--
-- Name: vulnerabilities id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.vulnerabilities ALTER COLUMN id SET DEFAULT nextval('public.vulnerabilities_id_seq'::regclass);


--
-- Name: workflow_runs id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflow_runs ALTER COLUMN id SET DEFAULT nextval('public.workflow_runs_id_seq'::regclass);


--
-- Name: workflows id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflows ALTER COLUMN id SET DEFAULT nextval('public.workflows_id_seq'::regclass);


--
-- Name: workspace_ai_keys id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_ai_keys ALTER COLUMN id SET DEFAULT nextval('public.workspace_ai_keys_id_seq'::regclass);


--
-- Name: workspace_ai_models id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_ai_models ALTER COLUMN id SET DEFAULT nextval('public.workspace_ai_models_id_seq'::regclass);


--
-- Name: workspace_ai_usage id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_ai_usage ALTER COLUMN id SET DEFAULT nextval('public.workspace_ai_usage_id_seq'::regclass);


--
-- Name: workspace_custom_roles id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_custom_roles ALTER COLUMN id SET DEFAULT nextval('public.workspace_custom_roles_id_seq'::regclass);


--
-- Name: workspace_domains id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_domains ALTER COLUMN id SET DEFAULT nextval('public.workspace_domains_id_seq'::regclass);


--
-- Name: workspace_email_domains id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_email_domains ALTER COLUMN id SET DEFAULT nextval('public.workspace_email_domains_id_seq'::regclass);


--
-- Name: workspace_invitations id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_invitations ALTER COLUMN id SET DEFAULT nextval('public.workspace_invitations_id_seq'::regclass);


--
-- Name: workspace_join_requests id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_join_requests ALTER COLUMN id SET DEFAULT nextval('public.workspace_join_requests_id_seq'::regclass);


--
-- Name: workspace_log_stores id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_log_stores ALTER COLUMN id SET DEFAULT nextval('public.workspace_log_stores_id_seq'::regclass);


--
-- Name: workspace_scim_tokens id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_scim_tokens ALTER COLUMN id SET DEFAULT nextval('public.workspace_scim_tokens_id_seq'::regclass);


--
-- Name: workspace_sso_connections id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_sso_connections ALTER COLUMN id SET DEFAULT nextval('public.workspace_sso_connections_id_seq'::regclass);


--
-- Name: workspace_sso_role_mappings id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_sso_role_mappings ALTER COLUMN id SET DEFAULT nextval('public.workspace_sso_role_mappings_id_seq'::regclass);


--
-- Name: workspace_sso_connection_domains id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_sso_connection_domains ALTER COLUMN id SET DEFAULT nextval('public.workspace_sso_connection_domains_id_seq'::regclass);


--
-- Name: workspace_status_pages id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_status_pages ALTER COLUMN id SET DEFAULT nextval('public.workspace_status_pages_id_seq'::regclass);


--
-- Name: workspace_visits id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_visits ALTER COLUMN id SET DEFAULT nextval('public.workspace_visits_id_seq'::regclass);


--
-- Name: workspaces id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspaces ALTER COLUMN id SET DEFAULT nextval('public.workspaces_id_seq'::regclass);


--
-- Name: account_events account_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.account_events
    ADD CONSTRAINT account_events_pkey PRIMARY KEY (id);


--
-- Name: activities activities_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.activities
    ADD CONSTRAINT activities_pkey PRIMARY KEY (id);


--
-- Name: admin_actions admin_actions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admin_actions
    ADD CONSTRAINT admin_actions_pkey PRIMARY KEY (id);


--
-- Name: agent_fixes agent_fixes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_fixes
    ADD CONSTRAINT agent_fixes_pkey PRIMARY KEY (id);


--
-- Name: agent_task_queue agent_task_queue_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_task_queue
    ADD CONSTRAINT agent_task_queue_pkey PRIMARY KEY (id);


--
-- Name: agent_tasks agent_tasks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_tasks
    ADD CONSTRAINT agent_tasks_pkey PRIMARY KEY (id);


--
-- Name: app_deploy_hooks app_deploy_hooks_machine_id_service_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_deploy_hooks
    ADD CONSTRAINT app_deploy_hooks_machine_id_service_unique UNIQUE (machine_id, service);


--
-- Name: app_deploy_hooks app_deploy_hooks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_deploy_hooks
    ADD CONSTRAINT app_deploy_hooks_pkey PRIMARY KEY (id);


--
-- Name: app_deploy_hooks app_deploy_hooks_token_hash_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_deploy_hooks
    ADD CONSTRAINT app_deploy_hooks_token_hash_unique UNIQUE (token_hash);


--
-- Name: app_installs app_installs_daemon_job_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_installs
    ADD CONSTRAINT app_installs_daemon_job_id_unique UNIQUE (daemon_job_id);


--
-- Name: app_installs app_installs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_installs
    ADD CONSTRAINT app_installs_pkey PRIMARY KEY (id);


--
-- Name: app_elastic_nodes app_elastic_nodes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_elastic_nodes
    ADD CONSTRAINT app_elastic_nodes_pkey PRIMARY KEY (id);


--
-- Name: app_load_balancers app_lb_machine_service_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_load_balancers
    ADD CONSTRAINT app_lb_machine_service_unique UNIQUE (machine_id, service);


--
-- Name: app_load_balancers app_load_balancers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_load_balancers
    ADD CONSTRAINT app_load_balancers_pkey PRIMARY KEY (id);


--
-- Name: app_remotes app_remotes_machine_id_service_node_machine_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_remotes
    ADD CONSTRAINT app_remotes_machine_id_service_node_machine_id_unique UNIQUE (machine_id, service, node_machine_id);


--
-- Name: app_remotes app_remotes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_remotes
    ADD CONSTRAINT app_remotes_pkey PRIMARY KEY (id);


--
-- Name: app_scaling_events app_scaling_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_scaling_events
    ADD CONSTRAINT app_scaling_events_pkey PRIMARY KEY (id);


--
-- Name: backup_destinations backup_destinations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.backup_destinations
    ADD CONSTRAINT backup_destinations_pkey PRIMARY KEY (id);


--
-- Name: backups backups_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.backups
    ADD CONSTRAINT backups_pkey PRIMARY KEY (id);


--
-- Name: cache_locks cache_locks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cache_locks
    ADD CONSTRAINT cache_locks_pkey PRIMARY KEY (key);


--
-- Name: cache cache_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cache
    ADD CONSTRAINT cache_pkey PRIMARY KEY (key);


--
-- Name: chat_identities chat_identities_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_identities
    ADD CONSTRAINT chat_identities_pkey PRIMARY KEY (id);


--
-- Name: chat_identities chat_identities_workspace_id_chat_external_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_identities
    ADD CONSTRAINT chat_identities_workspace_id_chat_external_id_unique UNIQUE (workspace_id, chat, external_id);


--
-- Name: chat_identities chat_identities_workspace_id_chat_user_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_identities
    ADD CONSTRAINT chat_identities_workspace_id_chat_user_id_unique UNIQUE (workspace_id, chat, user_id);


--
-- Name: chat_posts chat_posts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_posts
    ADD CONSTRAINT chat_posts_pkey PRIMARY KEY (id);


--
-- Name: container_images container_images_machine_id_container_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.container_images
    ADD CONSTRAINT container_images_machine_id_container_unique UNIQUE (machine_id, container);


--
-- Name: container_images container_images_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.container_images
    ADD CONSTRAINT container_images_pkey PRIMARY KEY (id);


--
-- Name: container_registries container_registries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.container_registries
    ADD CONSTRAINT container_registries_pkey PRIMARY KEY (id);


--
-- Name: container_registries container_registries_workspace_id_host_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.container_registries
    ADD CONSTRAINT container_registries_workspace_id_host_unique UNIQUE (workspace_id, host);


--
-- Name: daemon_enrolments daemon_enrolments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.daemon_enrolments
    ADD CONSTRAINT daemon_enrolments_pkey PRIMARY KEY (id);


--
-- Name: daemon_enrolments daemon_enrolments_token_hash_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.daemon_enrolments
    ADD CONSTRAINT daemon_enrolments_token_hash_unique UNIQUE (token_hash);


--
-- Name: daemon_jobs daemon_jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.daemon_jobs
    ADD CONSTRAINT daemon_jobs_pkey PRIMARY KEY (id);


--
-- Name: daemon_releases daemon_releases_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.daemon_releases
    ADD CONSTRAINT daemon_releases_pkey PRIMARY KEY (id);


--
-- Name: daemon_releases daemon_releases_version_arch_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.daemon_releases
    ADD CONSTRAINT daemon_releases_version_arch_unique UNIQUE (version, arch);


--
-- Name: deploy_sources deploy_sources_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.deploy_sources
    ADD CONSTRAINT deploy_sources_pkey PRIMARY KEY (id);


--
-- Name: deploy_sources deploy_sources_token_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.deploy_sources
    ADD CONSTRAINT deploy_sources_token_unique UNIQUE (token);


--
-- Name: docker_hub_apps docker_hub_apps_hook_key_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.docker_hub_apps
    ADD CONSTRAINT docker_hub_apps_hook_key_unique UNIQUE (hook_key);


--
-- Name: docker_hub_apps docker_hub_apps_machine_id_service_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.docker_hub_apps
    ADD CONSTRAINT docker_hub_apps_machine_id_service_unique UNIQUE (machine_id, service);


--
-- Name: docker_hub_apps docker_hub_apps_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.docker_hub_apps
    ADD CONSTRAINT docker_hub_apps_pkey PRIMARY KEY (id);


--
-- Name: email_campaign_sends email_campaign_sends_campaign_email_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_campaign_sends
    ADD CONSTRAINT email_campaign_sends_campaign_email_unique UNIQUE (campaign, email);


--
-- Name: email_campaign_sends email_campaign_sends_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_campaign_sends
    ADD CONSTRAINT email_campaign_sends_pkey PRIMARY KEY (id);


--
-- Name: email_unsubscribes email_unsubscribes_email_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_unsubscribes
    ADD CONSTRAINT email_unsubscribes_email_unique UNIQUE (email);


--
-- Name: email_unsubscribes email_unsubscribes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_unsubscribes
    ADD CONSTRAINT email_unsubscribes_pkey PRIMARY KEY (id);


--
-- Name: external_service_links external_service_links_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.external_service_links
    ADD CONSTRAINT external_service_links_pkey PRIMARY KEY (id);


--
-- Name: external_service_links external_service_links_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.external_service_links
    ADD CONSTRAINT external_service_links_unique UNIQUE (external_service_id, machine_id, service);


--
-- Name: external_services external_services_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.external_services
    ADD CONSTRAINT external_services_pkey PRIMARY KEY (id);


--
-- Name: external_services external_services_workspace_id_name_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.external_services
    ADD CONSTRAINT external_services_workspace_id_name_unique UNIQUE (workspace_id, name);


--
-- Name: failed_jobs failed_jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.failed_jobs
    ADD CONSTRAINT failed_jobs_pkey PRIMARY KEY (id);


--
-- Name: failed_jobs failed_jobs_uuid_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.failed_jobs
    ADD CONSTRAINT failed_jobs_uuid_unique UNIQUE (uuid);


--
-- Name: github_app_settings github_app_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.github_app_settings
    ADD CONSTRAINT github_app_settings_pkey PRIMARY KEY (id);


--
-- Name: github_installations github_installations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.github_installations
    ADD CONSTRAINT github_installations_pkey PRIMARY KEY (id);


--
-- Name: github_installations github_installations_workspace_id_installation_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.github_installations
    ADD CONSTRAINT github_installations_workspace_id_installation_id_unique UNIQUE (workspace_id, installation_id);


--
-- Name: gitlab_project_hooks gitlab_project_hooks_integration_id_project_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.gitlab_project_hooks
    ADD CONSTRAINT gitlab_project_hooks_integration_id_project_unique UNIQUE (integration_id, project);


--
-- Name: gitlab_project_hooks gitlab_project_hooks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.gitlab_project_hooks
    ADD CONSTRAINT gitlab_project_hooks_pkey PRIMARY KEY (id);


--
-- Name: gitlab_project_hooks gitlab_project_hooks_uuid_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.gitlab_project_hooks
    ADD CONSTRAINT gitlab_project_hooks_uuid_unique UNIQUE (uuid);


--
-- Name: image_vulnerabilities image_vulnerabilities_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.image_vulnerabilities
    ADD CONSTRAINT image_vulnerabilities_pkey PRIMARY KEY (id);


--
-- Name: image_vulnerabilities image_vulns_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.image_vulnerabilities
    ADD CONSTRAINT image_vulns_unique UNIQUE (machine_id, image_id, vulnerability_id, source);


--
-- Name: impersonation_sessions impersonation_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.impersonation_sessions
    ADD CONSTRAINT impersonation_sessions_pkey PRIMARY KEY (id);


--
-- Name: impersonation_views impersonation_views_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.impersonation_views
    ADD CONSTRAINT impersonation_views_pkey PRIMARY KEY (id);


--
-- Name: import_items import_items_import_id_key_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.import_items
    ADD CONSTRAINT import_items_import_id_key_unique UNIQUE (import_id, key);


--
-- Name: import_items import_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.import_items
    ADD CONSTRAINT import_items_pkey PRIMARY KEY (id);


--
-- Name: imports imports_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.imports
    ADD CONSTRAINT imports_pkey PRIMARY KEY (id);


--
-- Name: install_identity install_identity_install_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.install_identity
    ADD CONSTRAINT install_identity_install_id_unique UNIQUE (install_id);


--
-- Name: install_identity install_identity_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.install_identity
    ADD CONSTRAINT install_identity_pkey PRIMARY KEY (id);


--
-- Name: integration_apps integration_apps_integration_id_machine_id_service_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integration_apps
    ADD CONSTRAINT integration_apps_integration_id_machine_id_service_unique UNIQUE (integration_id, machine_id, service);


--
-- Name: integration_apps integration_apps_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integration_apps
    ADD CONSTRAINT integration_apps_pkey PRIMARY KEY (id);


--
-- Name: integration_buckets integration_buckets_integration_id_bucket_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integration_buckets
    ADD CONSTRAINT integration_buckets_integration_id_bucket_unique UNIQUE (integration_id, bucket);


--
-- Name: integration_buckets integration_buckets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integration_buckets
    ADD CONSTRAINT integration_buckets_pkey PRIMARY KEY (id);


--
-- Name: integration_dns_records integration_dns_records_integration_id_hostname_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integration_dns_records
    ADD CONSTRAINT integration_dns_records_integration_id_hostname_unique UNIQUE (integration_id, hostname);


--
-- Name: integration_dns_records integration_dns_records_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integration_dns_records
    ADD CONSTRAINT integration_dns_records_pkey PRIMARY KEY (id);


--
-- Name: integration_events integration_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integration_events
    ADD CONSTRAINT integration_events_pkey PRIMARY KEY (id);


--
-- Name: integration_incidents integration_incidents_integration_id_open_key_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integration_incidents
    ADD CONSTRAINT integration_incidents_integration_id_open_key_unique UNIQUE (integration_id, open_key);


--
-- Name: integration_incidents integration_incidents_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integration_incidents
    ADD CONSTRAINT integration_incidents_pkey PRIMARY KEY (id);


--
-- Name: integration_operations integration_operations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integration_operations
    ADD CONSTRAINT integration_operations_pkey PRIMARY KEY (id);


--
-- Name: integration_servers integration_servers_integration_id_server_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integration_servers
    ADD CONSTRAINT integration_servers_integration_id_server_id_unique UNIQUE (integration_id, server_id);


--
-- Name: integration_servers integration_servers_machine_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integration_servers
    ADD CONSTRAINT integration_servers_machine_id_unique UNIQUE (machine_id);


--
-- Name: integration_servers integration_servers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integration_servers
    ADD CONSTRAINT integration_servers_pkey PRIMARY KEY (id);


--
-- Name: integrations integrations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integrations
    ADD CONSTRAINT integrations_pkey PRIMARY KEY (id);


--
-- Name: integrations integrations_workspace_id_provider_fingerprint_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integrations
    ADD CONSTRAINT integrations_workspace_id_provider_fingerprint_unique UNIQUE (workspace_id, provider, fingerprint);


--
-- Name: job_batches job_batches_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.job_batches
    ADD CONSTRAINT job_batches_pkey PRIMARY KEY (id);


--
-- Name: jobs jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.jobs
    ADD CONSTRAINT jobs_pkey PRIMARY KEY (id);


--
-- Name: kysely_migration_lock kysely_migration_lock_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kysely_migration_lock
    ADD CONSTRAINT kysely_migration_lock_pkey PRIMARY KEY (id);


--
-- Name: kysely_migration kysely_migration_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kysely_migration
    ADD CONSTRAINT kysely_migration_pkey PRIMARY KEY (name);


--
-- Name: log_counts log_counts_machine_id_minute_service_level_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.log_counts
    ADD CONSTRAINT log_counts_machine_id_minute_service_level_unique UNIQUE (machine_id, minute, service, level);

CREATE INDEX log_counts_minute_index ON public.log_counts USING btree (minute);
CREATE INDEX log_count_hours_hour_index ON public.log_count_hours USING btree (hour);
CREATE UNIQUE INDEX log_count_hours_machine_id_hour_service_level_unique ON public.log_count_hours USING btree (machine_id, hour, service, level) INCLUDE (n);


--
-- Name: log_entries log_entries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.log_entries
    ADD CONSTRAINT log_entries_pkey PRIMARY KEY (id);


--
-- Name: machine_move_apps machine_move_apps_machine_move_id_name_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_move_apps
    ADD CONSTRAINT machine_move_apps_machine_move_id_name_unique UNIQUE (machine_move_id, name);


--
-- Name: machine_move_apps machine_move_apps_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_move_apps
    ADD CONSTRAINT machine_move_apps_pkey PRIMARY KEY (id);


--
-- Name: machine_move_copies machine_move_copies_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_move_copies
    ADD CONSTRAINT machine_move_copies_pkey PRIMARY KEY (id);


--
-- Name: machine_moves machine_moves_active_from_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_moves
    ADD CONSTRAINT machine_moves_active_from_unique UNIQUE (active_from);


--
-- Name: machine_moves machine_moves_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_moves
    ADD CONSTRAINT machine_moves_pkey PRIMARY KEY (id);


--
-- Name: machine_package_updates machine_package_updates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_package_updates
    ADD CONSTRAINT machine_package_updates_pkey PRIMARY KEY (id);


--
-- Name: machine_policies machine_policies_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_policies
    ADD CONSTRAINT machine_policies_pkey PRIMARY KEY (id);


--
-- Name: machine_readmes machine_readmes_machine_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_readmes
    ADD CONSTRAINT machine_readmes_machine_id_unique UNIQUE (machine_id);


--
-- Name: machine_readmes machine_readmes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_readmes
    ADD CONSTRAINT machine_readmes_pkey PRIMARY KEY (id);


--
-- Name: machine_samples machine_samples_machine_id_ts_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_samples
    ADD CONSTRAINT machine_samples_machine_id_ts_unique UNIQUE (machine_id, ts);


--
-- Name: machine_samples machine_samples_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_samples
    ADD CONSTRAINT machine_samples_pkey PRIMARY KEY (id);


--
-- Name: machine_ssh_access machine_ssh_access_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_ssh_access
    ADD CONSTRAINT machine_ssh_access_pkey PRIMARY KEY (id);


--
-- Name: machine_vulnerabilities machine_vulnerabilities_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_vulnerabilities
    ADD CONSTRAINT machine_vulnerabilities_pkey PRIMARY KEY (id);


--
-- Name: machine_vulnerabilities machine_vulns_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_vulnerabilities
    ADD CONSTRAINT machine_vulns_unique UNIQUE (machine_id, vulnerability_id, source);


--
-- Name: machines machines_certificate_serial_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machines
    ADD CONSTRAINT machines_certificate_serial_unique UNIQUE (certificate_serial);


--
-- Name: machines machines_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machines
    ADD CONSTRAINT machines_pkey PRIMARY KEY (id);


--
-- Name: machines machines_uid_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machines
    ADD CONSTRAINT machines_uid_unique UNIQUE (uid);


--
-- Name: mail_failures mail_failures_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mail_failures
    ADD CONSTRAINT mail_failures_pkey PRIMARY KEY (id);


--
-- Name: maintenance_windows maintenance_windows_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.maintenance_windows
    ADD CONSTRAINT maintenance_windows_pkey PRIMARY KEY (id);


--
-- Name: mcp_call_packs mcp_call_packs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_call_packs
    ADD CONSTRAINT mcp_call_packs_pkey PRIMARY KEY (id);


--
-- Name: mcp_oauth_clients mcp_oauth_clients_client_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_oauth_clients
    ADD CONSTRAINT mcp_oauth_clients_client_id_unique UNIQUE (client_id);


--
-- Name: mcp_oauth_clients mcp_oauth_clients_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_oauth_clients
    ADD CONSTRAINT mcp_oauth_clients_pkey PRIMARY KEY (id);


--
-- Name: mcp_oauth_codes mcp_oauth_codes_code_hash_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_oauth_codes
    ADD CONSTRAINT mcp_oauth_codes_code_hash_unique UNIQUE (code_hash);


--
-- Name: mcp_oauth_codes mcp_oauth_codes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_oauth_codes
    ADD CONSTRAINT mcp_oauth_codes_pkey PRIMARY KEY (id);


--
-- Name: mcp_tokens mcp_tokens_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_tokens
    ADD CONSTRAINT mcp_tokens_pkey PRIMARY KEY (id);


--
-- Name: mcp_tokens mcp_tokens_refresh_hash_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_tokens
    ADD CONSTRAINT mcp_tokens_refresh_hash_unique UNIQUE (refresh_hash);


--
-- Name: mcp_tokens mcp_tokens_token_hash_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_tokens
    ADD CONSTRAINT mcp_tokens_token_hash_unique UNIQUE (token_hash);


--
-- Name: mcp_tool_calls mcp_tool_calls_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_tool_calls
    ADD CONSTRAINT mcp_tool_calls_pkey PRIMARY KEY (id);


--
-- Name: mcp_usage mcp_usage_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_usage
    ADD CONSTRAINT mcp_usage_pkey PRIMARY KEY (id);


--
-- Name: mcp_usage mcp_usage_workspace_id_period_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_usage
    ADD CONSTRAINT mcp_usage_workspace_id_period_unique UNIQUE (workspace_id, period);


--
-- Name: migrations migrations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.migrations
    ADD CONSTRAINT migrations_pkey PRIMARY KEY (id);


--
-- Name: monitor_checks monitor_checks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.monitor_checks
    ADD CONSTRAINT monitor_checks_pkey PRIMARY KEY (id);


--
-- Name: monitor_incidents monitor_incidents_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.monitor_incidents
    ADD CONSTRAINT monitor_incidents_pkey PRIMARY KEY (id);


--
-- Name: monitors monitors_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.monitors
    ADD CONSTRAINT monitors_pkey PRIMARY KEY (id);


--
-- Name: netbird_peers netbird_peers_integration_id_peer_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.netbird_peers
    ADD CONSTRAINT netbird_peers_integration_id_peer_id_unique UNIQUE (integration_id, peer_id);


--
-- Name: netbird_peers netbird_peers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.netbird_peers
    ADD CONSTRAINT netbird_peers_pkey PRIMARY KEY (id);


--
-- Name: package_rollout_machines package_rollout_machines_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.package_rollout_machines
    ADD CONSTRAINT package_rollout_machines_pkey PRIMARY KEY (id);


--
-- Name: package_rollouts package_rollouts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.package_rollouts
    ADD CONSTRAINT package_rollouts_pkey PRIMARY KEY (id);


--
-- Name: panel_updates panel_updates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.panel_updates
    ADD CONSTRAINT panel_updates_pkey PRIMARY KEY (id);


--
-- Name: passkeys passkeys_credential_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.passkeys
    ADD CONSTRAINT passkeys_credential_id_unique UNIQUE (credential_id);


--
-- Name: passkeys passkeys_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.passkeys
    ADD CONSTRAINT passkeys_pkey PRIMARY KEY (id);


--
-- Name: password_reset_tokens password_reset_tokens_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.password_reset_tokens
    ADD CONSTRAINT password_reset_tokens_pkey PRIMARY KEY (email);


--
-- Name: project_environments project_environments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_environments
    ADD CONSTRAINT project_environments_pkey PRIMARY KEY (id);


--
-- Name: project_environments project_environments_project_id_name_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_environments
    ADD CONSTRAINT project_environments_project_id_name_unique UNIQUE (project_id, name);


--
-- Name: project_environments project_environments_project_id_pull_request_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_environments
    ADD CONSTRAINT project_environments_project_id_pull_request_unique UNIQUE (project_id, pull_request);


--
-- Name: project_links project_links_app_node_id_resource_node_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_links
    ADD CONSTRAINT project_links_app_node_id_resource_node_id_unique UNIQUE (app_node_id, resource_node_id);


--
-- Name: project_links project_links_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_links
    ADD CONSTRAINT project_links_pkey PRIMARY KEY (id);


--
-- Name: project_machines project_machines_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_machines
    ADD CONSTRAINT project_machines_pkey PRIMARY KEY (id);


--
-- Name: project_machines project_machines_project_id_host_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_machines
    ADD CONSTRAINT project_machines_project_id_host_unique UNIQUE (project_id, host);


--
-- Name: project_machines project_machines_project_id_machine_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_machines
    ADD CONSTRAINT project_machines_project_id_machine_id_unique UNIQUE (project_id, machine_id);


--
-- Name: project_nodes project_nodes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_nodes
    ADD CONSTRAINT project_nodes_pkey PRIMARY KEY (id);


--
-- Name: project_nodes project_nodes_project_id_machine_id_name_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_nodes
    ADD CONSTRAINT project_nodes_project_id_machine_id_name_unique UNIQUE (project_id, machine_id, name);


--
-- Name: projects projects_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.projects
    ADD CONSTRAINT projects_pkey PRIMARY KEY (id);


--
-- Name: projects projects_uid_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.projects
    ADD CONSTRAINT projects_uid_unique UNIQUE (uid);


--
-- Name: pulse_aggregates pulse_aggregates_bucket_period_type_aggregate_key_hash_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pulse_aggregates
    ADD CONSTRAINT pulse_aggregates_bucket_period_type_aggregate_key_hash_unique UNIQUE (bucket, period, type, aggregate, key_hash);


--
-- Name: pulse_aggregates pulse_aggregates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pulse_aggregates
    ADD CONSTRAINT pulse_aggregates_pkey PRIMARY KEY (id);


--
-- Name: pulse_entries pulse_entries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pulse_entries
    ADD CONSTRAINT pulse_entries_pkey PRIMARY KEY (id);


--
-- Name: pulse_values pulse_values_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pulse_values
    ADD CONSTRAINT pulse_values_pkey PRIMARY KEY (id);


--
-- Name: pulse_values pulse_values_type_key_hash_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pulse_values
    ADD CONSTRAINT pulse_values_type_key_hash_unique UNIQUE (type, key_hash);


--
-- Name: railway_services railway_services_external_service_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.railway_services
    ADD CONSTRAINT railway_services_external_service_id_unique UNIQUE (external_service_id);


--
-- Name: railway_services railway_services_instance_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.railway_services
    ADD CONSTRAINT railway_services_instance_unique UNIQUE (integration_id, environment_id, service_id);


--
-- Name: railway_services railway_services_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.railway_services
    ADD CONSTRAINT railway_services_pkey PRIMARY KEY (id);


--
-- Name: saved_views saved_views_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.saved_views
    ADD CONSTRAINT saved_views_pkey PRIMARY KEY (id);


--
-- Name: scim_group_members scim_group_members_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scim_group_members
    ADD CONSTRAINT scim_group_members_pkey PRIMARY KEY (scim_group_id, scim_user_id);


--
-- Name: scim_groups scim_groups_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scim_groups
    ADD CONSTRAINT scim_groups_pkey PRIMARY KEY (id);


--
-- Name: scim_groups scim_groups_uuid_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scim_groups
    ADD CONSTRAINT scim_groups_uuid_unique UNIQUE (uuid);


--
-- Name: scim_groups scim_groups_workspace_id_display_name_key_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scim_groups
    ADD CONSTRAINT scim_groups_workspace_id_display_name_key_unique UNIQUE (workspace_id, display_name_key);


--
-- Name: scim_users scim_users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scim_users
    ADD CONSTRAINT scim_users_pkey PRIMARY KEY (id);


--
-- Name: scim_users scim_users_uuid_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scim_users
    ADD CONSTRAINT scim_users_uuid_unique UNIQUE (uuid);


--
-- Name: scim_users scim_users_workspace_id_user_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scim_users
    ADD CONSTRAINT scim_users_workspace_id_user_id_unique UNIQUE (workspace_id, user_id);


--
-- Name: scim_users scim_users_workspace_id_user_name_key_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scim_users
    ADD CONSTRAINT scim_users_workspace_id_user_name_key_unique UNIQUE (workspace_id, user_name_key);


--
-- Name: service_groups service_groups_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_groups
    ADD CONSTRAINT service_groups_pkey PRIMARY KEY (id);


--
-- Name: service_samples service_samples_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_samples
    ADD CONSTRAINT service_samples_pkey PRIMARY KEY (id);


--
-- Name: sessions sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sessions
    ADD CONSTRAINT sessions_pkey PRIMARY KEY (id);


--
-- Name: slack_messages slack_messages_chat_post_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.slack_messages
    ADD CONSTRAINT slack_messages_chat_post_id_unique UNIQUE (chat_post_id);


--
-- Name: slack_messages slack_messages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.slack_messages
    ADD CONSTRAINT slack_messages_pkey PRIMARY KEY (id);


--
-- Name: social_accounts social_accounts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.social_accounts
    ADD CONSTRAINT social_accounts_pkey PRIMARY KEY (id);


--
-- Name: social_accounts social_accounts_provider_provider_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.social_accounts
    ADD CONSTRAINT social_accounts_provider_provider_id_unique UNIQUE (provider, provider_id);


--
-- Name: social_accounts social_accounts_user_id_provider_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.social_accounts
    ADD CONSTRAINT social_accounts_user_id_provider_unique UNIQUE (user_id, provider);


--
-- Name: sso_identities sso_identities_connection_id_subject_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sso_identities
    ADD CONSTRAINT sso_identities_connection_id_subject_unique UNIQUE (connection_id, subject);


--
-- Name: sso_identities sso_identities_connection_id_user_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sso_identities
    ADD CONSTRAINT sso_identities_connection_id_user_id_unique UNIQUE (connection_id, user_id);


--
-- Name: sso_identities sso_identities_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sso_identities
    ADD CONSTRAINT sso_identities_pkey PRIMARY KEY (id);


--
-- Name: sso_sessions sso_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sso_sessions
    ADD CONSTRAINT sso_sessions_pkey PRIMARY KEY (id);


--
-- Name: status_incident_updates status_incident_updates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.status_incident_updates
    ADD CONSTRAINT status_incident_updates_pkey PRIMARY KEY (id);


--
-- Name: status_incidents status_incidents_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.status_incidents
    ADD CONSTRAINT status_incidents_pkey PRIMARY KEY (id);


--
-- Name: status_pages status_pages_machine_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.status_pages
    ADD CONSTRAINT status_pages_machine_id_unique UNIQUE (machine_id);


--
-- Name: status_pages status_pages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.status_pages
    ADD CONSTRAINT status_pages_pkey PRIMARY KEY (id);


--
-- Name: status_pages status_pages_slug_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.status_pages
    ADD CONSTRAINT status_pages_slug_unique UNIQUE (slug);


--
-- Name: status_subscribers status_subscribers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.status_subscribers
    ADD CONSTRAINT status_subscribers_pkey PRIMARY KEY (id);


--
-- Name: status_subscribers status_subscribers_subscribable_type_subscribable_id_email_uniq; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.status_subscribers
    ADD CONSTRAINT status_subscribers_subscribable_type_subscribable_id_email_uniq UNIQUE (subscribable_type, subscribable_id, email);


--
-- Name: status_subscribers status_subscribers_token_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.status_subscribers
    ADD CONSTRAINT status_subscribers_token_unique UNIQUE (token);


--
-- Name: taggables taggables_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.taggables
    ADD CONSTRAINT taggables_pkey PRIMARY KEY (tag_id, taggable_type, taggable_id);


--
-- Name: tags tags_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tags
    ADD CONSTRAINT tags_pkey PRIMARY KEY (id);


--
-- Name: tags tags_workspace_id_key_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tags
    ADD CONSTRAINT tags_workspace_id_key_unique UNIQUE (workspace_id, key);


--
-- Name: tailscale_changes tailscale_changes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tailscale_changes
    ADD CONSTRAINT tailscale_changes_pkey PRIMARY KEY (id);


--
-- Name: tailscale_devices tailscale_devices_integration_id_device_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tailscale_devices
    ADD CONSTRAINT tailscale_devices_integration_id_device_id_unique UNIQUE (integration_id, device_id);


--
-- Name: tailscale_devices tailscale_devices_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tailscale_devices
    ADD CONSTRAINT tailscale_devices_pkey PRIMARY KEY (id);


--
-- Name: telegram_bots telegram_bots_hook_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.telegram_bots
    ADD CONSTRAINT telegram_bots_hook_unique UNIQUE (hook);


--
-- Name: telegram_bots telegram_bots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.telegram_bots
    ADD CONSTRAINT telegram_bots_pkey PRIMARY KEY (id);


--
-- Name: telegram_bots telegram_bots_workspace_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.telegram_bots
    ADD CONSTRAINT telegram_bots_workspace_id_unique UNIQUE (workspace_id);


--
-- Name: theme_shares theme_shares_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.theme_shares
    ADD CONSTRAINT theme_shares_pkey PRIMARY KEY (id);


--
-- Name: theme_shares theme_shares_token_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.theme_shares
    ADD CONSTRAINT theme_shares_token_unique UNIQUE (token);


--
-- Name: traffic_rollups traffic_rollups_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.traffic_rollups
    ADD CONSTRAINT traffic_rollups_pkey PRIMARY KEY (id);


--
-- Name: traffic_rollups traffic_rollups_site_bucket_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.traffic_rollups
    ADD CONSTRAINT traffic_rollups_site_bucket_unique UNIQUE (machine_id, site, seconds, bucket);


--
-- Name: user_notes user_notes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_notes
    ADD CONSTRAINT user_notes_pkey PRIMARY KEY (id);


--
-- Name: user_workspace user_workspace_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_workspace
    ADD CONSTRAINT user_workspace_pkey PRIMARY KEY (id);


--
-- Name: user_workspace user_workspace_workspace_id_user_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_workspace
    ADD CONSTRAINT user_workspace_workspace_id_user_id_unique UNIQUE (workspace_id, user_id);


--
-- Name: users users_email_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_email_unique UNIQUE (email);


--
-- Name: users users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);


--
-- Name: vulnerabilities vulnerabilities_cve_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.vulnerabilities
    ADD CONSTRAINT vulnerabilities_cve_unique UNIQUE (cve);


--
-- Name: vulnerabilities vulnerabilities_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.vulnerabilities
    ADD CONSTRAINT vulnerabilities_pkey PRIMARY KEY (id);


--
-- Name: workflow_runs workflow_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflow_runs
    ADD CONSTRAINT workflow_runs_pkey PRIMARY KEY (id);


--
-- Name: workflows workflows_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflows
    ADD CONSTRAINT workflows_pkey PRIMARY KEY (id);


--
-- Name: workflows workflows_webhook_hash_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflows
    ADD CONSTRAINT workflows_webhook_hash_unique UNIQUE (webhook_hash);


--
-- Name: workspace_ai_keys workspace_ai_keys_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_ai_keys
    ADD CONSTRAINT workspace_ai_keys_pkey PRIMARY KEY (id);


--
-- Name: workspace_ai_keys workspace_ai_keys_workspace_id_provider_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_ai_keys
    ADD CONSTRAINT workspace_ai_keys_workspace_id_provider_unique UNIQUE (workspace_id, provider);


--
-- Name: workspace_ai_models workspace_ai_models_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_ai_models
    ADD CONSTRAINT workspace_ai_models_pkey PRIMARY KEY (id);


--
-- Name: workspace_ai_models workspace_ai_models_workspace_id_feature_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_ai_models
    ADD CONSTRAINT workspace_ai_models_workspace_id_feature_unique UNIQUE (workspace_id, feature);


--
-- Name: workspace_ai_usage workspace_ai_usage_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_ai_usage
    ADD CONSTRAINT workspace_ai_usage_pkey PRIMARY KEY (id);


--
-- Name: workspace_ai_usage workspace_ai_usage_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_ai_usage
    ADD CONSTRAINT workspace_ai_usage_unique UNIQUE (workspace_id, day, provider, model, feature);


--
-- Name: workspace_custom_roles workspace_custom_roles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_custom_roles
    ADD CONSTRAINT workspace_custom_roles_pkey PRIMARY KEY (id);


--
-- Name: workspace_custom_roles workspace_custom_roles_workspace_id_name_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_custom_roles
    ADD CONSTRAINT workspace_custom_roles_workspace_id_name_unique UNIQUE (workspace_id, name);


--
-- Name: workspace_domains workspace_domains_hostname_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_domains
    ADD CONSTRAINT workspace_domains_hostname_unique UNIQUE (hostname);


--
-- Name: workspace_domains workspace_domains_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_domains
    ADD CONSTRAINT workspace_domains_pkey PRIMARY KEY (id);


--
-- Name: workspace_domains workspace_domains_workspace_id_purpose_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_domains
    ADD CONSTRAINT workspace_domains_workspace_id_purpose_unique UNIQUE (workspace_id, purpose);


--
-- Name: workspace_email_domains workspace_email_domains_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_email_domains
    ADD CONSTRAINT workspace_email_domains_pkey PRIMARY KEY (id);


--
-- Name: workspace_email_domains workspace_email_domains_workspace_id_domain_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_email_domains
    ADD CONSTRAINT workspace_email_domains_workspace_id_domain_unique UNIQUE (workspace_id, domain);


--
-- Name: workspace_invitations workspace_invitations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_invitations
    ADD CONSTRAINT workspace_invitations_pkey PRIMARY KEY (id);


--
-- Name: workspace_invitations workspace_invitations_token_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_invitations
    ADD CONSTRAINT workspace_invitations_token_unique UNIQUE (token);


--
-- Name: workspace_invitations workspace_invitations_workspace_id_email_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_invitations
    ADD CONSTRAINT workspace_invitations_workspace_id_email_unique UNIQUE (workspace_id, email);


--
-- Name: workspace_join_requests workspace_join_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_join_requests
    ADD CONSTRAINT workspace_join_requests_pkey PRIMARY KEY (id);


--
-- Name: workspace_log_stores workspace_log_stores_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_log_stores
    ADD CONSTRAINT workspace_log_stores_pkey PRIMARY KEY (id);


--
-- Name: workspace_log_stores workspace_log_stores_workspace_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_log_stores
    ADD CONSTRAINT workspace_log_stores_workspace_id_unique UNIQUE (workspace_id);


--
-- Name: workspace_scim_tokens workspace_scim_tokens_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_scim_tokens
    ADD CONSTRAINT workspace_scim_tokens_pkey PRIMARY KEY (id);


--
-- Name: workspace_scim_tokens workspace_scim_tokens_token_hash_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_scim_tokens
    ADD CONSTRAINT workspace_scim_tokens_token_hash_unique UNIQUE (token_hash);


--
-- Name: workspace_sso_connections workspace_sso_connections_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_sso_connections
    ADD CONSTRAINT workspace_sso_connections_pkey PRIMARY KEY (id);


--
-- Name: workspace_sso_connections workspace_sso_connections_uid_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_sso_connections
    ADD CONSTRAINT workspace_sso_connections_uid_unique UNIQUE (uid);


--
-- Name: workspace_sso_role_mappings workspace_sso_role_mappings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_sso_role_mappings
    ADD CONSTRAINT workspace_sso_role_mappings_pkey PRIMARY KEY (id);


--
-- Name: workspace_sso_role_mappings workspace_sso_role_mappings_workspace_id_group_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_sso_role_mappings
    ADD CONSTRAINT workspace_sso_role_mappings_workspace_id_group_unique UNIQUE (workspace_id, "group");


--
-- Name: workspace_sso_connection_domains workspace_sso_connection_domains_email_domain_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_sso_connection_domains
    ADD CONSTRAINT workspace_sso_connection_domains_email_domain_id_unique UNIQUE (email_domain_id);


--
-- Name: workspace_sso_connection_domains workspace_sso_connection_domains_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_sso_connection_domains
    ADD CONSTRAINT workspace_sso_connection_domains_pkey PRIMARY KEY (id);


--
-- Name: workspace_status_pages workspace_status_pages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_status_pages
    ADD CONSTRAINT workspace_status_pages_pkey PRIMARY KEY (id);


--
-- Name: workspace_status_pages workspace_status_pages_slug_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_status_pages
    ADD CONSTRAINT workspace_status_pages_slug_unique UNIQUE (slug);


--
-- Name: workspace_status_pages workspace_status_pages_workspace_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_status_pages
    ADD CONSTRAINT workspace_status_pages_workspace_id_unique UNIQUE (workspace_id);


--
-- Name: workspace_visits workspace_visits_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_visits
    ADD CONSTRAINT workspace_visits_pkey PRIMARY KEY (id);


--
-- Name: workspace_visits workspace_visits_workspace_id_user_id_day_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_visits
    ADD CONSTRAINT workspace_visits_workspace_id_user_id_day_unique UNIQUE (workspace_id, user_id, day);


--
-- Name: workspaces workspaces_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspaces
    ADD CONSTRAINT workspaces_pkey PRIMARY KEY (id);


--
-- Name: workspaces workspaces_slug_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspaces
    ADD CONSTRAINT workspaces_slug_unique UNIQUE (slug);


--
-- Name: account_events_created_at_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX account_events_created_at_index ON public.account_events USING btree (created_at);


--
-- Name: account_events_event_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX account_events_event_id_index ON public.account_events USING btree (event, id);


--
-- Name: account_events_impersonation_session_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX account_events_impersonation_session_id_index ON public.account_events USING btree (impersonation_session_id);


--
-- Name: account_events_user_id_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX account_events_user_id_id_index ON public.account_events USING btree (user_id, id);


--
-- Name: activities_created_at_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX activities_created_at_index ON public.activities USING btree (created_at);


--
-- Name: activities_impersonation_session_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX activities_impersonation_session_id_index ON public.activities USING btree (impersonation_session_id);


--
-- Name: activities_workspace_id_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX activities_workspace_id_id_index ON public.activities USING btree (workspace_id, id);


--
-- Name: admin_actions_action_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX admin_actions_action_index ON public.admin_actions USING btree (action);


--
-- Name: admin_actions_created_at_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX admin_actions_created_at_index ON public.admin_actions USING btree (created_at);


--
-- Name: admin_actions_impersonation_session_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX admin_actions_impersonation_session_id_index ON public.admin_actions USING btree (impersonation_session_id);


--
-- Name: admin_actions_target_type_target_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX admin_actions_target_type_target_id_index ON public.admin_actions USING btree (target_type, target_id);


--
-- Name: agent_fixes_state_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX agent_fixes_state_index ON public.agent_fixes USING btree (state);


--
-- Name: agent_fixes_workspace_id_created_at_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX agent_fixes_workspace_id_created_at_index ON public.agent_fixes USING btree (workspace_id, created_at);


--
-- Name: agent_tasks_workspace_id_created_at_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX agent_tasks_workspace_id_created_at_index ON public.agent_tasks USING btree (workspace_id, created_at);


--
-- Name: app_installs_created_at_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX app_installs_created_at_index ON public.app_installs USING btree (created_at);


--
-- Name: app_installs_template_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX app_installs_template_index ON public.app_installs USING btree (template);


--
-- Name: app_elastic_nodes_integration_id_server_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX app_elastic_nodes_integration_id_server_id_index ON public.app_elastic_nodes USING btree (integration_id, server_id);


--
-- Name: app_elastic_nodes_machine_id_service_state_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX app_elastic_nodes_machine_id_service_state_index ON public.app_elastic_nodes USING btree (machine_id, service, state);


--
-- Name: app_elastic_nodes_node_machine_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX app_elastic_nodes_node_machine_id_index ON public.app_elastic_nodes USING btree (node_machine_id);


--
-- Name: app_lb_integration_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX app_lb_integration_index ON public.app_load_balancers USING btree (integration_id);


--
-- Name: app_remotes_job_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX app_remotes_job_id_index ON public.app_remotes USING btree (job_id);


--
-- Name: app_remotes_node_machine_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX app_remotes_node_machine_id_index ON public.app_remotes USING btree (node_machine_id);


--
-- Name: app_scaling_events_machine_id_service_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX app_scaling_events_machine_id_service_id_index ON public.app_scaling_events USING btree (machine_id, service, id);


--
-- Name: backups_daemon_job_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX backups_daemon_job_id_index ON public.backups USING btree (daemon_job_id);


--
-- Name: backups_machine_id_created_at_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX backups_machine_id_created_at_index ON public.backups USING btree (machine_id, created_at);


--
-- Name: backups_restore_job_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX backups_restore_job_id_index ON public.backups USING btree (restore_job_id);


--
-- Name: cache_expiration_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX cache_expiration_index ON public.cache USING btree (expiration);


--
-- Name: cache_locks_expiration_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX cache_locks_expiration_index ON public.cache_locks USING btree (expiration);


--
-- Name: chat_posts_created_at_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_posts_created_at_index ON public.chat_posts USING btree (created_at);


--
-- Name: chat_posts_workspace_id_chat_thread_state_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_posts_workspace_id_chat_thread_state_index ON public.chat_posts USING btree (workspace_id, chat, thread, state);


--
-- Name: container_images_state_available_since_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX container_images_state_available_since_index ON public.container_images USING btree (state, available_since);


--
-- Name: daemon_enrolments_impersonation_session_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX daemon_enrolments_impersonation_session_id_index ON public.daemon_enrolments USING btree (impersonation_session_id);


--
-- Name: daemon_jobs_impersonation_session_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX daemon_jobs_impersonation_session_id_index ON public.daemon_jobs USING btree (impersonation_session_id);


--
-- Name: daemon_jobs_machine_id_created_at_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX daemon_jobs_machine_id_created_at_index ON public.daemon_jobs USING btree (machine_id, created_at);


--
-- Name: daemon_jobs_machine_id_service_held_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX daemon_jobs_machine_id_service_held_index ON public.daemon_jobs USING btree (machine_id, service, held);


--
-- Name: daemon_jobs_mcp_call_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX daemon_jobs_mcp_call_id_index ON public.daemon_jobs USING btree (mcp_call_id);


--
-- Name: external_service_links_machine_id_service_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX external_service_links_machine_id_service_index ON public.external_service_links USING btree (machine_id, service);


--
-- Name: failed_jobs_connection_queue_failed_at_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX failed_jobs_connection_queue_failed_at_index ON public.failed_jobs USING btree (connection, queue, failed_at);


--
-- Name: github_installations_account_login_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX github_installations_account_login_index ON public.github_installations USING btree (account_login);


--
-- Name: image_vulnerabilities_machine_id_resolved_at_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX image_vulnerabilities_machine_id_resolved_at_index ON public.image_vulnerabilities USING btree (machine_id, resolved_at);


--
-- Name: impersonation_sessions_ended_at_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX impersonation_sessions_ended_at_index ON public.impersonation_sessions USING btree (ended_at);


--
-- Name: impersonation_sessions_user_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX impersonation_sessions_user_id_index ON public.impersonation_sessions USING btree (user_id);


--
-- Name: impersonation_views_impersonation_session_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX impersonation_views_impersonation_session_id_index ON public.impersonation_views USING btree (impersonation_session_id);


--
-- Name: import_items_daemon_job_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX import_items_daemon_job_id_index ON public.import_items USING btree (daemon_job_id);


--
-- Name: import_items_data_job_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX import_items_data_job_id_index ON public.import_items USING btree (data_job_id);


--
-- Name: imports_workspace_id_created_at_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX imports_workspace_id_created_at_index ON public.imports USING btree (workspace_id, created_at);


--
-- Name: integration_apps_machine_id_service_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX integration_apps_machine_id_service_index ON public.integration_apps USING btree (machine_id, service);


--
-- Name: integration_buckets_backup_destination_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX integration_buckets_backup_destination_id_index ON public.integration_buckets USING btree (backup_destination_id);


--
-- Name: integration_dns_records_machine_id_service_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX integration_dns_records_machine_id_service_index ON public.integration_dns_records USING btree (machine_id, service);


--
-- Name: integration_events_integration_id_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX integration_events_integration_id_id_index ON public.integration_events USING btree (integration_id, id);


--
-- Name: integration_events_state_next_attempt_at_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX integration_events_state_next_attempt_at_index ON public.integration_events USING btree (state, next_attempt_at);


--
-- Name: integration_incidents_integration_id_key_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX integration_incidents_integration_id_key_index ON public.integration_incidents USING btree (integration_id, key);


--
-- Name: integration_operations_integration_id_state_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX integration_operations_integration_id_state_index ON public.integration_operations USING btree (integration_id, state);


--
-- Name: integration_operations_machine_id_created_at_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX integration_operations_machine_id_created_at_index ON public.integration_operations USING btree (machine_id, created_at);


--
-- Name: integrations_workspace_id_provider_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX integrations_workspace_id_provider_index ON public.integrations USING btree (workspace_id, provider);


--
-- Name: jobs_queue_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX jobs_queue_index ON public.jobs USING btree (queue);


--
-- Name: log_entries_logged_at_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX log_entries_logged_at_index ON public.log_entries USING btree (logged_at);


--
-- Name: log_entries_machine_id_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX log_entries_machine_id_id_index ON public.log_entries USING btree (machine_id, id);


--
-- Name: log_entries_machine_id_logged_at_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX log_entries_machine_id_logged_at_index ON public.log_entries USING btree (machine_id, logged_at);


--
-- Name: log_entries_machine_id_service_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX log_entries_machine_id_service_id_index ON public.log_entries USING btree (machine_id, service, id);


--
-- Name: machine_move_apps_deploy_job_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX machine_move_apps_deploy_job_id_index ON public.machine_move_apps USING btree (deploy_job_id);


--
-- Name: machine_move_copies_backup_job_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX machine_move_copies_backup_job_id_index ON public.machine_move_copies USING btree (backup_job_id);


--
-- Name: machine_move_copies_restore_job_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX machine_move_copies_restore_job_id_index ON public.machine_move_copies USING btree (restore_job_id);


--
-- Name: machine_moves_from_machine_id_state_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX machine_moves_from_machine_id_state_index ON public.machine_moves USING btree (from_machine_id, state);


--
-- Name: machine_moves_receiver_job_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX machine_moves_receiver_job_id_index ON public.machine_moves USING btree (receiver_job_id);


--
-- Name: machine_moves_state_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX machine_moves_state_index ON public.machine_moves USING btree (state);


--
-- Name: machine_package_updates_machine_id_name_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX machine_package_updates_machine_id_name_index ON public.machine_package_updates USING btree (machine_id, name);


--
-- Name: machine_policies_workspace_id_is_default_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX machine_policies_workspace_id_is_default_index ON public.machine_policies USING btree (workspace_id, is_default);


--
-- Name: machine_samples_ts_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX machines_workspace_id_index ON public.machines USING btree (workspace_id);
CREATE INDEX machines_machine_policy_id_index ON public.machines USING btree (machine_policy_id);
CREATE INDEX machines_backup_destination_id_index ON public.machines USING btree (backup_destination_id);
CREATE INDEX user_workspace_user_id_index ON public.user_workspace USING btree (user_id);
CREATE INDEX machine_vulnerabilities_vulnerability_id_index ON public.machine_vulnerabilities USING btree (vulnerability_id);
CREATE INDEX image_vulnerabilities_vulnerability_id_index ON public.image_vulnerabilities USING btree (vulnerability_id);
CREATE INDEX daemon_jobs_workflow_run_id_index ON public.daemon_jobs USING btree (workflow_run_id);
CREATE INDEX daemon_jobs_agent_fix_id_index ON public.daemon_jobs USING btree (agent_fix_id);
CREATE INDEX service_samples_ts_index ON public.service_samples USING btree (ts);
CREATE INDEX daemon_jobs_machine_id_kind_created_at_index ON public.daemon_jobs USING btree (machine_id, kind, created_at);
CREATE INDEX machine_vulnerabilities_machine_id_resolved_at_index ON public.machine_vulnerabilities USING btree (machine_id, resolved_at);
CREATE INDEX machine_package_updates_machine_id_security_index ON public.machine_package_updates USING btree (machine_id, security);
CREATE INDEX machine_samples_machine_id_ts_readings_index ON public.machine_samples USING btree (machine_id, ts) INCLUDE (cpu, cpu_max, mem_used, mem_max, disk_percent, net_rx, net_tx);
CREATE INDEX machine_samples_ts_index ON public.machine_samples USING btree (ts);


--
-- Name: machine_ssh_access_job_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX machine_ssh_access_job_id_index ON public.machine_ssh_access USING btree (job_id);


--
-- Name: machine_ssh_access_machine_id_state_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX machine_ssh_access_machine_id_state_index ON public.machine_ssh_access USING btree (machine_id, state);


--
-- Name: machine_ssh_access_state_expires_at_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX machine_ssh_access_state_expires_at_index ON public.machine_ssh_access USING btree (state, expires_at);


--
-- Name: machine_vulnerabilities_resolved_at_notified_at_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX machine_vulnerabilities_resolved_at_notified_at_index ON public.machine_vulnerabilities USING btree (resolved_at, notified_at);


--
-- Name: machines_hosted_by_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX machines_hosted_by_index ON public.machines USING btree (hosted_by);


--
-- Name: mail_failures_created_at_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mail_failures_created_at_index ON public.mail_failures USING btree (created_at);


--
-- Name: maintenance_windows_machine_id_state_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX maintenance_windows_machine_id_state_index ON public.maintenance_windows USING btree (machine_id, state);


--
-- Name: maintenance_windows_state_starts_at_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX maintenance_windows_state_starts_at_index ON public.maintenance_windows USING btree (state, starts_at);


--
-- Name: mcp_call_packs_workspace_id_period_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mcp_call_packs_workspace_id_period_index ON public.mcp_call_packs USING btree (workspace_id, period);


--
-- Name: mcp_tokens_audience_user_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mcp_tokens_audience_user_id_index ON public.mcp_tokens USING btree (audience, user_id);


--
-- Name: mcp_tokens_workspace_id_revoked_at_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mcp_tokens_workspace_id_revoked_at_index ON public.mcp_tokens USING btree (workspace_id, revoked_at);


--
-- Name: mcp_tool_calls_call_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mcp_tool_calls_call_id_index ON public.mcp_tool_calls USING btree (call_id);


--
-- Name: mcp_tool_calls_workspace_id_created_at_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mcp_tool_calls_workspace_id_created_at_index ON public.mcp_tool_calls USING btree (workspace_id, created_at);


--
-- Name: mcp_tool_calls_workspace_id_via_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mcp_tool_calls_workspace_id_via_id_index ON public.mcp_tool_calls USING btree (workspace_id, via, id);


--
-- Name: monitor_checks_monitor_id_checked_at_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX monitor_checks_monitor_id_checked_at_index ON public.monitor_checks USING btree (monitor_id, checked_at);


--
-- Name: monitor_incidents_monitor_id_started_at_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX monitor_incidents_monitor_id_started_at_index ON public.monitor_incidents USING btree (monitor_id, started_at);


--
-- Name: monitors_next_check_at_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX monitors_next_check_at_index ON public.monitors USING btree (next_check_at);


--
-- Name: netbird_peers_machine_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX netbird_peers_machine_id_index ON public.netbird_peers USING btree (machine_id);


--
-- Name: package_rollout_machines_package_rollout_id_state_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX package_rollout_machines_package_rollout_id_state_index ON public.package_rollout_machines USING btree (package_rollout_id, state);


--
-- Name: package_rollouts_state_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX package_rollouts_state_index ON public.package_rollouts USING btree (state);


--
-- Name: package_rollouts_workspace_id_state_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX package_rollouts_workspace_id_state_index ON public.package_rollouts USING btree (workspace_id, state);


--
-- Name: panel_updates_status_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX panel_updates_status_index ON public.panel_updates USING btree (status);


--
-- Name: passkeys_user_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX passkeys_user_id_index ON public.passkeys USING btree (user_id);


--
-- Name: pulse_aggregates_period_bucket_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX pulse_aggregates_period_bucket_index ON public.pulse_aggregates USING btree (period, bucket);


--
-- Name: pulse_aggregates_period_type_aggregate_bucket_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX pulse_aggregates_period_type_aggregate_bucket_index ON public.pulse_aggregates USING btree (period, type, aggregate, bucket);


--
-- Name: pulse_aggregates_type_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX pulse_aggregates_type_index ON public.pulse_aggregates USING btree (type);


--
-- Name: pulse_entries_key_hash_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX pulse_entries_key_hash_index ON public.pulse_entries USING btree (key_hash);


--
-- Name: pulse_entries_timestamp_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX pulse_entries_timestamp_index ON public.pulse_entries USING btree ("timestamp");


--
-- Name: pulse_entries_timestamp_type_key_hash_value_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX pulse_entries_timestamp_type_key_hash_value_index ON public.pulse_entries USING btree ("timestamp", type, key_hash, value);


--
-- Name: pulse_entries_type_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX pulse_entries_type_index ON public.pulse_entries USING btree (type);


--
-- Name: pulse_values_timestamp_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX pulse_values_timestamp_index ON public.pulse_values USING btree ("timestamp");


--
-- Name: pulse_values_type_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX pulse_values_type_index ON public.pulse_values USING btree (type);


--
-- Name: railway_services_integration_id_project_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX railway_services_integration_id_project_id_index ON public.railway_services USING btree (integration_id, project_id);


--
-- Name: saved_views_workspace_id_user_id_page_position_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX saved_views_workspace_id_user_id_page_position_index ON public.saved_views USING btree (workspace_id, user_id, page, "position");


--
-- Name: scim_group_members_scim_user_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX scim_group_members_scim_user_id_index ON public.scim_group_members USING btree (scim_user_id);


--
-- Name: scim_groups_workspace_id_external_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX scim_groups_workspace_id_external_id_index ON public.scim_groups USING btree (workspace_id, external_id);


--
-- Name: scim_users_workspace_id_external_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX scim_users_workspace_id_external_id_index ON public.scim_users USING btree (workspace_id, external_id);


--
-- Name: service_samples_machine_id_service_ts_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX service_samples_machine_id_service_ts_index ON public.service_samples USING btree (machine_id, service, ts);


--
-- Name: service_samples_machine_id_ts_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX service_samples_machine_id_ts_index ON public.service_samples USING btree (machine_id, ts);


--
-- Name: sessions_last_activity_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sessions_last_activity_index ON public.sessions USING btree (last_activity);


--
-- Name: sessions_user_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sessions_user_id_index ON public.sessions USING btree (user_id);


--
-- Name: slack_messages_integration_id_channel_ts_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX slack_messages_integration_id_channel_ts_index ON public.slack_messages USING btree (integration_id, channel, ts);


--
-- Name: slack_messages_job_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX slack_messages_job_id_index ON public.slack_messages USING btree (job_id);


--
-- Name: sso_sessions_connection_id_oidc_sid_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sso_sessions_connection_id_oidc_sid_index ON public.sso_sessions USING btree (connection_id, oidc_sid);


--
-- Name: sso_sessions_connection_id_oidc_sub_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sso_sessions_connection_id_oidc_sub_index ON public.sso_sessions USING btree (connection_id, oidc_sub);


--
-- Name: sso_sessions_connection_id_saml_name_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sso_sessions_connection_id_saml_name_id_index ON public.sso_sessions USING btree (connection_id, saml_name_id);


--
-- Name: sso_sessions_session_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sso_sessions_session_id_index ON public.sso_sessions USING btree (session_id);


--
-- Name: status_incidents_workspace_id_resolved_at_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX status_incidents_workspace_id_resolved_at_index ON public.status_incidents USING btree (workspace_id, resolved_at);


--
-- Name: status_subscribers_subscribable_type_subscribable_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX status_subscribers_subscribable_type_subscribable_id_index ON public.status_subscribers USING btree (subscribable_type, subscribable_id);


--
-- Name: taggables_taggable_type_taggable_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX taggables_taggable_type_taggable_id_index ON public.taggables USING btree (taggable_type, taggable_id);


--
-- Name: tailscale_changes_integration_id_state_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tailscale_changes_integration_id_state_index ON public.tailscale_changes USING btree (integration_id, state);


--
-- Name: tailscale_changes_machine_id_state_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tailscale_changes_machine_id_state_index ON public.tailscale_changes USING btree (machine_id, state);


--
-- Name: tailscale_devices_machine_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tailscale_devices_machine_id_index ON public.tailscale_devices USING btree (machine_id);


--
-- Name: traffic_rollups_age_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX traffic_rollups_age_index ON public.traffic_rollups USING btree (seconds, bucket);


--
-- Name: traffic_rollups_rolled_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX traffic_rollups_rolled_index ON public.traffic_rollups USING btree (rolled, seconds);


--
-- Name: user_notes_user_id_created_at_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX user_notes_user_id_created_at_index ON public.user_notes USING btree (user_id, created_at);


--
-- Name: vulnerabilities_exploited_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX vulnerabilities_exploited_index ON public.vulnerabilities USING btree (exploited);


--
-- Name: vulnerabilities_severity_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX vulnerabilities_severity_index ON public.vulnerabilities USING btree (severity);


--
-- Name: workflow_runs_impersonation_session_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX workflow_runs_impersonation_session_id_index ON public.workflow_runs USING btree (impersonation_session_id);


--
-- Name: workflow_runs_state_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX workflow_runs_state_index ON public.workflow_runs USING btree (state);


--
-- Name: workflow_runs_wake_at_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX workflow_runs_wake_at_index ON public.workflow_runs USING btree (wake_at);


--
-- Name: workflow_runs_workflow_id_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX workflow_runs_workflow_id_id_index ON public.workflow_runs USING btree (workflow_id, id);


--
-- Name: workflows_next_run_at_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX workflows_next_run_at_index ON public.workflows USING btree (next_run_at);


--
-- Name: workflows_workspace_id_trigger_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX workflows_workspace_id_trigger_index ON public.workflows USING btree (workspace_id, trigger);


--
-- Name: workspace_ai_usage_workspace_id_provider_day_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX workspace_ai_usage_workspace_id_provider_day_index ON public.workspace_ai_usage USING btree (workspace_id, provider, day);


--
-- Name: workspace_domains_state_checked_at_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX workspace_domains_state_checked_at_index ON public.workspace_domains USING btree (state, checked_at);


--
-- Name: workspace_email_domains_domain_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX workspace_email_domains_domain_index ON public.workspace_email_domains USING btree (domain);


--
-- Name: workspace_email_domains_verified_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX workspace_email_domains_verified_unique ON public.workspace_email_domains USING btree (domain) WHERE (verified_at IS NOT NULL);


--
-- Name: workspace_invitations_impersonation_session_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX workspace_invitations_impersonation_session_id_index ON public.workspace_invitations USING btree (impersonation_session_id);


--
-- Name: workspace_join_requests_pending_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX workspace_join_requests_pending_unique ON public.workspace_join_requests USING btree (workspace_id, user_id) WHERE ((state)::text = 'pending'::text);


--
-- Name: workspace_join_requests_user_id_state_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX workspace_join_requests_user_id_state_index ON public.workspace_join_requests USING btree (user_id, state);


--
-- Name: workspace_join_requests_workspace_id_state_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX workspace_join_requests_workspace_id_state_index ON public.workspace_join_requests USING btree (workspace_id, state);


--
-- Name: workspace_scim_tokens_workspace_id_revoked_at_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX workspace_scim_tokens_workspace_id_revoked_at_index ON public.workspace_scim_tokens USING btree (workspace_id, revoked_at);


--
-- Name: workspace_sso_connections_workspace_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX workspace_sso_connections_workspace_id_index ON public.workspace_sso_connections USING btree (workspace_id);


--
-- Name: workspace_visits_workspace_id_day_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX workspace_visits_workspace_id_day_index ON public.workspace_visits USING btree (workspace_id, day);


--
-- Name: account_events account_events_impersonation_session_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.account_events
    ADD CONSTRAINT account_events_impersonation_session_id_foreign FOREIGN KEY (impersonation_session_id) REFERENCES public.impersonation_sessions(id) ON DELETE SET NULL;


--
-- Name: account_events account_events_staff_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.account_events
    ADD CONSTRAINT account_events_staff_id_foreign FOREIGN KEY (staff_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: account_events account_events_user_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.account_events
    ADD CONSTRAINT account_events_user_id_foreign FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: activities activities_impersonation_session_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.activities
    ADD CONSTRAINT activities_impersonation_session_id_foreign FOREIGN KEY (impersonation_session_id) REFERENCES public.impersonation_sessions(id) ON DELETE SET NULL;


--
-- Name: activities activities_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.activities
    ADD CONSTRAINT activities_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE SET NULL;


--
-- Name: activities activities_user_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.activities
    ADD CONSTRAINT activities_user_id_foreign FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: activities activities_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.activities
    ADD CONSTRAINT activities_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: admin_actions admin_actions_admin_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admin_actions
    ADD CONSTRAINT admin_actions_admin_id_foreign FOREIGN KEY (admin_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: admin_actions admin_actions_impersonation_session_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admin_actions
    ADD CONSTRAINT admin_actions_impersonation_session_id_foreign FOREIGN KEY (impersonation_session_id) REFERENCES public.impersonation_sessions(id) ON DELETE SET NULL;


--
-- Name: agent_fixes agent_fixes_decided_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_fixes
    ADD CONSTRAINT agent_fixes_decided_by_foreign FOREIGN KEY (decided_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: agent_fixes agent_fixes_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_fixes
    ADD CONSTRAINT agent_fixes_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE CASCADE;


--
-- Name: agent_fixes agent_fixes_user_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_fixes
    ADD CONSTRAINT agent_fixes_user_id_foreign FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: agent_fixes agent_fixes_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_fixes
    ADD CONSTRAINT agent_fixes_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: agent_task_queue agent_task_queue_agent_task_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_task_queue
    ADD CONSTRAINT agent_task_queue_agent_task_id_foreign FOREIGN KEY (agent_task_id) REFERENCES public.agent_tasks(id) ON DELETE CASCADE;


--
-- Name: agent_task_queue agent_task_queue_user_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_task_queue
    ADD CONSTRAINT agent_task_queue_user_id_foreign FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: agent_tasks agent_tasks_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_tasks
    ADD CONSTRAINT agent_tasks_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE CASCADE;


--
-- Name: agent_tasks agent_tasks_user_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_tasks
    ADD CONSTRAINT agent_tasks_user_id_foreign FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: agent_tasks agent_tasks_workflow_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_tasks
    ADD CONSTRAINT agent_tasks_workflow_id_foreign FOREIGN KEY (workflow_id) REFERENCES public.workflows(id) ON DELETE CASCADE;


--
-- Name: agent_tasks agent_tasks_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_tasks
    ADD CONSTRAINT agent_tasks_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: app_deploy_hooks app_deploy_hooks_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_deploy_hooks
    ADD CONSTRAINT app_deploy_hooks_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE CASCADE;


--
-- Name: app_deploy_hooks app_deploy_hooks_user_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_deploy_hooks
    ADD CONSTRAINT app_deploy_hooks_user_id_foreign FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: app_installs app_installs_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_installs
    ADD CONSTRAINT app_installs_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE SET NULL;


--
-- Name: app_installs app_installs_user_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_installs
    ADD CONSTRAINT app_installs_user_id_foreign FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: app_installs app_installs_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_installs
    ADD CONSTRAINT app_installs_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: app_elastic_nodes app_elastic_nodes_integration_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_elastic_nodes
    ADD CONSTRAINT app_elastic_nodes_integration_id_foreign FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: app_elastic_nodes app_elastic_nodes_integration_operation_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_elastic_nodes
    ADD CONSTRAINT app_elastic_nodes_integration_operation_id_foreign FOREIGN KEY (integration_operation_id) REFERENCES public.integration_operations(id) ON DELETE SET NULL;


--
-- Name: app_elastic_nodes app_elastic_nodes_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_elastic_nodes
    ADD CONSTRAINT app_elastic_nodes_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE SET NULL;


--
-- Name: app_elastic_nodes app_elastic_nodes_node_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_elastic_nodes
    ADD CONSTRAINT app_elastic_nodes_node_machine_id_foreign FOREIGN KEY (node_machine_id) REFERENCES public.machines(id) ON DELETE SET NULL;


--
-- Name: app_load_balancers app_load_balancers_integration_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_load_balancers
    ADD CONSTRAINT app_load_balancers_integration_id_foreign FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE SET NULL;


--
-- Name: app_load_balancers app_load_balancers_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_load_balancers
    ADD CONSTRAINT app_load_balancers_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE SET NULL;


--
-- Name: app_load_balancers app_load_balancers_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_load_balancers
    ADD CONSTRAINT app_load_balancers_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: app_remotes app_remotes_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_remotes
    ADD CONSTRAINT app_remotes_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE CASCADE;


--
-- Name: app_remotes app_remotes_node_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_remotes
    ADD CONSTRAINT app_remotes_node_machine_id_foreign FOREIGN KEY (node_machine_id) REFERENCES public.machines(id) ON DELETE CASCADE;


--
-- Name: app_scaling_events app_scaling_events_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_scaling_events
    ADD CONSTRAINT app_scaling_events_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE CASCADE;


--
-- Name: app_scaling_events app_scaling_events_user_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_scaling_events
    ADD CONSTRAINT app_scaling_events_user_id_foreign FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: backup_destinations backup_destinations_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.backup_destinations
    ADD CONSTRAINT backup_destinations_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE CASCADE;


--
-- Name: backup_destinations backup_destinations_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.backup_destinations
    ADD CONSTRAINT backup_destinations_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: backups backups_backup_destination_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.backups
    ADD CONSTRAINT backups_backup_destination_id_foreign FOREIGN KEY (backup_destination_id) REFERENCES public.backup_destinations(id) ON DELETE SET NULL;


--
-- Name: backups backups_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.backups
    ADD CONSTRAINT backups_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE CASCADE;


--
-- Name: chat_identities chat_identities_user_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_identities
    ADD CONSTRAINT chat_identities_user_id_foreign FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: chat_identities chat_identities_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_identities
    ADD CONSTRAINT chat_identities_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: chat_posts chat_posts_integration_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_posts
    ADD CONSTRAINT chat_posts_integration_id_foreign FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: chat_posts chat_posts_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_posts
    ADD CONSTRAINT chat_posts_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: container_images container_images_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.container_images
    ADD CONSTRAINT container_images_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE CASCADE;


--
-- Name: container_registries container_registries_integration_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.container_registries
    ADD CONSTRAINT container_registries_integration_id_foreign FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE SET NULL;


--
-- Name: container_registries container_registries_user_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.container_registries
    ADD CONSTRAINT container_registries_user_id_foreign FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: container_registries container_registries_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.container_registries
    ADD CONSTRAINT container_registries_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: daemon_enrolments daemon_enrolments_impersonation_session_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.daemon_enrolments
    ADD CONSTRAINT daemon_enrolments_impersonation_session_id_foreign FOREIGN KEY (impersonation_session_id) REFERENCES public.impersonation_sessions(id) ON DELETE SET NULL;


--
-- Name: daemon_enrolments daemon_enrolments_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.daemon_enrolments
    ADD CONSTRAINT daemon_enrolments_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE SET NULL;


--
-- Name: daemon_enrolments daemon_enrolments_machine_policy_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.daemon_enrolments
    ADD CONSTRAINT daemon_enrolments_machine_policy_id_foreign FOREIGN KEY (machine_policy_id) REFERENCES public.machine_policies(id) ON DELETE SET NULL;


--
-- Name: daemon_enrolments daemon_enrolments_user_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.daemon_enrolments
    ADD CONSTRAINT daemon_enrolments_user_id_foreign FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: daemon_enrolments daemon_enrolments_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.daemon_enrolments
    ADD CONSTRAINT daemon_enrolments_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: daemon_jobs daemon_jobs_agent_fix_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.daemon_jobs
    ADD CONSTRAINT daemon_jobs_agent_fix_id_foreign FOREIGN KEY (agent_fix_id) REFERENCES public.agent_fixes(id) ON DELETE SET NULL;


--
-- Name: daemon_jobs daemon_jobs_impersonation_session_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.daemon_jobs
    ADD CONSTRAINT daemon_jobs_impersonation_session_id_foreign FOREIGN KEY (impersonation_session_id) REFERENCES public.impersonation_sessions(id) ON DELETE SET NULL;


--
-- Name: daemon_jobs daemon_jobs_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.daemon_jobs
    ADD CONSTRAINT daemon_jobs_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE CASCADE;


--
-- Name: daemon_jobs daemon_jobs_user_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.daemon_jobs
    ADD CONSTRAINT daemon_jobs_user_id_foreign FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: daemon_jobs daemon_jobs_workflow_run_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.daemon_jobs
    ADD CONSTRAINT daemon_jobs_workflow_run_id_foreign FOREIGN KEY (workflow_run_id) REFERENCES public.workflow_runs(id) ON DELETE SET NULL;


--
-- Name: deploy_sources deploy_sources_user_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.deploy_sources
    ADD CONSTRAINT deploy_sources_user_id_foreign FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: deploy_sources deploy_sources_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.deploy_sources
    ADD CONSTRAINT deploy_sources_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: docker_hub_apps docker_hub_apps_integration_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.docker_hub_apps
    ADD CONSTRAINT docker_hub_apps_integration_id_foreign FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE SET NULL;


--
-- Name: docker_hub_apps docker_hub_apps_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.docker_hub_apps
    ADD CONSTRAINT docker_hub_apps_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE CASCADE;


--
-- Name: docker_hub_apps docker_hub_apps_push_user_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.docker_hub_apps
    ADD CONSTRAINT docker_hub_apps_push_user_id_foreign FOREIGN KEY (push_user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: external_service_links external_service_links_external_service_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.external_service_links
    ADD CONSTRAINT external_service_links_external_service_id_foreign FOREIGN KEY (external_service_id) REFERENCES public.external_services(id) ON DELETE CASCADE;


--
-- Name: external_service_links external_service_links_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.external_service_links
    ADD CONSTRAINT external_service_links_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE CASCADE;


--
-- Name: external_services external_services_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.external_services
    ADD CONSTRAINT external_services_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: external_services external_services_integration_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.external_services
    ADD CONSTRAINT external_services_integration_id_foreign FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE SET NULL;


--
-- Name: external_services external_services_monitor_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.external_services
    ADD CONSTRAINT external_services_monitor_id_foreign FOREIGN KEY (monitor_id) REFERENCES public.monitors(id) ON DELETE SET NULL;


--
-- Name: external_services external_services_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.external_services
    ADD CONSTRAINT external_services_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: github_app_settings github_app_settings_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.github_app_settings
    ADD CONSTRAINT github_app_settings_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: github_installations github_installations_connected_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.github_installations
    ADD CONSTRAINT github_installations_connected_by_foreign FOREIGN KEY (connected_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: github_installations github_installations_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.github_installations
    ADD CONSTRAINT github_installations_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: gitlab_project_hooks gitlab_project_hooks_integration_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.gitlab_project_hooks
    ADD CONSTRAINT gitlab_project_hooks_integration_id_foreign FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: image_vulnerabilities image_vulnerabilities_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.image_vulnerabilities
    ADD CONSTRAINT image_vulnerabilities_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE CASCADE;


--
-- Name: image_vulnerabilities image_vulnerabilities_vulnerability_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.image_vulnerabilities
    ADD CONSTRAINT image_vulnerabilities_vulnerability_id_foreign FOREIGN KEY (vulnerability_id) REFERENCES public.vulnerabilities(id) ON DELETE CASCADE;


--
-- Name: impersonation_sessions impersonation_sessions_admin_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.impersonation_sessions
    ADD CONSTRAINT impersonation_sessions_admin_id_foreign FOREIGN KEY (admin_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: impersonation_sessions impersonation_sessions_user_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.impersonation_sessions
    ADD CONSTRAINT impersonation_sessions_user_id_foreign FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: impersonation_views impersonation_views_impersonation_session_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.impersonation_views
    ADD CONSTRAINT impersonation_views_impersonation_session_id_foreign FOREIGN KEY (impersonation_session_id) REFERENCES public.impersonation_sessions(id) ON DELETE CASCADE;


--
-- Name: import_items import_items_environment_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.import_items
    ADD CONSTRAINT import_items_environment_id_foreign FOREIGN KEY (environment_id) REFERENCES public.project_environments(id) ON DELETE SET NULL;


--
-- Name: import_items import_items_import_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.import_items
    ADD CONSTRAINT import_items_import_id_foreign FOREIGN KEY (import_id) REFERENCES public.imports(id) ON DELETE CASCADE;


--
-- Name: import_items import_items_project_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.import_items
    ADD CONSTRAINT import_items_project_id_foreign FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE SET NULL;


--
-- Name: import_items import_items_project_node_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.import_items
    ADD CONSTRAINT import_items_project_node_id_foreign FOREIGN KEY (project_node_id) REFERENCES public.project_nodes(id) ON DELETE SET NULL;


--
-- Name: imports imports_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.imports
    ADD CONSTRAINT imports_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE SET NULL;


--
-- Name: imports imports_user_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.imports
    ADD CONSTRAINT imports_user_id_foreign FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: imports imports_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.imports
    ADD CONSTRAINT imports_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: integration_apps integration_apps_integration_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integration_apps
    ADD CONSTRAINT integration_apps_integration_id_foreign FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: integration_apps integration_apps_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integration_apps
    ADD CONSTRAINT integration_apps_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE CASCADE;


--
-- Name: integration_buckets integration_buckets_backup_destination_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integration_buckets
    ADD CONSTRAINT integration_buckets_backup_destination_id_foreign FOREIGN KEY (backup_destination_id) REFERENCES public.backup_destinations(id) ON DELETE SET NULL;


--
-- Name: integration_buckets integration_buckets_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integration_buckets
    ADD CONSTRAINT integration_buckets_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: integration_buckets integration_buckets_integration_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integration_buckets
    ADD CONSTRAINT integration_buckets_integration_id_foreign FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: integration_dns_records integration_dns_records_integration_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integration_dns_records
    ADD CONSTRAINT integration_dns_records_integration_id_foreign FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: integration_dns_records integration_dns_records_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integration_dns_records
    ADD CONSTRAINT integration_dns_records_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE CASCADE;


--
-- Name: integration_events integration_events_integration_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integration_events
    ADD CONSTRAINT integration_events_integration_id_foreign FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: integration_events integration_events_integration_incident_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integration_events
    ADD CONSTRAINT integration_events_integration_incident_id_foreign FOREIGN KEY (integration_incident_id) REFERENCES public.integration_incidents(id) ON DELETE CASCADE;


--
-- Name: integration_incidents integration_incidents_integration_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integration_incidents
    ADD CONSTRAINT integration_incidents_integration_id_foreign FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: integration_incidents integration_incidents_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integration_incidents
    ADD CONSTRAINT integration_incidents_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE SET NULL;


--
-- Name: integration_incidents integration_incidents_monitor_incident_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integration_incidents
    ADD CONSTRAINT integration_incidents_monitor_incident_id_foreign FOREIGN KEY (monitor_incident_id) REFERENCES public.monitor_incidents(id) ON DELETE SET NULL;


--
-- Name: integration_operations integration_operations_integration_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integration_operations
    ADD CONSTRAINT integration_operations_integration_id_foreign FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: integration_operations integration_operations_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integration_operations
    ADD CONSTRAINT integration_operations_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE SET NULL;


--
-- Name: integration_operations integration_operations_user_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integration_operations
    ADD CONSTRAINT integration_operations_user_id_foreign FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: integration_servers integration_servers_daemon_enrolment_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integration_servers
    ADD CONSTRAINT integration_servers_daemon_enrolment_id_foreign FOREIGN KEY (daemon_enrolment_id) REFERENCES public.daemon_enrolments(id) ON DELETE SET NULL;


--
-- Name: integration_servers integration_servers_integration_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integration_servers
    ADD CONSTRAINT integration_servers_integration_id_foreign FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: integration_servers integration_servers_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integration_servers
    ADD CONSTRAINT integration_servers_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE SET NULL;


--
-- Name: integrations integrations_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integrations
    ADD CONSTRAINT integrations_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: integrations integrations_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integrations
    ADD CONSTRAINT integrations_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: log_counts log_counts_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.log_counts
    ADD CONSTRAINT log_counts_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.log_count_hours
    ADD CONSTRAINT log_count_hours_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE CASCADE;


--
-- Name: log_entries log_entries_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.log_entries
    ADD CONSTRAINT log_entries_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE CASCADE;


--
-- Name: machine_move_apps machine_move_apps_machine_move_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_move_apps
    ADD CONSTRAINT machine_move_apps_machine_move_id_foreign FOREIGN KEY (machine_move_id) REFERENCES public.machine_moves(id) ON DELETE CASCADE;


--
-- Name: machine_move_copies machine_move_copies_machine_move_app_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_move_copies
    ADD CONSTRAINT machine_move_copies_machine_move_app_id_foreign FOREIGN KEY (machine_move_app_id) REFERENCES public.machine_move_apps(id) ON DELETE CASCADE;


--
-- Name: machine_moves machine_moves_from_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_moves
    ADD CONSTRAINT machine_moves_from_machine_id_foreign FOREIGN KEY (from_machine_id) REFERENCES public.machines(id) ON DELETE CASCADE;


--
-- Name: machine_moves machine_moves_to_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_moves
    ADD CONSTRAINT machine_moves_to_machine_id_foreign FOREIGN KEY (to_machine_id) REFERENCES public.machines(id) ON DELETE CASCADE;


--
-- Name: machine_moves machine_moves_user_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_moves
    ADD CONSTRAINT machine_moves_user_id_foreign FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: machine_moves machine_moves_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_moves
    ADD CONSTRAINT machine_moves_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: machine_package_updates machine_package_updates_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_package_updates
    ADD CONSTRAINT machine_package_updates_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE CASCADE;


--
-- Name: machine_policies machine_policies_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_policies
    ADD CONSTRAINT machine_policies_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: machine_readmes machine_readmes_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_readmes
    ADD CONSTRAINT machine_readmes_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE CASCADE;


--
-- Name: machine_samples machine_samples_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_samples
    ADD CONSTRAINT machine_samples_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE CASCADE;


--
-- Name: machine_ssh_access machine_ssh_access_decided_by_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_ssh_access
    ADD CONSTRAINT machine_ssh_access_decided_by_id_foreign FOREIGN KEY (decided_by_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: machine_ssh_access machine_ssh_access_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_ssh_access
    ADD CONSTRAINT machine_ssh_access_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE CASCADE;


--
-- Name: machine_ssh_access machine_ssh_access_removed_by_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_ssh_access
    ADD CONSTRAINT machine_ssh_access_removed_by_id_foreign FOREIGN KEY (removed_by_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: machine_ssh_access machine_ssh_access_user_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_ssh_access
    ADD CONSTRAINT machine_ssh_access_user_id_foreign FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: machine_ssh_access machine_ssh_access_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_ssh_access
    ADD CONSTRAINT machine_ssh_access_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: machine_vulnerabilities machine_vulnerabilities_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_vulnerabilities
    ADD CONSTRAINT machine_vulnerabilities_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE CASCADE;


--
-- Name: machine_vulnerabilities machine_vulnerabilities_vulnerability_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_vulnerabilities
    ADD CONSTRAINT machine_vulnerabilities_vulnerability_id_foreign FOREIGN KEY (vulnerability_id) REFERENCES public.vulnerabilities(id) ON DELETE CASCADE;


--
-- Name: machines machines_backup_destination_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machines
    ADD CONSTRAINT machines_backup_destination_id_foreign FOREIGN KEY (backup_destination_id) REFERENCES public.backup_destinations(id) ON DELETE SET NULL;


--
-- Name: machines machines_machine_policy_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machines
    ADD CONSTRAINT machines_machine_policy_id_foreign FOREIGN KEY (machine_policy_id) REFERENCES public.machine_policies(id) ON DELETE SET NULL;


--
-- Name: machines machines_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machines
    ADD CONSTRAINT machines_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: maintenance_windows maintenance_windows_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.maintenance_windows
    ADD CONSTRAINT maintenance_windows_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: maintenance_windows maintenance_windows_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.maintenance_windows
    ADD CONSTRAINT maintenance_windows_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE CASCADE;


--
-- Name: maintenance_windows maintenance_windows_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.maintenance_windows
    ADD CONSTRAINT maintenance_windows_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: mcp_call_packs mcp_call_packs_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_call_packs
    ADD CONSTRAINT mcp_call_packs_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: mcp_oauth_codes mcp_oauth_codes_mcp_oauth_client_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_oauth_codes
    ADD CONSTRAINT mcp_oauth_codes_mcp_oauth_client_id_foreign FOREIGN KEY (mcp_oauth_client_id) REFERENCES public.mcp_oauth_clients(id) ON DELETE CASCADE;


--
-- Name: mcp_oauth_codes mcp_oauth_codes_mcp_token_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_oauth_codes
    ADD CONSTRAINT mcp_oauth_codes_mcp_token_id_foreign FOREIGN KEY (mcp_token_id) REFERENCES public.mcp_tokens(id) ON DELETE SET NULL;


--
-- Name: mcp_oauth_codes mcp_oauth_codes_user_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_oauth_codes
    ADD CONSTRAINT mcp_oauth_codes_user_id_foreign FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: mcp_oauth_codes mcp_oauth_codes_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_oauth_codes
    ADD CONSTRAINT mcp_oauth_codes_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: mcp_tokens mcp_tokens_mcp_oauth_client_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_tokens
    ADD CONSTRAINT mcp_tokens_mcp_oauth_client_id_foreign FOREIGN KEY (mcp_oauth_client_id) REFERENCES public.mcp_oauth_clients(id) ON DELETE CASCADE;


--
-- Name: mcp_tokens mcp_tokens_user_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_tokens
    ADD CONSTRAINT mcp_tokens_user_id_foreign FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: mcp_tokens mcp_tokens_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_tokens
    ADD CONSTRAINT mcp_tokens_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: mcp_tool_calls mcp_tool_calls_mcp_token_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_tool_calls
    ADD CONSTRAINT mcp_tool_calls_mcp_token_id_foreign FOREIGN KEY (mcp_token_id) REFERENCES public.mcp_tokens(id) ON DELETE SET NULL;


--
-- Name: mcp_tool_calls mcp_tool_calls_user_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_tool_calls
    ADD CONSTRAINT mcp_tool_calls_user_id_foreign FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: mcp_tool_calls mcp_tool_calls_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_tool_calls
    ADD CONSTRAINT mcp_tool_calls_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: mcp_usage mcp_usage_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_usage
    ADD CONSTRAINT mcp_usage_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: monitor_checks monitor_checks_monitor_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.monitor_checks
    ADD CONSTRAINT monitor_checks_monitor_id_foreign FOREIGN KEY (monitor_id) REFERENCES public.monitors(id) ON DELETE CASCADE;


--
-- Name: monitor_incidents monitor_incidents_monitor_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.monitor_incidents
    ADD CONSTRAINT monitor_incidents_monitor_id_foreign FOREIGN KEY (monitor_id) REFERENCES public.monitors(id) ON DELETE CASCADE;


--
-- Name: monitors monitors_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.monitors
    ADD CONSTRAINT monitors_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE SET NULL;


--
-- Name: monitors monitors_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.monitors
    ADD CONSTRAINT monitors_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: netbird_peers netbird_peers_integration_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.netbird_peers
    ADD CONSTRAINT netbird_peers_integration_id_foreign FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: netbird_peers netbird_peers_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.netbird_peers
    ADD CONSTRAINT netbird_peers_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE SET NULL;


--
-- Name: package_rollout_machines package_rollout_machines_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.package_rollout_machines
    ADD CONSTRAINT package_rollout_machines_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE CASCADE;


--
-- Name: package_rollout_machines package_rollout_machines_package_rollout_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.package_rollout_machines
    ADD CONSTRAINT package_rollout_machines_package_rollout_id_foreign FOREIGN KEY (package_rollout_id) REFERENCES public.package_rollouts(id) ON DELETE CASCADE;


--
-- Name: package_rollouts package_rollouts_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.package_rollouts
    ADD CONSTRAINT package_rollouts_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: package_rollouts package_rollouts_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.package_rollouts
    ADD CONSTRAINT package_rollouts_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: panel_updates panel_updates_requested_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.panel_updates
    ADD CONSTRAINT panel_updates_requested_by_foreign FOREIGN KEY (requested_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: panel_updates panel_updates_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.panel_updates
    ADD CONSTRAINT panel_updates_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE SET NULL;


--
-- Name: passkeys passkeys_user_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.passkeys
    ADD CONSTRAINT passkeys_user_id_foreign FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: project_environments project_environments_project_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_environments
    ADD CONSTRAINT project_environments_project_id_foreign FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;


--
-- Name: project_environments project_environments_source_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_environments
    ADD CONSTRAINT project_environments_source_id_foreign FOREIGN KEY (source_id) REFERENCES public.project_environments(id) ON DELETE SET NULL;


--
-- Name: project_links project_links_app_node_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_links
    ADD CONSTRAINT project_links_app_node_id_foreign FOREIGN KEY (app_node_id) REFERENCES public.project_nodes(id) ON DELETE CASCADE;


--
-- Name: project_links project_links_project_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_links
    ADD CONSTRAINT project_links_project_id_foreign FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;


--
-- Name: project_links project_links_resource_node_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_links
    ADD CONSTRAINT project_links_resource_node_id_foreign FOREIGN KEY (resource_node_id) REFERENCES public.project_nodes(id) ON DELETE CASCADE;


--
-- Name: project_machines project_machines_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_machines
    ADD CONSTRAINT project_machines_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE CASCADE;


--
-- Name: project_machines project_machines_project_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_machines
    ADD CONSTRAINT project_machines_project_id_foreign FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;


--
-- Name: project_nodes project_nodes_environment_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_nodes
    ADD CONSTRAINT project_nodes_environment_id_foreign FOREIGN KEY (environment_id) REFERENCES public.project_environments(id) ON DELETE CASCADE;


--
-- Name: project_nodes project_nodes_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_nodes
    ADD CONSTRAINT project_nodes_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE CASCADE;


--
-- Name: project_nodes project_nodes_origin_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_nodes
    ADD CONSTRAINT project_nodes_origin_id_foreign FOREIGN KEY (origin_id) REFERENCES public.project_nodes(id) ON DELETE SET NULL;


--
-- Name: project_nodes project_nodes_project_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_nodes
    ADD CONSTRAINT project_nodes_project_id_foreign FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;


--
-- Name: projects projects_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.projects
    ADD CONSTRAINT projects_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: railway_services railway_services_external_service_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.railway_services
    ADD CONSTRAINT railway_services_external_service_id_foreign FOREIGN KEY (external_service_id) REFERENCES public.external_services(id) ON DELETE CASCADE;


--
-- Name: railway_services railway_services_integration_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.railway_services
    ADD CONSTRAINT railway_services_integration_id_foreign FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: railway_services railway_services_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.railway_services
    ADD CONSTRAINT railway_services_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: saved_views saved_views_user_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.saved_views
    ADD CONSTRAINT saved_views_user_id_foreign FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: saved_views saved_views_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.saved_views
    ADD CONSTRAINT saved_views_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: scim_group_members scim_group_members_scim_group_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scim_group_members
    ADD CONSTRAINT scim_group_members_scim_group_id_foreign FOREIGN KEY (scim_group_id) REFERENCES public.scim_groups(id) ON DELETE CASCADE;


--
-- Name: scim_group_members scim_group_members_scim_user_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scim_group_members
    ADD CONSTRAINT scim_group_members_scim_user_id_foreign FOREIGN KEY (scim_user_id) REFERENCES public.scim_users(id) ON DELETE CASCADE;


--
-- Name: scim_groups scim_groups_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scim_groups
    ADD CONSTRAINT scim_groups_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: scim_users scim_users_user_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scim_users
    ADD CONSTRAINT scim_users_user_id_foreign FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: scim_users scim_users_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scim_users
    ADD CONSTRAINT scim_users_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: service_groups service_groups_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_groups
    ADD CONSTRAINT service_groups_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: service_samples service_samples_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_samples
    ADD CONSTRAINT service_samples_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE CASCADE;


--
-- Name: slack_messages slack_messages_chat_post_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.slack_messages
    ADD CONSTRAINT slack_messages_chat_post_id_foreign FOREIGN KEY (chat_post_id) REFERENCES public.chat_posts(id) ON DELETE CASCADE;


--
-- Name: slack_messages slack_messages_integration_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.slack_messages
    ADD CONSTRAINT slack_messages_integration_id_foreign FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: social_accounts social_accounts_user_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.social_accounts
    ADD CONSTRAINT social_accounts_user_id_foreign FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: sso_identities sso_identities_connection_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sso_identities
    ADD CONSTRAINT sso_identities_connection_id_foreign FOREIGN KEY (connection_id) REFERENCES public.workspace_sso_connections(id) ON DELETE CASCADE;


--
-- Name: sso_identities sso_identities_user_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sso_identities
    ADD CONSTRAINT sso_identities_user_id_foreign FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: sso_sessions sso_sessions_connection_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sso_sessions
    ADD CONSTRAINT sso_sessions_connection_id_foreign FOREIGN KEY (connection_id) REFERENCES public.workspace_sso_connections(id) ON DELETE CASCADE;


--
-- Name: sso_sessions sso_sessions_user_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sso_sessions
    ADD CONSTRAINT sso_sessions_user_id_foreign FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: status_incident_updates status_incident_updates_status_incident_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.status_incident_updates
    ADD CONSTRAINT status_incident_updates_status_incident_id_foreign FOREIGN KEY (status_incident_id) REFERENCES public.status_incidents(id) ON DELETE CASCADE;


--
-- Name: status_incident_updates status_incident_updates_user_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.status_incident_updates
    ADD CONSTRAINT status_incident_updates_user_id_foreign FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: status_incidents status_incidents_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.status_incidents
    ADD CONSTRAINT status_incidents_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE CASCADE;


--
-- Name: status_incidents status_incidents_user_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.status_incidents
    ADD CONSTRAINT status_incidents_user_id_foreign FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: status_incidents status_incidents_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.status_incidents
    ADD CONSTRAINT status_incidents_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: status_pages status_pages_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.status_pages
    ADD CONSTRAINT status_pages_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE CASCADE;


--
-- Name: taggables taggables_tag_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.taggables
    ADD CONSTRAINT taggables_tag_id_foreign FOREIGN KEY (tag_id) REFERENCES public.tags(id) ON DELETE CASCADE;


--
-- Name: tags tags_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tags
    ADD CONSTRAINT tags_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: tailscale_changes tailscale_changes_integration_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tailscale_changes
    ADD CONSTRAINT tailscale_changes_integration_id_foreign FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: tailscale_changes tailscale_changes_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tailscale_changes
    ADD CONSTRAINT tailscale_changes_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE CASCADE;


--
-- Name: tailscale_changes tailscale_changes_user_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tailscale_changes
    ADD CONSTRAINT tailscale_changes_user_id_foreign FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: tailscale_devices tailscale_devices_integration_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tailscale_devices
    ADD CONSTRAINT tailscale_devices_integration_id_foreign FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: tailscale_devices tailscale_devices_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tailscale_devices
    ADD CONSTRAINT tailscale_devices_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE SET NULL;


--
-- Name: telegram_bots telegram_bots_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.telegram_bots
    ADD CONSTRAINT telegram_bots_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: theme_shares theme_shares_user_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.theme_shares
    ADD CONSTRAINT theme_shares_user_id_foreign FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: theme_shares theme_shares_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.theme_shares
    ADD CONSTRAINT theme_shares_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: traffic_rollups traffic_rollups_machine_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.traffic_rollups
    ADD CONSTRAINT traffic_rollups_machine_id_foreign FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON DELETE CASCADE;


--
-- Name: user_notes user_notes_author_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_notes
    ADD CONSTRAINT user_notes_author_id_foreign FOREIGN KEY (author_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: user_notes user_notes_user_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_notes
    ADD CONSTRAINT user_notes_user_id_foreign FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: user_workspace user_workspace_custom_role_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_workspace
    ADD CONSTRAINT user_workspace_custom_role_id_foreign FOREIGN KEY (custom_role_id) REFERENCES public.workspace_custom_roles(id) ON DELETE SET NULL;


--
-- Name: user_workspace user_workspace_user_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_workspace
    ADD CONSTRAINT user_workspace_user_id_foreign FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: user_workspace user_workspace_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_workspace
    ADD CONSTRAINT user_workspace_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: workflow_runs workflow_runs_impersonation_session_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflow_runs
    ADD CONSTRAINT workflow_runs_impersonation_session_id_foreign FOREIGN KEY (impersonation_session_id) REFERENCES public.impersonation_sessions(id) ON DELETE SET NULL;


--
-- Name: workflow_runs workflow_runs_user_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflow_runs
    ADD CONSTRAINT workflow_runs_user_id_foreign FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: workflow_runs workflow_runs_workflow_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflow_runs
    ADD CONSTRAINT workflow_runs_workflow_id_foreign FOREIGN KEY (workflow_id) REFERENCES public.workflows(id) ON DELETE CASCADE;


--
-- Name: workflows workflows_run_as_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflows
    ADD CONSTRAINT workflows_run_as_foreign FOREIGN KEY (run_as) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: workflows workflows_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflows
    ADD CONSTRAINT workflows_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: workspace_ai_keys workspace_ai_keys_user_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_ai_keys
    ADD CONSTRAINT workspace_ai_keys_user_id_foreign FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: workspace_ai_keys workspace_ai_keys_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_ai_keys
    ADD CONSTRAINT workspace_ai_keys_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: workspace_ai_models workspace_ai_models_user_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_ai_models
    ADD CONSTRAINT workspace_ai_models_user_id_foreign FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: workspace_ai_models workspace_ai_models_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_ai_models
    ADD CONSTRAINT workspace_ai_models_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: workspace_ai_usage workspace_ai_usage_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_ai_usage
    ADD CONSTRAINT workspace_ai_usage_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: workspace_custom_roles workspace_custom_roles_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_custom_roles
    ADD CONSTRAINT workspace_custom_roles_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: workspace_domains workspace_domains_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_domains
    ADD CONSTRAINT workspace_domains_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: workspace_email_domains workspace_email_domains_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_email_domains
    ADD CONSTRAINT workspace_email_domains_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: workspace_invitations workspace_invitations_custom_role_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_invitations
    ADD CONSTRAINT workspace_invitations_custom_role_id_foreign FOREIGN KEY (custom_role_id) REFERENCES public.workspace_custom_roles(id) ON DELETE SET NULL;


--
-- Name: workspace_invitations workspace_invitations_impersonation_session_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_invitations
    ADD CONSTRAINT workspace_invitations_impersonation_session_id_foreign FOREIGN KEY (impersonation_session_id) REFERENCES public.impersonation_sessions(id) ON DELETE SET NULL;


--
-- Name: workspace_invitations workspace_invitations_invited_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_invitations
    ADD CONSTRAINT workspace_invitations_invited_by_foreign FOREIGN KEY (invited_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: workspace_invitations workspace_invitations_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_invitations
    ADD CONSTRAINT workspace_invitations_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: workspace_join_requests workspace_join_requests_decided_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_join_requests
    ADD CONSTRAINT workspace_join_requests_decided_by_foreign FOREIGN KEY (decided_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: workspace_join_requests workspace_join_requests_user_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_join_requests
    ADD CONSTRAINT workspace_join_requests_user_id_foreign FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: workspace_join_requests workspace_join_requests_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_join_requests
    ADD CONSTRAINT workspace_join_requests_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: workspace_log_stores workspace_log_stores_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_log_stores
    ADD CONSTRAINT workspace_log_stores_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: workspace_scim_tokens workspace_scim_tokens_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_scim_tokens
    ADD CONSTRAINT workspace_scim_tokens_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: workspace_scim_tokens workspace_scim_tokens_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_scim_tokens
    ADD CONSTRAINT workspace_scim_tokens_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: workspace_sso_connections workspace_sso_connections_default_custom_role_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_sso_connections
    ADD CONSTRAINT workspace_sso_connections_default_custom_role_id_foreign FOREIGN KEY (default_custom_role_id) REFERENCES public.workspace_custom_roles(id) ON DELETE SET NULL;


--
-- Name: workspace_sso_connections workspace_sso_connections_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_sso_connections
    ADD CONSTRAINT workspace_sso_connections_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: workspace_sso_role_mappings workspace_sso_role_mappings_custom_role_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_sso_role_mappings
    ADD CONSTRAINT workspace_sso_role_mappings_custom_role_id_foreign FOREIGN KEY (custom_role_id) REFERENCES public.workspace_custom_roles(id) ON DELETE CASCADE;


--
-- Name: workspace_sso_role_mappings workspace_sso_role_mappings_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_sso_role_mappings
    ADD CONSTRAINT workspace_sso_role_mappings_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: workspace_sso_connection_domains workspace_sso_connection_domains_connection_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_sso_connection_domains
    ADD CONSTRAINT workspace_sso_connection_domains_connection_id_foreign FOREIGN KEY (connection_id) REFERENCES public.workspace_sso_connections(id) ON DELETE CASCADE;


--
-- Name: workspace_sso_connection_domains workspace_sso_connection_domains_email_domain_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_sso_connection_domains
    ADD CONSTRAINT workspace_sso_connection_domains_email_domain_id_foreign FOREIGN KEY (email_domain_id) REFERENCES public.workspace_email_domains(id) ON DELETE CASCADE;


--
-- Name: workspace_status_pages workspace_status_pages_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_status_pages
    ADD CONSTRAINT workspace_status_pages_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: workspace_visits workspace_visits_user_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_visits
    ADD CONSTRAINT workspace_visits_user_id_foreign FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: workspace_visits workspace_visits_workspace_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_visits
    ADD CONSTRAINT workspace_visits_workspace_id_foreign FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: workspaces workspaces_domain_join_custom_role_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspaces
    ADD CONSTRAINT workspaces_domain_join_custom_role_id_foreign FOREIGN KEY (domain_join_custom_role_id) REFERENCES public.workspace_custom_roles(id) ON DELETE SET NULL;


--
-- Name: workspaces workspaces_owner_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspaces
    ADD CONSTRAINT workspaces_owner_id_foreign FOREIGN KEY (owner_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: workspaces workspaces_scim_default_custom_role_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspaces
    ADD CONSTRAINT workspaces_scim_default_custom_role_id_foreign FOREIGN KEY (scim_default_custom_role_id) REFERENCES public.workspace_custom_roles(id) ON DELETE SET NULL;


--
-- Name: workspaces workspaces_theme_draft_user_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspaces
    ADD CONSTRAINT workspaces_theme_draft_user_id_foreign FOREIGN KEY (theme_draft_user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- PostgreSQL database dump complete
--

\unrestrict oJG1PIgdoqvK6qWCQeW27dffndcf6SzuZYnZylW4jZBVfRLxWISx0w1zBF56FmZ

