'use client';

/** resources/js/components/workspace/shell/ShellRail.vue */
import ReIcon from '@/ui/components/icons/ReIcon';
import IconTip from '@/ui/components/workspace/IconTip';
import { useAssistant } from '@/ui/composables/useAssistant';
import { useShellRail } from '@/ui/composables/useShellRail';
import { useWhatsNew } from '@/ui/composables/useWhatsNew';
import { trans } from '@/ui/lib/i18n';
import { Link, usePage } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import type { RouteDefinition } from '@/ui/lib/wayfinder';
import { onWorkspace as onWorkspaceRoute } from '@/ui/lib/workspaceRoute';
import machinesRoutes from '@/ui/routes/workspace/machines';

// The new dashboard's side rail: Ask AI, What's new and the docs, then every machine in the
// workspace as one small square in its status colour, so what's down shows from any page.

type RailState = 'online' | 'offline' | 'restart' | 'waiting';
type RailMachine = { id: number; name: string; state: RailState };

// Wayfinder's Method includes 'query', which onWorkspace's type leaves out; these routes are GETs.
const onWorkspace = (route: RouteDefinition) => onWorkspaceRoute(route as RouteDefinition<'get'>);

const TONES: Record<RailState, string> = {
    online: 'bg-status-live',
    restart: 'bg-status-pending',
    offline: 'bg-status-down',
    waiting: 'bg-fg-faint/60',
};

const button =
    'relative flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-[8px] bg-surface-main text-fg-tertiary shadow-panel ring-[0.5px] ring-edge-panel transition-[color,background-color,box-shadow] hover:bg-[color-mix(in_srgb,var(--color-surface-main)_93%,var(--color-fg-primary))] hover:text-fg-primary hover:ring-edge-strong focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--ds-ring)';

export default function ShellRail({ className }: { className?: string }) {
    const page = usePage<{
        workspace?: { slug: string };
        docsUrl: string;
        rail?: { machines: RailMachine[]; more: number } | null;
    }>();
    const assistant = useAssistant();
    const whatsNew = useWhatsNew();
    const { toggle: hide } = useShellRail();

    const labels: Record<RailState, string> = {
        online: trans('Online'),
        restart: trans('Restart needed'),
        offline: trans('Offline'),
        waiting: trans('Not connected yet'),
    };

    const slug = page.props.workspace?.slug ?? '';
    const machines = page.props.rail?.machines ?? [];
    const more = page.props.rail?.more ?? 0;
    const online = machines.filter((machine) => machine.state === 'online' || machine.state === 'restart').length;
    const total = machines.length + more;

    return (
        <aside className={cn('flex h-full w-11 shrink-0 flex-col items-center gap-2 pt-1 pl-2', className)} aria-label={trans('Side bar')}>
            <IconTip label={trans('Ask AI')} hint="⌘J" side="left">
                <button
                    type="button"
                    className={cn(button, assistant.open && 'text-fg-primary!')}
                    aria-label={trans('Ask AI')}
                    aria-pressed={assistant.open}
                    data-test="rail-ask-ai"
                    onClick={() => assistant.toggle()}
                >
                    <ReIcon name="sparkle" size={16} />
                </button>
            </IconTip>
            <IconTip label={trans('What’s new')} side="left">
                <button type="button" className={button} aria-label={whatsNew.unread ? trans('Something new in What’s new') : trans('What’s new')} onClick={() => whatsNew.show()}>
                    <ReIcon name="gift" size={16} />
                    {whatsNew.unread ? <span className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-dash-blue ring-2 ring-surface-ground" aria-hidden="true" /> : null}
                </button>
            </IconTip>
            <IconTip label={trans('Docs')} side="left">
                <a href={page.props.docsUrl} target="_blank" rel="noopener" className={button} aria-label={trans('Docs')}>
                    <ReIcon name="book-open" size={16} />
                </a>
            </IconTip>

            {total > 0 ? (
                <div className="mt-2 flex w-8 flex-col items-center gap-1.5 rounded-[9px] bg-surface-main py-2 shadow-panel ring-[0.5px] ring-edge-panel">
                    <Link
                        href={onWorkspace(machinesRoutes.index(slug)).url}
                        className="flex flex-col items-center rounded-[4px] text-fg-muted transition-colors hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                        title={trans(':online of :total online', { online: String(online), total: String(total) })}
                    >
                        <ReIcon name="server" size={14} />
                        <span className="mt-1 text-[10.5px]/3 font-medium tracking-[-0.01em] tabular-nums">
                            {online}/{total}
                        </span>
                    </Link>
                    <ul className="grid grid-cols-2 gap-[3px]">
                        {machines.map((machine) => (
                            <li key={machine.id}>
                                <Link
                                    href={onWorkspace(machinesRoutes.show({ workspace: slug, machine: machine.id })).url}
                                    className={cn(
                                        'block size-2.5 rounded-[2px] transition-transform duration-150 hover:scale-125 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--ds-ring)',
                                        TONES[machine.state],
                                    )}
                                    title={`${machine.name} · ${labels[machine.state]}`}
                                    aria-label={`${machine.name}, ${labels[machine.state]}`}
                                />
                            </li>
                        ))}
                    </ul>
                    {more > 0 ? <span className="text-[10px]/3 text-fg-muted tabular-nums">{trans('+:count more', { count: String(more) })}</span> : null}
                </div>
            ) : null}

            <IconTip label={trans('Hide the side bar')} side="left">
                <button
                    type="button"
                    className="mt-auto mb-1 flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-[8px] text-fg-muted transition-colors hover:bg-surface-ground-hover hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--ds-ring)"
                    aria-label={trans('Hide the side bar')}
                    onClick={() => hide()}
                >
                    <ReIcon name="sidebar-right" size={16} />
                </button>
            </IconTip>
        </aside>
    );
}
