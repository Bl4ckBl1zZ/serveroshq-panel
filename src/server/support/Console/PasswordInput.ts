/**
 * App\Support\Console\PasswordInput (app/Support/Console/PasswordInput.php): a password
 * handed to a command on its standard input, so it never shows in the process list or
 * the shell's history:
 *
 *   printf '%s' "$PASSWORD" | npm run artisan -- user:password sam@example.com
 *
 * Tests hand it a stream of their own:
 *   app.instance(PasswordInput.phpClass, new PasswordInput(Readable.from([Buffer.from('...')])))
 */
import { app } from '@/server/laravel/container';

type Stream = NodeJS.ReadableStream & { isTTY?: boolean };

export class PasswordInput {
    static phpClass = 'App\\Support\\Console\\PasswordInput';

    // Far past the 128 characters a password may have, so too long a one is refused, not cut short.
    private static readonly LIMIT = 4096;

    constructor(private readonly given: Stream | null = null) {}

    /** app(PasswordInput::class). */
    static make(): PasswordInput {
        return app.make<PasswordInput>(PasswordInput.phpClass, () => new PasswordInput());
    }

    /** Whether someone is at a terminal to be asked, with nothing piped in. */
    atTerminal(): boolean {
        const stream = this.stream();

        return stream !== null && stream.isTTY === true;
    }

    /** What was piped in, without the line ending `echo` adds. */
    async read(): Promise<string> {
        const stream = this.stream();
        if (stream === null) return '';

        const given = (await PasswordInput.readUpTo(stream, PasswordInput.LIMIT + 1)).toString('utf8');

        return given.replace(/\r?\n$/, '');
    }

    private stream(): Stream | null {
        return this.given ?? (process.stdin as Stream | undefined) ?? null;
    }

    /** stream_get_contents($stream, $limit): up to $limit bytes, or all of it once the stream ends. */
    private static readUpTo(stream: Stream, limit: number): Promise<Buffer> {
        return new Promise((resolve, reject) => {
            const chunks: Buffer[] = [];
            let length = 0;
            const stop = () => {
                stream.off('data', onData);
                stream.off('end', onEnd);
                stream.off('error', onError);
                stream.pause();
            };
            const onEnd = () => {
                stop();
                resolve(Buffer.concat(chunks).subarray(0, limit));
            };
            const onData = (chunk: Buffer | string) => {
                const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
                chunks.push(buffer);
                length += buffer.length;
                if (length >= limit) onEnd();
            };
            const onError = (e: unknown) => {
                stop();
                reject(e instanceof Error ? e : new Error(String(e)));
            };
            stream.on('data', onData);
            stream.on('end', onEnd);
            stream.on('error', onError);
            stream.resume();
        });
    }
}
