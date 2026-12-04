/** resources/js/components/install/StepHeading.vue */
export default function StepHeading({ title, description }: { title: string; description?: string }) {
    return (
        <div className="flex flex-col gap-1.5">
            <h1 className="text-[18px]/6 font-medium text-fg-primary">{title}</h1>
            {description ? <p className="text-[13px]/5 text-pretty text-fg-secondary">{description}</p> : null}
        </div>
    );
}
