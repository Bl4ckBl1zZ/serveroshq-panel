/** resources/js/components/integrations/BackupBuckets.vue */
import { Plus } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import DashTray from '@/ui/components/dash/DashTray';
import StatusBadge from '@/ui/components/dash/StatusBadge';
import type { DashStatus } from '@/ui/components/dash/StatusBadge';
import StorageBucketDialog from '@/ui/components/integrations/StorageBucketDialog';
import type { BackupStorageAccount, StorageBucket } from '@/ui/components/integrations/storage';
import { storedSize } from '@/ui/components/integrations/storage';
import { trans } from '@/ui/lib/i18n';
import { Link, router, usePage } from '@/ui/lib/inertia';
import { timeAgo } from '@/ui/lib/timeAgo';
import { onWorkspace, workspacePath } from '@/ui/lib/workspaceRoute';
import storageRoutes from '@/ui/routes/workspace/integrations/storage';
import type { Workspace } from '@/ui/types';

type Props = {
    account: BackupStorageAccount | undefined;
    integrationId: number;
    providerName: string;
    disabled?: boolean;
};

type KeyForm = { access: string; secret: string };

const fieldClass =
    'h-8 w-full min-w-0 rounded-[7px] border-[0.5px] border-edge-field bg-surface-field px-2.5 font-ui-mono text-[12.5px]/5 text-fg-primary shadow-field outline-none placeholder:font-ui placeholder:text-fg-faint focus:border-[rgba(51,97,255,0.7)]';

function where(bucket: StorageBucket): string {
    return [
        bucket.endpoint,
        bucket.jurisdiction === 'eu' ? trans('EU') : null,
        bucket.keepDays ? trans('deletes backups after :days days', { days: String(bucket.keepDays) }) : trans('keeps every backup'),
    ]
        .filter(Boolean)
        .join(' · ');
}

function machinesLine(bucket: StorageBucket): string {
    const names = bucket.machines.map((m) => m.name);
    if (bucket.state !== 'ready' && bucket.waiting > 0) {
        return bucket.waiting === 1 ? trans('1 machine backs up here once it’s ready') : trans(':count machines back up here once it’s ready', { count: String(bucket.waiting) });
    }
    if (names.length === 0) return trans('No machine backs up here yet');
    if (names.length <= 3) return trans('Backups of :machines', { machines: names.join(', ') });

    return trans('Backups of :machines and :count more', { machines: names.slice(0, 2).join(', '), count: String(names.length - 2) });
}

function usageLine(bucket: StorageBucket): string | null {
    if (!bucket.usage) return null;
    const files = bucket.usage.files === 1 ? trans('1 file') : trans(':count files', { count: bucket.usage.files.toLocaleString() });

    return `${storedSize(bucket.usage.bytes)} · ${bucket.usage.more ? trans('over :files', { files }) : files}`;
}

