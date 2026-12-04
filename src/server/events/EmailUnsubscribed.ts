/**
 * App\Events\EmailUnsubscribed: someone used an unsubscribe link (Unsubscribes::add).
 *
 *   await Event.dispatch(new EmailUnsubscribed('ada@example.com'));
 */
export class EmailUnsubscribed {
    static phpClass = 'App\\Events\\EmailUnsubscribed';

    constructor(readonly email: string) {}
}
