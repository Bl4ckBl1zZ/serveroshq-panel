/**
 * Next's own 404 (only reached when the kernel could not render errors/Error,
 * e.g. requirePage's fallback); kernel 404s render the ported errors/Error page.
 */
export default function NotFound() {
    return (
        <main className="flex min-h-screen items-center justify-center p-6">
            <div className="text-center">
                <h1 className="text-2xl font-semibold">404</h1>
                <p className="mt-2 text-sm text-neutral-500">This page doesn’t exist.</p>
            </div>
        </main>
    );
}
