/**
 * config/sentry.php (merged over sentry-laravel's). The before_send /
 * traces_sampler callables stay as [class, method] pairs: the port's Sentry
 * wiring maps them to support/Sentry/Scrub.
 */
import path from 'node:path';
import { basePath } from '@/server/laravel/paths';
import { floatval, intval } from '@/server/laravel/php';
import { env, orElse, type Cfg } from './helpers';

/** The release from a deploy directory named `<n>-<sha>` (basename of the app root). */
function releaseFromPath(): string | null {
    const m = /^\d+-([0-9a-f]{7,40})$/.exec(path.basename(basePath()));
    return m ? m[1] : null;
}

const nullOr = <T>(key: string, cast: (v: unknown) => T, fallback: T | null = null): T | null => (env(key) === null ? fallback : cast(env(key)));

const sentryConfig = (): Cfg => ({
    dsn: env('SENTRY_LARAVEL_DSN', env('SENTRY_DSN')),
    release: orElse(env('SENTRY_RELEASE'), releaseFromPath()),
    environment: env('SENTRY_ENVIRONMENT'),
    org_id: nullOr('SENTRY_ORG_ID', intval),
    sample_rate: nullOr('SENTRY_SAMPLE_RATE', floatval, 1.0),
    traces_sample_rate: nullOr('SENTRY_TRACES_SAMPLE_RATE', floatval),
    profiles_sample_rate: nullOr('SENTRY_PROFILES_SAMPLE_RATE', floatval),
    strict_trace_continuation: env('SENTRY_STRICT_TRACE_CONTINUATION', false),
    enable_logs: env('SENTRY_ENABLE_LOGS', false),
    enable_metrics: env('SENTRY_ENABLE_METRICS', true),
    log_flush_threshold: nullOr('SENTRY_LOG_FLUSH_THRESHOLD', intval),
    logs_channel_level: env('SENTRY_LOG_LEVEL', env('SENTRY_LOGS_LEVEL', env('LOG_LEVEL', 'debug'))),
    send_default_pii: env('SENTRY_SEND_DEFAULT_PII', false),
    max_request_body_size: 'never',
    before_send: ['App\\Support\\Sentry\\Scrub', 'beforeSend'],
    before_send_transaction: ['App\\Support\\Sentry\\Scrub', 'beforeSend'],
    traces_sampler: ['App\\Support\\Sentry\\Scrub', 'tracesSampler'],
    data_collection: null,
    ignore_transactions: ['/up'],
    breadcrumbs: {
        logs: env('SENTRY_BREADCRUMBS_LOGS_ENABLED', true),
        cache: env('SENTRY_BREADCRUMBS_CACHE_ENABLED', true),
        livewire: env('SENTRY_BREADCRUMBS_LIVEWIRE_ENABLED', true),
        sql_queries: env('SENTRY_BREADCRUMBS_SQL_QUERIES_ENABLED', true),
        sql_bindings: env('SENTRY_BREADCRUMBS_SQL_BINDINGS_ENABLED', false),
        queue_info: env('SENTRY_BREADCRUMBS_QUEUE_INFO_ENABLED', true),
        command_info: env('SENTRY_BREADCRUMBS_COMMAND_JOBS_ENABLED', true),
        http_client_requests: env('SENTRY_BREADCRUMBS_HTTP_CLIENT_REQUESTS_ENABLED', true),
        notifications: env('SENTRY_BREADCRUMBS_NOTIFICATIONS_ENABLED', true),
    },
    tracing: {
        gen_ai_content: env('SENTRY_AI_CONTENT', true),
        queue_job_transactions: env('SENTRY_TRACE_QUEUE_ENABLED', true),
        queue_jobs: env('SENTRY_TRACE_QUEUE_JOBS_ENABLED', true),
        sql_queries: env('SENTRY_TRACE_SQL_QUERIES_ENABLED', true),
        sql_bindings: env('SENTRY_TRACE_SQL_BINDINGS_ENABLED', false),
        sql_origin: env('SENTRY_TRACE_SQL_ORIGIN_ENABLED', true),
        sql_origin_threshold_ms: env('SENTRY_TRACE_SQL_ORIGIN_THRESHOLD_MS', 100),
        views: env('SENTRY_TRACE_VIEWS_ENABLED', true),
        livewire: env('SENTRY_TRACE_LIVEWIRE_ENABLED', true),
        http_client_requests: env('SENTRY_TRACE_HTTP_CLIENT_REQUESTS_ENABLED', true),
        http_client_requests_origin: env('SENTRY_TRACE_HTTP_CLIENT_REQUESTS_ORIGIN_ENABLED', true),
        http_client_requests_origin_threshold_ms: env('SENTRY_TRACE_HTTP_CLIENT_REQUESTS_ORIGIN_THRESHOLD_MS', 250),
        cache: env('SENTRY_TRACE_CACHE_ENABLED', true),
        redis_commands: env('SENTRY_TRACE_REDIS_COMMANDS', false),
        redis_origin: env('SENTRY_TRACE_REDIS_ORIGIN_ENABLED', true),
        notifications: env('SENTRY_TRACE_NOTIFICATIONS_ENABLED', true),
        missing_routes: env('SENTRY_TRACE_MISSING_ROUTES_ENABLED', false),
        continue_after_response: env('SENTRY_TRACE_CONTINUE_AFTER_RESPONSE', true),
        gen_ai: env('SENTRY_TRACE_GEN_AI_ENABLED', true),
        gen_ai_invoke_agent: env('SENTRY_TRACE_GEN_AI_INVOKE_AGENT_ENABLED', true),
        gen_ai_chat: env('SENTRY_TRACE_GEN_AI_CHAT_ENABLED', true),
        gen_ai_execute_tool: env('SENTRY_TRACE_GEN_AI_EXECUTE_TOOL_ENABLED', true),
        gen_ai_embeddings: env('SENTRY_TRACE_GEN_AI_EMBEDDINGS_ENABLED', true),
        gen_ai_evaluate: env('SENTRY_TRACE_GEN_AI_EVALUATE_ENABLED', true),
        default_integrations: env('SENTRY_TRACE_DEFAULT_INTEGRATIONS_ENABLED', true),
    },
});

export default sentryConfig;
