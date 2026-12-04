/**
 * Laravel\Pulse\Entry and Laravel\Pulse\Value: what recorders hand to Pulse.
 *
 *   Pulse.record('slow_request', key, 1500).max().count();   // an Entry
 *   Pulse.set('system', 'web-1', json);                       // a Value
 */
export type Aggregation = 'count' | 'min' | 'max' | 'sum' | 'avg';

export class Entry {
    protected aggregationList: Aggregation[] = [];
    protected bucketsOnly = false;

    constructor(
        public timestamp: number,
        public type: string,
        public key: string,
        public value: number | null = null,
    ) {}

    count(): this {
        this.aggregationList.push('count');
        return this;
    }

    min(): this {
        this.aggregationList.push('min');
        return this;
    }

    max(): this {
        this.aggregationList.push('max');
        return this;
    }

    sum(): this {
        this.aggregationList.push('sum');
        return this;
    }

    avg(): this {
        this.aggregationList.push('avg');
        return this;
    }

    /** Only keep the aggregates, not the entry itself. */
    onlyBuckets(): this {
        this.bucketsOnly = true;
        return this;
    }

    aggregations(): Aggregation[] {
        return this.aggregationList;
    }

    isOnlyBuckets(): boolean {
        return this.bucketsOnly;
    }

    attributes(): { timestamp: number; type: string; key: string; value: number | null } {
        return { timestamp: this.timestamp, type: this.type, key: this.key, value: this.value };
    }
}

export class Value {
    constructor(
        public timestamp: number,
        public type: string,
        public key: string,
        public value: string,
    ) {}

    attributes(): { timestamp: number; type: string; key: string; value: string } {
        return { timestamp: this.timestamp, type: this.type, key: this.key, value: this.value };
    }
}
