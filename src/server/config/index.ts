/**
 * The ported config files: one module per `config/<name>.php`, plus the
 * framework and package configs Laravel merges in (hashing, cors, passkeys...).
 * Each default export is evaluated once (lazily) against process.env.
 *
 * Order matters where a file reads another through config() at load time, as
 * Laravel's service providers do after loading: `app` is built first (config.ts),
 * `fortify` and `fortify-options` before `passkeys`, `sentry` before `logging`.
 */
import api from './api';
import app from './app';
import auth from './auth';
import broadcasting from './broadcasting';
import cache from './cache';
import concurrency from './concurrency';
import cors from './cors';
import daemon from './daemon';
import database from './database';
import filesystems from './filesystems';
import fortify from './fortify';
import fortifyOptions from './fortifyOptions';
import hashing from './hashing';
import images from './images';
import imports from './imports';
import inertia from './inertia';
import logging from './logging';
import mail from './mail';
import mcp from './mcp';
import monitors from './monitors';
import passkeys from './passkeys';
import pulse from './pulse';
import queue from './queue';
import security from './security';
import sentry from './sentry';
import serveros from './serveros';
import services from './services';
import session from './session';
import sso from './sso';
import view from './view';

export const configFiles: Record<string, () => Record<string, unknown>> = {
    app,
    api,
    auth,
    broadcasting,
    cache,
    concurrency,
    cors,
    daemon,
    database,
    filesystems,
    fortify,
    'fortify-options': fortifyOptions,
    passkeys,
    hashing,
    images,
    imports,
    inertia,
    sentry,
    logging,
    mail,
    mcp,
    monitors,
    pulse,
    queue,
    security,
    serveros,
    services,
    session,
    sso,
    view,
};
