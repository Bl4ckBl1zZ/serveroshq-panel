/**
 * App\Support\Integrations\Grafana\GrafanaPush: sends the workspace's metrics to an
 * OTLP/HTTP endpoint every minute: Grafana Cloud's OTLP gateway (its instance ID and an
 * access policy token with metrics:write, as Basic auth), or any OTLP endpoint that takes
 * Basic auth. The token is kept with the account's credentials; the endpoint, instance ID
 * and how the last push went are in its settings.
 */
import { ConnectionException, Http, type Response } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { __ } from '@/server/laravel/translator';
import { Activity } from '@/server/models/Activity';
import type { Integration } from '@/server/models/Integration';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceMetrics } from '@/server/support/Metrics/WorkspaceMetrics';
import { rawurlencode } from '../cloud';
import { IntegrationFailed } from '../IntegrationFailed';
import { mbSubstr } from '../php';
import { PinnedAddress } from '../PinnedAddress';

type Row = Record<string, unknown>;

export interface GrafanaPushRow {
    endpoint: string;
    instance: string;
    at: string;
    lastAt: string | null;
    lastCount: number | null;
    error: string | null;
    failing: boolean;
}

const isRow = (value: unknown): value is Row => value !== null && typeof value === 'object' && !Array.isArray(value);

function t(text: string, replace: Record<string, string | number> = {}): string {
    return __(text, replace);
}

export class GrafanaPush {
    static readonly phpClass = 'App\\Support\\Integrations\\Grafana\\GrafanaPush';
    static readonly TIMEOUT = 15;

    constructor(private readonly metrics: WorkspaceMetrics = app.bound(WorkspaceMetrics.KEY) ? app.make<WorkspaceMetrics>(WorkspaceMetrics.KEY) : new WorkspaceMetrics()) {}

    static make(): GrafanaPush {
        return app.bound(GrafanaPush.phpClass) ? app.make<GrafanaPush>(GrafanaPush.phpClass) : new GrafanaPush();
    }

    /** The endpoint as it's kept: the OTLP base, without /v1/metrics. */
    static normalise(url: string | null | undefined): string | null {
        return PinnedAddress.normalise(url ?? null, '#/v1/metrics$#');
    }

    static of(integration: Integration): GrafanaPushRow | null {
        const push = integration.setting('push');
        if (!isRow(push) || typeof push.endpoint !== 'string' || integration.credential('otlp_token') === '') return null;

        return {
            endpoint: push.endpoint,
            instance: String(push.instance ?? ''),
            at: String(push.at ?? ''),
            lastAt: typeof push.lastAt === 'string' ? push.lastAt : null,
            lastCount: push.lastCount !== undefined && push.lastCount !== null ? Math.trunc(Number(push.lastCount)) || 0 : null,
            error: typeof push.error === 'string' ? push.error : null,
            failing: Boolean(push.failing ?? false),
        };
    }

    /**
     * Saves where to send metrics and sends them once now, so a wrong address or token is
     * said straight away. An empty token keeps the one kept already. @throws IntegrationFailed
     */
    async configure(integration: Integration, endpoint: string, instance: string, token: string | null): Promise<void> {
        const base = GrafanaPush.normalise(endpoint);
        if (base === null) {
            throw new IntegrationFailed(
                t('That isn’t an OTLP address. Use the https:// one from your stack’s OpenTelemetry page, like https://otlp-gateway-prod-eu-west-2.grafana.net/otlp.'),
                IntegrationFailed.INVALID,
                null,
                'endpoint',
            );
        }
        token = token === null || token.trim() === '' ? integration.credential('otlp_token') : token.trim();
        if (token === '') {
            throw new IntegrationFailed(t('Paste an access policy token with the metrics:write scope.'), IntegrationFailed.INVALID, null, 'token');
        }
        const was = GrafanaPush.of(integration);

        const sent = await this.send(integration, base, instance.trim(), token);

        await integration
            .forceFill({
                credentials: { ...((integration.credentials ?? {}) as Row), otlp_token: token },
                settings: {
                    ...((integration.settings ?? {}) as Row),
                    push: { endpoint: base, instance: instance.trim(), at: now().toIso8601String(), lastAt: now().toIso8601String(), lastCount: sent, error: null, failing: false },
                },
            })
            .save();
        await Activity.record((await integration.related<Workspace>('workspace'))!, was === null ? 'integration.grafana_push' : 'integration.grafana_push_update', integration.label, null, null, {
            host: PinnedAddress.host(base),
        });
    }

