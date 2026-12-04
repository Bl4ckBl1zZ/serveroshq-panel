/**
 * resources/js/components/ExtensionSlot.vue: renders a package's parts for a
 * named slot. `parts` is what `packageModules(kind)` returns (path -> component),
 * as Vue read it from import.meta.glob; empty in this repo.
 */
import type { ComponentType } from 'react';

const SLOT_FILE = /\/resources\/js\/slots\/(.+)\/([^/]+)\.(vue|tsx)$/;

export default function ExtensionSlot({ name, parts, ...attrs }: { name: string; parts: Record<string, ComponentType<Record<string, unknown>>>; [attr: string]: unknown }) {
    const found = Object.entries(parts)
        .map(([path, component]) => {
            const match = SLOT_FILE.exec(path);

            return match?.[1] === name ? { key: path, file: match[2], component } : null;
        })
        .filter((part) => part !== null)
        .sort((a, b) => a.file.localeCompare(b.file));

    return (
        <>
            {found.map(({ key, component: Part }) => (
                <Part key={key} {...attrs} />
            ))}
        </>
    );
}
