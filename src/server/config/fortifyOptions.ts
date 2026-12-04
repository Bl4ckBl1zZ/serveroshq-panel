/**
 * config('fortify-options'): written by Features::twoFactorAuthentication([...]) and
 * Features::passkeys([...]) while config/fortify.php loads. Features::optionEnabled()
 * reads it.
 */
import type { Cfg } from './helpers';

const fortifyOptionsConfig = (): Cfg => ({
    'two-factor-authentication': {
        confirm: true,
        confirmPassword: true,
        'secret-length': 32,
    },
    passkeys: {
        confirmPassword: true,
    },
});

export default fortifyOptionsConfig;
