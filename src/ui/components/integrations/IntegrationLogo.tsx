/** resources/js/components/integrations/IntegrationLogo.vue */
import BrandLogo from '@/ui/components/dash/BrandLogo';
import { LOGO_IMAGES } from '@/ui/components/integrations/integrations';
import { cn } from '@/ui/lib/utils';

export default function IntegrationLogo({ logo = null, initials = null, small = false }: { logo?: string | null; initials?: string | null; small?: boolean }) {
    return (
        <span
            className={cn(
                'flex shrink-0 items-center justify-center overflow-hidden border-[0.5px] border-[#dcdcdc] bg-[#f4f4f4] dark:border-[#424242] dark:bg-[#262626]',
                small ? 'size-[26px] rounded-[7px]' : 'size-9 rounded-[9px]',
            )}
            aria-hidden="true"
        >
            {initials ? (
                <span className="text-[12px]/[14px] font-medium text-fg-secondary">{initials}</span>
            ) : (
                <BrandLogo name={logo} src={logo ? LOGO_IMAGES[logo] : null} size={small ? 14 : 20} />
            )}
        </span>
    );
}
