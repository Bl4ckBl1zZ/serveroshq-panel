/**
 * App\Http\Controllers\DiscordConnectionController (app/Http/Controllers/DiscordConnectionController.php):
 * adds the ServerOS bot to a Discord server, picks its channels and sends a test.
 *
 *   install   GET   {workspace}/integrations/discord/install              workspace.integrations.discord.install
 *   callback  GET   integrations/discord/callback                         integrations.discord.callback
 *   channels  PUT   {workspace}/integrations/{integration}/discord        workspace.integrations.discord.channels
 *   test      POST  {workspace}/integrations/{integration}/discord/test   workspace.integrations.discord.test
 *
 * The state is Crypt::encryptString of {workspace, user, at, nonce}, kept in the session
 * as discord_connect_state and good for 30 minutes.
 */
import { can, Gate } from '@/server/auth/gate';
import { now } from '@/server/laravel/clock';
import { DecryptException, decryptString, encryptString } from '@/server/laravel/encrypter';
import { Str } from '@/server/laravel/str';
import { __ } from '@/server/laravel/translator';
import { ValidationException } from '@/server/laravel/validation/ValidationException';
import { Activity } from '@/server/models/Activity';
import { ChatPost } from '@/server/models/ChatPost';
import { Integration } from '@/server/models/Integration';
import type { User } from '@/server/models/User';
import { Workspace } from '@/server/models/Workspace';
import { Audited, type ControllerAudit, NotAudited } from '@/server/support/Audit/AuditCoverage';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { ChatAlert } from '@/server/support/Integrations/Chat/ChatAlert';
import { DiscordApp } from '@/server/support/Integrations/Discord/DiscordApp';
import { DiscordChat } from '@/server/support/Integrations/Discord/DiscordChat';
import { DiscordClient } from '@/server/support/Integrations/Discord/DiscordClient';
import { DiscordProvider } from '@/server/support/Integrations/Discord/DiscordProvider';
import { IntegrationFailed } from '@/server/support/Integrations/IntegrationFailed';
import { hashEquals, isInt, mbSubstr } from '@/server/support/Integrations/php';
import { Inertia, phpJsonEncode } from '../inertia';
import type { Request } from '../Request';
import { back, redirect } from '../redirect';
import { abortUnless, json, type RedirectResponse } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = {
    install: NotAudited('Sends the person to Discord; connecting is recorded when they come back'),
    channels: Audited,
    test: NotAudited('Sends a test message; nothing changes'),
};

const STATE_TTL_SECONDS = 1800;

export const install: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.authorize('manageMachines', workspace);
    abortUnless(DiscordApp.configured(), 404);

    const existing = await workspace.integrations().where('provider', 'discord').first();
    if (existing !== null) {
        return Inertia.location(workspace.url('/integrations/' + existing.id));
    }

    const state = encryptString(
        phpJsonEncode({
            workspace: workspace.id,
            user: req.user<User>()!.id,
            at: now().getTimestamp(),
            nonce: Str.random(16),
        }),
    );
    req.session().put('discord_connect_state', state);

    return Inertia.location(DiscordApp.installUrl(state));
};

export const callback: Handler = async (req) => {
    abortUnless(DiscordApp.configured(), 404);

    const workspace = await workspaceFromState(req);
    if (workspace === null) {
        return redirect().route('workspaces.index').with('status', __('Connect Discord from a workspace’s Integrations page, so ServerOS knows which workspace it’s for.'));
    }
    const backTo = workspace.url('/integrations');
    const fail = (message: string): RedirectResponse => {
        Inertia.flash('toast', { type: 'error', message });

        return redirect().away(backTo);
    };

    const code = String(req.queryParam('code') ?? '');
    if ((req.queryParam('error') ?? null) !== null || code === '') {
        return fail(__('Discord didn’t add the bot, so nothing changed.'));
    }
    if (await workspace.integrations().where('provider', 'discord').exists()) {
        return fail(__('Discord is connected already. Disconnect it first to connect another server.'));
    }

    let guild;
    try {
        guild = await new DiscordClient().exchange(code);
    } catch (e) {
        if (!(e instanceof IntegrationFailed)) throw e;
        return fail(e.message);
    }
    if (guild === null) {
        return fail(__('Discord didn’t confirm which server the bot was added to. Try again.'));
    }
    const credentials = { guild_id: String((guild as Record<string, unknown>).id) };
    const fingerprint = Integration.fingerprintOf('discord', credentials);
    if (await Integration.query().where('provider', 'discord').where('fingerprint', fingerprint).exists()) {
        return fail(__('That Discord server is connected to another workspace already. A server can send to one workspace.'));
    }

    let account;
    try {
        account = await new DiscordProvider().verify(credentials);
    } catch (e) {
        if (!(e instanceof IntegrationFailed)) throw e;
        return fail(e.message);
    }

    const user = req.user<User>()!;
    const integration = await workspace.integrations().create({
        provider: 'discord',
        label: mbSubstr(account.label, 0, 80),
        credentials,
        fingerprint,
        meta: account.meta,
        status: Integration.CONNECTED,
        last_checked_at: now(),
        created_by: user.id,
    });
    await Activity.record(workspace, 'integration.connect', integration.label, null, user, { provider: 'Discord' });
    Inertia.flash('toast', { type: 'success', message: __('Connected :name. Pick the channel alerts go to.', { name: integration.label }) });

    return redirect().away(workspace.url('/integrations/' + integration.id));
};

