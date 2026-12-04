/** App\Support\Integrations\Storage\NewBucket: a bucket about to be made: its name, how long backups stay, and where it lives. */
export class NewBucket {
    constructor(
        readonly name: string,
        readonly keepDays: number | null = null,
        readonly location: string | null = null,
        readonly jurisdiction: string = 'default',
        readonly workspace: string = '',
    ) {}

    named(name: string): NewBucket {
        return new NewBucket(name, this.keepDays, this.location, this.jurisdiction, this.workspace);
    }
}
