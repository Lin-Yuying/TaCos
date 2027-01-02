"use client";

import { useEffect, useMemo, useState } from "react";
import { VirtualStack } from "@/components/ui/virtual-stack";
import { useT } from "@/components/i18n-context";
import { docDiffItems, type DiffSegment, type DocDiffCell, type DocDiffItem } from "@/lib/doc-diff-render";
import { safeEditorImageSrc } from "@/lib/editor/extensions";
import { parseInline, type Block, type Inline, type TableAlign } from "@/lib/markdown";

const segmentClass = (kind: DiffSegment["kind"]) =>
  kind === "add"
    ? "bg-code-string/10 text-text"
    : kind === "del"
      ? "bg-danger/10 text-muted line-through"
      : "text-text";

function DiffSegments({ segments }: { segments: DiffSegment[] }) {
  if (segments.length === 0) return null;
  return (
    <span data-doc-diff-inline className="whitespace-pre-wrap break-words leading-relaxed">
      {segments.map((segment, i) => (
        <span key={i} data-diff={segment.kind} className={segmentClass(segment.kind)}>
          {segment.text}
        </span>
      ))}
    </span>
  );
}

function DiffInlines({ nodes }: { nodes: Inline[] }) {
  return (
    <>
      {nodes.map((node, i) => {
        switch (node.type) {
          case "bold":
            return (
              <strong key={i} className="font-semibold">
                {node.text}
              </strong>
            );
          case "italic":
            return <em key={i}>{node.text}</em>;
          case "bolditalic":
            return (
              <strong key={i} className="font-semibold">
                <em>{node.text}</em>
              </strong>
            );
          case "strike":
            return <s key={i}>{node.text}</s>;
          case "code":
            return (
              <code key={i} className="rounded bg-elevated px-1 py-0.5 font-mono text-[0.875em]">
                {node.text}
              </code>
            );
          case "color":
            return (
              <span key={i} style={{ color: node.color }}>
                <DiffInlines nodes={node.children} />
              </span>
            );
          case "link":
            return (
              <a key={i} href={node.href} className="text-accent underline underline-offset-2">
                {node.text}
              </a>
            );
          default:
            return <span key={i}>{node.text}</span>;
        }
      })}
    </>
  );
}

