import type { JiggiconComponent } from "jiggicons-react";

interface EmptyStateProps {
  icon: JiggiconComponent;
  title: string;
  description: string;
  action?: React.ReactNode;
}

export function EmptyState({ icon: Icon, title, description, action }: EmptyStateProps) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
      <Icon animate="mount" className="mb-4 size-8 text-fg-light" />
      <h3 className="mb-1 text-sm font-semibold text-foreground">{title}</h3>
      <p className="max-w-xs text-sm text-fg-tertiary">{description}</p>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
