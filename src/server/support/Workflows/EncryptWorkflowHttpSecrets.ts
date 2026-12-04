/**
 * database/migrations/2026_12_11_000000_encrypt_workflow_http_secrets.php, as a callable
 * data migration. The port's baseline schema already counts it as run (baseline.tables.ts),
 * so it is not in the migrator; it is kept for databases copied from before it ran.
 *
 * up() encrypts the plain `url` and `body` rules of every http node in workflows and
 * workflow_runs ('encrypted:' + Crypt::encryptString), and down() puts them back.
 */
import { db } from '@/server/db';
import { decryptString, encryptString } from '@/server/laravel/encrypter';
import { phpJsonEncode, PREFIX } from '@/server/casts/WorkflowGraph';

type Row = { id: number; graph: string | null };

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object';

async function each(change: (value: string) => string): Promise<void> {
    for (const table of ['workflows', 'workflow_runs'] as const) {
        let after = 0;
        for (;;) {
            // chunkById(200)
            const rows = (await db()
                .selectFrom(table)
                .select(['id', 'graph'])
                .where('id', '>', after)
                .orderBy('id')
                .limit(200)
                .execute()) as Row[];
            if (rows.length === 0) break;
            for (const row of rows) {
                after = row.id;
                let graph: unknown;
                try {
                    graph = JSON.parse(String(row.graph ?? ''));
                } catch {
                    continue;
                }
                if (!isObject(graph)) continue;
                let changed = false;
                const nodes = graph.nodes;
                if (isObject(nodes)) {
                    for (const node of Object.values(nodes)) {
                        if (!isObject(node) || node.kind !== 'http' || !isObject(node.rules)) continue;
                        const rules = node.rules;
                        for (const rule of ['url', 'body']) {
                            const value = rules[rule];
                            if (typeof value !== 'string') continue;
                            const next = change(value);
                            if (next !== value) {
                                rules[rule] = next;
                                changed = true;
                            }
                        }
                    }
                }
                if (changed) {
                    await db()
                        .updateTable(table)
                        .set({ graph: phpJsonEncode(graph) } as never)
                        .where('id', '=', row.id)
                        .execute();
                }
            }
            if (rows.length < 200) break;
        }
    }
}

export async function up(): Promise<void> {
    await each((value) => (value === '' || value.startsWith(PREFIX) ? value : PREFIX + encryptString(value)));
}

export async function down(): Promise<void> {
    await each((value) => (value.startsWith(PREFIX) ? decryptString(value.slice(PREFIX.length)) : value));
}

export const EncryptWorkflowHttpSecrets = { up, down };
