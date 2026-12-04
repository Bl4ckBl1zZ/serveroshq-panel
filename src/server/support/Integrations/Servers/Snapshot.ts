/** App\Support\Integrations\Servers\Snapshot: a snapshot of a server's disk. */
export class Snapshot {
    constructor(
        readonly id: string,
        readonly name: string,
        readonly status: string,
        readonly sizeGb: number | null,
        readonly diskGb: number | null,
        readonly createdAt: string | null,
    ) {}

    toArray(): Record<string, unknown> {
        return { id: this.id, name: this.name, status: this.status, sizeGb: this.sizeGb, diskGb: this.diskGb, createdAt: this.createdAt };
    }
}
