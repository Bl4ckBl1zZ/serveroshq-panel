/** resources/js/components/workflows/TemplatePicker.vue */
import { useEffect, useState } from 'react';
import type { ComponentType } from 'react';
import { trans } from '@/ui/lib/i18n';
import {
    SolarArchive as Archive,
    SolarBell as Bell,
    SolarCircleArrowUp as CircleArrowUp,
    SolarClock as Clock,
    SolarDatabaseBackup as DatabaseBackup,
    SolarFolderGit2 as FolderGit,
    SolarGitBranch as GitBranch,
    SolarGlobe as Globe,
    SolarHeartPulse as HeartPulse,
    SolarMailCheck as MailCheck,
    SolarMoon as Moon,
    SolarOctagonX as OctagonX,
    SolarRefreshCw as RefreshCw,
    SolarRocket as Rocket,
    SolarSiren as Siren,
    SolarSparkles as Sparkles,
    SolarSquarePlus as SquarePlus,
    SolarSunrise as Sunrise,
    SolarTerminal as Terminal,
} from '@/ui/lib/solarIcons';
import type { SolarIconProps } from '@/ui/lib/solarIcons';
import { cn } from '@/ui/lib/utils';

export type Template = {
    key: string;
    name: string;
    description: string;
    audience: string;
    for: string;
};

const STORAGE = 'serveros:workflow-audience';

const icons: Record<string, ComponentType<SolarIconProps>> = {
    'site-down': HeartPulse,
    'restart-crashed': RefreshCw,
    'nightly-backup': Archive,
    'nightly-restart': Moon,
    'ci-deploy': Rocket,
    'migrate-after-deploy': Terminal,
    'smoke-test': Globe,
    'deploy-notify': Bell,
    'client-site-down': MailCheck,
    'backup-all': Clock,
    'client-deploy-notice': MailCheck,
    'page-oncall': Siren,
    'business-hours': Sunrise,
    'crash-loop': OctagonX,
    'laravel-push': FolderGit,
    'staging-refresh': DatabaseBackup,
    'staging-promote': CircleArrowUp,
    'agent-fix-deploy': Sparkles,
    'agent-issues': Sparkles,
    blank: SquarePlus,
};

const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)';

export default function TemplatePicker({
    templates,
    disabled,
    creating,
    compact,
    onPick,
}: {
    templates: Template[];
    disabled?: boolean;
    creating?: string | null;
    compact?: boolean;
    onPick: (key: string) => void;
}) {
    const audiences = [
        { value: 'new', label: trans('New to servers') },
        { value: 'developers', label: trans('Developers') },
        { value: 'agencies', label: trans('Agencies') },
        { value: 'teams', label: trans('Teams at scale') },
    ];

    // The server renders the default; the remembered choice comes in once mounted.
    const [audience, setAudience] = useState('new');
    useEffect(() => {
        const timer = setTimeout(() => {
            try {
                const v = localStorage.getItem(STORAGE);
                if (v && ['new', 'developers', 'agencies', 'teams'].includes(v)) setAudience(v);
            } catch {
                // Storage can be blocked; the default stands.
            }
        }, 0);

        return () => clearTimeout(timer);
    }, []);

    function choose(value: string): void {
        setAudience(value);
        try {
            localStorage.setItem(STORAGE, value);
        } catch {
            // Storage can be blocked.
        }
    }

    const shown = templates.filter((t) => t.audience === audience || t.audience === 'everyone');

    return (
        <div className="flex min-h-0 flex-col gap-4">
            <div className="max-w-full shrink-0 overflow-x-auto">
                <div className="ds-segments" role="group" aria-label={trans('Who it’s for')}>
                    {audiences.map((a) => (
                        <button key={a.value} type="button" className={cn('cursor-pointer', focusRing)} aria-pressed={audience === a.value} onClick={() => choose(a.value)}>
                            {a.label}
                        </button>
                    ))}
                </div>
            </div>

            <ul className={cn('grid gap-3', compact ? '-mx-1 min-h-0 overflow-y-auto overscroll-contain px-1 pb-1 sm:grid-cols-2' : 'sm:grid-cols-2 lg:grid-cols-3')}>
                {shown.map((t) => {
                    const Icon = icons[t.key] ?? GitBranch;

                    return (
                        <li key={t.key}>
                            <button
                                type="button"
                                className={cn(
                                    'flex h-full w-full cursor-pointer flex-col items-start gap-2 text-left transition-colors hover:bg-(--ds-row-hover) disabled:cursor-default disabled:opacity-60',
                                    focusRing,
                                    compact ? 'rounded-[10px] border border-(--ds-border) p-3.5' : 'ds-tile p-4',
                                )}
                                disabled={disabled || (creating ?? null) !== null}
                                onClick={() => onPick(t.key)}
                            >
                                <span className="flex w-full items-start gap-2.5">
                                    <span className="ds-icon-chip size-8!" aria-hidden="true">
                                        <Icon className="size-4" strokeWidth={2} />
                                    </span>
                                    <span className="pt-1.5 text-sm/5 font-semibold">{t.name}</span>
                                </span>
                                <span className={cn('text-[13px]/5 text-pretty text-(--ds-text-muted)', compact && 'line-clamp-3')} title={compact ? t.description : undefined}>
                                    {t.description}
                                </span>
                                {creating === t.key ? <span className="text-xs text-(--ds-text-faint)">{trans('Opening…')}</span> : null}
                            </button>
                        </li>
                    );
                })}
            </ul>
        </div>
    );
}
