/**
 * Illuminate\Foundation\Http\HealthCheck: `GET up` (bootstrap/app.php `health: '/up'`).
 * Dispatches DiagnosingHealth; any listener that throws makes it a 500 "down".
 */
import { Event } from '@/server/events';
import { config } from '@/server/laravel/config';
import { report } from '@/server/log';
import { json, response } from '../../../../../responses';
import type { Handler } from '../../../../../types';

/** Illuminate\Foundation\Events\DiagnosingHealth. */
export class DiagnosingHealth {
    static phpClass = 'Illuminate\\Foundation\\Events\\DiagnosingHealth';
}

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');

/** vendor/laravel/framework/src/Illuminate/Foundation/resources/health-up.blade.php. */
function page(exception: string | null): string {
    return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">

    <title>${escape(String(config('app.name', 'Laravel') ?? 'Laravel'))}</title>

    <!-- Fonts -->
    <link rel="preconnect" href="https://fonts.bunny.net">
    <link href="https://fonts.bunny.net/css?family=figtree:400,600&display=swap" rel="stylesheet" />

    <!-- Styles -->
    <script src="https://cdn.jsdelivr.net/npm/@tailwindcss/browser@4"></script>

    <style type="text/tailwindcss">
        @theme {
            --font-sans: 'Figtree', 'ui-sans-serif', 'system-ui', 'sans-serif', "Apple Color Emoji", "Segoe UI Emoji";
        }
    </style>
</head>
<body class="antialiased">
<div class="relative flex justify-center items-center min-h-screen bg-gray-100 selection:bg-red-500 selection:text-white">
    <div class="w-full sm:w-3/4 xl:w-1/2 mx-auto p-6">
        <div class="px-6 py-4 bg-white from-gray-700/50 via-transparent rounded-lg shadow-2xl shadow-gray-500/20 flex items-center focus:outline focus:outline-2 focus:outline-red-500">
            <div class="relative flex h-3 w-3 group ${exception ? 'status-down' : ''}">
                <span class="animate-ping absolute inline-flex h-full w-full rounded-full bg-green-400 group-[.status-down]:bg-red-600 opacity-75"></span>
                <span class="relative inline-flex rounded-full h-3 w-3 bg-green-400 group-[.status-down]:bg-red-600"></span>
            </div>

            <div class="ml-6">
                <h2 class="text-xl font-semibold text-gray-900">Application ${exception ? 'experiencing problems' : 'up'}</h2>

                <p class="mt-2 text-gray-500 dark:text-gray-400 text-sm leading-relaxed">
                    HTTP request received.
                </p>
            </div>
        </div>
    </div>
</div>
</body>
</html>
`;
}

export const __invoke: Handler = async (req) => {
    let exception: string | null = null;
    try {
        await Event.dispatch(new DiagnosingHealth());
    } catch (e) {
        if (config('app.debug')) throw e;
        report(e);
        exception = e instanceof Error ? e.message : String(e);
    }
    const status = exception ? 500 : 200;

    if (req.expectsJson()) return json({ status: exception ? 'down' : 'up' }, status);

    return response(page(exception), status, { 'Content-Type': 'text/html; charset=UTF-8' });
};
