/** resources/js/components/deploy/TemplateLogo.vue */
import BrandLogo from '@/ui/components/dash/BrandLogo';
import TemplateIcon from '@/ui/components/workspace/TemplateIcon';
import { cn } from '@/ui/lib/utils';
import { kitLogo } from './catalog';

export default function TemplateLogo({ icon, size = 18, className }: { icon: string | null | undefined; size?: number; className?: string }) {
    const kit = kitLogo(icon);

    return kit ? (
        <BrandLogo name={kit} size={size} className={className} />
    ) : (
        <span className={cn('inline-flex shrink-0 text-fg-secondary [&>svg]:size-full', className)} style={{ width: `${size}px`, height: `${size}px` }}>
            <TemplateIcon icon={icon ?? 'box'} colored />
        </span>
    );
}
