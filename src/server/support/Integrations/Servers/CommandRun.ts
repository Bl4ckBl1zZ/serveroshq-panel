/** App\Support\Integrations\Servers\CommandRun: how a command run in a server went. */
export class CommandRun {
    constructor(
        readonly exitCode: number,
        readonly output: string = '',
    ) {}

    ok(): boolean {
        return this.exitCode === 0;
    }
}
