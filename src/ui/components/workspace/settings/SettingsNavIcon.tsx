/** resources/js/components/workspace/settings/SettingsNavIcon.vue */
import type { ComponentType, CSSProperties } from 'react';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { NavIcon } from '@/ui/components/workspace/settingsNav';
import { cn } from '@/ui/lib/utils';

export default function SettingsNavIcon({ icon: Icon, size = 18, className }: { icon: NavIcon; size?: number; className?: string }) {
    if (typeof Icon === 'string') {
        return <FilledIcon name={Icon} size={size} className={className} />;
    }

    // Vue sized it with a style; the icon types here only list size/className.
    const Sized = Icon as ComponentType<{ className?: string; style?: CSSProperties; strokeWidth?: number }>;

    return <Sized className={cn('shrink-0', className)} style={{ width: `${size}px`, height: `${size}px` }} strokeWidth={1.6} />;
}
