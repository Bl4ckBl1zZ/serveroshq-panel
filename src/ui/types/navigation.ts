/** resources/js/types/navigation.ts */
import type { ComponentType } from 'react';

export type Href = string | { url: string };

export type BreadcrumbItem = {
    title: string;
    href: Href;
};

export type NavItem = {
    title: string;
    href: Href;
    icon?: ComponentType<{ className?: string }>;
    isActive?: boolean;
};
