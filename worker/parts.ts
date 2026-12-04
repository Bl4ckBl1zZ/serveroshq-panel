/** What `npm run worker` runs: `--only=queue` or `--only=scheduler`, else both. */
export type WorkerPart = 'queue' | 'scheduler';

export function workerParts(argv: string[]): WorkerPart[] {
    const only = argv.find((a) => a.startsWith('--only='))?.slice('--only='.length);
    if (only === undefined) return ['queue', 'scheduler'];
    if (only === 'queue' || only === 'scheduler') return [only];
    throw new Error(`Unknown --only=${only}: use --only=queue or --only=scheduler.`);
}
