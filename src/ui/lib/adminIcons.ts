/** resources/js/lib/adminIcons.ts */
import { Bug, ChartLine, MailCheck, MousePointerClick } from 'lucide-react';
import type { ComponentType } from 'react';

type Component = ComponentType<{ className?: string; size?: number | string; strokeWidth?: number | string }>;
import {
    SolarBadgePercent,
    SolarBookOpen,
    SolarBriefcaseBusiness,
    SolarBuilding2,
    SolarChartNoAxesColumn,
    SolarCircleArrowUp,
    SolarFileText,
    SolarHammer,
    SolarHandshake,
    SolarHeartPulse,
    SolarKey,
    SolarLayoutDashboard,
    SolarMail,
    SolarMegaphone,
    SolarMessageSquareText,
    SolarNotebookPen,
    SolarPenLine,
    SolarPlay,
    SolarPulse,
    SolarRocket,
    SolarScrollText,
    SolarServer,
    SolarSupport,
    SolarUsers,
    SolarZap,
} from '@/ui/lib/solarIcons';

const icons: Record<string, Component> = {
    activity: SolarPulse,
    'badge-percent': SolarBadgePercent,
    'book-open': SolarBookOpen,
    briefcase: SolarBriefcaseBusiness,
    bug: Bug,
    building: SolarBuilding2,
    chart: SolarChartNoAxesColumn,
    'chart-line': ChartLine,
    'circle-arrow-up': SolarCircleArrowUp,
    dashboard: SolarLayoutDashboard,
    'file-text': SolarFileText,
    hammer: SolarHammer,
    handshake: SolarHandshake,
    'heart-pulse': SolarHeartPulse,
    key: SolarKey,
    mail: SolarMail,
    'mail-check': MailCheck,
    megaphone: SolarMegaphone,
    'message-square': SolarMessageSquareText,
    'mouse-pointer-click': MousePointerClick,
    'notebook-pen': SolarNotebookPen,
    'pen-line': SolarPenLine,
    play: SolarPlay,
    rocket: SolarRocket,
    'scroll-text': SolarScrollText,
    server: SolarServer,
    support: SolarSupport,
    users: SolarUsers,
    zap: SolarZap,
};

export function adminIcon(name: string): Component {
    return icons[name] ?? SolarLayoutDashboard;
}
