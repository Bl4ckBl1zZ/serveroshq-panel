/**
 * App\Support\Imports\Scrypt (app/Support/Imports/Scrypt.php): scrypt (RFC 7914), for files
 * other tools encrypt with it, like Dokploy's project exports. PHP computes it by hand; Node has
 * it built in, with the same parameters and the same bytes out.
 */
import { scryptSync } from 'node:crypto';
import { InvalidArgumentException } from '@/server/laravel/validation/validators';

export const Scrypt = {
    derive(password: string | Buffer, salt: string | Buffer, n: number, r: number, p: number, length: number): Buffer {
        if (n < 2 || (n & (n - 1)) !== 0 || r < 1 || p < 1 || n * r > 1 << 20 || length < 1) {
            throw new InvalidArgumentException('Unsupported scrypt parameters.');
        }

        return scryptSync(password, salt, length, { N: n, r, p, maxmem: 128 * n * r * (p + 2) + 1024 * 1024 });
    },
};
