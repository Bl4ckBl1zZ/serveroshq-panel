/**
 * App\Support\Integrations\OpenBao\SecretReferences (app/Support/Integrations/OpenBao/SecretReferences.php):
 * settings that point at a secret in the workspace's OpenBao instead of holding a value:
 * `bao://secret/shop#DB_PASSWORD` is the key DB_PASSWORD of the secret shop in the mount secret.
 *
 * ServerOS never reads the value. As a deploy is sent, each secret is asked for wrapped
 * (OpenBaoClient.wrapped), which gives a single-use token, and the machine's daemon unwraps
 * it. Only the reference is ever stored.
 */
import { createHash } from 'node:crypto';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Integration } from '@/server/models/Integration';
import type { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import { BuildSettings } from '@/server/support/Deploys/BuildSettings';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { IntegrationFailed } from '../IntegrationFailed';
import { mbSubstr } from '../php';
import { OpenBaoClient, type SecretMetadata } from './OpenBaoClient';
import { OpenBaoProvider } from './OpenBaoProvider';

type Bag = Record<string, unknown>;
export type SecretReference = { path: string; key: string };
export type DeploySecrets = { address: string; namespace?: string; kv: number; wraps: Bag[] };
/** What a deploy asked OpenBao for, for the activity log: never a value or a token. */
export type SecretRead = { integration: number; account: string; secrets: string[]; settings: string[]; versions: Record<string, number | null>; created: Record<string, string> };

const isRecord = (value: unknown): value is Bag => value !== null && typeof value === 'object' && !Array.isArray(value);

/** PHP's (array) of a job's map: a list or an object, as name => value. */
function asMap(value: unknown): Bag {
    if (Array.isArray(value)) return { ...value } as Bag;
    return isRecord(value) ? { ...value } : {};
}

/** PHP trim($value): spaces, tabs, line breaks, NUL and vertical tabs at either end. */
function phpTrim(value: string): string {
    return trimChars(value, ' \t\n\r\0\x0B');
}

/** PHP trim($value, $chars). */
function trimChars(value: string, chars: string): string {
    let start = 0;
    let end = value.length;
    while (start < end && chars.includes(value[start])) start++;
    while (end > start && chars.includes(value[end - 1])) end--;

    return value.slice(start, end);
}

export class SecretReferences {
    static readonly SCHEME = 'bao://';

    /**
     * How long a machine has to unwrap a token, in seconds: it does so as the deploy starts,
     * and one that waited longer fails there, to be deployed again for fresh tokens.
     */
    static readonly WRAP_TTL = 180;

    /**
     * The daemon's event for a token OpenBao turned down while it still had time left: it may
     * already have been used. Neither OpenBao's answer nor the clock can prove it was.
     */
    static readonly TOKEN_USED = 'secret_token_used';

    /** The daemon's event for a token made for another path, or by sys/wrapping/wrap: it stopped the deploy without unwrapping it. */
    static readonly TOKEN_MISMATCH = 'secret_token_mismatch';

    /** The daemon's event for any other token OpenBao turned down: it may have run out, been revoked or been used. */
    static readonly TOKEN_INVALID = 'secret_token_invalid';

    /** How long, in seconds, the same app on the same machine gets no second entry for one of those events. */
    static readonly TOKEN_USED_QUIET = 300;

    /** How many apps the panel can't name (no deploy of theirs there lately) get an entry per machine in that time. */
    static readonly TOKEN_USED_UNNAMED = 5;

    /** Why a daemon says a token wasn't made for its path: made for another one, or by sys/wrapping/wrap. */
    private static readonly MISMATCH_REASONS = ['other_path', 'wrap_route'];

    // $ without the m flag only matches at the very end, as PHP's \z: a newline there is refused, as the daemon would.
    private static readonly PATH = /^[A-Za-z0-9][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9][A-Za-z0-9_.-]*)+$/;

    // As long as the daemon takes (valid_key): a longer one is refused here, before anything is sent.
    private static readonly KEY = /^[A-Za-z0-9_.-]{1,128}$/;

    // The daemon takes a wrap's path up to 512 characters (deploy_secrets_path). That is the
    // API path, which on a version 2 mount can have data/ added, so a reference's path has 5 less.
    static readonly MAX_PATH = 507;

    /** What a reference pasted with something around it has there: spaces, line breaks, quotes. */
    private static readonly AROUND = ' \t\n\r\0\x0B"\'`';

    /** How many allowed paths an account can have. */
    static readonly MAX_PATHS = 50;

    // An allowed path: like a reference's, and may be only the mount.
    private static readonly PREFIX = /^[A-Za-z0-9][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9][A-Za-z0-9_.-]*)*$/;

    /**
     * The settings in `env` that are references, by name.
     *
     * @throws RuntimeException when one starts with bao:// and isn't a reference, or is one with spaces or quotes around it
     */
    static in(env: Bag): Record<string, SecretReference> {
        const found: Record<string, SecretReference> = {};
        for (const [name, value] of Object.entries(env)) {
            SecretReferences.refusePadded(name, value);
            if (typeof value !== 'string' || !value.startsWith(SecretReferences.SCHEME)) continue;
            const rest = value.slice(SecretReferences.SCHEME.length);
            const at = rest.indexOf('#');
            const path = (at === -1 ? rest : rest.slice(0, at)).replace(/^\/+|\/+$/g, '');
            const key = at === -1 ? '' : rest.slice(at + 1);
            if (!SecretReferences.PATH.test(path) || !SecretReferences.KEY.test(key)) {
                throw new RuntimeException(
                    SecretReferences.say(':name isn’t a secret reference ServerOS can read. Write it like bao://secret/shop#DB_PASSWORD: the mount, the secret, then the key.', { name }),
                );
            }
            // PATH only matches ASCII, so its length is its length in bytes, as PHP's strlen counts.
            if (path.length > SecretReferences.MAX_PATH) {
                throw new RuntimeException(
                    SecretReferences.say(':name points at a secret path longer than :max characters, which machines can’t take. Use a shorter path.', {
                        name,
                        max: String(SecretReferences.MAX_PATH),
                    }),
                );
            }
            found[name] = { path, key };
        }

        return found;
    }

    /**
     * Whether `value` is a setting that points at a secret, as a deploy reads it: one that starts
     * with bao://. What it points at is only fetched by the machine, so the panel has the
     * reference, never the value, and anything that would use the value here has to leave it
     * out or say it can't.
     */
    static isReference(value: unknown): value is string {
        return typeof value === 'string' && value.startsWith(SecretReferences.SCHEME);
    }

    /**
     * Whether the workspace has an OpenBao connected. Without one a deploy doesn't look for
     * references at all: a value that starts with bao:// is then a plain value, sent as it is.
     */
    static async usedBy(workspace: Workspace): Promise<boolean> {
        return workspace.integrations().where('provider', 'openbao').exists();
    }

    /**
     * A reference pasted with a space, a line break or quotes around it would otherwise reach
     * the container as that text, so it's refused, saying what to take out. Trimming it here
     * instead would deploy something other than what the setting says.
     */
    private static refusePadded(name: string, value: unknown): void {
        if (typeof value !== 'string') return;
        const trimmed = trimChars(value, SecretReferences.AROUND);
        if (trimmed !== value && trimmed.startsWith(SecretReferences.SCHEME)) {
            throw new RuntimeException(SecretReferences.say(':name has spaces or quotes around a secret reference. Take them out, so it reads like bao://secret/shop#DB_PASSWORD.', { name }));
        }
    }

    /**
     * A deploy job with no reference in what its build is given: OpenBao settings are for the
     * running app only, since the machine fills `env` from OpenBao and nothing else. A
     * setting that holds one leaves the build arguments and the build's env file, where it
     * would only be the bao:// text. One that is only for the build is refused instead of
     * being dropped without a word.
     *
     * @throws RuntimeException in words for the person deploying
     */
    static outOfBuild(job: Bag): Bag {
        const isReference = SecretReferences.isReference;
        job = { ...job };
        const env = asMap(job.env);
        const build = job.build;
        if ((isRecord(build) || Array.isArray(build)) && (build as Bag).args !== undefined && (build as Bag).args !== null) {
            const args = asMap((build as Bag).args);
            for (const [name, value] of Object.entries(args)) {
                SecretReferences.refusePadded(name, value);
            }
            const references = Object.keys(args).filter((name) => isReference(args[name]));
            for (const name of references) {
                if (!isReference(env[name] ?? null)) {
                    throw new RuntimeException(
                        SecretReferences.say(':name points at a secret in OpenBao, and only the running app gets those, not its build. Tick Runtime for it, or give the build a plain value.', { name }),
                    );
                }
            }
            if (references.length > 0) {
                // Kept even when empty, as BuildSettings leaves it: no args list reads as a build from before build settings.
                job.build = { ...asMap(build), args: Object.fromEntries(Object.entries(args).filter(([name]) => !references.includes(name))) };
            }
        }
        const files = isRecord(job.files) ? { ...job.files } : Array.isArray(job.files) ? asMap(job.files) : null;
        const file = BuildSettings.BUILD_ENV_FILE;
        if (files !== null && typeof files[file] === 'string') {
            const all = (files[file] as string).split('\n').filter((line) => line.trim() !== '');
            const lines = all.filter((line) => {
                const at = line.indexOf('=');
                const value = at === -1 ? '' : line.slice(at + 1);

                return !isReference(trimChars(value, '"'));
            });
            if (lines.length === all.length) return job;
            if (lines.length === 0) {
                delete files[file];
            } else {
                files[file] = lines.join('\n') + '\n';
            }
            job.files = files;
        }

        return job;
    }

    /**
     * `env` without its references, and what the daemon needs to fetch them: the deploy
     * job's `secrets`, or null when there are none.
     *
     * `read` says what was asked for, for the activity log: the account, the secrets' paths, the
     * settings' names and, on a version 2 mount, each secret's version at that moment. Never a
     * value or a token.
     *
     * `withPath` gives each token the API path it was made by reading, for a daemon that checks
     * it with OpenBao before unwrapping (its hello says deploy_secrets_path).
     *
     * @throws RuntimeException in words for the person deploying
     */
    async forDeploy(workspace: Workspace, env: Bag, withPath = false): Promise<{ env: Bag; secrets: DeploySecrets | null; read: SecretRead | null }> {
        const references = SecretReferences.in(env);
        if (Object.keys(references).length === 0) return { env, secrets: null, read: null };
        const integration = await this.account(workspace, references);
        // Before anything is asked of OpenBao: a setting saved before the list was narrowed is caught here.
        for (const [name, reference] of Object.entries(references)) {
            if (!SecretReferences.allows(integration, reference.path)) {
                throw new RuntimeException(SecretReferences.outside(integration, name, reference.path));
            }
        }
        const meta = integration.meta ?? {};
        const address = String(meta.address ?? integration.credential('url'));
        // $ without the m flag only matches at the very end, as PHP's \z: a trailing newline is refused.
        if (!/^https:\/\/[A-Za-z0-9.\-[\]:]+$/.test(address)) {
            throw new RuntimeException(
                SecretReferences.say('Machines fetch secrets from OpenBao over https at its own address, and :address isn’t one. Connect it at an address like https://bao.example.com:8200.', { address }),
            );
        }
        const mount = String(meta.mount ?? '');
        const kv = Math.trunc(Number(meta.kv ?? 2)) === 1 ? 1 : 2;
        const namespace = typeof meta.namespace === 'string' && meta.namespace !== '' ? meta.namespace : null;

        // One token per secret, however many of its keys are used.
        const bySecret = new Map<string, Record<string, string>>();
        for (const [name, reference] of Object.entries(references)) {
            const path = SecretReferences.apiPath(mount, kv, reference.path);
            bySecret.set(path, { ...(bySecret.get(path) ?? {}), [name]: reference.key });
        }

        const wraps: Bag[] = [];
        const versions: Record<string, number | null> = {};
        const created: Record<string, string> = {};
        try {
            // Asked once, briefly, and all within OpenBaoClient.DEADLINE: the person deploying is waiting on this.
            const [client, signedIn] = await SecretReferences.signIn(integration, true);
            try {
                for (const [path, settings] of bySecret) {
                    const metadata = kv === 2 ? await SecretReferences.metadataOf(client, mount, path) : null;
                    const version = metadata && metadata.version > 0 ? metadata.version : null;
                    if (version !== null && !metadata?.readable) {
                        throw new IntegrationFailed(SecretReferences.say('The newest version of :path (version :version) was deleted or destroyed, so :names can’t be read. Undelete it or write a new version, then deploy again.', {
                            path, version: String(version), names: Object.keys(settings).join(', '),
                        }), IntegrationFailed.NOT_FOUND, 404);
                    }
                    const key = SecretReferences.secretPath(mount, kv, path);
                    if (kv === 2) versions[key] = version;
                    if (metadata?.created) created[key] = metadata.created;
                    // Pin the wrapped read to the version the activity entry will report.
                    const wrap = await this.wrap(client, path, Object.keys(settings), version);
                    wraps.push(Object.fromEntries(Object.entries({ token: wrap.token, expires_at: wrap.expires_at, path: withPath ? path : null, env: settings }).filter(([, value]) => value !== null)));
                }
            } finally {
                // A wrapping token doesn't hang off the one that asked for it, so giving that back keeps them.
                if (signedIn) await client.revokeSelf();
            }
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            throw new RuntimeException(SecretReferences.say('The secrets for this deploy couldn’t be fetched from OpenBao (:label). :reason', { label: integration.label, reason: e.message }), { cause: e });
        }

        const rest = Object.fromEntries(Object.entries(env).filter(([name]) => !(name in references)));
        const secrets: DeploySecrets = { address, ...(namespace !== null ? { namespace } : {}), kv, wraps };

        const read: SecretRead = {
            integration: integration.id,
            account: integration.label,
            secrets: [...new Set([...bySecret.keys()].map((path) => SecretReferences.secretPath(mount, kv, path)))],
            settings: Object.keys(references),
            versions,
            created,
        };

        return { env: rest, secrets, read };
    }

    /** The one connected OpenBao whose mount every reference is in. @throws RuntimeException */
    private async account(workspace: Workspace, references: Record<string, SecretReference>): Promise<Integration> {
        const accounts: Integration[] = await workspace.integrations().where('provider', 'openbao').orderBy('id').get();
        if (accounts.length === 0) {
            throw new RuntimeException(
                SecretReferences.say(':name points at a secret in OpenBao, but this workspace has no OpenBao connected. Connect one in Integrations.', { name: Object.keys(references)[0] }),
            );
        }
        let chosen: Integration | null = null;
        for (const [name, reference] of Object.entries(references)) {
            const holding = SecretReferences.holding(accounts, reference.path);
            if (holding.length === 0) {
                throw new RuntimeException(
                    SecretReferences.say(':name points at :path, which isn’t in the mount of a connected OpenBao. Start it with the mount, like bao://:mount/shop#KEY.', {
                        name,
                        path: reference.path,
                        mount: String(accounts[0].meta?.mount ?? OpenBaoProvider.DEFAULT_MOUNT),
                    }),
                );
            }
            if (holding.length > 1) {
                throw new RuntimeException(
                    SecretReferences.say(':name points at :path, and more than one connected OpenBao has that mount. Disconnect one, so it’s clear which is meant.', { name, path: reference.path }),
                );
            }
            if (chosen !== null && chosen.id !== holding[0].id) {
                throw new RuntimeException('This app’s secret references point at more than one OpenBao. An app reads its secrets from one.');
            }
            chosen = holding[0];
        }

        return chosen!;
    }

    /**
     * Why one of the references in `set` can't be saved, or null: one outside the paths its
     * account allows, or one that isn't a reference. Anything else (no account, an unknown
     * mount) is said when it's deployed.
     */
    static async refusal(workspace: Workspace, set: Bag): Promise<string | null> {
        // With no OpenBao, bao:// is only text, as it is when deployed.
        if (!(await SecretReferences.usedBy(workspace))) return null;
        let references: Record<string, SecretReference>;
        try {
            references = SecretReferences.in(set);
        } catch (e) {
            if (e instanceof RuntimeException) return e.message;
            throw e;
        }
        if (Object.keys(references).length === 0) return null;
        const accounts: Integration[] = await workspace.integrations().where('provider', 'openbao').orderBy('id').get();
        for (const [name, reference] of Object.entries(references)) {
            for (const account of SecretReferences.holding(accounts, reference.path)) {
                if (!SecretReferences.allows(account, reference.path)) {
                    return SecretReferences.outside(account, name, reference.path);
                }
            }
        }

        return null;
    }

    /** The paths an account lets settings point at, as saved. None means any path its sign-in can read. */
    static allowedPaths(account: Integration): string[] {
        const paths = account.setting('paths', []);
        const list = Array.isArray(paths) ? paths : isRecord(paths) ? Object.values(paths) : [];

        return list.filter((path): path is string => typeof path === 'string');
    }

    /**
     * A path as an allowed path is saved: no leading or trailing slash, no empty segments, and
     * null when it isn't one, like one with a . or .. segment, a wildcard, or outside the
     * account's mount. On a version 2 mount it's saved the way a reference is usually written,
     * without data/ (secret/data/apps is saved as secret/apps), so the two spellings are one
     * entry. A secret whose own name starts with data/ keeps data/ twice, as its reference does.
     */
    static allowedPath(account: Integration, path: string): string | null {
        path = SecretReferences.tidy(path);
        if (path.split('/').some((segment) => segment === '.' || segment === '..') || !SecretReferences.PREFIX.test(path)) {
            return null;
        }
        const mount = String(account.meta?.mount ?? '');
        if (mount === '' || (path !== mount && !path.startsWith(mount + '/'))) return null;
        if (path === mount || Math.trunc(Number(account.meta?.kv ?? 2)) === 1) return path;
        const secret = SecretReferences.apiPath(mount, 2, path).slice((mount + '/data/').length);

        return mount + '/' + (secret.startsWith('data/') ? 'data/' + secret : secret);
    }

    /**
     * The saved paths that aren't in the account's mount any more, after the mount was
     * changed: they allow nothing. They're kept, and shown as that, so a narrowed list never
     * turns into one that allows everything.
     */
    static stalePaths(account: Integration): string[] {
        return SecretReferences.allowedPaths(account).filter((path) => SecretReferences.allowedPath(account, path) === null);
    }

    /** A typed path without spaces around it, a slash at either end or empty segments. */
    static tidy(path: string): string {
        return trimChars(phpTrim(path).replace(/\/+/g, '/'), '/');
    }

    /**
     * Whether a reference's path is one the account allows: always when it has no list,
     * otherwise when it's in one of them, segment by segment and case by case as OpenBao reads
     * paths. Both sides are compared as the path OpenBao is asked for, so secret/apps and
     * secret/data/apps are the same on a version 2 mount, and secret/app doesn't allow
     * secret/apps-other.
     */
    static allows(account: Integration, path: string): boolean {
        const allowed = SecretReferences.allowedPaths(account);
        if (allowed.length === 0) return true;
        const mount = String(account.meta?.mount ?? '');
        const kv = Math.trunc(Number(account.meta?.kv ?? 2)) === 1 ? 1 : 2;
        if (mount === '' || !path.startsWith(mount + '/')) return false;
        const wanted = SecretReferences.apiPath(mount, kv, path);
        for (let prefix of allowed) {
            if (prefix === mount) return true;
            if (!prefix.startsWith(mount + '/')) continue;
            prefix = SecretReferences.apiPath(mount, kv, prefix);
            if (wanted === prefix || wanted.startsWith(prefix + '/')) return true;
        }

        return false;
    }

    /** The connected accounts whose mount `path` starts with. */
    private static holding(accounts: Integration[], path: string): Integration[] {
        return accounts.filter((account) => {
            const mount = String(account.meta?.mount ?? '');

            return mount !== '' && path.startsWith(mount + '/');
        });
    }

    private static outside(account: Integration, name: string, path: string): string {
        return SecretReferences.say(':name points at :path, which :label doesn’t allow. It allows :paths. Someone who can manage settings can change that in Integrations.', {
            name,
            path,
            label: account.label,
            paths: SecretReferences.allowedPaths(account).join(', '),
        });
    }

    /** @throws IntegrationFailed */
    private async wrap(client: OpenBaoClient, path: string, settings: string[], version: number | null): Promise<{ token: string; expires_at: number | null }> {
        try {
            return await client.wrapped(path, SecretReferences.WRAP_TTL, version);
        } catch (e) {
            if (!(e instanceof IntegrationFailed) || e.field !== null) throw e;
            if (e.status === 403) {
                throw new IntegrationFailed(
                    SecretReferences.say('Its sign-in can’t read the secret for :names. Give its policy read on :path.', { names: settings.join(', '), path }),
                    IntegrationFailed.PERMISSION,
                    403,
                );
            }
            if (e.status === 404 && version !== null) {
                throw new IntegrationFailed(SecretReferences.say('It has no version :version of :path, which :names points at. Deploy again to read its newest version.', { names: settings.join(', '), path, version: String(version) }), IntegrationFailed.NOT_FOUND, 404);
            }
            if (e.status === 404) {
                throw new IntegrationFailed(SecretReferences.say('It has no secret at :path, which :names points at.', { names: settings.join(', '), path }), IntegrationFailed.NOT_FOUND, 404);
            }
            throw e;
        }
    }

    /**
     * A machine says OpenBao turned down one of a deploy's tokens while it still had time left,
     * so it may already have been used. The deploy failed on the machine; this puts it in the
     * activity log, naming the settings, never a value or a token. `event` is the daemon's
     * event: service, and data with host and settings.
     */
    static async tokenUsed(machine: Machine, event: Bag): Promise<void> {
        await SecretReferences.tokenEvent(machine, event, 'used');
    }

    /**
     * A machine says one of a deploy's tokens wasn't made for the path the panel named, or was
     * made by sys/wrapping/wrap, so it stopped the deploy without unwrapping it. `event` is the
     * daemon's event: service, and data with host, settings, path and reason.
     */
    static async tokenMismatch(machine: Machine, event: Bag): Promise<void> {
        const { path, reason } = isRecord(event.data) ? event.data : ({} as Bag);
        await SecretReferences.tokenEvent(machine, event, 'mismatch', {
            // The panel's own API path, as it sent it. Anything that isn't one is dropped, not stored.
            ...(typeof path === 'string' && path.length <= SecretReferences.MAX_PATH + 5 && SecretReferences.PATH.test(path) ? { path } : {}),
            ...(typeof reason === 'string' && SecretReferences.MISMATCH_REASONS.includes(reason) ? { reason } : {}),
        });
    }

    /**
     * A machine says OpenBao turned down one of a deploy's tokens with no time left, or with no
     * expiry to tell: it may have run out, been revoked or been used. `event` is the daemon's
     * event: service, and data with host and settings.
     */
    static async tokenInvalid(machine: Machine, event: Bag): Promise<void> {
        await SecretReferences.tokenEvent(machine, event, 'invalid');
    }

    /** `extra` is what else of the event's data to keep, already checked. */
    private static async tokenEvent(machine: Machine, event: Bag, kind: 'used' | 'mismatch' | 'invalid', extra: Record<string, string> = {}): Promise<void> {
        const named = typeof event.service === 'string' ? mbSubstr(event.service, 0, 100) : null;
        const app = await SecretReferences.deployedApp(machine, named);
        // Once per app, machine and kind every few minutes: a daemon that sends the event again adds nothing.
        // An app the panel deployed there is keyed on its own name. A name it doesn't know is keyed on
        // that name too, but only a few such names get an entry per machine, so a machine can't fill
        // the activity log by changing the name it sends.
        const quiet = `openbao:token-${kind}:${machine.id}`;
        const key = quiet + ':' + createHash('sha256').update(app ?? named ?? '').digest('hex');
        if (!(await Cache.add(key, true, SecretReferences.TOKEN_USED_QUIET))) return;
        if (app === null) {
            const unnamed = quiet + ':unnamed';
            await Cache.add(unnamed, 0, SecretReferences.TOKEN_USED_QUIET);
            if (Number(await Cache.increment(unnamed)) > SecretReferences.TOKEN_USED_UNNAMED) return;
        }
        const data = isRecord(event.data) ? event.data : {};
        const settings = (typeof data.settings === 'string' ? data.settings : '')
            .split(',')
            .map((name) => mbSubstr(name.trim(), 0, 100))
            .filter((name) => name !== '');
        await Activity.system(machine.workspace_id, `secret.token_${kind}`, app ?? named, machine, {
            host: typeof data.host === 'string' ? mbSubstr(data.host, 0, 255) : null,
            settings: settings.slice(0, 50),
            ...extra,
        });
    }

    /**
     * The app `service` names, as the panel knows it: one it sent this machine a deploy for
     * lately. Tokens are only good for minutes, so the deploy that carried this one is
     * recent. Null for any other name.
     */
    private static async deployedApp(machine: Machine, service: string | null): Promise<string | null> {
        if (service === null || service === '') return null;
        const deploy = await DaemonJob.query()
            .where('machine_id', machine.id)
            .where('kind', 'deploy')
            .where('service', service)
            .where('updated_at', '>=', now().subDay())
            .latest('updated_at')
            .first();

        return deploy?.service ?? null;
    }

    /**
     * A client signed in as the account, and whether its token was made for this (an AppRole
     * login) and should be given back when done. `quick` asks once with a short timeout
     * (OpenBaoClient.quick()), for a deploy.
     *
     * @throws IntegrationFailed
     */
    static async signIn(integration: Integration, quick = false): Promise<[OpenBaoClient, boolean]> {
        const meta = integration.meta ?? {};
        const namespace = typeof meta.namespace === 'string' && meta.namespace !== '' ? meta.namespace : null;
        let client = new OpenBaoClient(String(meta.address ?? integration.credential('url')), '', namespace);
        if (quick) client = client.quick();
        const roleId = integration.credential('role_id');
        if (roleId === '') return [client.withToken(integration.credential('secret')), false];
        const login = await client.login(roleId, integration.credential('secret'), integration.credential('auth_mount') || OpenBaoProvider.DEFAULT_AUTH_MOUNT);

        return [client.withToken(login.token), true];
    }

    /**
     * A secret's path as people write it, from its API path: on a version 2 mount
     * secret/data/shop is secret/shop, and the secret data/x, at secret/data/data/x, is
     * secret/data/data/x, so apiPath() takes either back to where it came from.
     */
    static secretPath(mount: string, kv: number, apiPath: string): string {
        let secret = apiPath.slice(mount.length + 1);
        if (kv === 2 && secret.startsWith('data/')) {
            secret = secret.slice(5);
            if (secret.startsWith('data/')) secret = 'data/' + secret;
        }

        return mount + '/' + secret;
    }

    /**
     * A secret's metadata on a version 2 mount, or null when it can't be told (the
     * sign-in can't read metadata, or OpenBao didn't answer): knowing it is never worth failing
     * a deploy for.
     *
     * `path` is the secret as people write it or its API path.
     */
    static async metadataOf(client: OpenBaoClient, mount: string, path: string): Promise<SecretMetadata | null> {
        try {
            return await client.metadata(mount + '/metadata/' + SecretReferences.apiPath(mount, 2, path).slice(mount.length + 6));
        } catch (e) {
            if (e instanceof IntegrationFailed) return null;
            throw e;
        }
    }

    /** PHP strtr($text, [':key' => value]): the longest key first, each place replaced once. */
    private static say(text: string, replace: Record<string, string>): string {
        const keys = Object.keys(replace).sort((a, b) => b.length - a.length);
        if (keys.length === 0) return text;
        const pattern = new RegExp(keys.map((key) => ':' + key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g');

        return text.replace(pattern, (found) => replace[found.slice(1)]);
    }

    /** Where the API reads a secret: on a version 2 mount its data is under data/, which a reference may leave out or spell out. */
    private static apiPath(mount: string, kv: number, path: string): string {
        let secret = path.slice(mount.length + 1);
        if (kv === 2 && !secret.startsWith('data/')) secret = 'data/' + secret;

        return mount + '/' + secret;
    }
}
