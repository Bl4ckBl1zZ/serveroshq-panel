/** resources/js/components/machines/FileBrowser.vue */
'use client';

import { ArrowLeft, LoaderCircle } from 'lucide-react';
import { Fragment, useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import type { KeyboardEvent } from 'react';
import InputError from '@/ui/components/InputError';
import ConsolePasskeyUnlock from '@/ui/components/machines/ConsolePasskeyUnlock';
import { createFileBrowserSave } from '@/ui/components/machines/file-browser-save';
import type { Box } from '@/ui/components/machines/file-browser-save';
import { bytes } from '@/ui/components/machines/serviceFormat';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/ui/components/ui/dialog';
import { InputOTP, InputOTPGroup, InputOTPSlot } from '@/ui/components/ui/input-otp';
import AppButton from '@/ui/components/workspace/AppButton';
import DangerButton from '@/ui/components/workspace/DangerButton';
import SubmitButton from '@/ui/components/workspace/SubmitButton';
import { describe, errorMessage, jobReason } from '@/ui/lib/errors';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { router } from '@/ui/lib/inertia';
import {
    SolarDownload as Download,
    SolarFolder as Folder,
    SolarLock as Lock,
    SolarShieldCheck as ShieldCheck,
    SolarFile as FileIcon,
    SolarFileSymlink as FileSymlink,
    SolarUpload as Upload,
    SolarRefreshCw as RefreshCw,
    SolarTrash2 as Trash2,
} from '@/ui/lib/solarIcons';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { workspacePath } from '@/ui/lib/workspaceRoute';
import { edit as securityEdit } from '@/ui/routes/security';

export type FilePlace = { label: string; path: string };

type Entry = {
    name: string;
    kind: 'file' | 'directory' | 'symlink' | 'other';
    size: number;
    mode: number;
    modified_ts: number;
    symlink_target?: string;
};

type OpenFile = {
    path: string;
    bytes: Uint8Array;
    original: string | null;
};

type ConsoleLock = {
    twoFactorEnabled: boolean;
    authenticator: boolean;
    passkey: boolean;
    unlockedUntil: string | null;
    minutes: number;
};

type Props = {
    machineId: number;
    places: FilePlace[];
    maxWrite: number;
    maxRead: number;
    consoleLock: ConsoleLock;
    available: boolean;
    emptyHint: string;
};

type Confirm = {
    title: string;
    body: string;
    label: string;
    busyLabel: string;
    danger: boolean;
    run: () => Promise<void>;
};

class FileJobError extends Error {
    constructor(
        message: string,
        public code?: string,
    ) {
        super(message);
    }
}

function csrf(): string {
    return document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '';
}

async function call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<{ ok: boolean; status: number; body: Record<string, unknown> }> {
    const response = await fetch(path, {
        method,
        credentials: 'same-origin',
        headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            'X-CSRF-TOKEN': csrf(),
        },
        ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}),
    });

    return {
        ok: response.ok,
        status: response.status,
        body: await response.json().catch(() => ({})),
    };
}

const FINISHED = ['succeeded', 'failed', 'cancelled', 'timed_out', 'refused'];

function toBase64(data: Uint8Array): string {
    let binary = '';
    for (let i = 0; i < data.length; i += 0x8000) {
        binary += String.fromCharCode(...data.subarray(i, i + 0x8000));
    }

    return btoa(binary);
}

function fromBase64(text: string): Uint8Array {
    const binary = atob(text);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        out[i] = binary.charCodeAt(i);
    }

    return out;
}

function asText(data: Uint8Array): string | null {
    if (data.subarray(0, 8000).includes(0)) {
        return null;
    }
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(data);
    } catch {
        return null;
    }
}

function join(dir: string, name: string): string {
    return dir === '/' ? `/${name}` : `${dir}/${name}`;
}

function parent(path: string): string {
    const cut = path.replace(/\/+$/, '').lastIndexOf('/');

    return cut <= 0 ? '/' : path.slice(0, cut);
}

function baseName(path: string): string {
    return path.slice(path.lastIndexOf('/') + 1);
}

function downloadBytes(name: string, data: Uint8Array): void {
    const url = URL.createObjectURL(new Blob([data as BlobPart]));
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const modifiedFormat = new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
});

function modified(ts: number): string {
    return ts ? modifiedFormat.format(new Date(ts * 1000)) : '';
}

const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)';

/**
 * The browser's state and actions, outside React like the Vue component's
 * refs: the folder and file loads compare against the latest values after an
 * await, and a retry stored before unlocking reads the props of the moment it
 * runs. Writes to a box re-render the component (useSyncExternalStore).
 */
