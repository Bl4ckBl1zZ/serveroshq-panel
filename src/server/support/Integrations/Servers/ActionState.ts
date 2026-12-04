/** App\Support\Integrations\Servers\ActionState: where a provider's action is. */
export class ActionState {
    static readonly RUNNING = 'running';
    static readonly DONE = 'done';
    static readonly FAILED = 'failed';

    constructor(
        readonly state: string,
        readonly error: string | null = null,
        readonly progress: number | null = null,
    ) {}
}
