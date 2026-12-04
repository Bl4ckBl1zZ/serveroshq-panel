/** App\Support\Integrations\Servers\ServerLocation: a place servers can be made in. */
export class ServerLocation {
    constructor(
        readonly name: string,
        readonly city: string,
        readonly country: string,
        readonly zone: string | null = null,
    ) {}

    toArray(): { name: string; city: string; country: string; zone: string | null } {
        return { name: this.name, city: this.city, country: this.country, zone: this.zone };
    }
}
