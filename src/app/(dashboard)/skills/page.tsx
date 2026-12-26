import { SkillsBrowser } from "@/components/dashboard/skills-browser";

export const dynamic = "force-dynamic";

export default function SkillsPage() {
  return (
    <div className="space-y-4">
      <header className="space-y-1">
        <h1 className="text-xl font-semibold text-foreground">Agent skills</h1>
        <p className="text-sm text-muted-foreground">
          Copy a guide for one task or use <code className="font-mono text-xs">sales_guide</code> over MCP.
          Each agent keeps its own permissions.
        </p>
      </header>
      <SkillsBrowser />
    </div>
  );
}