function createFileBrowser(initial: Props) {
    let current = initial;
    let version = 0;
    const listeners = new Set<() => void>();

    function emit(): void {
        version++;
        listeners.forEach((listener) => listener());
    }

    function subscribe(listener: () => void): () => void {
        listeners.add(listener);

        return () => {
            listeners.delete(listener);
        };
    }

    function box<T>(value: T): Box<T> {
        return {
            get value() {
                return value;
            },
            set value(next: T) {
                if (Object.is(value, next)) {
                    return;
                }
                value = next;
                emit();
            },
        };
    }

    function unlockedNow(): boolean {
        const lock = current.consoleLock;

        return lock.twoFactorEnabled && (lock.unlockedUntil ? Date.parse(lock.unlockedUntil) - Date.now() : 0) > 0;
    }

    async function job(op: 'list' | 'read' | 'write' | 'delete', path: string, content?: string): Promise<Record<string, unknown>> {
        const base = workspacePath(`/machines/${current.machineId}/files`);
        const sent = await call('POST', base, { op, path, content });

        if (!sent.ok) {
            throw new FileJobError(describe(sent.status, sent.body), sent.body.code as string | undefined);
        }

        const id = sent.body.jobId as string;
        const started = Date.now();

        while (Date.now() - started < 75_000) {
            const waited = Date.now() - started;
            await new Promise((resolve) => setTimeout(resolve, waited < 4000 ? 150 : waited < 15_000 ? 500 : 1000));
            const status = await call('GET', `${base}/${id}`);
            const state = status.body.state as string | undefined;

            if (!status.ok || !state) {
                throw new FileJobError(status.ok ? trans('Couldn’t check on it. Try again.') : describe(status.status, status.body));
            }
            if (state === 'succeeded') {
                return (status.body.result as Record<string, unknown>) ?? {};
            }
            if (FINISHED.includes(state)) {
                throw new FileJobError(jobReason(status.body.error, trans('The machine couldn’t do that.')));
            }
        }

        throw new FileJobError(trans('The machine didn’t answer in time. Check it’s online and try again.'));
    }

    const pending = box<(() => void) | null>(null);
    const unlockCode = box('');
    const unlockError = box<string | null>(null);
    const unlocking = box(false);
    // Set when a reload after unlocking finishes: the retry runs once the new lock is on screen.
    let retryOnProps = false;

    function needsUnlock(then: () => void): boolean {
        if (unlockedNow()) {
            return false;
        }
        pending.value = then;
        unlockCode.value = '';
        unlockError.value = null;

        return true;
    }

    async function unlock(): Promise<void> {
        if (unlockCode.value.length !== 6 || unlocking.value) {
            return;
        }
        unlocking.value = true;
        unlockError.value = null;

        try {
            const response = await call('POST', workspacePath('/console/unlock'), {
                code: unlockCode.value,
            });
            if (!response.ok) {
                unlockError.value = describe(response.status, response.body);
                unlockCode.value = '';

                return;
            }
            reloadUnlocked();
        } catch (error) {
            unlockError.value = errorMessage(error);
        } finally {
            unlocking.value = false;
        }
    }

    function reloadUnlocked(): void {
        router.reload({
            only: ['consoleLock'],
            onFinish: () => {
                retryOnProps = true;
                emit();
            },
        });
    }

    function setProps(next: Props): void {
        current = next;
        if (retryOnProps) {
            retryOnProps = false;
            const then = pending.value;
            pending.value = null;
            then?.();
        }
    }

    async function lockNow(): Promise<void> {
        await call('POST', workspacePath('/console/lock'));
        router.reload({ only: ['consoleLock'] });
    }

    function handle(error: unknown, retry: () => void): string | null {
        if (error instanceof FileJobError && error.code === 'console_locked') {
            router.reload({ only: ['consoleLock'] });
            pending.value = retry;

            return null;
        }

        return errorMessage(error);
    }

    const dir = box<string | null>(current.places[0]?.path ?? null);
    const entries = box<Entry[]>([]);
    const listError = box<string | null>(null);
    const goTo = box(dir.value ?? '');
    const opening = box<string | null>(null);
    const refreshing = box(false);
    const seen = new Map<string, Entry[]>();
    let wanted: string | null = null;
    // Bumped by every folder or file someone opens, so an answer that arrives
    // after they've clicked something else is dropped instead of shown.
    let choice = 0;

    function showFolder(path: string, found: Entry[], error: string | null = null): void {
        dir.value = path;
        goTo.value = path;
        entries.value = found;
        listError.value = error;
    }

    async function list(path: string): Promise<void> {
        // Refreshing the folder you're in (after an upload, say) isn't a new
        // choice: a file opening from it still opens.
        if (path !== dir.value) {
            choice++;
        }
        wanted = path;
        const cached = seen.get(path);

        if (cached) {
            showFolder(path, cached);
            opening.value = null;
            refreshing.value = true;
        } else {
            opening.value = path;
        }

        try {
            const result = await job('list', path);
            const found = (result.entries as Entry[]) ?? [];
            seen.set(path, found);
            if (wanted === path) {
                showFolder(path, found);
            }
        } catch (error) {
            seen.delete(path);
            if (wanted === path) {
                const message = handle(error, () => list(path));
                if (message) {
                    showFolder(path, [], message);
                }
            }
        } finally {
            if (wanted === path) {
                opening.value = null;
                refreshing.value = false;
            }
        }
    }

    function go(): void {
        const path = goTo.value.trim();
        if (path.startsWith('/')) {
            closeFile();
            void list(path.length > 1 ? path.replace(/\/+$/, '') : path);
        }
    }

    function choose(entry: Entry): void {
        if (!dir.value) {
            return;
        }
        const path = join(dir.value, entry.name);
        if (entry.kind === 'directory') {
            void list(path);
        } else if (entry.kind === 'symlink') {
            void openLink(path, entry);
        } else if (entry.kind === 'file') {
            void openFile(path, entry.size);
        }
    }

    async function openLink(path: string, entry: Entry): Promise<void> {
        const ticket = ++choice;
        let folder = true;
        try {
            await job('list', path);
        } catch {
            folder = false;
        }
        if (ticket !== choice) {
            return;
        }
        void (folder ? list(path) : openFile(path, entry.size));
    }

    const file = box<OpenFile | null>(null);
    const text = box('');
    const reading = box<string | null>(null);
    const fileError = box<string | null>(null);
    const saving = box(false);

    const changed = {
        get value() {
            return file.value?.original !== null && text.value !== file.value?.original;
        },
    };
    const savedSize = {
        get value() {
            return new TextEncoder().encode(text.value).length;
        },
    };

    async function openFile(path: string, size: number): Promise<void> {
        if (size > current.maxRead) {
            toast.error(
                trans(':baseName is :bytesValue. Files over :bytes2 can’t be opened from the panel yet.', {
                    baseName: String(baseName(path)),
                    bytesValue: String(bytes(size)),
                    bytes2: String(bytes(current.maxRead)),
                }),
            );

            return;
        }
        if (needsUnlock(() => openFile(path, size))) {
            return;
        }

        const ticket = ++choice;
        // Another folder still loading was left behind: don't let it open later.
        // (A refresh of this one carries on.)
        if (wanted !== dir.value) {
            wanted = null;
            opening.value = null;
        }
        reading.value = path;
        fileError.value = null;

        try {
            const result = await job('read', path);
            if (ticket !== choice) {
                return;
            }
            const data = fromBase64((result.content_b64 as string) ?? '');
            const original = asText(data);
            file.value = { path, bytes: data, original };
            text.value = original ?? '';
        } catch (error) {
            if (ticket !== choice) {
                return;
            }
            const message = handle(error, () => openFile(path, size));
            if (message) {
                toast.error(message);
            }
        } finally {
            if (ticket === choice || reading.value === path) {
                reading.value = null;
            }
        }
    }

    function closeFile(): void {
        file.value = null;
        text.value = '';
        fileError.value = null;
    }

    const save = createFileBrowserSave({
        text,
        file,
        changed,
        saving,
        fileError,
        savedSize,
        props: {
            get maxWrite() {
                return current.maxWrite;
            },
        },
        needsUnlock,
        toBase64,
        job,
        toast,
        trans,
        baseName,
        bytes,
        dir,
        list,
        handle,
    });

    function saveKey(event: KeyboardEvent<HTMLTextAreaElement>): void {
        if ((event.metaKey || event.ctrlKey) && event.key === 's') {
            event.preventDefault();
            void save();
        }
    }

    function downloadOpen(): void {
        if (file.value) {
            const data = changed.value ? new TextEncoder().encode(text.value) : file.value.bytes;
            downloadBytes(baseName(file.value.path), data);
        }
    }

    async function download(entry: Entry): Promise<void> {
        if (!dir.value) {
            return;
        }
        const path = join(dir.value, entry.name);
        if (entry.size > current.maxRead) {
            toast.error(
                trans(':name is :bytesValue. Files over :bytes2 can’t be downloaded from the panel yet.', {
                    name: String(entry.name),
                    bytesValue: String(bytes(entry.size)),
                    bytes2: String(bytes(current.maxRead)),
                }),
            );

            return;
        }
        if (needsUnlock(() => download(entry))) {
            return;
        }

        reading.value = path;
        try {
            const result = await job('read', path);
            downloadBytes(entry.name, fromBase64((result.content_b64 as string) ?? ''));
        } catch (error) {
            const message = handle(error, () => download(entry));
            if (message) {
                toast.error(message);
            }
        } finally {
            reading.value = null;
        }
    }

    let picker: HTMLInputElement | null = null;
    const uploading = box(false);

    function pick(): void {
        if (!needsUnlock(() => pick())) {
            picker?.click();
        }
    }

    const confirming = box<Confirm | null>(null);
    const confirmBusy = box(false);

    async function picked(input: HTMLInputElement): Promise<void> {
        const chosen = input.files?.[0];
        input.value = '';
        if (!chosen || !dir.value) {
            return;
        }
        if (chosen.size > current.maxWrite) {
            toast.error(
                trans(':name is :bytesValue. Files over :bytes2 can’t be uploaded from the panel yet.', {
                    name: String(chosen.name),
                    bytesValue: String(bytes(chosen.size)),
                    bytes2: String(bytes(current.maxWrite)),
                }),
            );

            return;
        }

        const target = join(dir.value, chosen.name);
        const data = new Uint8Array(await chosen.arrayBuffer());
        const send = () => upload(target, data);

        if (entries.value.some((e) => e.name === chosen.name)) {
            confirming.value = {
                title: trans('Replace :name?', { name: String(chosen.name) }),
                body: trans('There’s already a :name here. The old one is kept beside it as a backup.', { name: String(chosen.name) }),
                label: trans('Replace'),
                busyLabel: trans('Replacing…'),
                danger: false,
                run: send,
            };
        } else {
            await send();
        }
    }

    async function upload(path: string, data: Uint8Array): Promise<void> {
        uploading.value = true;
        try {
            await job('write', path, toBase64(data));
            toast.success(trans('Uploaded :baseName.', { baseName: String(baseName(path)) }));
            if (dir.value) {
                void list(dir.value);
            }
        } catch (error) {
            const message = handle(error, () => upload(path, data));
            if (message) {
                toast.error(message);
            }
        } finally {
            uploading.value = false;
        }
    }

    function setConfirmOpen(open: boolean): void {
        if (!open && !confirmBusy.value) {
            confirming.value = null;
        }
    }

    async function confirmRun(): Promise<void> {
        if (!confirming.value) {
            return;
        }
        confirmBusy.value = true;
        try {
            await confirming.value.run();
        } finally {
            confirmBusy.value = false;
            confirming.value = null;
        }
    }

    function askDelete(entry: Entry): void {
        if (!dir.value || needsUnlock(() => askDelete(entry))) {
            return;
        }
        const path = join(dir.value, entry.name);
        const folder = entry.kind === 'directory';

        confirming.value = {
            title: trans('Delete :name?', { name: String(entry.name) }),
            body: folder
                ? trans('Only an empty folder can be deleted. This can’t be undone.')
                : trans('It’s deleted from the machine straight away, with no backup. This can’t be undone.'),
            label: trans('Delete'),
            busyLabel: trans('Deleting…'),
            danger: true,
            run: async () => {
                try {
                    await job('delete', path);
                    toast.success(trans('Deleted :name.', { name: String(entry.name) }));
                    if (file.value?.path === path) {
                        closeFile();
                    }
                    if (dir.value) {
                        void list(dir.value);
                    }
                } catch (error) {
                    const message = handle(error, () => askDelete(entry));
                    if (message) {
                        toast.error(message);
                    }
                }
            },
        };
    }

    // onMounted: list the first folder (once, though StrictMode mounts twice).
    let wasMounted = false;
    function mounted(): void {
        if (wasMounted) {
            return;
        }
        wasMounted = true;
        if (current.available && dir.value) {
            void list(dir.value);
        }
    }

    // watch(available)
    function availableChanged(now: boolean): void {
        if (now && dir.value && entries.value.length === 0) {
            void list(dir.value);
        }
    }

    function setPicker(el: HTMLInputElement | null): void {
        picker = el;
    }

    return {
        subscribe,
        version: () => version,
        setProps,
        mounted,
        availableChanged,
        pending,
        unlockCode,
        unlockError,
        unlocking,
        unlock,
        reloadUnlocked,
        lockNow,
        dir,
        entries,
        listError,
        goTo,
        opening,
        refreshing,
        list,
        go,
        choose,
        file,
        text,
        reading,
        fileError,
        saving,
        changed,
        savedSize,
        closeFile,
        save,
        saveKey,
        downloadOpen,
        download,
        uploading,
        pick,
        picked,
        setPicker,
        confirming,
        confirmBusy,
        setConfirmOpen,
        confirmRun,
        askDelete,
    };
}

