/** On a machine's Services tab: the external services its services use. */
import DashTable from "@/ui/components/dash/DashTable";
import DashTd from "@/ui/components/dash/DashTd";
import DashTh from "@/ui/components/dash/DashTh";
import DashTr from "@/ui/components/dash/DashTr";
import ExternalLogo from "@/ui/components/externalServices/ExternalLogo";
import {
    externalStatus,
    externalSubtitle,
} from "@/ui/components/externalServices/externalServices";
import type { ExternalServiceRow } from "@/ui/components/externalServices/externalServices";
import { trans } from "@/ui/lib/i18n";
import { Link, router } from "@/ui/lib/inertia";
import { cn } from "@/ui/lib/utils";

export default function MachineExternalServices({
    services,
}: {
    services: ExternalServiceRow[];
}) {
    if (services.length === 0) return null;

    return (
        <section
            className="flex flex-col gap-3"
            aria-label={trans("External services")}
        >
            <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-[14px]/5 font-medium tracking-[-0.01em] text-fg-primary">
                    {trans("External services")}
                </h2>
                <span className="text-[12px]/4 text-fg-muted">
                    {trans(
                        "Used by services here, not on your machines. Link them from the readme.",
                    )}
                </span>
            </div>
            <DashTable
                head={
                    <>
                        <DashTh first fill>
                            {trans("Service")}
                        </DashTh>
                        <DashTh icon="monitors-fill" width={140}>
                            {trans("Status")}
                        </DashTh>
                        <DashTh
                            icon="layers-fill"
                            width={260}
                            className="border-r-0!"
                        >
                            {trans("Used by")}
                        </DashTh>
                    </>
                }
            >
                {services.map((service) => {
                    const status = externalStatus(service.status);

                    return (
                        <DashTr
                            key={service.id}
                            clickable
                            onClick={() => router.visit(service.href)}
                        >
                            <DashTd first height={51.5}>
                                <span className="flex min-w-0 items-center gap-2">
                                    <ExternalLogo
                                        logo={service.logo}
                                        iconUrl={service.iconUrl}
                                        kind={service.kind}
                                        size={20}
                                    />
                                    <span className="flex min-w-0 flex-col">
                                        <Link
                                            href={service.href}
                                            className="truncate tracking-[-0.005em] text-fg-primary focus-visible:underline focus-visible:outline-none"
                                            onClick={(e) => e.stopPropagation()}
                                        >
                                            {service.name}
                                        </Link>
                                        <span className="truncate font-ui-mono text-[11px]/3.5 text-fg-faint">
                                            {externalSubtitle(service)}
                                        </span>
                                    </span>
                                </span>
                            </DashTd>
                            <DashTd height={51.5}>
                                <span
                                    className={cn(
                                        "size-1.5 shrink-0 rounded-full",
                                        status.dot,
                                    )}
                                />
                                <span
                                    className={cn(
                                        "tracking-[-0.005em]",
                                        status.tone,
                                    )}
                                >
                                    {status.label}
                                </span>
                            </DashTd>
                            <DashTd height={51.5} className="border-r-0!">
                                <span className="truncate tracking-[-0.005em] text-fg-secondary">
                                    {service.links
                                        .map((link) => link.name)
                                        .join(", ")}
                                </span>
                            </DashTd>
                        </DashTr>
                    );
                })}
            </DashTable>
        </section>
    );
}
