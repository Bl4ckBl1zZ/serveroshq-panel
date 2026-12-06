/**
 * What the Railway classes share for reading Railway: its answers, loosely typed JSON read
 * without trusting their shape, and the reads run a few at a time.
 *
 *   nodes(row(data.projects))                        // the projects, from `edges { node }`
 *   await pool(projects, 4, (project) => read(project));
 */
import { isRow, type Row, rows } from '../cloud';

/** A string, else ''. */
export const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** A string that isn't empty, else null. */
export const textOrNull = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

/** A finite number, else null. */
export const finite = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/** A connection's nodes, from `edges { node }`. */
export const nodes = (connection: Row): Row[] => rows(connection.edges).flatMap((edge) => (isRow(edge.node) ? [edge.node] : []));

/**
 * work() over every item, at most `size` at once, with the results in the items' order. After a
 * failure no new item starts; the first failure is thrown once the running ones are done.
 */
export async function pool<T, R>(items: T[], size: number, work: (item: T) => Promise<R>): Promise<R[]> {
    const results: R[] = new Array<R>(items.length);
    let next = 0;
    let failure: { error: unknown } | null = null;
    const worker = async (): Promise<void> => {
        while (failure === null && next < items.length) {
            const index = next++;
            try {
                results[index] = await work(items[index]);
            } catch (e) {
                failure ??= { error: e };
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
    if (failure !== null) throw (failure as { error: unknown }).error;

    return results;
}
