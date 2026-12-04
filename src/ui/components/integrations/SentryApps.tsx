/** resources/js/components/integrations/SentryApps.vue */
import DashTray from '@/ui/components/dash/DashTray';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { LinkedApp } from '@/ui/components/integrations/incidents';
import { trans } from '@/ui/lib/i18n';
import { Link } from '@/ui/lib/inertia';
import { workspacePath } from '@/ui/lib/workspaceRoute';

export default function SentryApps({ apps }: { apps: LinkedApp[] }) {
    return (
        <DashTray icon="upload-fill" title={trans('Apps')} meta={apps.length ? String(apps.length) : undefined} panelClass="py-0.5">
            {apps.length ? (
                <ul className="flex flex-col">
                    {apps.map((app) => (
                        <li key={app.id} className="flex min-w-0 items-center gap-3 border-t-[0.5px] border-edge-tray-panel px-3.5 py-2.5 first:border-t-0">
                            <span className="flex min-w-0 flex-1 flex-col">
                                <span className="truncate text-[13px]/5 font-medium tracking-[-0.01em] text-fg-primary">{app.service}</span>
                                <span className="truncate text-[12px]/4 text-fg-muted">
                                    {app.machine}
                                    {app.environment ? ` · ${app.environment}` : null}
                                </span>
                            </span>
                            <span className="max-w-[40%] shrink-0 truncate text-[13px]/5 text-fg-secondary">{app.project}</span>
                            <Link
                                href={workspacePath(app.href)}
                                className="flex shrink-0 items-center rounded-[6px] p-1 text-fg-muted hover:bg-surface-hover hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                                aria-label={trans('Open :name', { name: app.service })}
                            >
                                <FilledIcon name="chevron-right" size={14} />
                            </Link>
                        </li>
                    ))}
                </ul>
            ) : (
                <p className="px-3.5 py-3 text-[13px]/5 text-fg-muted">{trans('No app sends releases here yet. Open an app’s Deploy settings and pick a Sentry project.')}</p>
            )}
        </DashTray>
    );
}
