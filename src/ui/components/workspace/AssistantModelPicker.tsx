/** resources/js/components/workspace/AssistantModelPicker.vue */
import { ChevronDown } from 'lucide-react';
import { Fragment, useEffect } from 'react';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuLabel,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from '@/ui/components/ui/dropdown-menu';
import { useAssistant } from '@/ui/composables/useAssistant';
import { trans } from '@/ui/lib/i18n';
import { Link, usePage } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import settingsRoutes from '@/ui/routes/workspace/settings';

const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)';

export default function AssistantModelPicker({ mode }: { mode: 'button' | 'note' }) {
    const page = usePage<{ workspace: { slug: string } }>();
    const mcpHref = onWorkspace(settingsRoutes.mcp(page.props.workspace.slug)).url;

    const { model, setModel, modelOptions, loadModels, streaming } = useAssistant();

    useEffect(() => {
        void loadModels();
    }, [loadModels]);

    const value = (() => {
        const options = modelOptions ?? [];
        const pick = model;
        if (pick) {
            const [provider, ...rest] = pick.split(':');
            const option = options.find((o) => o.provider === provider);
            if (option?.models.some((m) => m.id === rest.join(':'))) return pick;
        }
        return options[0] ? `${options[0].provider}:${options[0].default}` : '';
    })();

    const current = (() => {
        const [provider, ...rest] = value.split(':');
        const id = rest.join(':');
        const option = modelOptions?.find((o) => o.provider === provider);

        return option?.models.find((m) => m.id === id)?.label ?? id;
    })();

    if (mode === 'button' && modelOptions?.length) {
        return (
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <button
                        type="button"
                        className={cn(
                            'flex h-8 max-w-[150px] min-w-0 cursor-pointer items-center gap-1 rounded-[7px] px-2 text-[12px]/4 text-(--ds-text-muted) hover:bg-(--ds-hover) hover:text-(--ds-text) disabled:cursor-default disabled:opacity-60',
                            focusRing,
                        )}
                        disabled={streaming}
                        title={trans('Model: :model', { model: current })}
                        aria-label={trans('Model: :model', { model: current })}
                    >
                        <span className="truncate">{current}</span>
                        <ChevronDown className="size-3 shrink-0" strokeWidth={2} />
                    </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" side="top" className="max-h-80 w-64 overflow-y-auto font-ui">
                    <DropdownMenuRadioGroup value={value} onValueChange={(next) => setModel(next || null)}>
                        {modelOptions.map((option, index) => (
                            <Fragment key={option.provider}>
                                {index > 0 ? <DropdownMenuSeparator /> : null}
                                <DropdownMenuLabel className="text-[11px]/4 font-medium text-(--ds-text-faint)">
                                    {trans('Your :provider key', { provider: option.label })}
                                </DropdownMenuLabel>
                                {option.models.map((m) => (
                                    <DropdownMenuRadioItem key={m.id} value={`${option.provider}:${m.id}`} className="text-[13px]/5">
                                        <span className="truncate">{m.label}</span>
                                        {m.id === option.default ? <span className="ml-auto pl-2 text-[11px]/4 text-(--ds-text-faint)">{trans('default')}</span> : null}
                                    </DropdownMenuRadioItem>
                                ))}
                            </Fragment>
                        ))}
                    </DropdownMenuRadioGroup>
                </DropdownMenuContent>
            </DropdownMenu>
        );
    }

    if (mode === 'note' && modelOptions && !modelOptions.length) {
        return (
            <>
                {' ' + trans('Runs on ServerOS AI.') + ' '}
                <Link href={mcpHref} className="underline decoration-(--ds-text-faint)/50 underline-offset-2 hover:text-(--ds-text)">
                    {trans('Use your own key')}
                </Link>
                {' ' + trans('to pick a model.') + ' '}
            </>
        );
    }

    return null;
}
