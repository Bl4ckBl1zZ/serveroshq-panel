/**
 * DB::connection()->enableQueryLog() / getQueryLog() for a test: the SQL the default
 * connection runs while `fn` runs.
 */
import type { KyselyPlugin, PluginTransformQueryArgs, PluginTransformResultArgs, QueryResult, RootOperationNode, UnknownRow } from 'kysely';
import { baseDb, driver, setDb } from '@/server/db';

export async function withQueryLog<T>(fn: () => Promise<T>): Promise<{ result: T; queries: string[] }> {
    const original = baseDb();
    const queries: string[] = [];
    const plugin: KyselyPlugin = {
        transformQuery(args: PluginTransformQueryArgs): RootOperationNode {
            queries.push(original.getExecutor().compileQuery(args.node, args.queryId).sql);
            return args.node;
        },
        async transformResult(args: PluginTransformResultArgs): Promise<QueryResult<UnknownRow>> {
            return args.result;
        },
    };
    const d = driver();
    setDb(original.withPlugin(plugin), d);
    try {
        return { result: await fn(), queries };
    } finally {
        setDb(original, d);
    }
}
