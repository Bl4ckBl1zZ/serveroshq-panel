/** resources/js/components/workspace/CreateWorkspaceDialog.vue */
import { ChevronDown } from 'lucide-react';
import { useEffect, useState } from 'react';
import InputError from '@/ui/components/InputError';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/ui/components/ui/dialog';
import { Input } from '@/ui/components/ui/input';
import { Label } from '@/ui/components/ui/label';
import { Spinner } from '@/ui/components/ui/spinner';
import AppButton from '@/ui/components/workspace/AppButton';
import WorkspaceSlugInput from '@/ui/components/WorkspaceSlugInput';
import { trans } from '@/ui/lib/i18n';
import { Form } from '@/ui/lib/inertia';
import { SolarServer as Server } from '@/ui/lib/solarIcons';
import { cn } from '@/ui/lib/utils';
import { store } from '@/ui/routes/workspaces';

type Props = {
    domain: string;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
};

type Movable = {
    trial: boolean;
    selfHosted?: boolean;
    limit: number | null;
    workspaces: {
        name: string;
        machines: {
            id: number;
            name: string;
            online: boolean;
            services: number;
        }[];
    }[];
};

export default function CreateWorkspaceDialog({ domain, open = false, onOpenChange }: Props) {
    const [movable, setMovable] = useState<Movable | null>(null);

    // Vue's watch(open): what can move in, fetched each time it opens.
    useEffect(() => {
        if (!open) return;
        let live = true;
        fetch('/workspaces/movable-machines', {
            headers: { Accept: 'application/json' },
            credentials: 'same-origin',
        })
            .then(async (response) => (response.ok ? ((await response.json()) as Movable) : null))
            .catch(() => null)
            .then((value) => {
                if (live) setMovable(value);
            });
        return () => {
            live = false;
        };
    }, [open]);

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="workspace-panel ds-form ds-modal font-ui text-foreground sm:max-w-md">
                <DialogHeader>
                    <DialogTitle className="text-[15px]/5 font-semibold">{trans('Create a workspace')}</DialogTitle>
                    <DialogDescription className="text-[13px]/5">
                        {movable?.selfHosted
                            ? trans('Workspaces keep machines and people separate, e.g. one per client or company.')
                            : trans('Workspaces keep machines, people and billing separate, e.g. one per client or company.')}
                        {movable && !movable.selfHosted
                            ? ' ' +
                              (movable.trial
                                  ? trans('This one starts with a 14-day free trial.')
                                  : trans('You’ve had your free trial, so this one starts without a plan. Choose one once it’s made.'))
                            : null}
                    </DialogDescription>
                </DialogHeader>

                {/* The content mounts on each open, so the picks start empty like the Vue reset on close. */}
                <CreateForm domain={domain} movable={movable} />
            </DialogContent>
        </Dialog>
    );
}

function CreateForm({ domain, movable }: { domain: string; movable: Movable | null }) {
    const [moveOpen, setMoveOpen] = useState(false);
    const [picked, setPicked] = useState<number[]>([]);

    const hasMachines = (movable?.workspaces ?? []).some((w) => w.machines.length > 0);
    const overLimit = movable?.limit != null && picked.length > movable.limit;

    function toggle(id: number, on: boolean): void {
        setPicked((list) => (on ? [...list, id] : list.filter((p) => p !== id)));
    }

    return (
        <Form {...store.form()} className="flex flex-col gap-5">
            {({ errors, processing }) => (
                <>
                    <div className="grid gap-2">
                        <Label htmlFor="workspace-name">{trans('Name')}</Label>
                        <Input id="workspace-name" name="name" required autoFocus autoComplete="organization" placeholder={trans('Kernel Panic Ltd')} />
                        <InputError message={errors.name} />
                    </div>

                    <WorkspaceSlugInput domain={domain} error={errors.workspace} hint={trans("Optional. We'll create one from the name if you skip it.")} />

                    {hasMachines ? (
                        <div className="overflow-hidden rounded-lg border border-(--ds-border)">
                            <button
                                type="button"
                                className="flex w-full cursor-pointer items-center gap-2.5 px-3 py-2.5 text-left text-[13px]/5 hover:bg-(--ds-hover)"
                                aria-expanded={moveOpen}
                                onClick={() => setMoveOpen(!moveOpen)}
                            >
                                <Server className="size-4 shrink-0 text-(--ds-text-muted)" />
                                <span className="grow font-medium">
                                    {trans('Move machines in')}{' '}
                                    {picked.length ? <span className="ml-1 font-normal text-(--ds-text-muted)">· {trans(':count picked', { count: String(picked.length) })}</span> : null}
                                </span>
                                <span className="text-[12px] text-(--ds-text-muted)">{trans('Optional')}</span>
                                <ChevronDown className={cn('size-3.5 text-(--ds-text-muted) transition-transform', moveOpen && 'rotate-180')} />
                            </button>
                            <div
                                className="flex max-h-64 flex-col gap-3 overflow-y-auto border-t border-(--ds-border) px-3 py-3"
                                style={moveOpen ? undefined : { display: 'none' }}
                            >
                                <p className="text-[12px]/4.5 text-(--ds-text-muted)">
                                    {trans('They leave their current workspace with their services, monitors, backups and history. Nothing on the server changes.')}
                                    {movable && !movable.trial && !movable.selfHosted
                                        ? ' ' + trans('Deploys, monitors and workflows on them start again once this workspace has a plan.')
                                        : null}
                                </p>
                                {(movable?.workspaces ?? []).map((group) => (
                                    <div key={group.name} className="flex flex-col gap-1">
                                        <p className="text-[11px]/4 font-medium tracking-wide text-(--ds-text-faint) uppercase">{group.name}</p>
                                        {group.machines.map((machine) => (
                                            <label
                                                key={machine.id}
                                                className="flex cursor-pointer items-center gap-2.5 rounded-md px-1.5 py-1.5 text-[13px]/5 hover:bg-(--ds-hover)"
                                            >
                                                <input
                                                    type="checkbox"
                                                    name="machines[]"
                                                    value={machine.id}
                                                    checked={picked.includes(machine.id)}
                                                    className="size-4 accent-(--ds-blue)"
                                                    onChange={(e) => toggle(machine.id, e.target.checked)}
                                                />
                                                <span
                                                    className={cn('size-1.5 shrink-0 rounded-full', machine.online ? 'bg-(--ds-green)' : 'bg-(--ds-text-faint)')}
                                                    aria-hidden="true"
                                                />
                                                <span className="grow truncate">{machine.name}</span>
                                                <span className="shrink-0 text-[12px] text-(--ds-text-muted)">
                                                    {machine.services} {machine.services === 1 ? trans('service') : trans('services')}
                                                </span>
                                            </label>
                                        ))}
                                    </div>
                                ))}
                                {overLimit ? (
                                    <p className="text-[12px]/4.5 text-(--ds-amber)">
                                        {trans('A new workspace can take up to :limit machines during its trial.', { limit: String(movable?.limit) })}
                                    </p>
                                ) : null}
                            </div>
                            <InputError message={errors.machines} className="px-3 pb-2.5" />
                        </div>
                    ) : null}

                    <AppButton type="submit" variant="primary" disabled={processing || overLimit}>
                        {processing ? <Spinner /> : null}
                        {trans('Create workspace') + ' '}
                    </AppButton>
                </>
            )}
        </Form>
    );
}