export default function BackupBuckets({ account, integrationId, providerName, disabled = false }: Props) {
    const page = usePage<{ workspace: Workspace }>();
    const args = { workspace: page.props.workspace.slug, integration: integrationId };

    const buckets = account?.buckets ?? [];
    const machineCount = new Set(buckets.flatMap((b) => b.machines.map((m) => m.id))).size;
    const meta = !account
        ? null
        : buckets.length === 1
          ? trans('1 bucket, :machines backing up', { machines: String(machineCount) })
          : trans(':count buckets, :machines backing up', { count: String(buckets.length), machines: String(machineCount) });

    const [dialogOpen, setDialogOpen] = useState(false);
    const [editing, setEditing] = useState<StorageBucket | null>(null);
    const wantsSetup = useRef(false);

    function setUp(): void {
        setEditing(null);
        setDialogOpen(true);
    }

    function edit(bucket: StorageBucket): void {
        setEditing(bucket);
        setDialogOpen(true);
    }

    const trySetup = useEffectEvent(() => {
        if (!account || !wantsSetup.current || disabled) return;
        wantsSetup.current = false;
        setUp();
    });

    useEffect(() => {
        const url = new URL(window.location.href);
        if (!url.searchParams.has('setup')) return;
        wantsSetup.current = true;
        url.searchParams.delete('setup');
        window.history.replaceState(window.history.state, '', url.toString());
    }, []);

    useEffect(() => {
        const timer = setTimeout(trySetup);
        return () => clearTimeout(timer);
    }, [account]);

    const [retrying, setRetrying] = useState<number | null>(null);
    const [retryError, setRetryError] = useState<Record<number, string>>({});

    function retry(bucket: StorageBucket): void {
        setRetrying(bucket.id);
        router.post(
            onWorkspace(storageRoutes.retry({ ...args, bucket: bucket.id })).url,
            {},
            {
                preserveScroll: true,
                onError: (errors) => setRetryError((current) => ({ ...current, [bucket.id]: errors.storage ?? trans('That didn’t work.') })),
                onSuccess: () => {
                    setRetryError((current) => Object.fromEntries(Object.entries(current).filter(([id]) => Number(id) !== bucket.id)));
                },
                onFinish: () => setRetrying(null),
            },
        );
    }

    const [keyForms, setKeyForms] = useState<Record<number, KeyForm>>({});
    const [keyErrors, setKeyErrors] = useState<Record<number, Record<string, string>>>({});
    const [savingKeys, setSavingKeys] = useState<number | null>(null);

    function keyForm(bucket: StorageBucket): KeyForm {
        return keyForms[bucket.id] ?? { access: '', secret: '' };
    }

    function setKeyField(bucket: StorageBucket, field: keyof KeyForm, value: string): void {
        setKeyForms((current) => ({ ...current, [bucket.id]: { ...(current[bucket.id] ?? { access: '', secret: '' }), [field]: value } }));
    }

    function saveKeys(bucket: StorageBucket): void {
        const form = keyForm(bucket);
        setSavingKeys(bucket.id);
        router.post(
            onWorkspace(storageRoutes.keys({ ...args, bucket: bucket.id })).url,
            { access_key: form.access.trim(), secret_key: form.secret.trim() },
            {
                preserveScroll: true,
                onError: (errors) => setKeyErrors((current) => ({ ...current, [bucket.id]: errors })),
                onSuccess: () => {
                    setKeyForms((current) => ({ ...current, [bucket.id]: { access: '', secret: '' } }));
                    setKeyErrors((current) => ({ ...current, [bucket.id]: {} }));
                },
                onFinish: () => setSavingKeys(null),
            },
        );
    }

    const states: Record<StorageBucket['state'], { status: DashStatus; label: string }> = {
        ready: { status: 'live', label: trans('Ready') },
        needs_keys: { status: 'pending', label: trans('Needs a key') },
        failed: { status: 'down', label: trans('Not finished') },
    };

    return (
        <>
            <DashTray
                icon="database-fill"
                title={trans('Buckets')}
                meta={meta}
                panelClass="py-0.5"
                actions={
                    account ? (
                        <DashButton
                            size="sm"
                            variant={buckets.length ? 'secondary' : 'primary'}
                            icon={Plus}
                            label={buckets.length ? trans('New bucket') : trans('Set up backups')}
                            disabled={disabled}
                            onClick={setUp}
                        />
                    ) : undefined
                }
            >
                {account === undefined ? (
                    <div className="flex flex-col" role="status" aria-label={trans('Loading buckets')}>
                        {[1, 2].map((n) => (
                            <div key={n} className="flex items-center gap-3 border-t-[0.5px] border-edge-tray-panel px-3.5 py-3 first:border-t-0">
                                <span className="h-3 w-44 animate-pulse rounded bg-surface-badge motion-reduce:animate-none" />
                                <span className="h-3 w-28 animate-pulse rounded bg-surface-badge motion-reduce:animate-none" />
                            </div>
                        ))}
                    </div>
                ) : (
                    <>
                        {account.notes.map((note) => (
                            <p key={note} className="border-b-[0.5px] border-edge-tray-panel px-3.5 py-2.5 text-[12.5px]/[18px] text-fg-muted">
                                {note}
                            </p>
                        ))}
                        {buckets.length ? (
                            <ul className="flex flex-col">
                                {buckets.map((bucket) => {
                                    const form = keyForm(bucket);
                                    return (
                                        <li key={bucket.id} className="flex flex-col gap-2.5 border-t-[0.5px] border-edge-tray-panel px-3.5 py-3 first:border-t-0">
                                            <div className="flex min-w-0 items-start gap-3">
                                                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                                                    <div className="flex min-w-0 items-center gap-2">
                                                        <span className="truncate font-ui-mono text-[13px]/5 text-fg-primary">{bucket.name}</span>
                                                        <StatusBadge status={states[bucket.state].status} label={states[bucket.state].label} />
                                                    </div>
                                                    <span className="truncate text-[12px]/4 text-fg-muted">{where(bucket)}</span>
                                                    <span className="truncate text-[12px]/4 text-fg-tertiary">
                                                        {machinesLine(bucket)}
                                                        {bucket.destination ? (
                                                            <>
                                                                {' · '}
                                                                <Link href={workspacePath('/backups/destinations')} className="hover:text-fg-primary hover:underline">
                                                                    {bucket.destination.name}
                                                                </Link>
                                                            </>
                                                        ) : null}
                                                    </span>
                                                </div>
                                                {bucket.state === 'ready' ? (
                                                    <div className="flex shrink-0 flex-col items-end gap-0.5 text-right max-sm:hidden">
                                                        <span className="text-[13px]/5 text-fg-secondary tabular-nums">{usageLine(bucket) ?? '–'}</span>
                                                        {bucket.cost ? (
                                                            <span
                                                                className="text-[12px]/4 text-fg-muted tabular-nums"
                                                                title={trans(
                                                                    'An estimate at :price, for storage alone, before any free allowance. Your bill at :provider is what counts.',
                                                                    { price: account.price, provider: providerName },
                                                                )}
                                                            >
                                                                {trans('About :cost a month', { cost: bucket.cost })}
                                                            </span>
                                                        ) : null}
                                                    </div>
                                                ) : null}
                                                {bucket.state === 'ready' ? (
                                                    <DashButton
                                                        size="sm"
                                                        label={trans('Edit')}
                                                        aria-label={trans('Edit :bucket', { bucket: bucket.name })}
                                                        disabled={disabled}
                                                        onClick={() => edit(bucket)}
                                                    />
                                                ) : bucket.state === 'failed' ? (
                                                    <DashButton size="sm" label={trans('Try again')} loading={retrying === bucket.id} disabled={disabled} onClick={() => retry(bucket)} />
                                                ) : null}
                                            </div>

                                            {bucket.error || retryError[bucket.id] ? (
                                                <p className="text-[12.5px]/[18px] text-status-down" role="alert">
                                                    {retryError[bucket.id] ?? bucket.error}
                                                </p>
                                            ) : null}
                                            {bucket.usageError ? (
                                                <p className="text-[12px]/4 text-fg-muted" suppressHydrationWarning>
                                                    {bucket.usageError}
                                                    {bucket.usage?.checkedAt ? ' ' + trans('The size shown is from :when.', { when: timeAgo(bucket.usage.checkedAt) }) : null}
                                                </p>
                                            ) : null}

                                            {bucket.state === 'needs_keys' ? (
                                                <form
                                                    className="flex flex-col gap-2.5 rounded-[8px] border-[0.5px] border-[rgba(240,148,60,0.25)] bg-[rgba(240,148,60,0.07)] p-3"
                                                    onSubmit={(e) => {
                                                        e.preventDefault();
                                                        saveKeys(bucket);
                                                    }}
                                                >
                                                    <p className="text-[12.5px]/[18px] text-fg-secondary">{bucket.keysHelp}</p>
                                                    <div className="grid gap-2 sm:grid-cols-2">
                                                        <label className="flex min-w-0 flex-col gap-1">
                                                            <span className="text-[12px]/4 text-fg-tertiary">{trans('Access Key ID')}</span>
                                                            <input
                                                                value={form.access}
                                                                onChange={(e) => setKeyField(bucket, 'access', e.target.value)}
                                                                autoComplete="off"
                                                                spellCheck="false"
                                                                required
                                                                className={fieldClass}
                                                            />
                                                        </label>
                                                        <label className="flex min-w-0 flex-col gap-1">
                                                            <span className="text-[12px]/4 text-fg-tertiary">{trans('Secret Access Key')}</span>
                                                            <input
                                                                value={form.secret}
                                                                onChange={(e) => setKeyField(bucket, 'secret', e.target.value)}
                                                                type="password"
                                                                autoComplete="new-password"
                                                                required
                                                                className={fieldClass}
                                                            />
                                                        </label>
                                                    </div>
                                                    {Object.values(keyErrors[bucket.id] ?? {}).map((message) => (
                                                        <p key={message} className="text-[12px]/4 text-status-down" role="alert">
                                                            {message}
                                                        </p>
                                                    ))}
                                                    <div className="flex justify-end gap-2">
                                                        <DashButton size="sm" label={trans('Try making one again')} loading={retrying === bucket.id} disabled={disabled} onClick={() => retry(bucket)} />
                                                        <DashButton type="submit" size="sm" variant="primary" label={trans('Check and use it')} loading={savingKeys === bucket.id} disabled={disabled} />
                                                    </div>
                                                </form>
                                            ) : null}
                                        </li>
                                    );
                                })}
                            </ul>
                        ) : (
                            <div className="flex flex-col items-start gap-1 px-3.5 py-3">
                                <p className="text-[13px]/5 text-fg-secondary">{trans('No bucket here yet.')}</p>
                                <p className="text-[12.5px]/[18px] text-fg-muted">
                                    {trans(
                                        'Set up backups and ServerOS makes a private bucket, a key that can only reach it and the backup destination, then sends the machines you pick there.',
                                    )}
                                </p>
                            </div>
                        )}
                        {buckets.some((b) => b.cost) ? (
                            <p className="border-t-[0.5px] border-edge-tray-panel px-3.5 py-2.5 text-[12px]/4 text-fg-muted">
                                {trans('Costs are estimates at :price, for storage alone, before any free allowance.', { price: account.price })}
                            </p>
                        ) : null}
                    </>
                )}
            </DashTray>

            {account ? (
                <StorageBucketDialog open={dialogOpen} onOpenChange={setDialogOpen} account={account} bucket={editing} integrationId={integrationId} providerName={providerName} />
            ) : null}
        </>
    );
}
