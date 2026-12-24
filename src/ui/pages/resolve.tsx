/**
 * resources/js/lib/pages.ts resolvePanelPage(): page name -> React component, from the
 * panel's pages or a package's (`packagePage()`, see `@/ui/extensions`); the panel's wins.
 * Pages that aren't ported yet render NotPorted (their name and props).
 */
import type { ResolvedComponent } from '@inertiajs/react';
import { packagePage } from '@/ui/extensions';
import { loadInBackground } from '@/ui/lib/backgroundLoad';
import { pages } from './index';

type PageComponent = ResolvedComponent;

function NotPorted(props: Record<string, unknown>) {
    const { component } = (props.__page ?? {}) as { component?: string };
    return (
        <main className="mx-auto max-w-3xl p-6">
            <p className="text-sm">This page is not ported yet{component ? `: ${component}` : ''}.</p>
            <pre className="mt-4 overflow-auto rounded bg-neutral-100 p-4 text-xs dark:bg-neutral-900">{JSON.stringify(props, null, 2)}</pre>
        </main>
    );
}

const loaded = new Map<string, Promise<PageComponent>>();

/** One cached promise per page (React `use()` needs a stable one). */
export function loadPage(name: string): Promise<PageComponent> {
    let p = loaded.get(name);
    if (!p) {
        const loader = pages[name] ?? packagePage(name);
        p = loader ? loader().then((m) => m.default as unknown as PageComponent) : Promise.resolve(notPortedFor(name));
        loaded.set(name, p);
        // A failed chunk load is not kept, so the next visit tries again.
        const pending = p;
        pending.catch(() => {
            if (loaded.get(name) === pending) loaded.delete(name);
        });
    }
    return p;
}

const WORKSPACE_CORE_PAGES = ['workspace/Home', 'workspace/Projects', 'workspace/Machines', 'workspace/Services', 'workspace/Monitors'];

let workspacePreloadScheduled = false;

/** Download the main workspace pages' code while the browser is idle, so opening one doesn't wait for it. */
export function preloadWorkspacePages(): void {
    if (workspacePreloadScheduled) return;

    workspacePreloadScheduled = loadInBackground(WORKSPACE_CORE_PAGES.map((name) => () => loadPage(name)));
}

function notPortedFor(name: string): PageComponent {
    const C = (props: Record<string, unknown>) => <NotPorted {...props} __page={{ component: name }} />;
    C.displayName = `NotPorted(${name})`;
    return C as PageComponent;
}

export function isPorted(name: string): boolean {
    return name in pages || packagePage(name) !== null;
}
