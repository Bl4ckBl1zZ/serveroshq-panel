/**
 * App\Support\Integrations\Servers\SizeChange: what a resize by hand did: the provider
 * action to wait on, and whether the new size is in effect or waits for the next restart.
 */
export class SizeChange {
    constructor(
        readonly actionId: string | null = null,
        readonly applied: boolean = true,
    ) {}
}
