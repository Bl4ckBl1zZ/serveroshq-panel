/** resources/js/components/InputError.vue */

/** className falls through to the root, appended as Vue does (no tailwind-merge). */
export default function InputError({ message, className }: { message?: string | null; className?: string }) {
    return (
        <div className={className} hidden={!message}>
            <p className="text-sm text-red-600 dark:text-red-500">{message}</p>
        </div>
    );
}
