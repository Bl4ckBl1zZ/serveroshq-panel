/**
 * Inertia and the Next.js App Router share window.history. Next marks the
 * entries it can restore with `__NA` (+ its router tree) and reloads the page on
 * a popstate to an entry without it; Inertia writes its own state objects
 * (`{ page, scrollRegions, ... }`) with replaceState/pushState. This wrapper,
 * installed before Inertia starts and before Next patches the two functions (so
 * it sees every write, Next's own included), keeps both apps' keys on an entry:
 *
 * - an entry that holds an Inertia page is marked `__NA`, so a popstate to it is
 *   Next's (no document reload) and Inertia restores the page from the entry;
 * - it carries no Next router tree, so Next's popstate handler restores the tree
 *   it is already showing instead of fetching the one an older document had. With
 *   a tree, Back after a full reload asked the server for that page's RSC payload,
 *   which ran its controller again for a page Inertia then drew from history;
 * - when Next replaces an entry Inertia wrote (on hydration, after a traversal),
 *   Inertia's keys stay on it, so the first page of a load is restored too.
 */
const NEXT_TREE = '__PRIVATE_NEXTJS_INTERNALS_TREE';

let installed = false;

type State = Record<string, unknown>;

function isState(value: unknown): value is State {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function inertiaKeys(state: State): State {
    const kept: State = {};
    for (const [key, value] of Object.entries(state)) {
        if (key !== '__NA' && key !== NEXT_TREE && key !== '__N') kept[key] = value;
    }
    return kept;
}

/** The state to write: `data` with both apps' keys put right (see above). */
export function historyState(data: unknown, current: unknown, replacing: boolean): unknown {
    if (!isState(data)) return data;
    let next: State = data;
    // Next replacing an entry Inertia wrote: keep Inertia's page and scroll positions.
    if (replacing && !('page' in next) && next.__NA && isState(current) && 'page' in current) {
        next = { ...inertiaKeys(current), ...next };
    }
    if (!('page' in next)) return next;
    const { [NEXT_TREE]: _tree, ...rest } = next;
    void _tree;
    const page = rest.page;
    // An older bundle may share this build's asset version but continue
    // literal results using a different cursor predicate. Have Inertia fetch
    // a consistent window on Back. Leave the live page version untouched.
    if (isState(page) && page.component === 'workspace/Logs' && isState(page.props) && isState(page.props.filters) && page.props.filters.literalSearch === true) {
        rest.page = { ...page, version: 'refetch-log-window' };
    }
    return { ...rest, __NA: true };
}

export function keepNextHistoryState(): void {
    if (installed || typeof window === 'undefined') return;
    installed = true;
    const wrap = (fn: History['pushState'], replacing: boolean): History['pushState'] =>
        function (this: History, data: unknown, unused: string, url?: string | URL | null) {
            return fn.call(window.history, historyState(data, window.history.state, replacing), unused, url);
        };
    window.history.pushState = wrap(window.history.pushState.bind(window.history), false);
    window.history.replaceState = wrap(window.history.replaceState.bind(window.history), true);
}