export const channels: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const integration = req.routeParameter<Integration>('integration');
    await own(workspace, integration);
    const data = await req.validate({
        alerts: ['nullable', 'string', 'regex:/^\\d{5,25}$/'],
        deploys: ['nullable', 'string', 'regex:/^\\d{5,25}$/'],
    });

    let found: Map<string, { id: string; name: string }>;
    try {
        found = new Map((await new DiscordClient().channels(integration.credential('guild_id'))).map((c) => [String(c.id), c]));
    } catch (e) {
        if (!(e instanceof IntegrationFailed)) throw e;
        throw ValidationException.withMessages({ alerts: e.message });
    }
    const before = integration.settings ?? {};
    const settings: Record<string, unknown> = { ...before };
    for (const which of ['alerts', 'deploys']) {
        const id = (data[which] ?? null) as string | null;
        if (id !== null && !found.has(id)) {
            throw ValidationException.withMessages({ [which]: __('That channel isn’t in the server, or the bot can’t see it.') });
        }
        settings[which] = id;
        settings[which + '_name'] = id === null ? null : String(found.get(id)!.name);
    }

    if (JSON.stringify(settings) === JSON.stringify(before)) {
        AuditContext.nothingChanged();
        return back();
    }
    await integration.forceFill({ settings }).save();
    await Activity.record(workspace, 'integration.routing', integration.label, null, req.user<User>(), { provider: 'Discord' });
    Inertia.flash('toast', { type: 'success', message: __('Saved.') });

    return back();
};

export const test: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const integration = req.routeParameter<Integration>('integration');
    await own(workspace, integration);
    const channel = integration.setting('alerts');
    if (typeof channel !== 'string' || channel === '') {
        return json({ ok: false, error: __('Pick a channel for alerts first.') });
    }

    const alert = new ChatAlert(workspace, 'test', `Test from ServerOS: alerts for ${workspace.name} will arrive here.`, [], workspace.url('/integrations/' + integration.id), false, 'Open ServerOS');
    const post = new ChatPost({ id: 0 });
    try {
        await new DiscordClient().postMessage(channel, DiscordChat.message(alert, post, []));
    } catch (e) {
        if (!(e instanceof IntegrationFailed)) throw e;
        return json({ ok: false, error: e.message });
    }

    return json({ ok: true, error: null });
};

async function own(workspace: Workspace, integration: Integration): Promise<void> {
    abortUnless(integration.workspace_id === workspace.id && integration.provider === 'discord', 404);
    await Gate.authorize('manageMachines', workspace);
}

async function workspaceFromState(req: Request): Promise<Workspace | null> {
    const given = String(req.queryParam('state') ?? '');
    const kept = String(req.session().pull('discord_connect_state') ?? '');
    if (given === '' || !hashEquals(kept, given)) return null;
    let state: unknown;
    try {
        state = JSON.parse(decryptString(given));
    } catch (e) {
        if (e instanceof DecryptException || e instanceof SyntaxError) return null;
        throw e;
    }
    const user = req.user<User>();
    if (state === null || typeof state !== 'object') return null;
    const s = state as Record<string, unknown>;
    if (!isInt(s.workspace ?? null) || (s.user ?? null) !== (user?.id ?? null) || now().getTimestamp() - Math.trunc(Number(s.at ?? 0) || 0) > STATE_TTL_SECONDS) {
        return null;
    }
    const workspace = await Workspace.query().find(s.workspace as number);

    return workspace !== null && (await can(user, 'manageMachines', workspace)) ? workspace : null;
}
