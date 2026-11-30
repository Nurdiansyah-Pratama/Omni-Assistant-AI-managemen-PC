import { memo, useState, type ReactNode } from "react";

interface MarkdownContentProps {
  content: string;
  isUser?: boolean;
}

function CodeBlock({ language, code }: { language: string; code: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    void navigator.clipboard.writeText(code).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    });
  };

  return (
    <div className="my-2 overflow-hidden rounded-xl border border-slate-700/80 bg-slate-900 text-slate-100">
      <div className="flex items-center justify-between border-b border-slate-800 bg-slate-950/70 px-3 py-1 text-[10px] text-slate-400">
        <span className="font-mono uppercase">{language || "code"}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="rounded px-1.5 py-0.5 text-[10px] font-medium text-slate-300 transition hover:bg-slate-800 hover:text-white"
        >
          {copied ? "Tersalin" : "Salin"}
        </button>
      </div>
      <pre className="overflow-x-auto p-2.5 font-mono text-[11px] leading-relaxed text-slate-100">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function renderInline(text: string, isUser: boolean): ReactNode[] {
  const tokens: ReactNode[] = [];
  const pattern = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|_[^_\n]+_)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith("`") && token.endsWith("`")) {
      tokens.push(
        <code
          key={key++}
          className={`rounded px-1 py-0.5 font-mono text-[11px] ${
            isUser
              ? "bg-white/20 text-white"
              : "bg-slate-200/80 text-indigo-800"
          }`}
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("**") && token.endsWith("**")) {
      tokens.push(
        <strong key={key++} className="font-semibold">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (
      (token.startsWith("*") && token.endsWith("*")) ||
      (token.startsWith("_") && token.endsWith("_"))
    ) {
      tokens.push(
        <em key={key++} className="italic opacity-90">
          {token.slice(1, -1)}
        </em>,
      );
    } else {
      tokens.push(token);
    }
    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < text.length) {
    tokens.push(text.slice(lastIndex));
  }
  return tokens;
}

function renderTextSegment(segment: string, isUser: boolean, keyPrefix: string) {
  const lines = segment.split(/\r?\n/);
  const nodes: ReactNode[] = [];
  let listItems: Array<{ ordered: boolean; text: string }> = [];

  const flushList = (idx: number) => {
    if (listItems.length === 0) return;
    const isOrdered = listItems[0].ordered;
    const Tag = isOrdered ? "ol" : "ul";
    nodes.push(
      <Tag
        key={`${keyPrefix}-list-${idx}`}
        className={`my-1 space-y-0.5 pl-4 ${isOrdered ? "list-decimal" : "list-disc"}`}
      >
        {listItems.map((item, i) => (
          <li key={i} className="leading-relaxed">
            {renderInline(item.text, isUser)}
          </li>
        ))}
      </Tag>,
    );
    listItems = [];
  };

  lines.forEach((line, idx) => {
    const trimmed = line.trim();
    const bulletMatch = trimmed.match(/^[-*•]\s+(.+)$/);
    const numMatch = trimmed.match(/^\d+\.\s+(.+)$/);

    if (bulletMatch) {
      if (listItems.length > 0 && listItems[0].ordered) flushList(idx);
      listItems.push({ ordered: false, text: bulletMatch[1] });
      return;
    }
    if (numMatch) {
      if (listItems.length > 0 && !listItems[0].ordered) flushList(idx);
      listItems.push({ ordered: true, text: numMatch[1] });
      return;
    }

    flushList(idx);

    if (!trimmed) {
      nodes.push(<div key={`${keyPrefix}-br-${idx}`} className="h-1.5" />);
      return;
    }

    const headingMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      nodes.push(
        <p
          key={`${keyPrefix}-h-${idx}`}
          className={`mt-1.5 mb-1 font-bold ${
            level === 1 ? "text-sm" : "text-xs"
          }`}
        >
          {renderInline(headingMatch[2], isUser)}
        </p>,
      );
      return;
    }

    if (trimmed.startsWith("> ")) {
      nodes.push(
        <blockquote
          key={`${keyPrefix}-q-${idx}`}
          className={`my-1 border-l-2 pl-2.5 text-xs italic ${
            isUser
              ? "border-white/50 text-white/90"
              : "border-indigo-400 text-slate-600"
          }`}
        >
          {renderInline(trimmed.slice(2), isUser)}
        </blockquote>,
      );
      return;
    }

    nodes.push(
      <p key={`${keyPrefix}-p-${idx}`} className="whitespace-pre-wrap break-words leading-relaxed">
        {renderInline(line, isUser)}
      </p>,
    );
  });

  flushList(lines.length);
  return nodes;
}

function MarkdownContentComponent({ content, isUser = false }: MarkdownContentProps) {
  const parts: ReactNode[] = [];
  const fenceRegex = /```([\w+-]*)\r?\n?([\s\S]*?)```/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = fenceRegex.exec(content)) !== null) {
    if (match.index > lastIndex) {
      parts.push(
        ...renderTextSegment(
          content.slice(lastIndex, match.index),
          isUser,
          `txt-${idx++}`,
        ),
      );
    }
    parts.push(
      <CodeBlock
        key={`code-${idx++}`}
        language={match[1] ?? ""}
        code={match[2].replace(/\n$/, "")}
      />,
    );
    lastIndex = fenceRegex.lastIndex;
  }

  if (lastIndex < content.length) {
    parts.push(
      ...renderTextSegment(
        content.slice(lastIndex),
        isUser,
        `txt-${idx++}`,
      ),
    );
  }

  return <div className="space-y-0.5 text-[13px]">{parts}</div>;
}

export const MarkdownContent = memo(MarkdownContentComponent);
