/**
 * App\Support\Deploys\ScalingReason (app/Support/Deploys/ScalingReason.php): why a scaling
 * decision was made, kept as translatable sentences with their values, so the scaling log
 * reads in the language of whoever opens it. `english()` is what's stored in
 * app_scaling_events.reason.
 */
import { __ } from '@/server/laravel/translator';

export type ReasonValues = Record<string, string | number>;
export type ReasonPart = [string, ReasonValues];

export class ScalingReason {
    static readonly phpClass = 'App\\Support\\Deploys\\ScalingReason';

    private constructor(readonly parts: ReasonPart[]) {}

    static of(sentence: string, values: ReasonValues = {}): ScalingReason {
        return new ScalingReason([[sentence, values]]);
    }

    /** One sentence followed by another (PHP's then(): a method named `then` would make it a thenable). */
    andThen(sentence: ScalingReason | string, values: ReasonValues = {}): ScalingReason {
        return new ScalingReason([...this.parts, ...(sentence instanceof ScalingReason ? sentence.parts : [[sentence, values] as ReasonPart])]);
    }

    english(): string {
        return this.render('en');
    }

    /** In the current locale. */
    translated(): string {
        return this.render(null);
    }

    /** The sentences without their values: two reasons with the same shape differ only in numbers or names. */
    shape(): string {
        return this.parts.map((part) => part[0]).join(' ');
    }

    /** As stored in app_scaling_events.reason_parts (no values is PHP's `[]`, not `{}`). */
    toArray(): [string, ReasonValues | never[]][] {
        return this.parts.map(([sentence, values]) => [sentence, Object.keys(values).length === 0 ? [] : { ...values }]);
    }

    /** A stored reason; the plain text when there are no parts. */
    static stored(parts: unknown, text: string): ScalingReason {
        const valid: ReasonPart[] = [];
        const list = Array.isArray(parts) ? parts : parts !== null && typeof parts === 'object' ? Object.values(parts) : [];
        for (const part of list) {
            const items = Array.isArray(part) ? part : part !== null && typeof part === 'object' ? (part as Record<string, unknown>) : null;
            if (items === null) continue;
            const sentence = Array.isArray(items) ? items[0] : items['0'];
            if (typeof sentence !== 'string') continue;
            const raw = Array.isArray(items) ? items[1] : items['1'];
            const values: ReasonValues = {};
            if (raw !== null && typeof raw === 'object') {
                for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
                    if (typeof value === 'string' || typeof value === 'number') values[key] = value;
                }
            }
            valid.push([sentence, values]);
        }

        return valid.length === 0 ? ScalingReason.of(text) : new ScalingReason(valid);
    }

    private render(locale: string | null): string {
        return this.parts.map(([sentence, values]) => __(sentence, ScalingReason.replace(values), locale)).join(' ');
    }

    /** PHP's string cast of a number value (a float like 120.0 reads "120"). */
    private static replace(values: ReasonValues): Record<string, string> {
        return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, String(value)]));
    }
}
