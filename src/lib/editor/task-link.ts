import { DOMSerializer } from "@tiptap/pm/model";
import type { MarkViewConstructor } from "@tiptap/pm/view";
import { resolveEntityHref, type EntityLinkContext, type EntityLinkInfo } from "./entity-link";
import type { Priority } from "@/lib/constants";
import { priorityGlyphParts, TASK_CHIP_FRAME, TASK_CHIP_HOVER } from "@/lib/ui/task-chip";

export function taskIdFromLink(href: string, workspaceId: string, origin: string): string | null {
  // Match the canonical Copy link from the task header. Never treat a link on a
  // different origin or workspace as a task on this server.
  if (!/^(?:https?:\/\/|\/[^/])/i.test(href)) return null;
  try {
    const url = new URL(href, origin);
    if (url.origin !== origin || url.username || url.password || url.hash ||
      url.pathname.replace(/\/$/, "") !== `/${encodeURIComponent(workspaceId)}`) return null;
    const values = [...url.searchParams.entries()];
    if (values.length !== 1 || values[0][0] !== "issue") return null;
    return /^[a-z0-9][a-z0-9-]{0,127}$/i.test(values[0][1]) ? values[0][1] : null;
  } catch {
    return null;
  }
}

export type TaskLinkTitle = { id: string; title: string; identifier: string; priority: Priority };

export function taskLinkTitles(workspaceId: string) {
  const requests = new Map<string, Promise<TaskLinkTitle | null>>();
  return (id: string) => {
    let request = requests.get(id);
    if (!request) {
      request = fetch(`/api/internal/${encodeURIComponent(workspaceId)}/issues/${encodeURIComponent(id)}?reference=1`)
        .then(async (response) => response.ok ? (await response.json()) as TaskLinkTitle : null)
        .catch(() => { requests.delete(id); return null; });
      requests.set(id, request);
    }
    return request;
  };
}

export function entityLinkMarkView(context: EntityLinkContext): MarkViewConstructor {
  return (mark, view, inline) => {
    const doc = view.dom.ownerDocument;
    const { dom } = DOMSerializer.renderSpec(doc, mark.type.spec.toDOM!(mark, inline));
    const link = dom as HTMLAnchorElement;
    const origin = doc.location.origin;
    const target = resolveEntityHref(String(mark.attrs.href ?? ""), context, origin);
    if (!target) return { dom: link };

    const content = doc.createElement("span");
    link.append(content);
    let info: EntityLinkInfo | null = null;
    let alive = true;
    let chip: HTMLSpanElement | null = null;
    const rawUrl = () => {
      const label = resolveEntityHref(content.textContent ?? "", context, origin);
      return label?.kind === target.kind && label.id === target.id;
    };
    const render = () => {
      if (!alive) return;
      if (!info || !rawUrl()) {
        chip?.remove();
        chip = null;
        content.classList.remove("sr-only");
        link.removeAttribute("data-doc-task-link");
        link.removeAttribute("data-entity-reference");
        link.removeAttribute("data-entity-reference-kind");
        link.removeAttribute("aria-label");
        return;
      }
      if (chip) return;
      chip = doc.createElement("span");
      chip.contentEditable = "false";
      if (target.kind === "task") chip.dataset.taskLinkLabel = "";
      chip.className = `${TASK_CHIP_FRAME} ${TASK_CHIP_HOVER}`;
      const icon = chipIcon(doc, info);
      chip.append(icon);
      if (target.kind === "task" && info.identifier) {
        const identifier = doc.createElement("span");
        identifier.textContent = info.identifier;
        identifier.className = "shrink-0 text-muted";
        identifier.dataset.taskLinkIdentifier = "";
        chip.append(identifier);
      }
      const name = doc.createElement("span");
      name.textContent = info.title;
      name.className = "min-w-0 truncate";
      if (target.kind === "task") name.dataset.taskLinkTitle = "";
      chip.append(name);
      content.classList.add("sr-only");
      link.prepend(chip);
      if (target.kind === "task") link.dataset.docTaskLink = target.id;
      link.dataset.entityReference = target.id;
      link.dataset.entityReferenceKind = target.kind;
      link.setAttribute("aria-label", [info.identifier, info.title].filter(Boolean).join(" "));
    };

    let started = false;
    const update = () => {
      if (!started && rawUrl()) {
        started = true;
        void context.lookup(target).then((entry) => { info = entry; render(); });
      }
      render();
    };
    const observer = new MutationObserver(update);
    observer.observe(content, { subtree: true, childList: true, characterData: true });
    link.addEventListener("click", (event) => {
      if (!chip || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      event.stopPropagation();
      context.open(target);
    });
    return {
      dom: link,
      contentDOM: content,
      ignoreMutation: (record) => record.type !== "selection" &&
        (!content.contains(record.target) || record.type === "attributes"),
      destroy: () => { alive = false; observer.disconnect(); },
    };
  };
}

function chipIcon(doc: Document, info: EntityLinkInfo) {
  if (info.kind !== "task" && info.icon) {
    const icon = doc.createElement("span");
    icon.className = "shrink-0";
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = info.icon;
    return icon;
  }
  const svg = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
  for (const [key, value] of Object.entries({
    viewBox: info.kind === "task" ? "0 0 14 14" : "0 0 16 16",
    width: "13", height: "13", "aria-hidden": "true", class: "shrink-0",
  })) svg.setAttribute(key, value);
  if (info.kind === "task") {
    for (const { tag, attrs } of priorityGlyphParts(info.priority ?? 0)) {
      const part = doc.createElementNS(svg.namespaceURI, tag);
      for (const [key, value] of Object.entries(attrs)) if (value !== undefined) part.setAttribute(key, String(value));
      svg.append(part);
    }
  } else {
    const path = doc.createElementNS(svg.namespaceURI, "path");
    path.setAttribute("d", info.kind === "project" ? "M8 1.5 13.6 4.75v6.5L8 14.5l-5.6-3.25v-6.5L8 1.5Zm-5.6 3.25L8 8l5.6-3.25M8 8v6.5" : "M4 2h5l3 3v9H4zM9 2v4h3M6 8h4M6 11h4");
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", info.kind === "project" ? info.color ?? "currentColor" : "currentColor");
    path.setAttribute("stroke-width", "1.4");
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");
    svg.append(path);
  }
  return svg;
}
