/**
 * The few Sentry tracing pieces AiTrace uses (Sentry\SentrySdk's current hub span, Span,
 * SpanContext, SpanStatus). The port has no Sentry SDK: spans are kept in process, under
 * the transaction they started from, and nothing is sent anywhere (port/STUBS.md).
 *
 *   const transaction = Transaction.start('/ask', true);
 *   SentrySdk.getCurrentHub().setSpan(transaction);
 *   ... // AiTrace starts gen_ai.* children
 *   transaction.spans().filter((s) => s.op.startsWith('gen_ai.'));
 */
import { randomBytes } from 'node:crypto';

export type SpanStatus = 'ok' | 'internal_error' | null;

export class Span {
    readonly spanId = randomBytes(8).toString('hex');
    status: SpanStatus = null;
    endTimestamp: number | null = null;
    readonly startTimestamp = Date.now() / 1000;
    data: Record<string, unknown> = {};

    constructor(
        readonly op: string | null,
        readonly description: string | null,
        readonly origin: string | null,
        readonly sampled: boolean,
        readonly parentSpanId: string | null,
        protected readonly recorder: Span[],
    ) {}

    getSampled(): boolean {
        return this.sampled;
    }

    startChild(context: { op: string; description: string; origin?: string; data?: Record<string, unknown> }): Span {
        const child = new Span(context.op, context.description, context.origin ?? null, this.sampled, this.spanId, this.recorder);
        child.data = { ...(context.data ?? {}) };
        this.recorder.push(child);
        return child;
    }

    /** Span::setData() merges. */
    setData(data: Record<string, unknown>): this {
        this.data = { ...this.data, ...data };
        return this;
    }

    setStatus(status: SpanStatus): this {
        this.status = status;
        return this;
    }

    finish(): void {
        this.endTimestamp = Date.now() / 1000;
    }
}

export class Transaction extends Span {
    private readonly recorded: Span[];

    constructor(name: string, sampled: boolean) {
        const recorded: Span[] = [];
        super(null, name, null, sampled, null, recorded);
        this.recorded = recorded;
    }

    static start(name: string, sampled: boolean): Transaction {
        return new Transaction(name, sampled);
    }

    /** The span recorder's spans (children at any depth). */
    spans(): Span[] {
        return [...this.recorded];
    }
}

class Hub {
    private span: Span | null = null;

    getSpan(): Span | null {
        return this.span;
    }

    setSpan(span: Span | null): void {
        this.span = span;
    }
}

const hub = new Hub();

export const SentrySdk = {
    getCurrentHub(): Hub {
        return hub;
    },
};
