/**
 * The cases of tests/js/file-browser-save.test.mjs, run against the React
 * port's save routine. `file-browser-save.test.ts` runs each as its own test;
 * `tests/Unit/FileBrowserSave.test.ts` (the Pest file that ran the node test
 * file) runs them all.
 */
import assert from 'node:assert/strict';
import { createFileBrowserSave } from '@/ui/components/machines/file-browser-save';
import type { Box, FileBrowserOpenFile } from '@/ui/components/machines/file-browser-save';

// Exercise the same save routine used by the component without a running panel or daemon.

function editor() {
    const text: Box<string> = { value: 'version B' };
    const file: Box<FileBrowserOpenFile | null> = {
        value: {
            path: '/app/example.txt',
            bytes: new TextEncoder().encode('version A'),
            original: 'version A',
        },
    };
    const changed = {
        get value() {
            return file.value?.original !== null && text.value !== file.value?.original;
        },
    };
    const saving: Box<boolean> = { value: false };
    const fileError: Box<string | null> = { value: null };
    const savedSize = {
        get value() {
            return new TextEncoder().encode(text.value).length;
        },
    };
    let resolve: (value: Record<string, unknown>) => void = () => {};
    let reject: (error: unknown) => void = () => {};
    let written: string | undefined;
    const job = (_op: 'write', _path: string, content: string) => {
        written = Buffer.from(content, 'base64').toString('utf8');
        return new Promise<Record<string, unknown>>((yes, no) => {
            resolve = yes;
            reject = no;
        });
    };
    const save = createFileBrowserSave({
        text,
        file,
        changed,
        saving,
        fileError,
        savedSize,
        props: { maxWrite: 10000 },
        needsUnlock: () => false,
        toBase64: (data) => Buffer.from(data).toString('base64'),
        job,
        toast: { success() {} },
        trans: (message) => message,
        baseName: (path) => path.split('/').pop() ?? '',
        bytes: (size) => String(size),
        dir: { value: null },
        list() {},
        handle: (error) => (error as Error).message,
    });
    return {
        text,
        file,
        changed,
        saving,
        fileError,
        save,
        complete: () => resolve({}),
        fail: () => reject(new Error('Write failed')),
        get written() {
            return written;
        },
    };
}

export const fileBrowserSaveScenarios: [string, () => Promise<void>][] = [
    [
        'edits made during a save remain dirty and can be saved again',
        async () => {
            const e = editor();
            const first = e.save();
            e.text.value = 'version C';
            e.complete();
            await first;
            assert.equal(e.written, 'version B');
            assert.equal(e.file.value?.original, 'version B');
            assert.equal(new TextDecoder().decode(e.file.value?.bytes), 'version B');
            assert.equal(e.text.value, 'version C');
            assert.equal(e.changed.value, true);
            assert.equal(e.saving.value, false);
            const second = e.save();
            e.complete();
            await second;
            assert.equal(e.written, 'version C');
            assert.equal(e.changed.value, false);
        },
    ],
    [
        'a save with no later edits clears the dirty state',
        async () => {
            const e = editor();
            const pending = e.save();
            e.complete();
            await pending;
            assert.equal(e.file.value?.original, 'version B');
            assert.equal(e.changed.value, false);
            assert.equal(e.saving.value, false);
        },
    ],
    [
        'a completed save does not reopen a file that was closed',
        async () => {
            const e = editor();
            const pending = e.save();
            e.file.value = null;
            e.text.value = '';
            e.complete();
            await pending;
            assert.equal(e.file.value, null);
            assert.equal(e.text.value, '');
        },
    ],
    [
        'a completed save does not overwrite another open file',
        async () => {
            const e = editor();
            const pending = e.save();
            const other = {
                path: '/app/other.txt',
                original: 'other',
                bytes: new Uint8Array(),
            };
            e.file.value = other;
            e.text.value = 'other edit';
            e.complete();
            await pending;
            assert.equal(e.file.value, other);
            assert.equal(e.text.value, 'other edit');
        },
    ],
    [
        'reopening the same path is a new editor session',
        async () => {
            const e = editor();
            const pending = e.save();
            const reopened = { ...(e.file.value as FileBrowserOpenFile) };
            e.file.value = reopened;
            e.text.value = 'new session edit';
            e.complete();
            await pending;
            assert.equal(e.file.value, reopened);
            assert.equal(e.text.value, 'new session edit');
        },
    ],
    [
        'a failed save keeps the original baseline and later edits',
        async () => {
            const e = editor();
            const pending = e.save();
            e.text.value = 'version C';
            e.fail();
            await pending;
            assert.equal(e.file.value?.original, 'version A');
            assert.equal(e.text.value, 'version C');
            assert.equal(e.changed.value, true);
            assert.equal(e.fileError.value, 'Write failed');
            assert.equal(e.saving.value, false);
        },
    ],
];