/** Date.now(), ticking each second in the browser; null on the server and the first render. */
let clockNow = 0;
let clockTimer: ReturnType<typeof setInterval> | undefined;
const clockListeners = new Set<() => void>();

function subscribeClock(listener: () => void): () => void {
    clockListeners.add(listener);
    if (!clockTimer) {
        clockNow = Date.now();
        clockTimer = setInterval(() => {
            clockNow = Date.now();
            clockListeners.forEach((l) => l());
        }, 1000);
    }

    return () => {
        clockListeners.delete(listener);
        if (clockListeners.size === 0) {
            clearInterval(clockTimer);
            clockTimer = undefined;
        }
    };
}

function useNow(): number | null {
    return useSyncExternalStore(
        subscribeClock,
        () => (clockTimer ? clockNow : null),
        () => null,
    );
}

/** Write a box from an event handler. */
function assign<T>(target: Box<T>, value: T): void {
    target.value = value;
}

export default function FileBrowser(props: Props) {
    const { places, consoleLock, available, emptyHint } = props;

    const [fb] = useState(() => createFileBrowser(props));
    useSyncExternalStore(fb.subscribe, fb.version, fb.version);
    useLayoutEffect(() => {
        fb.setProps(props);
    });
    useEffect(() => {
        fb.mounted();
    }, [fb]);
    useWatch(available, (isAvailable) => fb.availableChanged(isAvailable));

    const now = useNow();
    const unlockedMs = consoleLock.unlockedUntil && now !== null ? Date.parse(consoleLock.unlockedUntil) - now : 0;
    const unlocked = consoleLock.twoFactorEnabled && unlockedMs > 0;
    const total = Math.max(0, Math.floor(unlockedMs / 1000));
    const countdown = `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;

    const {
        pending,
        unlockCode,
        unlockError,
        unlocking,
        unlock,
        reloadUnlocked,
        lockNow,
        dir,
        entries,
        listError,
        goTo,
        opening,
        refreshing,
        list,
        go,
        choose,
        file,
        text,
        reading,
        fileError,
        saving,
        changed,
        savedSize,
        closeFile,
        save,
        saveKey,
        downloadOpen,
        download,
        uploading,
        pick,
        picked,
        setPicker,
        confirming,
        confirmBusy,
        setConfirmOpen,
        confirmRun,
        askDelete,
    } = fb;

    const crumbs = (() => {
        if (!dir.value) {
            return [];
        }
        const parts = dir.value.split('/').filter(Boolean);

        return parts.map((name, i) => ({
            name,
            path: `/${parts.slice(0, i + 1).join('/')}`,
        }));
    })();

    const place = places.find((p) => dir.value === p.path || dir.value?.startsWith(`${p.path}/`));

    const open = file.value;
    const confirm = confirming.value;

    return (
        <div className="flex flex-col gap-3">
            {places.length === 0 && !dir.value ? (
                <div className="ds-tile flex flex-col items-center gap-2 px-6 py-14 text-center">
                    <h2 className="text-base font-semibold">{trans('No files to show yet')}</h2>
                    <p className="max-w-md text-[13px]/5 text-(--ds-text-muted)">{emptyHint}</p>
                </div>
            ) : pending.value ? (
                <div className="ds-tile flex flex-col items-center gap-4 px-6 py-10 text-center">
                    <span className="ds-icon-chip size-12! rounded-xl!" aria-hidden="true">
                        <ShieldCheck className="size-5" strokeWidth={2} />
                    </span>
                    {!consoleLock.twoFactorEnabled ? (
                        <>
                            <div className="flex max-w-md flex-col gap-1.5">
                                <h2 className="text-base font-semibold">{' ' + trans('Files need two-factor authentication') + ' '}</h2>
                                <p className="text-[13px]/5 text-(--ds-text-muted)">
                                    {' ' +
                                        trans(
                                            'Files can hold passwords and keys, and changing them changes the machine, so a password alone isn’t enough. Turn on two-factor for your account, then come back.',
                                        ) +
                                        ' '}
                                </p>
                            </div>
                            <div className="flex gap-2">
                                <AppButton size="sm" onClick={() => assign(pending, null)}>
                                    {' ' + trans('Back') + ' '}
                                </AppButton>
                                <AppButton variant="primary" size="sm" href={securityEdit()}>
                                    {' ' + trans('Set up two-factor') + ' '}
                                </AppButton>
                            </div>
                        </>
                    ) : (
                        <form
                            className="flex flex-col items-center gap-4"
                            onSubmit={(e) => {
                                e.preventDefault();
                                void unlock();
                            }}
                        >
                            <div className="flex max-w-md flex-col gap-1.5">
                                <h2 className="text-base font-semibold">{' ' + trans('Unlock to open and change files') + ' '}</h2>
                                <p className="text-[13px]/5 text-(--ds-text-muted)">
                                    {' ' +
                                        (consoleLock.authenticator
                                            ? trans('Enter the 6-digit code from your authenticator app. Files and the console stay unlocked for :minutes minutes on this device.', {
                                                  minutes: String(consoleLock.minutes ?? ''),
                                              })
                                            : trans('Confirm it’s you with your passkey. Files and the console stay unlocked for :minutes minutes on this device.', {
                                                  minutes: String(consoleLock.minutes ?? ''),
                                              })) +
                                        ' '}
                                </p>
                            </div>
                            {consoleLock.authenticator ? (
                                <>
                                    <InputOTP
                                        value={unlockCode.value}
                                        onChange={(value: string) => assign(unlockCode, value)}
                                        maxLength={6}
                                        disabled={unlocking.value}
                                        autoFocus
                                        onComplete={() => void unlock()}
                                    >
                                        <InputOTPGroup>
                                            {[1, 2, 3, 4, 5, 6].map((index) => (
                                                <InputOTPSlot key={index} index={index - 1} />
                                            ))}
                                        </InputOTPGroup>
                                    </InputOTP>
                                    <InputError message={unlockError.value ?? undefined} />
                                </>
                            ) : null}
                            {consoleLock.passkey ? <ConsolePasskeyUnlock primary={!consoleLock.authenticator} onUnlocked={reloadUnlocked} /> : null}
                            <div className="flex gap-2">
                                <AppButton onClick={() => assign(pending, null)}>{trans('Cancel')}</AppButton>
                                {consoleLock.authenticator ? (
                                    <SubmitButton label={trans('Unlock')} busyLabel={trans('Checking…')} processing={unlocking.value} disabled={unlockCode.value.length !== 6} />
                                ) : null}
                            </div>
                        </form>
                    )}
                </div>
            ) : (
                <>
                    {unlocked ? (
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[10px] border border-(--ds-border) bg-(--ds-field)/50 px-3.5 py-2">
                            <ShieldCheck className="size-4 shrink-0 text-(--ds-green)" strokeWidth={2} aria-hidden="true" />
                            <p className="text-[13px]/5">
                                {' ' + trans('Unlocked with two-factor')}{' '}
                                <span className="text-(--ds-text-muted)">
                                    {trans('· locks in')} <span className="font-ui-mono tabular-nums">{countdown}</span>
                                </span>
                            </p>
                            <AppButton size="xs" variant="quiet" className="ml-auto" onClick={() => void lockNow()}>
                                <Lock className="size-3.5" strokeWidth={1.75} />
                                {trans('Lock now') + ' '}
                            </AppButton>
                        </div>
                    ) : null}

                    <div className="flex flex-wrap items-center gap-2">
                        {places.length > 1 ? (
                            <div className="ds-segments max-w-full overflow-x-auto" role="group" aria-label={trans('Folders')}>
                                {places.map((option) => (
                                    <button
                                        key={option.path}
                                        type="button"
                                        className="cursor-pointer"
                                        aria-pressed={place?.path === option.path}
                                        title={option.path}
                                        onClick={() => {
                                            closeFile();
                                            void list(option.path);
                                        }}
                                    >
                                        {option.label}
                                    </button>
                                ))}
                            </div>
                        ) : null}
                        <form
                            className="flex min-w-60 grow items-center gap-2"
                            onSubmit={(e) => {
                                e.preventDefault();
                                go();
                            }}
                        >
                            <label className="sr-only" htmlFor="file-path">
                                {trans('Path')}
                            </label>
                            <input
                                id="file-path"
                                value={goTo.value}
                                onChange={(e) => assign(goTo, e.target.value)}
                                type="text"
                                autoComplete="off"
                                spellCheck="false"
                                placeholder={trans('/path/to/folder')}
                                className="h-8 min-w-0 grow rounded-md border border-input bg-transparent px-2.5 font-ui-mono text-xs text-(--ds-text) outline-none placeholder:text-(--ds-text-faint) focus:border-ring focus:ring-[3px] focus:ring-ring/50 dark:bg-input/30"
                            />
                            <AppButton type="submit" size="sm" disabled={!available}>
                                {trans('Go')}
                            </AppButton>
                        </form>
                    </div>

                    {!available ? (
                        <p className="ds-tile p-5 text-[13px]/5 text-(--ds-text-muted)">
                            {' ' + trans('The machine needs to be online, and you need permission to manage machines, to browse its files.') + ' '}
                        </p>
                    ) : open ? (
                        <div className="flex flex-col gap-3">
                            <div className="flex flex-wrap items-center gap-2">
                                <AppButton size="sm" variant="quiet" onClick={closeFile}>
                                    <ArrowLeft className="size-3.5" strokeWidth={1.75} />
                                    {trans('Back') + ' '}
                                </AppButton>
                                <span className="min-w-0 grow truncate font-ui-mono text-xs text-(--ds-text-secondary)" title={open.path}>
                                    {open.path}
                                </span>
                                <span className="text-xs text-(--ds-text-muted)">{bytes(open.original === null ? open.bytes.length : savedSize.value)}</span>
                                <AppButton size="sm" onClick={downloadOpen}>
                                    <Download className="size-3.5" strokeWidth={1.75} />
                                    {trans('Download') + ' '}
                                </AppButton>
                                {open.original !== null ? (
                                    <AppButton variant="primary" size="sm" disabled={!changed.value || saving.value} onClick={() => void save()}>
                                        {saving.value ? <LoaderCircle className="size-3.5 animate-spin" strokeWidth={2} /> : null}
                                        {saving.value ? trans('Saving…') : trans('Save')}
                                    </AppButton>
                                ) : null}
                            </div>
                            {open.original !== null ? (
                                <textarea
                                    value={text.value}
                                    onChange={(e) => assign(text, e.target.value)}
                                    spellCheck="false"
                                    autoComplete="off"
                                    wrap="off"
                                    aria-label="File contents"
                                    className="ds-tile h-[60vh] w-full resize-y bg-(--ds-code)! px-4 py-3 font-ui-mono text-xs/5 text-(--ds-text) outline-none focus:border-ring"
                                    onKeyDown={saveKey}
                                />
                            ) : (
                                <p className="ds-tile p-5 text-[13px]/5 text-(--ds-text-muted)">
                                    {' ' + trans('This isn’t a text file, so it can’t be shown here. Download it to open it on your computer.') + ' '}
                                </p>
                            )}
                            <InputError message={fileError.value ?? undefined} />
                            {open.original !== null ? (
                                <p className="text-xs text-(--ds-text-muted)">
                                    {' ' +
                                        trans(
                                            'Saving replaces the file on the machine and keeps the old version beside it. Services read most settings when they start, so restart the service after changing them.',
                                        ) +
                                        ' '}
                                </p>
                            ) : null}
                        </div>
                    ) : (
                        <div className="flex flex-col gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                                <nav aria-label={trans('Folder')} className="flex min-w-0 grow flex-wrap items-center font-ui-mono text-xs">
                                    <button
                                        type="button"
                                        className={cn('cursor-pointer rounded px-1 py-0.5 text-(--ds-text-muted) hover:text-(--ds-text)', focusRing)}
                                        onClick={() => void list('/')}
                                    >
                                        /
                                    </button>
                                    {crumbs.map((crumb, i) => (
                                        <Fragment key={crumb.path}>
                                            <button
                                                type="button"
                                                className={cn(
                                                    'cursor-pointer rounded px-1 py-0.5 hover:text-(--ds-text)',
                                                    focusRing,
                                                    i === crumbs.length - 1 ? 'text-(--ds-text)' : 'text-(--ds-text-muted)',
                                                )}
                                                onClick={() => void list(crumb.path)}
                                            >
                                                {crumb.name}
                                            </button>
                                            {i < crumbs.length - 1 ? <span className="text-(--ds-text-faint)">/</span> : null}
                                        </Fragment>
                                    ))}
                                </nav>
                                <AppButton
                                    size="sm"
                                    variant="quiet"
                                    disabled={!dir.value || refreshing.value || opening.value !== null}
                                    aria-label={trans('Refresh')}
                                    title={trans('Refresh')}
                                    onClick={() => {
                                        if (dir.value) {
                                            void list(dir.value);
                                        }
                                    }}
                                >
                                    <RefreshCw className={cn('size-3.5', (refreshing.value || opening.value) && 'animate-spin')} strokeWidth={1.75} />
                                </AppButton>
                                <AppButton size="sm" disabled={!dir.value || uploading.value} onClick={pick}>
                                    {uploading.value ? <LoaderCircle className="size-3.5 animate-spin" strokeWidth={2} /> : <Upload className="size-3.5" strokeWidth={1.75} />}
                                    {trans('Upload') + ' '}
                                </AppButton>
                                <input ref={setPicker} type="file" className="hidden" onChange={(e) => void picked(e.target)} />
                            </div>

                            <div
                                className={cn('ds-tile divide-y-2 divide-black/5 transition-opacity duration-150 dark:divide-black/30', opening.value && 'opacity-60')}
                                aria-busy={opening.value !== null || refreshing.value || undefined}
                            >
                                {dir.value && dir.value !== '/' ? (
                                    <div className="flex items-center px-4 py-2">
                                        <button
                                            type="button"
                                            className={cn('flex cursor-pointer items-center gap-2 rounded text-sm text-(--ds-text-muted) hover:text-(--ds-text)', focusRing)}
                                            onClick={() => void list(parent(dir.value as string))}
                                        >
                                            {opening.value === parent(dir.value) ? (
                                                <LoaderCircle className="size-4 animate-spin" strokeWidth={2} />
                                            ) : (
                                                <Folder className="size-4" strokeWidth={1.75} />
                                            )}
                                            ..
                                        </button>
                                    </div>
                                ) : null}
                                {listError.value ? (
                                    <p className="px-4 py-5 text-[13px]/5 text-(--ds-red)">{listError.value}</p>
                                ) : opening.value && entries.value.length === 0 ? (
                                    <p className="flex items-center gap-2 px-4 py-5 text-[13px]/5 text-(--ds-text-muted)">
                                        <LoaderCircle className="size-4 animate-spin" strokeWidth={2} />
                                        {trans('Asking the machine…') + ' '}
                                    </p>
                                ) : entries.value.length === 0 ? (
                                    <p className="px-4 py-5 text-[13px]/5 text-(--ds-text-muted)">{' ' + trans('This folder is empty.') + ' '}</p>
                                ) : (
                                    entries.value.map((entry) => (
                                        <div key={entry.name} className="group flex items-center gap-3 px-4 py-2 text-sm">
                                            <button
                                                type="button"
                                                className={cn(
                                                    'flex min-w-0 grow cursor-pointer items-center gap-2 rounded text-left',
                                                    focusRing,
                                                    entry.kind === 'other' && 'cursor-default text-(--ds-text-muted)',
                                                )}
                                                disabled={entry.kind === 'other'}
                                                onClick={() => choose(entry)}
                                            >
                                                {dir.value && [reading.value, opening.value].includes(join(dir.value, entry.name)) ? (
                                                    <LoaderCircle className="size-4 shrink-0 animate-spin text-(--ds-text-muted)" strokeWidth={2} />
                                                ) : entry.kind === 'directory' ? (
                                                    <Folder className="size-4 shrink-0 text-(--ds-blue)" strokeWidth={1.75} />
                                                ) : entry.kind === 'symlink' ? (
                                                    <FileSymlink className="size-4 shrink-0 text-(--ds-text-muted)" strokeWidth={1.75} />
                                                ) : (
                                                    <FileIcon className="size-4 shrink-0 text-(--ds-text-muted)" strokeWidth={1.75} />
                                                )}
                                                <span className="truncate font-ui-mono text-[13px]">{entry.name}</span>
                                                {entry.symlink_target ? <span className="truncate text-xs text-(--ds-text-faint)">→ {entry.symlink_target}</span> : null}
                                            </button>
                                            <span className="hidden shrink-0 text-xs text-(--ds-text-muted) sm:inline">{modified(entry.modified_ts)}</span>
                                            <span className="w-16 shrink-0 text-right text-xs text-(--ds-text-muted) tabular-nums">{entry.kind === 'directory' ? '' : bytes(entry.size)}</span>
                                            <div className="flex shrink-0 gap-0.5 sm:opacity-0 sm:group-focus-within:opacity-100 sm:group-hover:opacity-100">
                                                {entry.kind === 'file' ? (
                                                    <AppButton
                                                        size="xs"
                                                        variant="quiet"
                                                        className="px-1.5!"
                                                        aria-label={trans('Download :name', {
                                                            name: String(entry.name),
                                                        })}
                                                        title={trans('Download')}
                                                        onClick={() => void download(entry)}
                                                    >
                                                        <Download className="size-3.5" strokeWidth={1.75} />
                                                    </AppButton>
                                                ) : null}
                                                {entry.kind !== 'other' ? (
                                                    <AppButton
                                                        size="xs"
                                                        variant="danger"
                                                        className="px-1.5!"
                                                        aria-label={trans('Delete :name', {
                                                            name: String(entry.name),
                                                        })}
                                                        title={trans('Delete')}
                                                        onClick={() => askDelete(entry)}
                                                    >
                                                        <Trash2 className="size-3.5" strokeWidth={1.75} />
                                                    </AppButton>
                                                ) : null}
                                            </div>
                                        </div>
                                    ))
                                )}
                            </div>
                            <p className="text-xs text-(--ds-text-muted)">
                                {' ' +
                                    trans(
                                        'ServerOS can only reach the folders of services it runs or has adopted. Opening, saving and deleting files need two-factor; saves and deletes go in the activity log.',
                                    ) +
                                    ' '}
                            </p>
                        </div>
                    )}
                </>
            )}

            <Dialog open={confirm !== null} onOpenChange={setConfirmOpen}>
                <DialogContent className="workspace-panel ds-modal font-ui text-foreground sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>{confirm?.title}</DialogTitle>
                        <DialogDescription>{confirm?.body}</DialogDescription>
                    </DialogHeader>
                    <form
                        className="flex justify-end gap-2"
                        onSubmit={(e) => {
                            e.preventDefault();
                            void confirmRun();
                        }}
                    >
                        <AppButton disabled={confirmBusy.value} onClick={() => assign(confirming, null)}>
                            {trans('Cancel')}
                        </AppButton>
                        {(confirm?.danger ?? true) ? (
                            <DangerButton label={confirm?.label ?? trans('Delete')} busyLabel={confirm?.busyLabel} processing={confirmBusy.value} />
                        ) : (
                            <SubmitButton label={confirm?.label ?? ''} busyLabel={confirm?.busyLabel} processing={confirmBusy.value} />
                        )}
                    </form>
                </DialogContent>
            </Dialog>
        </div>
    );
}
