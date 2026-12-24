/**
 * App\Support\Imports\Platform (app/Support/Imports/Platform.php): the platforms an import reads
 * from, by the key kept on imports.platform. Dokploy is read through its API or a project it
 * exported; Coolify through its API. Once read, both are the same snapshot (DokploySnapshot), so
 * the preview, the move and the data copy work the same for each.
 */
export const Platform = {
    DOKPLOY: 'dokploy',

    COOLIFY: 'coolify',

    ALL: ['dokploy', 'coolify'] as readonly string[],

    /** The platform's name, as people know it. */
    name(platform: unknown): string {
        return platform === Platform.COOLIFY ? 'Coolify' : 'Dokploy';
    },

    /** How a platform can be read: its API, and for Dokploy a project it exported. */
    sources(platform: string): string[] {
        return platform === Platform.DOKPLOY ? ['api', 'file'] : ['api'];
    },
};
