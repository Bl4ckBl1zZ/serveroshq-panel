/** App\Support\Integrations\Servers\StartedServer: a server create() started, and the action to wait on. */
import type { Server } from './Server';

export class StartedServer {
    constructor(
        readonly server: Server,
        readonly actionId: string | null,
    ) {}
}
