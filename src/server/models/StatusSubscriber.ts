/**
 * App\Models\StatusSubscriber (app/Models/StatusSubscriber.php), table `status_subscribers`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { MorphTo } from '@/server/orm/relations';
import { route } from '@/server/http/router';

export interface StatusSubscriberAttributes {
    id: number;
    subscribable_type: string;
    subscribable_id: number;
    email: string;
    token: string;
    confirmed_at: Carbon | null;
    confirm_sent_at: Carbon | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface StatusSubscriber extends StatusSubscriberAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class StatusSubscriber extends Model {
    static override table = 'status_subscribers';
    static override phpClass = 'App\\Models\\StatusSubscriber';
    static override guarded = ['id'];
    static override hidden = ['token'];
    static override casts = {
        confirmed_at: 'immutable_datetime',
        confirm_sent_at: 'immutable_datetime',
    } as const;

    subscribable(): MorphTo {
        return this.morphTo('subscribable', 'subscribable_type', 'subscribable_id');
    }

    /** The subscribed status page's slug (loads `subscribable` like PHP's lazy load). */
    protected async subscribableSlug(): Promise<string> {
        const page = await this.related<{ slug: string } | null>('subscribable');
        return String(page?.slug ?? '');
    }

    async confirmUrl(): Promise<string> {
        return route('status.subscribe.confirm', { slug: await this.subscribableSlug(), token: this.token });
    }

    async unsubscribeUrl(): Promise<string> {
        return route('status.unsubscribe', { slug: await this.subscribableSlug(), token: this.token });
    }
}
