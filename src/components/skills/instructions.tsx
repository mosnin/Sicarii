// This release ships a small Markdown subset. Render it as text and semantic
// lists. URLs and HTML in a guide can never become active page content.
function inline(line: string) {
  return line.split("`").map((part, i) =>
    i % 2 ? (
      <code key={i} className="break-words font-mono text-xs text-foreground">
        {part}
      </code>
    ) : (
      part
    ),
  );
}

export function Instructions({ raw }: { raw: string }) {
  const body = raw.replace(/^---\n[\s\S]*?\n---\n\n# [^\n]+\n\n/, "").trim();
  return (
    <div className="space-y-4 text-sm leading-relaxed text-fg-secondary [overflow-wrap:anywhere]">
      {body.split(/\n\n+/).map((section, i) => {
        if (section.startsWith("## "))
          return (
            <h3 key={i} className="font-semibold text-foreground">
              {section.slice(3)}
            </h3>
          );
        const ordered = section.startsWith("1. ");
        if (ordered || section.startsWith("- ")) {
          const Tag = ordered ? "ol" : "ul";
          return (
            <Tag key={i} className={ordered ? "list-decimal space-y-3 pl-5" : "list-disc space-y-3 pl-5"}>
              {section.split(/\n(?=- |\d+\. )/).map((line, j) => (
                <li key={j} className="pl-1">
                  {inline(line.replace(/^(?:-|\d+\.) /, ""))}
                </li>
              ))}
            </Tag>
          );
        }
        return <p key={i}>{inline(section)}</p>;
      })}
    </div>
  );
}
