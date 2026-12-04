/** App\Support\Integrations\Servers\ServerType: one of a provider's fixed server types. */
export interface ServerPrice {
    monthly: number;
    hourly: number;
}

export class ServerType {
    constructor(
        readonly name: string,
        readonly label: string,
        readonly cores: number,
        readonly memoryGb: number,
        readonly diskGb: number,
        readonly cpu: string,
        readonly architecture: string,
        readonly storage: string,
        /** where it can be made now */
        readonly locations: string[],
        /** by location */
        readonly prices: Record<string, ServerPrice>,
    ) {}

    priceIn(location: string): ServerPrice | null {
        return this.prices[location] ?? null;
    }

    toArray(): Record<string, unknown> {
        return {
            name: this.name,
            label: this.label,
            cores: this.cores,
            memoryGb: this.memoryGb,
            diskGb: this.diskGb,
            cpu: this.cpu,
            architecture: this.architecture,
            storage: this.storage,
            locations: this.locations,
            prices: this.prices,
        };
    }
}
