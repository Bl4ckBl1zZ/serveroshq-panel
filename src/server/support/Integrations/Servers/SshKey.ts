/** App\Support\Integrations\Servers\SshKey: an SSH key kept at the provider. */
export class SshKey {
    constructor(
        readonly id: string,
        readonly name: string,
        readonly fingerprint: string | null = null,
    ) {}

    toArray(): { id: string; name: string; fingerprint: string | null } {
        return { id: this.id, name: this.name, fingerprint: this.fingerprint };
    }
}
