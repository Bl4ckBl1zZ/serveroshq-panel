/**
 * Laravel\Socialite\AbstractUser (vendor/laravel/socialite/src/AbstractUser.php) and the
 * Laravel\Socialite\Contracts\User contract.
 *
 *   new User().setRaw({ email_verified: true }).map({ id: '1', name: 'Ada', email: 'ada@example.com' });
 */

/** Laravel\Socialite\Contracts\User. */
export interface ProviderUser {
    getId(): string | number | null;
    getNickname(): string | null;
    getName(): string | null;
    getEmail(): string | null;
    getAvatar(): string | null;
    getRaw?(): Record<string, unknown>;
}

export abstract class AbstractUser implements ProviderUser {
    static phpClass = 'Laravel\\Socialite\\AbstractUser';

    id: string | number | null = null;
    nickname: string | null = null;
    name: string | null = null;
    email: string | null = null;
    avatar: string | null = null;
    /** The raw user array (PHP's `$user`). */
    user: Record<string, unknown> = {};
    attributes: Record<string, unknown> = {};

    getId(): string | number | null {
        return this.id;
    }

    getNickname(): string | null {
        return this.nickname;
    }

    getName(): string | null {
        return this.name;
    }

    getEmail(): string | null {
        return this.email;
    }

    getAvatar(): string | null {
        return this.avatar;
    }

    getRaw(): Record<string, unknown> {
        return this.user;
    }

    setRaw(user: Record<string, unknown>): this {
        this.user = user;
        return this;
    }

    /** map(): keep the attributes, and set the ones that are properties (property_exists). */
    map(attributes: Record<string, unknown>): this {
        this.attributes = attributes;
        for (const [key, value] of Object.entries(attributes)) {
            if (Object.prototype.hasOwnProperty.call(this, key)) (this as unknown as Record<string, unknown>)[key] = value ?? null;
        }
        return this;
    }

    /** offsetGet / __get. */
    get(key: string): unknown {
        return this.attributes[key] ?? null;
    }
}
