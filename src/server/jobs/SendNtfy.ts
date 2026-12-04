/**
 * App\Jobs\SendNtfy (ShouldQueue): post a push notification to the ntfy server
 * (services.ntfy.server / topic / token). Three tries, 10 s then 60 s apart.
 *
 *   SendNtfy.dispatch('Shop is down', 'Timed out.', 'https://acme.test/monitors/1', 'rotating_light');
 */
import { Http } from '@/server/httpClient';
import { config } from '@/server/laravel/config';
import { Job } from '@/server/queue/Job';

const filled = (v: unknown) => v !== null && v !== undefined && !(typeof v === 'string' && v.trim() === '');

export class SendNtfy extends Job {
    static override phpClass = 'App\\Jobs\\SendNtfy';

    override tries: number | null = 3;
    override backoff: number | number[] | null = [10, 60];

    constructor(
        public title: string,
        public message: string,
        public url: string | null = null,
        public tag = 'bell',
    ) {
        super();
    }

    override async handle(): Promise<void> {
        let request = Http.timeout(10);
        const token = config('services.ntfy.token');
        if (filled(token)) request = request.withToken(String(token));

        const body = Object.fromEntries(
            Object.entries({
                topic: config('services.ntfy.topic'),
                title: this.title,
                message: this.message,
                click: this.url,
                tags: [this.tag],
            }).filter(([, value]) => value !== null && value !== undefined),
        );
        (await request.post(String(config('services.ntfy.server') ?? '').replace(/\/+$/, ''), body)).throw();
    }
}
