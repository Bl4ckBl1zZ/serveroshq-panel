/**
 * App\Support\Ai\AiUsageLog (app/Support/Ai/AiUsageLog.php).
 *
 * Counts the tokens each of a workspace's own keys used, from the usage
 * the provider sends back with every answer, per day, model and feature.
 */
import { sql } from 'kysely';
import type { Response } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { report } from '@/server/log';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceAiUsage } from '@/server/models/WorkspaceAiUsage';
import { AiFeatures } from './AiFeatures';
import type { Ai } from './AiProviders';
import { elvis, isArr, isNumeric, mbSubstr, toInt, toStr } from './php';

/** A unique index refused the insert (UniqueConstraintViolationException). */
function isUniqueViolation(e: unknown): boolean {
    const err = e as { code?: unknown; errno?: unknown; message?: unknown } | null;
    if (!err) return false;
    return (
        err.code === 'SQLITE_CONSTRAINT_UNIQUE' ||
        err.code === 'SQLITE_CONSTRAINT_PRIMARYKEY' ||
        err.code === '23505' ||
        err.code === 'ER_DUP_ENTRY' ||
        err.errno === 1062
    );
}

export interface UsageSummary {
    days: { day: string; input: number; output: number; requests: number }[];
    models: { model: string; requests: number; input: number; output: number; features: string[] }[];
    total: { requests: number; input: number; output: number };
}

export class AiUsageLog {
    static readonly DAYS = 30;

    /** The input and output tokens of one answer. */
    static tokens(provider: string, response: Response | { json(key: string): unknown }): [number, number] {
        const raw = response.json('usage');
        const usage: Record<string, unknown> = isArr(raw) ? (raw as Record<string, unknown>) : {};
        const n = (key: string): number => (isNumeric(usage[key]) ? Math.max(0, toInt(Number(usage[key]))) : 0);

        switch (provider) {
            case 'anthropic':
                return [n('input_tokens') + n('cache_creation_input_tokens') + n('cache_read_input_tokens'), n('output_tokens')];
            case 'openai':
                return [n('input_tokens'), n('output_tokens')];
            default:
                return [n('prompt_tokens'), n('completion_tokens')];
        }
    }

    static async record(ai: Ai, response: Response | { json(key: string): unknown }): Promise<void> {
        if (!ai.own || ai.workspace === undefined || ai.workspace === null) return;
        const [input, output] = AiUsageLog.tokens(ai.provider, response);
        const model = mbSubstr(toStr(elvis(response.json('model'), ai.model)), 0, 120);
        await AiUsageLog.add(ai.workspace, ai.provider, model !== '' ? model : ai.model, ai.feature ?? AiFeatures.OTHER, input, output);
    }

    static async add(workspace: number, provider: string, model: string, feature: string, input: number, output: number, requests = 1): Promise<void> {
        try {
            const attributes = {
                workspace_id: workspace,
                day: now().toDateString(),
                provider: mbSubstr(provider, 0, 20),
                model: mbSubstr(model, 0, 120),
                feature: mbSubstr(feature, 0, 20),
            };
            let row: WorkspaceAiUsage;
            try {
                row = await WorkspaceAiUsage.query().firstOrCreate(attributes, { requests: 0, input_tokens: 0, output_tokens: 0 });
            } catch (e) {
                // Another answer made the day's row first: count on that one.
                if (!isUniqueViolation(e)) throw e;
                row = await WorkspaceAiUsage.query().where(attributes).firstOrFail();
            }
            await WorkspaceAiUsage.query()
                .whereKey(row.id)
                .update({
                    requests: sql`requests + ${Math.max(0, requests)}`,
                    input_tokens: sql`input_tokens + ${Math.max(0, input)}`,
                    output_tokens: sql`output_tokens + ${Math.max(0, output)}`,
                    updated_at: now(),
                });
        } catch (e) {
            report(e);
        }
    }

    /** The last 30 days of one provider's usage in a workspace. */
    static async summary(workspace: Workspace, provider: string): Promise<UsageSummary> {
        const from = now()
            .subDays(AiUsageLog.DAYS - 1)
            .toDateString();
        const rows = await WorkspaceAiUsage.query().where('workspace_id', workspace.id).where('provider', provider).where('day', '>=', from).get();

        const byDay: Record<string, { input: number; output: number; requests: number }> = {};
        const byModel = new Map<string, { model: string; requests: number; input: number; output: number; features: Map<string, string> }>();
        for (const row of rows) {
            const day = toStr(row.day).slice(0, 10);
            const d = (byDay[day] ??= { input: 0, output: 0, requests: 0 });
            d.input += row.input_tokens;
            d.output += row.output_tokens;
            d.requests += row.requests;
            const m = byModel.get(row.model) ?? { model: row.model, requests: 0, input: 0, output: 0, features: new Map<string, string>() };
            m.requests += row.requests;
            m.input += row.input_tokens;
            m.output += row.output_tokens;
            m.features.set(row.feature, AiFeatures.label(row.feature));
            byModel.set(row.model, m);
        }

        const days: UsageSummary['days'] = [];
        for (let i = AiUsageLog.DAYS - 1; i >= 0; i--) {
            const day = now().subDays(i).toDateString();
            days.push({ day, input: byDay[day]?.input ?? 0, output: byDay[day]?.output ?? 0, requests: byDay[day]?.requests ?? 0 });
        }
        const order = [...Object.keys(AiFeatures.ALL), AiFeatures.TEST, AiFeatures.OTHER];
        const rank = (f: string) => (order.includes(f) ? order.indexOf(f) : 99);
        const models = [...byModel.values()].map((m) => ({
            model: m.model,
            requests: m.requests,
            input: m.input,
            output: m.output,
            features: [...m.features.entries()].sort((a, b) => rank(a[0]) - rank(b[0])).map(([, label]) => label),
        }));
        models.sort((a, b) => b.input + b.output - (a.input + a.output));

        return {
            days,
            models,
            total: {
                requests: days.reduce((s, d) => s + d.requests, 0),
                input: days.reduce((s, d) => s + d.input, 0),
                output: days.reduce((s, d) => s + d.output, 0),
            },
        };
    }
}
