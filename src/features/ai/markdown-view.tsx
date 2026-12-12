"use client";

import { createContext, memo, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Check, Code2, Copy, Eye } from "lucide-react";
import "katex/dist/katex.min.css";
import { parseChatMarkdown, type ChatBlock, type ChatInline } from "@/lib/ai/chat-markdown";
import { cn } from "@/lib/utils/cn";

/*
 * 7AI's answers drawn from the small Markdown it writes (lib/ai/chat-markdown):
 * text, headings, lists, quotes, tables, formulas and code. Nothing is put in
 * the page as HTML but KaTeX's own output, which escapes what it is given; a
 * page or a drawing the answer writes is shown only in a sandboxed frame that
 * runs no script.
 */

type KatexModule = typeof import("katex");
let katexLoad: Promise<KatexModule> | null = null;
function loadKatex(): Promise<KatexModule> {
  katexLoad ??= import("katex");
  return katexLoad;
}

function MathTex({ tex, display }: { tex: string; display: boolean }) {
  const [html, setHtml] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    loadKatex()
      .then((mod) => {
        const katex = (mod as KatexModule & { default?: KatexModule }).default ?? mod;
        const out = katex.renderToString(tex, {
          displayMode: display,
          throwOnError: false,
          output: "htmlAndMathml",
          strict: "ignore",
          trust: false,
          maxSize: 40,
          maxExpand: 500,
        });
        if (live) setHtml(out);
      })
      .catch(() => {
        if (live) setHtml(null);
      });
    return () => {
      live = false;
    };
  }, [tex, display]);

  if (html === null) {
    return display ? <div className="ai-math-raw">{tex}</div> : <code className="ai-code-inline">{tex}</code>;
  }
  return display ? (
    <div className="ai-math-block" dangerouslySetInnerHTML={{ __html: html }} />
  ) : (
    <span className="ai-math-inline" dangerouslySetInnerHTML={{ __html: html }} />
  );
}

/** True while an answer is being written: each new word fades in as it comes. */
const LiveText = createContext(false);

/** Text cut into words, each in its own span so that a new one can fade in alone. */
function Words({ text }: { text: string }): ReactNode {
  return text.split(/(\s+)/).map((part, index) =>
    part === "" || /^\s+$/.test(part) ? part : (
      <span key={index} className="ai-w">
        {part}
      </span>
    ),
  );
}

function Inline({ nodes }: { nodes: ChatInline[] }): ReactNode {
  const live = useContext(LiveText);
  return nodes.map((node, index) => {
    switch (node.type) {
      case "text":
        return live ? <Words key={index} text={node.value} /> : node.value;
      case "strong":
        return <strong key={index} className="font-semibold text-ink"><Inline nodes={node.children} /></strong>;
      case "em":
        return <em key={index}><Inline nodes={node.children} /></em>;
      case "del":
        return <del key={index}><Inline nodes={node.children} /></del>;
      case "code":
        return <code key={index} className="ai-code-inline">{node.value}</code>;
      case "math":
        return <MathTex key={index} tex={node.value} display={false} />;
      case "link": {
        const outside = /^https?:/i.test(node.href);
        return (
          <a
            key={index}
            href={node.href}
            className="font-medium text-brand-text underline underline-offset-2"
            {...(outside ? { target: "_blank", rel: "noopener noreferrer nofollow" } : {})}
          >
            <Inline nodes={node.children} />
          </a>
        );
      }
      case "br":
        return <br key={index} />;
      default:
        return null;
    }
  });
}

const PREVIEWABLE = new Set(["html", "svg", "xml"]);

function previewDocument(lang: string, value: string): string {
  const base = "<meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><style>html,body{margin:0;padding:12px;font-family:system-ui,sans-serif;background:#fff;color:#1c1917}svg{max-width:100%;height:auto}</style>";
  if (lang === "html") return /<html[\s>]/i.test(value) ? value : `<!doctype html><html><head>${base}</head><body>${value}</body></html>`;
  return `<!doctype html><html><head>${base}</head><body>${value}</body></html>`;
}

