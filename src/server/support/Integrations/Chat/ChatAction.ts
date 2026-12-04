/**
 * App\Support\Integrations\Chat\ChatAction: a button on an alert in a chat. Its value
 * goes in the button's data, with the message's id.
 */
export const ChatAction = {
    CheckNow: 'check',
    Restart: 'restart',
    Mute: 'mute',
} as const;

export type ChatAction = (typeof ChatAction)[keyof typeof ChatAction];

/** ChatAction::from($value). */
export function chatActionFrom(value: string): ChatAction {
    if (value === 'check' || value === 'restart' || value === 'mute') return value;
    throw new Error(`"${value}" is not a valid backing value for enum App\\Support\\Integrations\\Chat\\ChatAction`);
}
