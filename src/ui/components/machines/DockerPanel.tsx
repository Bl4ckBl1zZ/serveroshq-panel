/** resources/js/components/machines/DockerPanel.vue */
'use client';

import { LoaderCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import AppButton from '@/ui/components/workspace/AppButton';
import TickBox from '@/ui/components/workspace/TickBox';
import { errorMessage, failIfBad, responseError } from '@/ui/lib/errors';
import { trans } from '@/ui/lib/i18n';
import { SolarBox as Box } from '@/ui/lib/solarIcons';
import { timeAgo } from '@/ui/lib/timeAgo';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { workspacePath } from '@/ui/lib/workspaceRoute';

type Props = {
    machineId: number;
    canManage: boolean;
    online: boolean;
    cleanup: boolean;
};

type DockerImage = {
    id: string;
    tags: string[];
    size: number;
    created: string | null;
    containers: string[];
};
type DockerVolume = {
    name: string;
    size: number | null;
    created: string | null;
    project: string | null;
    anonymous: boolean;
    containers: string[];
};
type Listing = {
    jobId: string;
    kind: 'docker_resources';
    state: string;
    finished: boolean;
    error: string | null;
    images: DockerImage[];
    volumes: DockerVolume[];
    buildCache: { size: number; reclaimable: number };
};
type Pruned = {
    jobId: string;
    kind: 'docker_prune';
    state: string;
    finished: boolean;
    error: string | null;
    removedImages: number;
    removedVolumes: number;
    reclaimed: number;
    skipped: { name: string; reason: string }[];
};

const POLL_LIMIT_MS = 10 * 60_000;

const sum = (list: { size: number | null }[]) => list.reduce((total, item) => total + (item.size ?? 0), 0);

function bytes(value: number | null): string {
    if (value === null) return '–';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let n = value;
    let i = 0;
    while (n >= 1000 && i < units.length - 1) {
        n /= 1000;
        i++;
    }
    return `${n.toFixed(i >= 3 ? 1 : 0)} ${units[i]}`;
}

function imageName(image: DockerImage): string {
    return image.tags[0] ?? image.id.replace('sha256:', '').slice(0, 12);
}

function volumeName(volume: DockerVolume): string {
    return volume.anonymous ? volume.name.slice(0, 12) : volume.name;
}

function csrf(): string {
    return document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '';
}

function toggle(list: string[], value: string): string[] {
    return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)';

export default function DockerPanel({ machineId, canManage, online, cleanup }: Props) {
    const [listing, setListing] = useState<Listing | null>(null);
    const [loading, setLoading] = useState(false);
    const [removing, setRemoving] = useState(false);
    const [confirming, setConfirming] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    const [kind, setKind] = useState<'images' | 'volumes'>('images');
    const [filter, setFilter] = useState<'unused' | 'all'>('unused');
    const [pickedImages, setPickedImages] = useState<string[]>([]);
    const [pickedVolumes, setPickedVolumes] = useState<string[]>([]);
    const [clearCache, setClearCache] = useState(false);
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const active = useRef(true);

    useEffect(() => {
        active.current = true;

        return () => {
            active.current = false;
            clearTimeout(timer.current);
        };
    }, []);

    const unusedImages = listing?.images.filter((i) => !i.containers.length) ?? [];
    const unusedVolumes = listing?.volumes.filter((v) => !v.containers.length) ?? [];
    const shownImages = [...(filter === 'unused' ? unusedImages : (listing?.images ?? []))].sort((a, b) => b.size - a.size);
    const shownVolumes = [...(filter === 'unused' ? unusedVolumes : (listing?.volumes ?? []))].sort((a, b) => (b.size ?? -1) - (a.size ?? -1));
    const pickedSize =
        sum(unusedImages.filter((i) => pickedImages.includes(i.id))) +
        sum(unusedVolumes.filter((v) => pickedVolumes.includes(v.name))) +
        (clearCache ? (listing?.buildCache.reclaimable ?? 0) : 0);
    const picked = pickedImages.length + pickedVolumes.length + (clearCache ? 1 : 0);
    const allPicked =
        kind === 'images'
            ? unusedImages.length > 0 && unusedImages.every((i) => pickedImages.includes(i.id))
            : unusedVolumes.length > 0 && unusedVolumes.every((v) => pickedVolumes.includes(v.name));

    const summary = (() => {
        const l = listing;
        if (!l) return '';
        return [
            trans(':count images take :size, :unused of them (:unusedSize) used by no container.', {
                count: String(l.images.length),
                size: bytes(sum(l.images)),
                unused: String(unusedImages.length),
                unusedSize: bytes(sum(unusedImages)),
            }),
            trans(':count volumes, :unused used by no container.', {
                count: String(l.volumes.length),
                unused: String(unusedVolumes.length),
            }),
            l.buildCache.reclaimable > 0
                ? trans('The build cache can give back :size.', {
                      size: bytes(l.buildCache.reclaimable),
                  })
                : '',
        ]
            .filter(Boolean)
            .join(' ');
    })();

    async function post(path: string, body?: object): Promise<string> {
        const response = await fetch(workspacePath(`/machines/${machineId}/${path}`), {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
                Accept: 'application/json',
                'Content-Type': 'application/json',
                'X-CSRF-TOKEN': csrf(),
            },
            body: body ? JSON.stringify(body) : undefined,
        });
        await failIfBad(response);
        return ((await response.json()) as { jobId: string }).jobId;
    }

    function follow<T extends { finished: boolean; state: string; error: string | null }>(jobId: string, done: (status: T) => void, failed: (message: string) => void): void {
        const startedAt = Date.now();
        const tick = async () => {
            if (!active.current) return;
            if (Date.now() - startedAt > POLL_LIMIT_MS) {
                return failed(trans('The machine is taking too long. Try again.'));
            }
            try {
                const response = await fetch(workspacePath(`/machines/${machineId}/docker/${jobId}`), {
                    credentials: 'same-origin',
                    headers: { Accept: 'application/json' },
                    cache: 'no-store',
                });
                if (!response.ok && response.status < 500) {
                    return failed(await responseError(response));
                }
                const status = (await response.json()) as T;
                if (status.state === 'stale') {
                    return failed(trans('The machine stopped answering. Check it’s online and try again.'));
                }
                if (status.finished) {
                    return status.state === 'succeeded' ? done(status) : failed(status.error ?? trans('It didn’t finish. Try again.'));
                }
            } catch {}
            timer.current = setTimeout(tick, 1500);
        };
        void tick();
    }

    async function load(): Promise<void> {
        setLoading(true);
        setProblem(null);
        try {
            const jobId = await post('docker');
            follow<Listing>(
                jobId,
                (status) => {
                    setLoading(false);
                    setListing(status);
                    setPickedImages([]);
                    setPickedVolumes([]);
                    setClearCache(false);
                },
                (message) => {
                    setLoading(false);
                    setProblem(message);
                },
            );
        } catch (e) {
            setLoading(false);
            setProblem(errorMessage(e));
        }
    }

    async function remove(): Promise<void> {
        setRemoving(true);
        setProblem(null);
        try {
            const jobId = await post('docker/prune', {
                images: pickedImages,
                volumes: pickedVolumes,
                build_cache: clearCache,
            });
            follow<Pruned>(
                jobId,
                (status) => {
                    setRemoving(false);
                    setConfirming(false);
                    toast.success(
                        trans('Removed :images images and :volumes volumes. :size back.', {
                            images: String(status.removedImages),
                            volumes: String(status.removedVolumes),
                            size: bytes(status.reclaimed),
                        }),
                    );
                    if (status.skipped.length) {
                        setProblem(status.skipped.map((s) => trans(':name was kept: :reason', s)).join(' '));
                    }
                    void load();
                },
                (message) => {
                    setRemoving(false);
                    setConfirming(false);
                    setProblem(message);
                },
            );
        } catch (e) {
            setRemoving(false);
            setProblem(errorMessage(e));
        }
    }

    function toggleAll(): void {
        if (kind === 'images') {
            setPickedImages(allPicked ? [] : unusedImages.map((i) => i.id));
        } else {
            setPickedVolumes(allPicked ? [] : unusedVolumes.map((v) => v.name));
        }
    }

    if (!canManage) {
        return null;
    }

    return (
        <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm text-pretty text-(--ds-text-muted)">
                    {listing
                        ? summary
                        : cleanup
                          ? trans('See the images and volumes Docker keeps, what each takes, and remove the ones no container uses.')
                          : trans('See the images and volumes Docker keeps, and what each takes.')}
                </p>
                <AppButton size="sm" disabled={loading || removing || !online} title={online ? undefined : trans('The machine is offline.')} onClick={() => void load()}>
                    {loading ? <LoaderCircle className="size-3.5 animate-spin opacity-60" /> : <Box className="size-3.5 opacity-60" />}
                    {loading ? trans('Reading Docker') : listing ? trans('Read again') : trans('See images and volumes')}
                </AppButton>
            </div>

            {!cleanup ? <p className="text-[13px]/5 text-pretty text-(--ds-text-muted)">{trans('This machine’s policy keeps its Docker images, so clean-up is off.')}</p> : null}

            {problem ? (
                <p className="text-sm text-(--ds-red)" role="alert">
                    {problem}
                </p>
            ) : null}

            {listing ? (
                <>
                    <div className="flex flex-wrap items-center gap-2">
                        <div className="ds-segments" role="group" aria-label={trans('Show')}>
                            <button type="button" className={cn('cursor-pointer gap-1.5', focusRing)} aria-pressed={kind === 'images'} onClick={() => setKind('images')}>
                                {trans('Images')}
                                <span className="text-xs/4 text-(--ds-text-faint) tabular-nums">{listing.images.length}</span>
                            </button>
                            <button type="button" className={cn('cursor-pointer gap-1.5', focusRing)} aria-pressed={kind === 'volumes'} onClick={() => setKind('volumes')}>
                                {trans('Volumes')}
                                <span className="text-xs/4 text-(--ds-text-faint) tabular-nums">{listing.volumes.length}</span>
                            </button>
                        </div>
                        <div className="ds-segments" role="group" aria-label={trans('Filter')}>
                            <button type="button" className={cn('cursor-pointer', focusRing)} aria-pressed={filter === 'unused'} onClick={() => setFilter('unused')}>
                                {trans('Unused')}
                            </button>
                            <button type="button" className={cn('cursor-pointer', focusRing)} aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>
                                {trans('All')}
                            </button>
                        </div>
                        {cleanup && listing.buildCache.reclaimable > 0 ? (
                            <label className="ml-auto flex cursor-pointer items-center gap-2 text-[13px]/5">
                                <TickBox value={clearCache} onValueChange={setClearCache} />
                                {trans('Clear the build cache (:size)', {
                                    size: bytes(listing.buildCache.reclaimable),
                                })}
                            </label>
                        ) : null}
                    </div>

                    <div className="ds-tile overflow-x-auto text-[13px]/5">
                        <table className="w-full min-w-[34rem]">
                            <thead className="text-left text-xs/4 text-(--ds-text-muted)">
                                <tr className="border-b-2 border-black/5 dark:border-black/30">
                                    <th className="w-10 py-2 pl-4">
                                        {cleanup ? (
                                            <TickBox value={allPicked} disabled={kind === 'images' ? !unusedImages.length : !unusedVolumes.length} aria-label={trans('Pick every unused one')} onValueChange={toggleAll} />
                                        ) : null}
                                    </th>
                                    <th className="py-2 pr-3 font-medium">{trans('Name')}</th>
                                    <th className="py-2 pr-3 text-right font-medium">{trans('Size')}</th>
                                    <th className="py-2 pr-3 font-medium">{trans('Used by')}</th>
                                    <th className="py-2 pr-4 font-medium">{trans('Created')}</th>
                                </tr>
                            </thead>
                            {kind === 'images' ? (
                                <tbody className="divide-y-2 divide-black/5 dark:divide-black/30">
                                    {shownImages.map((image) => (
                                        <tr key={image.id}>
                                            <td className="py-2 pl-4">
                                                {cleanup && !image.containers.length ? (
                                                    <TickBox value={pickedImages.includes(image.id)} aria-label={trans('Pick :name', { name: imageName(image) })} onValueChange={() => setPickedImages((list) => toggle(list, image.id))} />
                                                ) : null}
                                            </td>
                                            <td className="max-w-0 py-2 pr-3">
                                                <span className="block truncate font-mono text-[12.5px]" title={image.tags.join(', ') || image.id}>
                                                    {imageName(image)}
                                                </span>
                                                {!image.tags.length ? <span className="text-xs/4 text-(--ds-text-faint)">{trans('No tag left')}</span> : null}
                                            </td>
                                            <td className="py-2 pr-3 text-right tabular-nums">{bytes(image.size)}</td>
                                            <td className="max-w-0 py-2 pr-3">
                                                <span className={cn('block truncate', image.containers.length ? '' : 'text-(--ds-text-faint)')}>
                                                    {image.containers.join(', ') || trans('Nothing')}
                                                </span>
                                            </td>
                                            <td className="py-2 pr-4 whitespace-nowrap text-(--ds-text-muted)">{image.created ? timeAgo(image.created) : '–'}</td>
                                        </tr>
                                    ))}
                                    {!shownImages.length ? (
                                        <tr>
                                            <td colSpan={5} className="px-4 py-6 text-center text-(--ds-text-muted)">
                                                {trans('Every image is used by a container.')}
                                            </td>
                                        </tr>
                                    ) : null}
                                </tbody>
                            ) : (
                                <tbody className="divide-y-2 divide-black/5 dark:divide-black/30">
                                    {shownVolumes.map((volume) => (
                                        <tr key={volume.name}>
                                            <td className="py-2 pl-4">
                                                {cleanup && !volume.containers.length ? (
                                                    <TickBox value={pickedVolumes.includes(volume.name)} aria-label={trans('Pick :name', { name: volumeName(volume) })} onValueChange={() => setPickedVolumes((list) => toggle(list, volume.name))} />
                                                ) : null}
                                            </td>
                                            <td className="max-w-0 py-2 pr-3">
                                                <span className="block truncate font-mono text-[12.5px]" title={volume.name}>
                                                    {volumeName(volume)}
                                                </span>
                                                {volume.project || volume.anonymous ? (
                                                    <span className="text-xs/4 text-(--ds-text-faint)">
                                                        {volume.project
                                                            ? trans('From :project', {
                                                                  project: volume.project,
                                                              })
                                                            : trans('Anonymous')}
                                                    </span>
                                                ) : null}
                                            </td>
                                            <td className="py-2 pr-3 text-right tabular-nums">{bytes(volume.size)}</td>
                                            <td className="max-w-0 py-2 pr-3">
                                                <span className={cn('block truncate', volume.containers.length ? '' : 'text-(--ds-text-faint)')}>
                                                    {volume.containers.join(', ') || trans('Nothing')}
                                                </span>
                                            </td>
                                            <td className="py-2 pr-4 whitespace-nowrap text-(--ds-text-muted)">{volume.created ? timeAgo(volume.created) : '–'}</td>
                                        </tr>
                                    ))}
                                    {!shownVolumes.length ? (
                                        <tr>
                                            <td colSpan={5} className="px-4 py-6 text-center text-(--ds-text-muted)">
                                                {trans('Every volume is used by a container.')}
                                            </td>
                                        </tr>
                                    ) : null}
                                </tbody>
                            )}
                        </table>
                    </div>

                    {cleanup && picked ? (
                        <div className="flex flex-wrap items-center justify-end gap-2 text-[13px]/5">
                            {confirming ? (
                                <>
                                    <span className="mr-auto text-pretty text-(--ds-text-muted)">
                                        {pickedVolumes.length
                                            ? trans('Removing a volume deletes the data in it, and it can’t be undone.')
                                            : trans('Removed images are pulled again if something needs them.')}
                                    </span>
                                    <AppButton size="sm" disabled={removing} onClick={() => setConfirming(false)}>
                                        {trans('Cancel')}
                                    </AppButton>
                                    <AppButton size="sm" variant="primary" disabled={removing} onClick={() => void remove()}>
                                        {removing ? <LoaderCircle className="size-3.5 animate-spin opacity-60" /> : null}
                                        {removing ? trans('Removing') : trans('Remove them')}
                                    </AppButton>
                                </>
                            ) : (
                                <AppButton size="sm" variant="primary" onClick={() => setConfirming(true)}>
                                    {trans('Remove :count picked (:size)', {
                                        count: String(picked),
                                        size: bytes(pickedSize),
                                    })}
                                </AppButton>
                            )}
                        </div>
                    ) : null}
                </>
            ) : null}
        </div>
    );
}
