/**
 * @inertiajs/core can use axios when it is installed (an optional dynamic
 * import). This app uses Inertia's own XHR client, so `axios` resolves here
 * (next.config.ts turbopack.resolveAlias) and is never called.
 */
const axios = {
    create(): never {
        throw new Error('axios is not installed; Inertia uses its built-in HTTP client.');
    },
};
export default axios;
