/** Next.js runs register() once when the server starts. */
export async function register(): Promise<void> {
    if (process.env.NEXT_RUNTIME !== 'nodejs') return;
    const http = await import('node:http');
    const { patchServerResponse } = await import('./contentLength');
    patchServerResponse(http.ServerResponse);
}
