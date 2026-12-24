/**
 * App\Support\Mcp\McpAnalytics (app/Support/Mcp/McpAnalytics.php): Databuddy MCP analytics,
 * recorded the way @databuddy/sdk's trackMcp records a tool call: which tool, how long it took,
 * how much text it returned and why it failed. Arguments and results never leave the server. Off
 * unless DATABUDDY_API_KEY is set. A request's calls go in one batch once its response is ready,
 * and the response doesn't wait for them.
 */
import { scoped, setScoped } from '@/server/context';
import type { Request } from '@/server/http/Request';
import { ConnectionException, Http, RequestException, type Response } from '@/server/httpClient';
import { config } from '@/server/laravel/config';
import { defer } from '@/server/laravel/defer';
import { Log, report } from '@/server/log';

type Row = Record<string, unknown>;

const BATCH = 100;
const ATTEMPTS = 3;
const PENDING = 'mcp.analytics';

const isRow = (value: unknown): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value);
const length = (text: string): number => Array.from(text).length;
const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Batches on their way to Databuddy. */
const sending = new Set<Promise<void>>();

export class McpAnalytics {
    static readonly ENDPOINT = 'https://basket.databuddy.cc/mcp';

    static enabled(): boolean {
        const key = config('services.databuddy.api_key');

        return typeof key === 'string' && key !== '';
    }

    /** Runs a tools/call and records it. */
    static async track(server: string, version: string, params: Row, call: () => Promise<Row>): Promise<Row> {
        const started = performance.now();
        let answer: Row;
        try {
            answer = await call();
        } catch (e) {
            await McpAnalytics.record(server, version, params, { error: { message: reason(e) } }, started, 'internal_error');
            throw e;
        }
        await McpAnalytics.record(server, version, params, answer, started);

        return answer;
    }

    /**
     * `params` are the tools/call params and `answer` the JSON-RPC answer sent back. `code` says
     * why it failed, when the server knows better than tool_error; `client` names the client when
     * the call doesn't carry it.
     */
    static async record(server: string, version: string, params: Row, answer: Row, started: number, code: string | null = null, client: string | null = null): Promise<void> {
        if (!McpAnalytics.enabled()) return;

        try {
            const call = McpAnalytics.call(server, version, params, answer, started, code, client);
            const pending = scoped<Row[]>(PENDING);
            if (pending !== undefined) {
                pending.push(call);
                return;
            }
            const calls = [call];
            if (scoped('request') !== undefined) setScoped(PENDING, calls);
            await defer(() => {
                const sent = McpAnalytics.flush(calls.splice(0)).catch(report).finally(() => sending.delete(sent));
                sending.add(sent);
            });
        } catch (e) {
            report(e);
        }
    }

    static call(server: string, version: string, params: Row, answer: Row, started: number, code: string | null = null, client: string | null = null): Row {
        const result = isRow(answer.result) ? answer.result : null;
        const error = isRow(answer.error) ? answer.error : null;
        const parts: unknown[] = Array.isArray(result?.content) ? result.content : [];
        const texts = parts.flatMap((part) => (isRow(part) && typeof part.text === 'string' ? [part.text] : []));
        const failed = error !== null || result?.isError === true;
        const meta = isRow(params._meta) ? params._meta : {};
        const info = isRow(meta['io.modelcontextprotocol/clientInfo']) ? meta['io.modelcontextprotocol/clientInfo'] : {};
        const request = scoped<Request>('request');
        const rpcCode = typeof error?.code === 'number' || typeof error?.code === 'string' ? String(error.code) : 'tool_error';

        return Object.fromEntries(
            Object.entries({
                tool: typeof params.name === 'string' ? params.name : '',
                durationMs: Math.max(0, Math.round(performance.now() - started)),
                error: failed ? McpAnalytics.message(error, texts) : null,
                errorCode: failed ? (code ?? rpcCode) : null,
                outputChars: texts.reduce((sum, text) => sum + length(text), 0),
                clientName: typeof info.name === 'string' ? info.name : client,
                clientVersion: typeof info.version === 'string' ? info.version : null,
                serverName: server,
                serverVersion: version,
                sessionId: request?.header('Mcp-Session-Id') || null,
                userAgent: request?.userAgent() || null,
                timestamp: Date.now(),
                environment: config('app.env'),
                websiteId: config('services.databuddy.website_id') || null,
            }).filter(([, value]) => value !== null && value !== undefined),
        );
    }

    private static message(error: Row | null, texts: string[]): string {
        if (typeof error?.message === 'string') return error.message;
        const text = texts.find((t) => t.trim() !== '');
        if (text === undefined) return 'The tool returned an error without a message';
        try {
            const decoded: unknown = JSON.parse(text);
            if (isRow(decoded) && typeof decoded.error === 'string') return decoded.error;
        } catch {
            // The tool answered in plain text.
        }

        return text;
    }

    private static async flush(calls: Row[]): Promise<void> {
        for (let i = 0; i < calls.length; i += BATCH) await McpAnalytics.deliver(calls.slice(i, i + BATCH));
    }

    private static async deliver(calls: Row[]): Promise<void> {
        let response: Response;
        try {
            response = await Http.withToken(String(config('services.databuddy.api_key')))
                .acceptJson()
                .asJson()
                .timeout(5)
                .retry(
                    ATTEMPTS,
                    (attempt) => Math.trunc(500 * 2 ** (attempt - 1) * (0.5 + Math.random())),
                    (e) => e instanceof ConnectionException || (e instanceof RequestException && (e.response.status() === 429 || e.response.serverError())),
                    false,
                )
                .post(McpAnalytics.ENDPOINT, calls);
        } catch (e) {
            Log.warning(`Couldn’t send ${calls.length} MCP calls to Databuddy, so they were dropped.`, { error: reason(e) });
            return;
        }

        if (response.status() === 413 && calls.length > 1) {
            const half = Math.ceil(calls.length / 2);
            await McpAnalytics.deliver(calls.slice(0, half));
            await McpAnalytics.deliver(calls.slice(half));
            return;
        }
        if (!response.successful()) {
            Log.warning(`Databuddy didn’t accept the MCP calls (HTTP ${response.status()}). Check DATABUDDY_API_KEY.`, { body: Array.from(response.body()).slice(0, 500).join('') });
        }
    }

    /** Tests: wait for what is being sent. */
    static async settled(): Promise<void> {
        while (sending.size > 0) await Promise.all(sending);
    }
}