function DiffBlock({ block, tone }: { block: Block; tone: "same" | "add" | "del" }) {
  const frame =
    tone === "add"
      ? "rounded bg-code-string/10 px-1 py-0.5"
      : tone === "del"
        ? "rounded bg-danger/10 px-1 py-0.5 text-muted line-through"
        : "text-muted";
  switch (block.kind) {
    case "heading": {
      const level = Math.min(6, Math.max(1, block.level));
      const sizes = ["text-heading", "text-title", "text-lead", "text-body", "text-body", "text-body"];
      const spacing = level <= 2 ? "mt-5 mb-1.5 first:mt-0" : "mt-4 mb-1 first:mt-0";
      return (
        <div className={`${spacing} ${frame}`} data-diff={tone}>
          <div className={`text-balance font-semibold ${sizes[level - 1]}`}>
            <DiffInlines nodes={block.text} />
          </div>
        </div>
      );
    }
    case "paragraph":
      return (
        <p className={`whitespace-pre-wrap text-body leading-relaxed ${frame}`} data-diff={tone}>
          {block.lines.map((line, i) => (
            <span key={i}>
              <DiffInlines nodes={line} />
              {i < block.lines.length - 1 ? "\n" : ""}
            </span>
          ))}
        </p>
      );
    case "toggle":
      return (
        <div className={`space-y-2 ${frame}`} data-diff={tone}>
          <div className="text-body font-medium">
            <DiffInlines nodes={block.summary} />
          </div>
          {block.body.map((child, i) => (
            <DiffBlock key={i} block={child} tone={tone} />
          ))}
        </div>
      );
    case "callout":
      return (
        <aside className={`space-y-2 rounded-r-md border-l-2 border-border-strong pl-3 ${frame}`} data-diff={tone}>
          {block.body.map((child, i) => (
            <DiffBlock key={i} block={child} tone={tone} />
          ))}
        </aside>
      );
    case "quote":
      return (
        <blockquote
          className={`border-l-2 border-border pl-3 text-body leading-relaxed ${frame}`}
          data-diff={tone}
        >
          {block.lines.map((line, i) => (
            <span key={i}>
              <DiffInlines nodes={line} />
              {i < block.lines.length - 1 ? "\n" : ""}
            </span>
          ))}
        </blockquote>
      );
    case "code":
      return (
        <pre
          className={`overflow-x-auto rounded border border-border bg-elevated px-2 py-1 font-mono text-small leading-relaxed ${frame}`}
          data-diff={tone}
        >
          {block.body}
        </pre>
      );
    case "divider":
      return <hr className="my-2 border-border" data-diff={tone} />;
    case "table": {
      const cellKind = tone === "same" ? ("same" as const) : tone;
      return (
        <DiffTable
          align={block.align}
          header={block.header.map((text) => ({ kind: cellKind, text }))}
          rows={block.rows.map((row) => row.map((text) => ({ kind: cellKind, text })))}
        />
      );
    }
    case "list": {
      const Tag = block.ordered ? "ol" : "ul";
      const listStyle = block.ordered ? "list-decimal" : "list-disc";
      return (
        <Tag className={`space-y-0.5 pl-5 text-body leading-relaxed ${listStyle} ${frame}`} data-diff={tone}>
          {block.items.map((item, i) => (
            <li key={i} style={{ marginLeft: `${Math.min(6, Math.max(0, item.depth)) * 16}px` }}>
              <DiffInlines nodes={item.text} />
            </li>
          ))}
        </Tag>
      );
    }
    case "todo":
      return (
        <ul className={`space-y-0.5 text-body leading-relaxed ${frame}`} data-diff={tone}>
          {block.items.map((item, i) => (
            <li
              key={i}
              className="flex items-start gap-2"
              style={{ marginLeft: `${Math.min(6, Math.max(0, item.depth)) * 16}px` }}
            >
              <input
                type="checkbox"
                checked={item.checked}
                readOnly
                disabled
                className="mt-1 shrink-0"
              />
              <span className={item.checked ? "line-through text-muted" : ""}>
                <DiffInlines nodes={item.text} />
              </span>
            </li>
          ))}
        </ul>
      );
    case "image": {
      const src = safeEditorImageSrc(block.src);
      return (
        <figure className={`text-body ${frame}`} data-diff={tone}>
          {src ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={src} alt={block.alt} className="max-h-64 max-w-full rounded border border-border object-contain" />
          ) : (
            <span className="text-small text-muted">[{block.alt || "image"}]</span>
          )}
          {block.alt && <figcaption className="mt-0.5 text-caption text-faint">{block.alt}</figcaption>}
        </figure>
      );
    }
    case "embed":
      return (
        <div
          className={`rounded border border-dashed border-border px-2 py-1 text-small ${frame}`}
          data-diff={tone}
          data-page-embed={block.pageId ?? ""}
        >
          ![[{block.text}]]
        </div>
      );
    default: {
      const _exhaustive: never = block;
      return _exhaustive;
    }
  }
}

function DiffTableCell({ cell }: { cell: DocDiffCell }) {
  switch (cell.kind) {
    case "same":
      return (
        <span>
          <DiffInlines nodes={parseInline(cell.text)} />
        </span>
      );
    case "add":
      return (
        <span data-diff="add" className="rounded bg-code-string/10 px-0.5">
          <DiffInlines nodes={parseInline(cell.text)} />
        </span>
      );
    case "del":
      return (
        <span data-diff="del" className="rounded bg-danger/10 px-0.5 text-muted line-through">
          <DiffInlines nodes={parseInline(cell.text)} />
        </span>
      );
    case "inline":
      return <DiffSegments segments={cell.segments} />;
    default:
      return null;
  }
}

