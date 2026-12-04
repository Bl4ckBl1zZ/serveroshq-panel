/** resources/js/components/machines/file-browser-save.js */

/** A mutable value, like a Vue ref: FileBrowser passes boxes backed by React state. */
export type Box<T> = { value: T };
export type ReadonlyBox<T> = { readonly value: T };

export type FileBrowserOpenFile = {
    path: string;
    bytes: Uint8Array;
    original: string | null;
};

export type FileBrowserSaveDependencies = {
    text: Box<string>;
    file: Box<FileBrowserOpenFile | null>;
    changed: ReadonlyBox<boolean>;
    saving: Box<boolean>;
    fileError: Box<string | null>;
    savedSize: ReadonlyBox<number>;
    props: { maxWrite: number };
    needsUnlock: (then: () => void) => boolean;
    toBase64: (data: Uint8Array) => string;
    job: (op: 'write', path: string, content: string) => Promise<Record<string, unknown>>;
    toast: { success: (message: string) => unknown };
    trans: (key: string, replacements?: Record<string, string>) => string;
    baseName: (path: string) => string;
    bytes: (size: number) => string;
    dir: ReadonlyBox<string | null>;
    list: (path: string) => unknown;
    handle: (error: unknown, retry: () => void) => string | null;
};

export function createFileBrowserSave({
    text,
    file,
    changed,
    saving,
    fileError,
    savedSize,
    props,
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
}: FileBrowserSaveDependencies): () => Promise<void> {
    return async function save(): Promise<void> {
        const open = file.value;
        if (!open || !changed.value || saving.value) {
            return;
        }
        if (savedSize.value > props.maxWrite) {
            fileError.value = trans('Files over :bytes can’t be saved from the panel yet.', { bytes: String(bytes(props.maxWrite)) });

            return;
        }
        if (needsUnlock(() => save())) {
            return;
        }

        saving.value = true;
        fileError.value = null;
        const submitted = text.value;
        const data = new TextEncoder().encode(submitted);

        try {
            const result = await job('write', open.path, toBase64(data));
            if (file.value === open) {
                file.value = {
                    path: open.path,
                    bytes: data,
                    original: submitted,
                };
            }
            toast.success(
                result.backup
                    ? trans('Saved. The old version is kept beside it as :baseName.', { baseName: String(baseName(result.backup as string)) })
                    : trans('Saved.'),
            );
            if (dir.value) {
                void list(dir.value);
            }
        } catch (error) {
            fileError.value = handle(error, () => save());
        } finally {
            saving.value = false;
        }
    };
}
