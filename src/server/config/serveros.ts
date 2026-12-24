/**
 * config/serveros.php: edition, dashboard domain, brand, install, updates,
 * telemetry and the self-hosted limits.
 */
import { basePath } from '@/server/laravel/paths';
import { boolval, intval, strval } from '@/server/laravel/php';
import { env, type Cfg } from './helpers';

const serverosConfig = (): Cfg => ({
    status_page: env('SERVEROS_STATUS_PAGE'),
    egress_ip: env('SERVEROS_EGRESS_IP'),
    // The panel and the daemon are both public under the AGPL-3.0.
    open_source: boolval(env('SERVEROS_OPEN_SOURCE', true)),
    edition: env('SERVEROS_EDITION', 'self-hosted'),
    // Where workspaces live: https://<this>/<workspace-slug>/... Empty means
    // cloud.<APP_DOMAIN> on ServerOS Cloud and APP_DOMAIN itself when self-hosted.
    dashboard_domain: env('DASHBOARD_DOMAIN'),
    sign_ups: env('SERVEROS_SIGN_UPS', 'closed'),
    // The Agents page. A preview: off unless SERVEROS_AGENTS is set.
    agents: boolval(env('SERVEROS_AGENTS', false)),
    // Moving a machine's apps onto another machine. Off unless SERVEROS_MOVES
    // is set; the machine file and the move check work either way, and a
    // move already under way can always be finished, rolled back or cancelled.
    // true, false, or "staff": only the panel's admins, to try moves on real machines first.
    moves: env('SERVEROS_MOVES', false),
    // The new dashboard's phone layout (tab bar, phone header, pull to refresh, the offline
    // bar). Off unless SERVEROS_MOBILE is set: true, false, or "staff" for the panel's admins
    // only, to try it on real phones first.
    mobile: env('SERVEROS_MOBILE', false),
    // Self-hosted behind a Cloudflare Tunnel (SERVEROS_TUNNEL=cloudflare).
    tunnel: env('SERVEROS_TUNNEL'),
    // cloudflared's ready check, on its metrics port next to the panel.
    tunnel_ready_url: env('SERVEROS_TUNNEL_READY_URL', 'http://cloudflared:20241/ready'),
    brand: {
        company: env('SERVEROS_COMPANY'),
        address: env('SERVEROS_COMPANY_ADDRESS'),
        website: env('SERVEROS_WEBSITE_NAME'),
        terms_url: env('SERVEROS_TERMS_URL'),
        privacy_url: env('SERVEROS_PRIVACY_URL'),
        source_url: env('SERVEROS_SOURCE_URL', 'https://github.com/serveroshq/panel'),
        discord_url: env('SERVEROS_DISCORD_URL', 'https://discord.gg/serveros'),
        agent_email: env('SERVEROS_AGENT_EMAIL'),
    },
    install: {
        docker: boolval(env('SERVEROS_DOCKER', false)),
        path: env('SERVEROS_INSTALL_PATH'),
    },
    updates: {
        version_file: basePath('VERSION'),
        feed_url: env('SERVEROS_UPDATE_FEED_URL', 'https://api.github.com/repos/serveroshq/panel/releases?per_page=100'),
    },
    // The donate / Business license card on a self-hosted home page.
    support_ask: {
        enabled: boolval(env('SERVEROS_SUPPORT_ASK', true)),
        donate_url: env('SERVEROS_DONATE_URL', 'https://serveros.com/donate'),
        license_url: env('SERVEROS_LICENSE_URL', 'https://serveros.com/pricing'),
    },
    telemetry: {
        enabled: boolval(env('SERVEROS_TELEMETRY', true)),
        url: env('SERVEROS_TELEMETRY_URL', 'https://serveros.com/api/installs/ping'),
    },
    self_hosted: {
        machines: env('SERVEROS_SELF_HOSTED_MACHINES'),
        mcp_calls: env('SERVEROS_SELF_HOSTED_MCP_CALLS'),
        log_retention_days: env('SERVEROS_SELF_HOSTED_LOG_RETENTION_DAYS', 30),
        log_lines_per_day: env('SERVEROS_SELF_HOSTED_LOG_LINES_PER_DAY', 5_000_000),
        activity_retention_days: env('SERVEROS_SELF_HOSTED_ACTIVITY_RETENTION_DAYS', 365),
        monitors: env('SERVEROS_SELF_HOSTED_MONITORS', 1_000),
        min_monitor_interval: env('SERVEROS_SELF_HOSTED_MIN_MONITOR_INTERVAL', 30),
        status_subscribers: env('SERVEROS_SELF_HOSTED_STATUS_SUBSCRIBERS', 100_000),
        api_requests_per_minute: env('SERVEROS_SELF_HOSTED_API_REQUESTS_PER_MINUTE', 1_000),
        app_copies: env('SERVEROS_SELF_HOSTED_APP_COPIES'),
    },
    workflow_outside_emails_per_day: intval(env('SERVEROS_WORKFLOW_OUTSIDE_EMAILS_PER_DAY', 200)),
    legacy_admin_emails: strval(env('SERVEROS_ADMIN_EMAILS', '')),
    log_search_budget_ms: intval(env('SERVEROS_LOG_SEARCH_BUDGET_MS', 2500)),
});

export default serverosConfig;
