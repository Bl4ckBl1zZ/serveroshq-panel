/** resources/js/components/workflows/simple.ts */
import { trans } from '@/ui/lib/i18n';
import { createContext, use } from 'react';
import { translated } from '@/ui/lib/translated';
import type { Options, PortId, RunStep, StepKind, WorkflowNode } from './kinds';

export type SimpleSide = {
    port: PortId;
    label: string;
    chain: SimpleStep[];
    jump: WorkflowNode | null;
    from: string;
    parallel: boolean;
};

export type SimpleStep = {
    node: WorkflowNode;
    sides: SimpleSide[];
    jump: WorkflowNode | null;
};

export type SimpleContext = {
    open: string | null;
    toggle: (id: string) => void;
    add: (kind: StepKind, from: string, port: PortId) => void;
    remove: (node: WorkflowNode) => void;
    detail: (node: WorkflowNode) => string;
    mainPort: (node: WorkflowNode) => PortId;
    runStep: (id: string) => RunStep | null;
    problems: () => Record<string, string>;
    options: () => Options;
    webhookUrl: () => string | null;
    twoFactor: () => boolean;
    rotateWebhook: () => void;
};

/** provideSimple(context) in Vue: `<SimpleProvider value={context}>`. */
export const SimpleContextValue = createContext<SimpleContext | null>(null);
export const SimpleProvider = SimpleContextValue.Provider;

export function useSimple(): SimpleContext {
    const context = use(SimpleContextValue);
    if (!context) throw new Error('No easy-mode context.');

    return context;
}

export const PLAIN: Record<StepKind, string> = translated(() => ({
    trigger: trans('When…'),
    redeploy: trans('Deploy the latest code'),
    release: trans('Release an app from GitHub'),
    restart: trans('Restart an app'),
    start: trans('Start an app'),
    stop: trans('Stop an app'),
    command: trans('Run a command'),
    agent: trans('Ask a coding agent'),
    backup: trans('Back up a machine'),
    copy_data: trans('Copy data into Staging'),
    promote: trans('Promote Staging'),
    check_monitor: trans('Check a site is up'),
    http: trans('Call a URL'),
    n8n: trans('Run an n8n workflow'),
    alert: trans('Send an email'),
    wait: trans('Wait a few minutes'),
    branch: trans('Check something (yes or no)'),
}));
