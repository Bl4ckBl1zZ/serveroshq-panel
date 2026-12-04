/**
 * App\Support\Integrations\Servers\SizeLimits: what a server sized by hand can be resized
 * to, and which parts change while it runs. The disk only grows.
 */
export class SizeLimits {
    constructor(
        readonly maxCores: number,
        readonly maxMemoryGb: number,
        readonly minDiskGb: number,
        readonly liveCores: boolean = false,
        readonly liveMemory: boolean = false,
    ) {}

    toArray(): Record<string, unknown> {
        return { maxCores: this.maxCores, maxMemoryGb: this.maxMemoryGb, minDiskGb: this.minDiskGb, liveCores: this.liveCores, liveMemory: this.liveMemory };
    }
}
