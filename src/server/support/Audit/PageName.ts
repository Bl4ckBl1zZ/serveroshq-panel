/** App\Support\Audit\PageName (app/Support/Audit/PageName.php): a route name as the page people know ("Machines › Services"). */
import { Str } from '@/server/laravel/str';

export const PageName = {
    of(route: string): string {
        const parts = route
            .replace(/^workspace\./, '')
            .split('.')
            .filter((part) => !['index', 'show'].includes(part));

        return (
            parts
                .map((part) => {
                    if (part === 'api') return 'API';
                    if (part === 'mcp') return 'MCP';
                    return Str.ucfirst(part.replace(/[-_]/g, ' '));
                })
                .join(' › ') || 'Home'
        );
    },
};