function CodeBlock({ lang, value, open }: { lang: string; value: string; open: boolean }) {
  const t = useTranslations("portal.ai");
  const [copied, setCopied] = useState(false);
  const [view, setView] = useState<"code" | "preview">("code");
  const kind = lang.toLowerCase();
  const canPreview = !open && PREVIEWABLE.has(kind) && value.trim().length > 0;

  const copy = () => {
    void navigator.clipboard?.writeText(value).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    });
  };

  return (
    <div className="ai-code">
      <div className="ai-code-head">
        <span className="ai-code-lang">{lang || t("code")}</span>
        <span className="flex items-center gap-1">
          {canPreview ? (
            <button
              type="button"
              className="ai-code-action"
              onClick={() => setView(view === "code" ? "preview" : "code")}
              aria-pressed={view === "preview"}
            >
              {view === "code" ? <Eye className="size-3.5" aria-hidden /> : <Code2 className="size-3.5" aria-hidden />}
              {view === "code" ? t("preview") : t("code")}
            </button>
          ) : null}
          <button type="button" className="ai-code-action" onClick={copy}>
            {copied ? <Check className="size-3.5" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
            {copied ? t("copied") : t("copy")}
          </button>
        </span>
      </div>
      {view === "preview" && canPreview ? (
        <iframe
          title={t("preview")}
          className="ai-code-preview"
          sandbox=""
          referrerPolicy="no-referrer"
          srcDoc={previewDocument(kind, value)}
        />
      ) : (
        <pre className="ai-code-body"><code>{value}</code></pre>
      )}
    </div>
  );
}

function Block({ block }: { block: ChatBlock }): ReactNode {
  switch (block.type) {
    case "paragraph":
      return <p><Inline nodes={block.children} /></p>;
    case "heading": {
      const Tag = (`h${Math.min(block.level + 1, 5)}` as "h2" | "h3" | "h4" | "h5");
      return <Tag className={cn("ai-heading", `ai-h${block.level}`)}><Inline nodes={block.children} /></Tag>;
    }
    case "list": {
      const items = block.items.map((item, index) => (
        <li key={index} className={item.checked !== null ? "ai-task" : undefined}>
          {item.checked !== null ? (
            <input type="checkbox" checked={item.checked} readOnly disabled className="me-2 align-middle accent-brand-600" />
          ) : null}
          <Inline nodes={item.children} />
          {item.sublist ? <Block block={item.sublist} /> : null}
        </li>
      ));
      return block.ordered ? (
        <ol start={block.start !== 1 ? block.start : undefined}>{items}</ol>
      ) : (
        <ul>{items}</ul>
      );
    }
    case "quote":
      return <blockquote>{block.children.map((child, index) => <Block key={index} block={child} />)}</blockquote>;
    case "rule":
      return <hr />;
    case "code":
      return <CodeBlock lang={block.lang} value={block.value} open={block.open} />;
    case "math":
      return <MathTex tex={block.value} display />;
    case "table":
      return (
        <div className="ai-table-wrap">
          <table>
            <thead>
              <tr>
                {block.head.map((cell, index) => (
                  <th key={index} style={{ textAlign: block.align[index] ?? undefined }}><Inline nodes={cell} /></th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, r) => (
                <tr key={r}>
                  {block.head.map((_, c) => (
                    <td key={c} style={{ textAlign: block.align[c] ?? undefined }}><Inline nodes={row[c] ?? []} /></td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    default:
      return null;
  }
}

export const MarkdownView = memo(function MarkdownView({ text, live = false }: { text: string; live?: boolean }) {
  const blocks = useMemo(() => parseChatMarkdown(text), [text]);
  return (
    <LiveText.Provider value={live}>
      <div className="ai-md" data-live={live || undefined}>
        {blocks.map((block, index) => <Block key={index} block={block} />)}
      </div>
    </LiveText.Provider>
  );
});