function DiffTable({
  align,
  header,
  rows,
}: {
  align: (TableAlign | null)[];
  header: DocDiffCell[];
  rows: DocDiffCell[][];
}) {
  const [rowLimit,setRowLimit]=useState(100);
  const t=useT();
  const alignOf = (a: TableAlign | null) => (a ? { textAlign: a } : undefined);
  return (
    <div className="my-2 overflow-x-auto">
      <table data-doc-diff-table className="w-full border-collapse text-small">
        <thead>
          <tr>
            {header.map((cell, i) => (
              <th
                key={i}
                className="border border-border bg-elevated/60 px-2 py-1 text-left text-meta font-medium text-muted"
                style={alignOf(align[i] ?? null)}
              >
                <DiffTableCell cell={cell} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.slice(0,rowLimit).map((row, ri) => (
            <tr key={ri}>
              {row.map((cell, ci) => (
                <td key={ci} className="border border-border px-2 py-1 align-top" style={alignOf(align[ci] ?? null)}>
                  <DiffTableCell cell={cell} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {rowLimit<rows.length&&<button className="p-2 text-small tabular-nums text-accent" onClick={()=>setRowLimit(value=>value+100)}>{t("Load more")} ({rows.length-rowLimit})</button>}
    </div>
  );
}

function DiffItem({ item }: { item: DocDiffItem }) {
  const t = useT();
  switch (item.kind) {
    case "gap":
      return (
        <div className="px-1 py-0.5 text-small tabular-nums text-faint" data-doc-diff-gap>
          {t("{count} unchanged blocks", { count: item.count })}
        </div>
      );
    case "same":
      return <DiffBlock block={item.block} tone="same" />;
    case "add":
      return <DiffBlock block={item.block} tone="add" />;
    case "del":
      return <DiffBlock block={item.block} tone="del" />;
    case "inline":
      return (
        <div className="rounded px-1 py-0.5 text-body leading-relaxed" data-doc-diff-inline-block>
          <DiffSegments segments={item.segments} />
        </div>
      );
    case "table":
      return <DiffTable align={item.align} header={item.header} rows={item.rows} />;
    default:
      return null;
  }
}

export function DocDiffRendered({ before, after }: { before: string; after: string }) {
  const t = useT();
  const large=before.length+after.length>64000;
  const direct=useMemo(()=>large?null:docDiffItems(before,after),[before,after,large]);
  const [computed,setComputed]=useState<{before:string;after:string;items?:DocDiffItem[];error?:string}|null>(null);
  const [attempt,setAttempt]=useState(0);
  useEffect(()=>{
    if(!large)return;
    const worker=new Worker(new URL("../lib/workers/doc-diff.ts",import.meta.url));
    worker.onmessage=(event:MessageEvent<{items?:DocDiffItem[];error?:string}>)=>setComputed({before,after,...event.data});
    worker.onerror=()=>setComputed({before,after,error:"Could not load changes. Retry."});
    worker.postMessage({before,after});return()=>worker.terminate();
  },[before,after,large,attempt]);
  const result=computed?.before===before&&computed.after===after?computed:null;
  const items=direct??result?.items;
  if(!items)return <p role="status" className="text-small text-faint">{t(result?.error??"Loading…")}{result?.error&&<button onClick={()=>setAttempt(old=>old+1)}>{t("Retry")}</button>}</p>;
  if (before === after) return <p className="text-small text-faint">{t("No text changed.")}</p>;
  if(items.length>100)return <div data-doc-diff><VirtualStack items={items} keyFor={(_item,index)=>String(index)} estimate={42} style={{height:480,maxHeight:"65dvh",overflow:"auto"}} render={item=><DiffItem item={item}/>}/></div>;
  return (
    <div data-doc-diff className="space-y-3 text-small">
      {items.map((item, index) => (
        <DiffItem key={index} item={item} />
      ))}
    </div>
  );
}
