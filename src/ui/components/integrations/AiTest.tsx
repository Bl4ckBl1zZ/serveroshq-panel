/** resources/js/components/integrations/AiTest.vue */
import { useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import DashTray from '@/ui/components/dash/DashTray';
import AiModelPicker from '@/ui/components/integrations/AiModelPicker';
import type { ModelChoice } from '@/ui/components/integrations/AiModelPicker';
import type { AiModelOption } from '@/ui/components/integrations/ai';
import { tokens } from '@/ui/components/integrations/ai';
import { sendJson } from '@/ui/components/integrations/integrations';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import aiRoutes from '@/ui/routes/workspace/settings/ai';

type Answer = {
    reply: string;
    model: string;
    ms: number;
    input: number;
    output: number;
};

type Props = {
    provider: string;
    /** What the provider is called ('OpenRouter'): the search finds its models by it. */
    providerName?: string | null;
    models: AiModelOption[];
    defaultModel?: string | null;
    workspaceSlug: string;
    disabled?: boolean;
    onTested?: () => void;
};

export default function AiTest({ provider, providerName = null, models, defaultModel = null, workspaceSlug, disabled = false, onTested }: Props) {
    const [model, setModel] = useState<string>(defaultModel ?? models[0]?.id ?? '');
    const [sending, setSending] = useState(false);
    const [answer, setAnswer] = useState<Answer | null>(null);
    const [error, setError] = useState<{ message: string; ms: number | null } | null>(null);

    // A new default, or a list without the picked model, resets the choice.
    useWatch(`${defaultModel ?? ''}|${models.map((m) => m.id).join(',')}`, (_now, before) => {
        const fallback = defaultModel ?? models[0]?.id ?? '';
        const defaultChanged = before.split('|')[0] !== (defaultModel ?? '');
        if (defaultChanged || !models.some((m) => m.id === model)) setModel(fallback);
    });

    const choices: ModelChoice[] = models.map((m) => ({
        value: m.id,
        label: m.label,
        id: m.id,
        hint: m.label === m.id ? undefined : m.id,
    }));
    if (model && !choices.some((m) => m.value === model)) {
        choices.unshift({ value: model, label: model, hint: undefined });
    }

    async function send(): Promise<void> {
        if (sending) return;
        setSending(true);
        setAnswer(null);
        setError(null);
        const result = await sendJson<Answer>('POST', onWorkspace(aiRoutes.test({ workspace: workspaceSlug, provider })).url, { model: model || null });
        setSending(false);
        if (result.ok) {
            setAnswer(result.data);
            onTested?.();

            return;
        }
        setError({ message: result.message || trans('Couldn’t send the test. Try again in a minute.'), ms: null });
    }

    return (
        <DashTray icon="terminal-fill" title={trans('Test it')} meta={trans('Sends a short prompt on this key')} panelClass="py-0.5">
            <div className="flex flex-wrap items-center gap-2 px-3.5 py-3">
                <AiModelPicker
                    value={model}
                    onValueChange={setModel}
                    groups={[{ label: null, name: providerName ?? provider, options: choices }]}
                    label={trans('Model to test')}
                    disabled={disabled || sending || choices.length === 0}
                    className="h-8 min-w-[200px] flex-1 rounded-[7px] border-[0.5px] border-edge-field bg-surface-field px-2.5 text-[13px]/5 text-fg-primary shadow-field sm:max-w-[320px]"
                />
                <DashButton label={sending ? trans('Sending…') : trans('Send test prompt')} loading={sending} disabled={disabled || !model} onClick={() => void send()} />
            </div>
            {answer ? (
                <div className="flex flex-col gap-1.5 border-t-[0.5px] border-edge-tray-panel px-3.5 py-3" role="status">
                    <p className="text-[13px]/5 whitespace-pre-line text-fg-primary">{answer.reply || trans('It answered with no words.')}</p>
                    <p className="flex flex-wrap gap-x-3 text-[12px]/4 text-fg-muted">
                        <span className="font-ui-mono text-[11.5px]/4">{answer.model}</span>
                        <span className="tabular-nums">{trans(':ms ms', { ms: answer.ms.toLocaleString() })}</span>
                        <span className="tabular-nums">
                            {tokens(answer.input)} {trans('in')} · {tokens(answer.output)} {trans('out')}
                        </span>
                    </p>
                </div>
            ) : error ? (
                <p className="border-t-[0.5px] border-edge-tray-panel px-3.5 py-3 text-[13px]/5 text-status-down" role="alert">
                    {error.message}
                </p>
            ) : null}
        </DashTray>
    );
}
