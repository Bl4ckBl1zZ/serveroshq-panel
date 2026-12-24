/** resources/js/components/integrations/AiModelChoices.vue */
import { useState } from 'react';
import type { AiFeatureRow, AiProviderModels } from '@/ui/components/integrations/ai';
import AiModelPicker from '@/ui/components/integrations/AiModelPicker';
import type { ModelChoice } from '@/ui/components/integrations/AiModelPicker';
import { trans } from '@/ui/lib/i18n';
import { router } from '@/ui/lib/inertia';
import type { ModelGroup } from '@/ui/lib/modelSearch';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import aiRoutes from '@/ui/routes/workspace/settings/ai';

export default function AiModelChoices({
    features,
    options,
    workspaceSlug,
    canManage = true,
}: {
    features: AiFeatureRow[];
    options: AiProviderModels[];
    workspaceSlug: string;
    canManage?: boolean;
}) {
    const [saving, setSaving] = useState<string | null>(null);
    const [errors, setErrors] = useState<Record<string, string>>({});

    function choicesFor(feature: AiFeatureRow): ModelGroup<ModelChoice>[] {
        const groups: ModelGroup<ModelChoice>[] = options
            .filter((option) => feature.providers.includes(option.provider))
            .map((option) => {
                const models: ModelChoice[] = option.models.map((model) => ({
                    value: `${option.provider}:${model.id}`,
                    label: model.label,
                    id: model.id,
                    hint: model.label === model.id ? undefined : model.id,
                }));
                const chosen = feature.choice?.startsWith(`${option.provider}:`) ? feature.choice : null;
                if (chosen && !models.some((m) => m.value === chosen)) {
                    models.unshift({
                        value: chosen,
                        label: chosen.slice(option.provider.length + 1),
                        hint: undefined,
                    });
                }

                return { label: option.label, options: models };
            });

        return [
            {
                label: null,
                options: [
                    {
                        value: '',
                        label: trans('Automatic'),
                        hint: trans('The first key connected, or ServerOS’s own model'),
                    },
                ],
            },
            ...groups,
        ];
    }

    function choose(feature: AiFeatureRow, value: string | null): void {
        const choice = value ?? '';
        if (choice === (feature.choice ?? '')) return;
        setSaving(feature.key);
        setErrors((current) => ({ ...current, [feature.key]: '' }));
        router.put(
            onWorkspace(aiRoutes.models(workspaceSlug)).url,
            { feature: feature.key, choice: choice === '' ? null : choice },
            {
                preserveScroll: true,
                preserveState: true,
                onError: (e) => {
                    setErrors((current) => ({
                        ...current,
                        [feature.key]: e.choice ?? Object.values(e)[0] ?? '',
                    }));
                },
                onFinish: () => setSaving(null),
            },
        );
    }

    return (
        <ul className="flex flex-col">
            {features.map((feature) => (
                <li key={feature.key} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t-[0.5px] border-edge-tray-panel px-3.5 py-3 first:border-t-0">
                    <div className="flex min-w-0 flex-1 basis-56 flex-col">
                        <span className="text-[13px]/5 font-medium tracking-[-0.01em] text-fg-primary">{feature.label}</span>
                        <span className="text-[12px]/4 tracking-[-0.005em] text-fg-muted">{feature.about}</span>
                        <span className="mt-1 flex items-center gap-1.5 text-[12px]/4 text-fg-tertiary">
                            <span className={cn('size-1.5 shrink-0 rounded-full', feature.own ? 'bg-status-live' : 'bg-status-stopped')} aria-hidden="true" />
                            {trans('Uses :model', { model: feature.uses })}
                        </span>
                        {errors[feature.key] ? (
                            <span className="mt-1 text-[12px]/4 text-status-down" role="alert">
                                {errors[feature.key]}
                            </span>
                        ) : null}
                    </div>
                    <AiModelPicker
                        value={feature.choice ?? ''}
                        groups={choicesFor(feature)}
                        label={trans('Model for :feature', { feature: feature.label })}
                        disabled={!canManage || saving === feature.key}
                        align="end"
                        className="h-8 w-full max-w-[260px] min-w-[200px] rounded-[7px] border-[0.5px] border-edge-field bg-surface-field px-2.5 text-[13px]/5 text-fg-primary shadow-field sm:w-[260px]"
                        onValueChange={(value) => choose(feature, value)}
                    />
                </li>
            ))}
        </ul>
    );
}
