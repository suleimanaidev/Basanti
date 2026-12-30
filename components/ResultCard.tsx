"use client";

import { Fragment, type ReactNode } from "react";

/**
 * Full long-form result shown directly in the chat panel (web search, email,
 * Drive, YouTube, task lists). This content never goes to the Voice Agent/TTS.
 */

type Props = {
  resultId: string;
  title: string;
  content: string;
  summary?: string;
  pdfUrl?: string | null;
  pdfBusy?: boolean;
  onMakePdf?: (resultId: string) => void;
};

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const re = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|\*\*([^*]+)\*\*/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) nodes.push(text.slice(last, m.index));
    if (m[1] !== undefined && m[2] !== undefined) {
      const isRef = /^\d{1,2}$/.test(m[1].trim());
      nodes.push(
        <a
          key={`${keyPrefix}-l-${i++}`}
          href={m[2]}
          target="_blank"
          rel="noopener noreferrer"
          className={
            isRef
              ? "text-[10px] align-super text-[var(--neon-cyan)] font-semibold hover:brightness-125"
              : "text-[var(--neon-cyan)] underline underline-offset-2 break-all hover:brightness-125"
          }
        >
          {isRef ? `[${m[1].trim()}]` : m[1]}
        </a>
      );
    } else if (m[3] !== undefined) {
      nodes.push(<strong key={`${keyPrefix}-b-${i++}`} className="font-semibold text-white/90">{m[3]}</strong>);
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

function renderMarkdown(md: string): ReactNode[] {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const out: ReactNode[] = [];
  let para: string[] = [];
  let list: { type: "ul" | "ol"; items: string[] } | null = null;
  let key = 0;

  const flushPara = () => {
    if (!para.length) return;
    const text = para.join(" ");
    out.push(
      <p key={`p-${key++}`} dir="auto" className="text-[12.5px] leading-relaxed text-white/80 my-1">
        {renderInline(text, `p${key}`)}
      </p>
    );
    para = [];
  };
  const flushList = () => {
    if (!list) return;
    const items = list.items.map((it, idx) => (
      <li key={`li-${key}-${idx}`} dir="auto" className="text-[12.5px] leading-relaxed text-white/80">
        {renderInline(it, `li${key}-${idx}`)}
      </li>
    ));
    if (list.type === "ul") {
      out.push(<ul key={`ul-${key++}`} className="list-disc pl-5 my-1 flex flex-col gap-0.5">{items}</ul>);
    } else {
      out.push(<ol key={`ol-${key++}`} className="list-decimal pl-5 my-1 flex flex-col gap-0.5">{items}</ol>);
    }
    list = null;
  };

  for (const raw of lines) {
    const line = raw.trimEnd();
    const h = line.match(/^(#{1,3})\s+(.*)$/);
    if (h) {
      flushPara();
      flushList();
      const level = h[1].length;
      const text = h[2].trim();
      if (level === 1) {
        out.push(
          <h2 key={`h-${key++}`} dir="auto" className="text-[15px] font-bold neon-text mt-1 mb-1">
            {renderInline(text, `h${key}`)}
          </h2>
        );
      } else if (level === 2) {
        out.push(
          <h3 key={`h-${key++}`} dir="auto" className="text-[13.5px] font-semibold text-[var(--neon-cyan)] mt-2.5 mb-0.5">
            {renderInline(text, `h${key}`)}
          </h3>
        );
      } else {
        out.push(
          <h4 key={`h-${key++}`} dir="auto" className="text-[12.5px] font-semibold text-white/85 mt-2 mb-0.5">
            {renderInline(text, `h${key}`)}
          </h4>
        );
      }
      continue;
    }
    if (!line.trim()) {
      flushPara();
      flushList();
      continue;
    }
    const ul = line.match(/^\s*[-*]\s+(.*)$/);
    const ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (ul || ol) {
      flushPara();
      const type = ul ? "ul" : "ol";
      if (list && list.type !== type) flushList();
      if (!list) list = { type, items: [] };
      list.items.push((ul ? ul[1] : ol![1]).trim());
      continue;
    }
    flushList();
    para.push(line.trim());
  }
  flushPara();
  flushList();
  return out;
}

export function MarkdownBody({ content }: { content: string }) {
  return <div className="result-body flex flex-col gap-0.5">{renderMarkdown(content)}</div>;
}

export default function ResultCard({ resultId, title, content, summary, pdfUrl, pdfBusy, onMakePdf }: Props) {
  return (
    <div
      className="result-card self-start w-full max-w-[96%] rounded-xl border border-[var(--neon-cyan)]/30 bg-white/[0.04] px-3 py-2.5 flex flex-col gap-1.5"
      data-result-id={resultId}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="text-[13px] font-semibold text-white/90 break-words min-w-0" dir="auto">{title}</div>
        <div className="flex items-center gap-1.5 shrink-0">
          {pdfUrl ? (
            <a
              href={pdfUrl}
              download
              className="px-2.5 py-1 rounded-full bg-gradient-to-r from-[var(--neon-purple)] to-[var(--neon-cyan)] text-white text-[11px] font-semibold hover:brightness-110 transition-all"
            >
              Download PDF
            </a>
          ) : onMakePdf ? (
            <button
              type="button"
              disabled={pdfBusy}
              onClick={() => onMakePdf(resultId)}
              className="px-2.5 py-1 rounded-full border border-[var(--neon-cyan)]/50 text-[var(--neon-cyan)] text-[11px] font-medium hover:bg-[var(--neon-cyan)]/15 transition-colors disabled:opacity-50"
            >
              {pdfBusy ? "Making PDF…" : "Make PDF"}
            </button>
          ) : null}
        </div>
      </div>
      <MarkdownBody content={content || summary || title} />
      {summary && !content.toLowerCase().includes(summary.toLowerCase()) && (
        <div className="text-[11px] opacity-50" dir="auto">{summary}</div>
      )}
    </div>
  );
}
