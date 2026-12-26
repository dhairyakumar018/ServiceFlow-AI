import { useState } from "react";
import { Check, Copy } from "lucide-react";

function highlightJson(json: string): JSX.Element[] {
  const regex =
    /("(?:\\u[a-fA-F0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)/g;
  const parts: JSX.Element[] = [];
  let last = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = regex.exec(json)) !== null) {
    if (match.index > last) {
      parts.push(<span key={key++}>{json.slice(last, match.index)}</span>);
    }
    const token = match[0];
    let cls = "text-amber-300";
    if (/^"/.test(token)) {
      cls = /:$/.test(token) ? "text-sky-300" : "text-emerald-300";
    } else if (/true|false/.test(token)) {
      cls = "text-violet-300";
    } else if (/null/.test(token)) {
      cls = "text-slate-400 italic";
    }
    parts.push(<span key={key++} className={cls}>{token}</span>);
    last = regex.lastIndex;
  }
  if (last < json.length) parts.push(<span key={key++}>{json.slice(last)}</span>);
  return parts;
}

export function JsonViewer({ data, maxHeight = "260px" }: { data: unknown; maxHeight?: string }) {
  const [copied, setCopied] = useState(false);
  const formatted = JSON.stringify(data, null, 2);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(formatted);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch {
      /* ignore */
    }
  }

  return (
    <div className="relative overflow-hidden rounded-md border border-slate-800 bg-[#0B1220]">
      <button
        onClick={handleCopy}
        className="absolute right-2 top-2 inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800/90 px-2 py-0.5 text-[11px] font-medium text-slate-200 hover:bg-slate-700"
      >
        {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
        {copied ? "Copied" : "Copy"}
      </button>
      <pre
        style={{ maxHeight }}
        className="overflow-auto p-3 pr-16 font-mono text-[11.5px] leading-relaxed text-slate-200"
      >
        {highlightJson(formatted)}
      </pre>
    </div>
  );
}
