/**
 * config/fortify.php merged over vendor/laravel/fortify/config/fortify.php
 * (auth_middleware, paths, redirects come from the package).
 * `features` are Features::*() return values (strings); their options live in
 * `fortify-options` (fortifyOptions.ts), which Features::twoFactorAuthentication()
 * and Features::passkeys() write as a side effect.
 */
import { config } from '@/server/laravel/config';
import { parseUrlHost } from '@/server/laravel/php';
import { env, type Cfg } from './helpers';

const fortifyConfig = (): Cfg => ({
    guard: 'web',
    middleware: ['web'],
    auth_middleware: 'auth',
    passwords: 'users',
    username: 'email',
    email: 'email',
    views: true,
    home: '/dashboard',
    prefix: '',
    domain: null,
    lowercase_usernames: true,
    limiters: {
        login: 'login',
        'two-factor': 'two-factor',
        passkeys: 'passkeys',
    },
    paths: {
        login: null,
        logout: null,
        password: { request: null, reset: null, email: null, update: null, confirm: null, confirmation: null },
        register: null,
        verification: { notice: null, verify: null, send: null },
        'user-profile-information': { update: null },
        'user-password': { update: null },
        'two-factor': {
            login: null,
            enable: null,
            confirm: null,
            disable: null,
            'qr-code': null,
            'secret-key': null,
            'recovery-codes': null,
        },
        passkey: {
            'login-options': null,
            login: null,
            'confirm-options': null,
            confirm: null,
            'registration-options': null,
            store: null,
            destroy: null,
        },
    },
    redirects: {
        login: null,
        logout: null,
        'password-confirmation': null,
        register: null,
        'email-verification': null,
        'password-reset': null,
    },
    passkeys: {
        relying_party_id: parseUrlHost(config<string | null>('app.url')),
        allowed_origins: [config('app.url')],
        user_handle_secret: env('PASSKEYS_USER_HANDLE_SECRET', config('app.key')),
        timeout: 60000,
    },
    features: ['registration', 'reset-passwords', 'email-verification', 'two-factor-authentication', 'passkeys'],
});

export default fortifyConfig;
