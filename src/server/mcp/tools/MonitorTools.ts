/** App\Mcp\Tools\MonitorTools: uptime monitors and where alerts go. */
import type { ToolGroup } from '../ToolGroup';
import { CheckMonitorNow } from './Monitor/CheckMonitorNow';
import { CreateMonitor } from './Monitor/CreateMonitor';
import { DeleteMonitor } from './Monitor/DeleteMonitor';
import { GetAlertSettings } from './Monitor/GetAlertSettings';
import { GetMonitor } from './Monitor/GetMonitor';
import { ListMonitors } from './Monitor/ListMonitors';
import { MuteMonitor } from './Monitor/MuteMonitor';
import { PauseMonitor } from './Monitor/PauseMonitor';
import { ResumeMonitor } from './Monitor/ResumeMonitor';
import { SendTestAlert } from './Monitor/SendTestAlert';
import { UnmuteMonitor } from './Monitor/UnmuteMonitor';
import { UpdateAlertSettings } from './Monitor/UpdateAlertSettings';
import { UpdateMonitor } from './Monitor/UpdateMonitor';

export const MonitorTools: ToolGroup = {
    phpClass: 'App\\Mcp\\Tools\\MonitorTools',
    tools: () => [
        ListMonitors,
        GetMonitor,
        CreateMonitor,
        UpdateMonitor,
        CheckMonitorNow,
        PauseMonitor,
        ResumeMonitor,
        MuteMonitor,
        UnmuteMonitor,
        DeleteMonitor,
        GetAlertSettings,
        UpdateAlertSettings,
        SendTestAlert,
    ],
};
