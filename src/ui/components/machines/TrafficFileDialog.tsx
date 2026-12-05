/** resources/js/components/machines/TrafficFileDialog.vue */
import { LoaderCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { Input } from '@/ui/components/ui/input';
import { Label } from '@/ui/components/ui/label';
import { appButtonClasses } from '@/ui/lib/appButton';
import { describe, errorMessage, jobReason } from '@/ui/lib/errors';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { usePage } from '@/ui/lib/inertia';
import { toast } from '@/ui/lib/toast';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import filesRoutes from '@/ui/routes/workspace/machines/traffic/files';

type Props = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    machineId: number;
    /** The app's name, which the site is called by. */
    name: string;
    onAdded?: () => void;
};

function csrf(): string {
    return document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '';
}

export default function TrafficFileDialog({ open, onOpenChange, machineId, name, onAdded }: Props) {
    const page = usePage<{ workspace: { slug: string } }>();
    const [siteName, setSiteName] = useState(name);
    const [path, setPath] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const poll = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const shown = useRef(open);

    useEffect(() => () => clearTimeout(poll.current), []);

    // Closing mid-save keeps following the job, so the save still finishes
    // and the dialog isn't left busy when it opens again.
    useWatch(open, (isOpen) => {
        shown.current = isOpen;
        if (isOpen) {
            setSiteName(name);
            setError(null);
        }
    });

    function follow(jobId: string): Promise<void> {
        let tries = 0;

        return new Promise((resolve, reject) => {
            const check = async () => {
                try {
                    const response = await fetch(
                        onWorkspace(
                            filesRoutes.show({
                                workspace: page.props.workspace.slug,
                                machine: machineId,
                                job: jobId,
                            }),
                        ).url,
                        {
                            credentials: 'same-origin',
                            headers: { Accept: 'application/json' },
                        },
                    );
                    const job = await response.json();
                    if (job.state === 'succeeded') {
                        resolve();

                        return;
                    }
                    if (['failed', 'refused', 'timed_out', 'cancelled', 'stale'].includes(job.state)) {
                        reject(new Error(jobReason(job.error, trans('The machine didn’t do it. Try again.'))));

                        return;
                    }
                    if (++tries >= 60) {
                        reject(new Error(trans('The machine is taking a while. Try again in a minute.')));

                        return;
                    }
                    poll.current = setTimeout(check, 1000);
                } catch (e) {
                    reject(e);
                }
            };
            poll.current = setTimeout(check, 600);
        });
    }

    async function save(): Promise<void> {
        setBusy(true);
        setError(null);
        try {
            const response = await fetch(
                onWorkspace(
                    filesRoutes.store({
                        workspace: page.props.workspace.slug,
                        machine: machineId,
                    }),
                ).url,
                {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: {
                        Accept: 'application/json',
                        'Content-Type': 'application/json',
                        'X-CSRF-TOKEN': csrf(),
                    },
                    body: JSON.stringify({
                        name: siteName.trim(),
                        path: path.trim(),
                    }),
                },
            );
            const body = await response.json().catch(() => ({}));
            if (response.status !== 202) {
                throw new Error(describe(response.status, body));
            }
            await follow(String(body.jobId));
            toast.success(trans('ServerOS counts :file now. Visits show up within a couple of minutes.', { file: path.trim() }));
            onAdded?.();
            onOpenChange(false);
        } catch (e) {
            if (shown.current) {
                setError(errorMessage(e));
            } else {
                toast.error(errorMessage(e));
            }
        } finally {
            setBusy(false);
        }
    }

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="workspace-panel ds-modal gap-0 p-0 font-ui text-foreground sm:max-w-lg">
                <div className="flex flex-col gap-1 p-5 pb-4">
                    <DialogTitle className="text-base/6 font-semibold">{trans('Count its own log file')}</DialogTitle>
                    <DialogDescription className="text-[13px]/5 text-pretty text-(--ds-text-muted)">
                        {trans('For an app that writes an access log itself, in the common or combined format or as JSON lines. ServerOS only reads the file, and starts from its end.')}
                    </DialogDescription>
                </div>

                <form
                    className="flex flex-col gap-4 border-t border-(--ds-divider) px-5 py-4"
                    onSubmit={(event) => {
                        event.preventDefault();
                        void save();
                    }}
                >
                    <div className="flex flex-col gap-1.5">
                        <Label htmlFor="traffic-file-name">{trans('Name')}</Label>
                        <Input id="traffic-file-name" value={siteName} onChange={(event) => setSiteName(event.target.value)} maxLength={60} required />
                    </div>
                    <div className="flex flex-col gap-1.5">
                        <Label htmlFor="traffic-file-path">{trans('File')}</Label>
                        <Input
                            id="traffic-file-path"
                            value={path}
                            onChange={(event) => setPath(event.target.value)}
                            className="font-ui-mono text-[12px]"
                            placeholder="/srv/app/logs/access.log"
                            maxLength={500}
                            required
                        />
                    </div>
                    {error ? (
                        <p className="text-[13px]/5 text-(--ds-red)" role="alert">
                            {error}
                        </p>
                    ) : null}
                    <div className="flex items-center justify-end gap-2">
                        <button type="button" className={appButtonClasses('secondary')} onClick={() => onOpenChange(false)}>
                            {trans('Cancel')}
                        </button>
                        <button type="submit" className={appButtonClasses('primary')} disabled={busy || !siteName.trim() || !path.trim()}>
                            {busy ? <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" /> : null}
                            {busy ? trans('Adding it…') : trans('Count this file')}
                        </button>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}
