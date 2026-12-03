"use client";
import { useState } from "react";
import { CodeBlockLowlight } from "@tiptap/extension-code-block-lowlight";
import { NodeViewContent, NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { CodeCardToolbar, CodeFoldPreview, codeCardFrame } from "@/components/code-block-controls";
import { documentLowlight } from "@/lib/editor/lowlight";

function DocumentCodeNode({ node, editor, updateAttributes }: NodeViewProps) {
  const [collapsed, setCollapsed] = useState(false);
  return <NodeViewWrapper data-document-code data-code-folded={collapsed ? "" : undefined} className={codeCardFrame(collapsed)}
    onDragStart={(event: React.DragEvent) => {
      event.preventDefault();
      event.stopPropagation();
    }}>
    <CodeCardToolbar lang={String(node.attrs.language ?? "")} code={node.textContent} collapsed={collapsed}
      onLanguageChange={editor.isEditable ? (lang) => updateAttributes({ language: lang || null }) : undefined}
      onToggle={() => {
        if (!collapsed && editor.state.selection.$from.parent === node) editor.commands.blur();
        setCollapsed((value) => !value);
      }} />
    {collapsed && <CodeFoldPreview code={node.textContent} lang={String(node.attrs.language ?? "")} />}
    <NodeViewContent<"pre"> as="pre" hidden={collapsed} className="font-mono text-small leading-relaxed text-text" />
  </NodeViewWrapper>;
}

export const DocumentCodeBlock = CodeBlockLowlight.extend({
  draggable: false,
  addNodeView() { return ReactNodeViewRenderer(DocumentCodeNode, { contentDOMElementTag: "code" }); },
}).configure({ lowlight: documentLowlight, defaultLanguage: null });
