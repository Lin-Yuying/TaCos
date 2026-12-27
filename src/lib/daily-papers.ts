/** Daily Papers parsing reconstructed from the 3.0.0 desktop build. No DB imports. */
export const DAILY_PAPERS_TITLE = "每日论文";
export type DailyPaperEntry = { date: string; title: string; body: string; preview: string };

export function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T00:00:00Z");
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

export function paperEntry(date: string, heading: string, lines: string[]): DailyPaperEntry {
  let body = lines.join("\n").trim();
  const boldTitle = /^\*\*([^*\n]+)\*\*[ \t]*(?:\n|$)/.exec(body);
  const title = boldTitle?.[1].trim() || heading.trim() || DAILY_PAPERS_TITLE;
  if (boldTitle) body = body.slice(boldTitle[0].length).trimStart();
  const rows = body.split(/\r?\n/);
  const abstract = rows.findIndex(line => /^#{2,6}\s+(摘要(?:要点)?|abstract|summary)\s*$/i.test(line.trim()));
  const end = abstract < 0 ? -1 : rows.findIndex((line, index) => index > abstract && /^#{2,6}\s/.test(line));
  const excerpt = abstract < 0 ? body : rows.slice(abstract + 1, end < 0 ? undefined : end).join("\n").trim();
  return { date, title, body, preview: (excerpt || body).slice(0, 1500) };
}

export function parseDailyPapers(markdown: string) {
  const entries = new Map<string, DailyPaperEntry>();
  const undated: string[] = [];
  let current: { date: string; heading: string; lines: string[] } | null = null;
  let fence: { char: string; length: number } | null = null;
  const push = (line: string) => (current?.lines ?? undated).push(line);
  const flush = () => {
    if (!current) return;
    const entry = paperEntry(current.date, current.heading, current.lines);
    const existing = entries.get(entry.date);
    if (existing) {
      existing.body = [existing.body, entry.title === existing.title ? "" : "### " + entry.title, entry.body].filter(Boolean).join("\n\n");
      existing.preview ||= entry.preview;
    } else entries.set(entry.date, entry);
  };
  for (const line of markdown.split(/\r?\n/)) {
    if (fence) {
      if (new RegExp("^ {0,3}" + fence.char + "{" + fence.length + ",}\\s*$").test(line)) fence = null;
      push(line);
      continue;
    }
    const startFence = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (startFence) { fence = { char: startFence[0], length: startFence.length }; push(line); continue; }
    const heading = /^ {0,3}#{1,3}\s+(\d{4}-\d{2}-\d{2})(?:\s*[｜|—–:：]\s*(.*)|\s*)$/.exec(line);
    if (heading && validDate(heading[1])) {
      flush(); current = { date: heading[1], heading: heading[2] ?? "", lines: [] };
    } else push(line);
  }
  flush();
  return { entries: [...entries.values()].sort((a, b) => b.date.localeCompare(a.date)), undated: undated.join("\n").trim() };
}

export function paperDoi(text: string) {
  const bounded = text.slice(0, 60_000);
  return /\b(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]{1,200})(?=[\s\])>]|$)/i.exec(bounded)?.[1].replace(/[.,;]+$/, "");
}

export function paperArticleUrl(doi: string | null, body: string) {
  const bounded = body.slice(0, 60_000);
  const source = bounded.match(/(?:^|\n)[ \t>*_-]{0,16}(?:DOI|Paper link|Article link|Source|论文链接|原文|来源)[ \t*_:：丨|\]-]{1,16}[^\n]{0,2048}/i)?.[0] ?? "";
  const doiUrl = /https?:\/\/(?:dx\.)?doi\.org\/[^\s<>\])]{1,500}/i.exec(bounded)?.[0];
  const found = paperDoi(doi ?? "") || paperDoi(source) || (doiUrl && paperDoi(doiUrl));
  return found ? "https://doi.org/" + found.split("/").map(encodeURIComponent).join("/") : /https?:\/\/[^\s<>\])]{1,1000}/i.exec(source)?.[0]?.replace(/[.,;]+$/, "") ?? null;
}

export function splitPaperLanguages(body: string) {
  const bounded = body.slice(0, 60_000);
  const divider = /^#{1,6}[ \t]{1,16}(?:中文版本|中文版|Chinese(?: version)?)[ \t]{0,16}$/im.exec(bounded);
  const english = divider ? bounded.slice(0, divider.index).trim() : "";
  const chinese = divider ? bounded.slice(divider.index + divider[0].length).trim() : "";
  const section = (text: string) => ({ body: text, preview: paperEntry("", "", text.split("\n")).preview });
  const primary = section(english);
  const words = primary.preview.match(/[A-Za-z]{2,}/g)?.length ?? 0;
  const characters = primary.preview.match(/[\u3400-\u9fff]/gu)?.length ?? 0;
  return english && chinese && words > 0 && words >= characters
    ? { primary, chinese: section(chinese) }
    : { primary: section(bounded), chinese: null };
}

export function parsePaperPaste(markdown: string, today: string, documentTitle?: string) {
  const text = markdown.trim();
  const { entries } = parseDailyPapers(text);
  if (entries.length > 1) return { error: "This contains several dates. Paste one dated entry at a time." };
  const date = entries[0]?.date ?? today;
  let title = entries[0]?.title;
  let body = entries[0]?.body ?? text;
  if (entries.length) {
    if (title === DAILY_PAPERS_TITLE && documentTitle && documentTitle !== DAILY_PAPERS_TITLE) title = documentTitle;
  } else {
    const heading = /^(?:#{1,3}[ \t]+([^\n]+)|\*\*([^*\n]+)\*\*)[ \t]*(?:\n|$)/.exec(text);
    if (heading) { title = (heading[1] ?? heading[2]).trim(); body = text.slice(heading[0].length).trim(); }
    else if (documentTitle) title = documentTitle;
    else { const [first, ...rest] = text.split(/\r?\n/); title = first?.trim(); body = rest.join("\n").trim(); }
  }
  if (!title || title === DAILY_PAPERS_TITLE || !body) return { error: "Include the paper title and notes." };
  if (date > today) return { error: "The paper date cannot be in the future." };
  if (title.length > 600 || body.length > 60000) return { error: "The title or notes are too long." };
  const doi = paperDoi(text);
  const source = /biorxiv\.org/i.test(text) || doi?.startsWith("10.1101/") ? "preprint" : "manual";
  body = body.replace(/^(#{1,6} +)(?:Chinese(?: version)?|中文版|中文版本)[ \t]*$/im, "$1中文版本");
  return { paper: { date, title, body, doi, source } };
}

export function paperDocumentId(value: string, workspaceId: string) {
  if (!/^(https?:\/\/|\/)/i.test(value)) return null;
  try {
    const parts = new URL(value, "http://localhost").pathname.split("/").filter(Boolean);
    return parts.length === 3 && parts[0] === workspaceId && parts[1] === "docs" && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(parts[2]) ? parts[2] : null;
  } catch { return null; }
}
