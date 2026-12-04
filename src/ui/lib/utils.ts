/** resources/js/lib/utils.ts */
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]): string {
    return twMerge(clsx(inputs));
}

/** Wayfinder's `{ url }` objects or plain strings -> a URL string. */
export function toUrl(href: string | { url: string } | null | undefined): string {
    return typeof href === 'string' ? href : (href?.url ?? '');
}
