/**
 * resources/js/lib/pages.ts resolvePanelPage(): page name -> React component, from the
 * panel's pages or a package's (`packagePage()`, see `@/ui/extensions`); the panel's wins.
 * Pages that aren't ported yet render NotPorted (their name and props).
 */
import type { ResolvedComponent } from '@inertiajs/react';
import { packagePage } from '@/ui/extensions';
import { defaultLayout } from '@/ui/layouts/pickLayout';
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
export function loadPage(name: string, target: { props?: Record<string, unknown> } = {}): Promise<PageComponent> {
    const layouts = defaultLayout(name, target) ?? [];
    // The same package page can be a settings item in only some workspaces.
    const key = layouts.length + ':' + name;
    let p = loaded.get(key);
    if (!p) {
        const loader = pages[name] ?? packagePage(name);
        const page = loader ? loader().then((m) => m.default as unknown as PageComponent) : Promise.resolve(notPortedFor(name));
        p = Promise.all([page, ...layouts.map((layout) => layout.preload())]).then(([component]) => component);
        loaded.set(key, p);
        // A failed chunk load is not kept, so the next visit tries again.
        const pending = p;
        pending.catch(() => {
            if (loaded.get(key) === pending) loaded.delete(key);
        });
    }
    return p;
}

function notPortedFor(name: string): PageComponent {
    const C = (props: Record<string, unknown>) => <NotPorted {...props} __page={{ component: name }} />;
    C.displayName = `NotPorted(${name})`;
    return C as PageComponent;
}

export function isPorted(name: string): boolean {
    return name in pages || packagePage(name) !== null;
}