    async stop(integration: Integration): Promise<void> {
        const settings = { ...((integration.settings ?? {}) as Row) };
        delete settings.push;
        const credentials = { ...((integration.credentials ?? {}) as Row) };
        delete credentials.otlp_token;
        await integration.forceFill({ settings, credentials }).save();
    }

    /** One push, from the scheduler. A refused token stops the pushes until someone saves the settings again; anything else is tried next minute. */
    async push(integration: Integration): Promise<void> {
        const push = GrafanaPush.of(integration);
        if (push === null || push.failing || !(await integration.related<Workspace>('workspace'))!.isActive()) return;

        let state: Row;
        try {
            const sent = await this.send(integration, push.endpoint, push.instance, integration.credential('otlp_token'));
            state = { lastAt: now().toIso8601String(), lastCount: sent, error: null, failing: false };
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            state = { error: e.message, failing: e.refusedCredentials() };
        }

        await integration.refresh();
        const current = integration.setting('push');
        if (isRow(current) && current.endpoint === push.endpoint) {
            await integration.forceFill({ settings: { ...((integration.settings ?? {}) as Row), push: { ...current, ...state } } }).save();
        }
    }

    /** Sends the metrics as they are now, and says how many points went. @throws IntegrationFailed */
    private async send(integration: Integration, base: string, instance: string, token: string): Promise<number> {
        const workspace = (await integration.related<Workspace>('workspace'))!;
        const series = await this.metrics.collect(workspace);
        const url = base + '/v1/metrics';
        const options = await PinnedAddress.options(url, 'endpoint');

        let response: Response;
        try {
            response = await Http.timeout(GrafanaPush.TIMEOUT)
                .connectTimeout(5)
                .withOptions(options)
                .withBasicAuth(instance, token)
                .withHeaders({ 'User-Agent': 'ServerOS' })
                .acceptJson()
                .withBody(JSON.stringify(WorkspaceMetrics.otlp(workspace, series, now().getTimestamp())), 'application/json')
                .post(url);
        } catch (e) {
            if (!(e instanceof ConnectionException)) throw e;
            throw new IntegrationFailed(t(':host couldn’t be reached. Check the OTLP address.', { host: PinnedAddress.host(base) }), IntegrationFailed.UNAVAILABLE, null, 'endpoint');
        }

        if (response.status() === 401 || response.status() === 403) {
            throw new IntegrationFailed(
                t('The OTLP endpoint turned the instance ID and token down. Check the instance ID, and that the token has the metrics:write scope.'),
                IntegrationFailed.CREDENTIALS,
                response.status(),
                'token',
            );
        }
        if (response.status() === 404) {
            throw new IntegrationFailed(
                t('Nothing takes metrics at :url. Use the OTLP address from your stack’s OpenTelemetry page, ending in /otlp.', { url }),
                IntegrationFailed.NOT_FOUND,
                404,
                'endpoint',
            );
        }
        // An endpoint can echo the request back. What it says is kept for the scheduled push's
        // error with the token taken out as sent, URL-encoded and in the Basic auth value.
        const hide = [token, rawurlencode(token), Buffer.from(`${instance}:${token}`).toString('base64')];
        if (!response.successful()) {
            const said = GrafanaPush.said(response, hide);

            throw new IntegrationFailed(
                said === null ? t('The OTLP endpoint answered :status.', { status: response.status() }) : t('The OTLP endpoint answered :status: :message', { status: response.status(), message: said }),
                response.status() >= 500 ? IntegrationFailed.UNAVAILABLE : IntegrationFailed.INVALID,
                response.status(),
            );
        }

        const rejected = Math.trunc(Number(response.json('partialSuccess.rejectedDataPoints') ?? 0)) || 0;
        if (rejected > 0) {
            throw new IntegrationFailed(
                t('The OTLP endpoint turned :count points away: :message', { count: rejected, message: GrafanaPush.hide(String(response.json('partialSuccess.errorMessage') ?? ''), hide) }),
                IntegrationFailed.INVALID,
                200,
            );
        }

        return WorkspaceMetrics.count(series);
    }

    private static said(response: Response, hide: string[]): string | null {
        let message: unknown = response.json('message');
        if (typeof message !== 'string' || message.trim() === '') message = mbSubstr(GrafanaPush.hide(response.body(), hide).trim(), 0, 200);
        const said = GrafanaPush.hide(String(message), hide);

        return said === '' ? null : said.replace(/\.+$/, '') + '.';
    }

    private static hide(text: string, hide: string[]): string {
        return hide.filter((secret) => secret !== '').reduce((shown, secret) => shown.replaceAll(secret, '…'), text);
    }
}
