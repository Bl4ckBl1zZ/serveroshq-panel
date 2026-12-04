/**
 * phpunit.xml's <env> block: applied before anything reads config.
 * The suite runs as the cloud edition; self-hosted tests switch with setConfig().
 */
export const TEST_APP_KEY = 'base64:xemUQEJt2rk3fJUE9BbIKLYxaOwqNX9LZVc3oLWKWO0=';

export const TEST_ENV: Record<string, string> = {
    APP_ENV: 'testing',
    APP_KEY: TEST_APP_KEY,
    APP_DEBUG: 'true',
    APP_URL: 'https://serveros.test',
    APP_DOMAIN: 'serveros.test',
    APP_MAINTENANCE_DRIVER: 'file',
    BCRYPT_ROUNDS: '4',
    BROADCAST_CONNECTION: 'null',
    CACHE_STORE: 'array',
    PULSE_ENABLED: 'false',
    INERTIA_SSR_ENABLED: 'false',
    DAEMON_INSTALL_READY: 'false',
    DAEMON_COMMANDS_ENABLED: 'false',
    DAEMON_GATEWAY_INTERNAL_URL: '',
    DAEMON_GATEWAY_SECRET: '',
    DB_CONNECTION: 'sqlite',
    SENTRY_LARAVEL_DSN: '',
    DB_DATABASE: ':memory:',
    DB_URL: '',
    SERVEROS_EDITION: 'cloud',
    SERVEROS_COMING_SOON: 'false',
    SERVEROS_SITE_ONBOARDING: 'false',
    SERVEROS_ADMIN_EMAILS: '',
    MAIL_MAILER: 'array',
    QUEUE_CONNECTION: 'sync',
    SESSION_DRIVER: 'array',
    TELESCOPE_ENABLED: 'false',
    NIGHTWATCH_ENABLED: 'false',
    GROQ_API_KEY: '',
    GROQ_TRANSLATE_KEY: '',
    APP_NAME: 'ServerOS',
};

/** Force the test env (a local .env must never decide, like phpunit.xml's force-less <env>). */
export function applyTestEnv(): void {
    for (const [k, v] of Object.entries(TEST_ENV)) process.env[k] = v;
}
