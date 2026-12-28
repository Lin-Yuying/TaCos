import { Suspense } from "react";
import Link from "next/link";
import { Archive, ArchiveRestore, ArrowLeft, FileText } from "lucide-react";
import { connection } from "next/server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getSessionUser, requireWorkspace } from "@/lib/auth";
import { getPage, listPageMetadata } from "@/lib/pages";
import { DAILY_PAPERS_TITLE, paperArticleUrl, paperDocumentId, parseDailyPapers, parsePaperPaste, splitPaperLanguages } from "@/lib/daily-papers";
import { addDailyPaper, dailyPaperLinkRef, listDailyPapers, paperDay, setDailyPaperArchive } from "@/lib/daily-paper-store";
import { personalPluginInstalled } from "@/lib/plugins";
import { DailyPaperCard } from "@/components/daily-paper-card";
import { DailyPaperPaste, type DailyPaperPasteState } from "@/components/daily-paper-paste";
import { PageHead, ICON_BTN } from "@/components/ui/page-head";
import { translator } from "@/lib/i18n";
import { resolveLocale } from "@/lib/locale";
import { READING_PAGE_STYLE } from "@/lib/page-chrome";

type Props = { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ archive?: string; paper?: string }> };
const BUTTON = "inline-flex h-[30px] items-center justify-center gap-1.5 rounded-lg px-2.5 text-small font-medium text-muted transition-colors hover:bg-active hover:text-text focus-visible:outline-2";

async function Papers({ params, searchParams }: Props) {
  await connection();
  const { workspaceId } = await params;
  const sessionUser = await getSessionUser();
  if (!sessionUser) redirect("/login");
  const { user } = await requireWorkspace(workspaceId);
  if (!personalPluginInstalled(workspaceId, user.id, "daily-papers")) redirect(`/${workspaceId}/settings#plugins`);
  const locale = await resolveLocale(user);
  const t = translator(locale);
  const query = await searchParams;
  const href = `/${workspaceId}/daily-papers`;
  const scope = { workspaceId, userId: user.id };
  const cutoff = paperDay(-6);
  const papers = listDailyPapers(scope);
  const archived = (paper: typeof papers[number]) => !!paper.archivedAt || paper.date < cutoff;
  const linked = typeof query.paper === "string" && /^[\w-]{43}$/.test(query.paper)
    ? papers.find(paper => dailyPaperLinkRef(scope, paper.date) === query.paper) : undefined;
  const archive = linked ? archived(linked) : query.archive === "1";
  const visible = papers.filter(paper => archived(paper) === archive);
  const original = (await listPageMetadata(workspaceId, user.id)).find(page => !page.shared && page.createdBy === user.id && !page.parentId && !page.projectId && page.title === DAILY_PAPERS_TITLE);

  async function paste(_previous: DailyPaperPasteState, form: FormData): Promise<DailyPaperPasteState> {
    "use server";
    const active = await getSessionUser();
    if (!active) redirect("/login");
    let viewer: typeof active;
    try {
      viewer = (await requireWorkspace(workspaceId)).user;
    } catch {
      return { error: "You no longer have access to this workspace." };
    }
    if (!personalPluginInstalled(workspaceId, viewer.id, "daily-papers")) redirect(`/${workspaceId}/settings#plugins`);
    const value = form.get("paste");
    if (typeof value !== "string" || !value.trim() || value.length > 61000) return { error: "Paste one paper or document link." };
    try {
      let text = value.trim();
      let title: string | undefined;
      if (/^(?:https?:\/\/|\/)\S+$/i.test(text)) {
        const id = paperDocumentId(text, workspaceId);
        if (!id) return { error: "Use a TaCos document link from this workspace, or paste the notes as Markdown." };
        const document = await getPage(workspaceId, id, viewer.id);
        if (!document) return { error: "That document is unavailable to your account." };
        text = document.doc; title = document.title;
      }
      const parsed = parsePaperPaste(text, paperDay(), title);
      if (parsed.error || !parsed.paper) return { error: parsed.error };
      if (!addDailyPaper({ workspaceId, userId: viewer.id }, parsed.paper).created) return { error: "This date or DOI is already saved. The existing paper was not changed." };
    } catch { return { error: "Could not save the paper. Your text is still here." }; }
    revalidatePath(href);
    redirect(href);
  }

  async function toggle(date: string, next: boolean) {
    "use server";
    const active = await getSessionUser();
    if (!active) redirect("/login");
    let viewer: typeof active;
    try {
      viewer = (await requireWorkspace(workspaceId)).user;
    } catch {
      redirect("/login");
    }
    if (!personalPluginInstalled(workspaceId, viewer.id, "daily-papers")) redirect(`/${workspaceId}/settings#plugins`);
    setDailyPaperArchive({ workspaceId, userId: viewer.id }, date, next);
    revalidatePath(href);
    redirect(href + (next ? "" : "?archive=1"));
  }

  async function copyOriginal() {
    "use server";
    const active = await getSessionUser();
    if (!active) redirect("/login");
    let viewer: typeof active;
    try {
      viewer = (await requireWorkspace(workspaceId)).user;
    } catch {
      redirect("/login");
    }
    if (!personalPluginInstalled(workspaceId, viewer.id, "daily-papers")) redirect(`/${workspaceId}/settings#plugins`);
    const original = (await listPageMetadata(workspaceId, viewer.id)).find(page => !page.shared && page.createdBy === viewer.id && !page.parentId && !page.projectId && page.title === DAILY_PAPERS_TITLE);
    const document = original && await getPage(workspaceId, original.id, viewer.id);
    if (document && !document.shared && document.createdBy === viewer.id) {
      for (const entry of parseDailyPapers(document.doc).entries) {
        if (entry.body.trim() && entry.date <= paperDay() && entry.body.length <= 60000 && entry.title.length <= 600) {
          addDailyPaper({ workspaceId, userId: viewer.id }, { ...entry, source: "manual" });
        }
      }
    }
    revalidatePath(href);
    redirect(href);
  }

  const archivedCount = papers.filter(archived).length;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <PageHead
        title={archive ? t("Daily Papers Archive") : t("Daily Papers")}
        actions={
          <div className="flex items-center gap-1">
            {!archive && <DailyPaperPaste key={papers.length} action={paste} buttonClass={ICON_BTN} />}
            <Link
              href={archive ? href : href + "?archive=1"}
              className={archivedCount && !archive ? BUTTON : ICON_BTN}
              aria-label={archive ? t("Back to recent papers") : t("Open archive")}
              title={archive ? t("Back to recent papers") : t("Open archive")}
            >
              {archive ? <ArrowLeft size={16} /> : <Archive size={16} />}
              {!archive && archivedCount > 0 && <span className="tabular-nums">{archivedCount}</span>}
            </Link>
          </div>
        }
      />
      <div data-testid="daily-papers-scroll" className="min-h-0 flex-1 overflow-y-auto" style={{ scrollbarGutter: "stable" }}>
        <div className="space-y-3 px-6 pb-8 pt-5" style={READING_PAGE_STYLE}>
          {!archive && original && papers.length === 0 && (
            <form action={copyOriginal}>
              <button className={BUTTON} type="submit">{t("Copy dated entries from the original document")}</button>
            </form>
          )}
          {query.paper && !linked && <p role="status" className="text-small text-muted">{t("This paper is unavailable to your account.")}</p>}
          {visible.length === 0 && (
            <div className="flex flex-col items-center px-6 pt-[140px] text-center">
              <span className="mb-3.5 grid size-8 place-items-center rounded-lg bg-surface text-muted shadow-[inset_0_0_0_1px_var(--color-border)]" aria-hidden>
                {archive ? <Archive size={16} strokeWidth={1.75} /> : <FileText size={16} strokeWidth={1.75} />}
              </span>
              <p className="m-0 mb-1.5 text-lead font-semibold text-text">
                {archive ? t("The archive is empty.") : t("No papers in the last seven days.")}
              </p>
              {!archive && (
                <p className="m-0 max-w-[400px] text-balance text-body leading-[1.6] text-muted">
                  {t("Click + in the top right to paste Markdown notes or a TaCos document link.")}
                </p>
              )}
            </div>
          )}
          {visible.map(paper => {
            const { primary, chinese } = splitPaperLanguages(paper.body);
            const isLinked = linked?.date === paper.date;
            return <DailyPaperCard key={paper.date + (isLinked ? ":linked" : "")} entry={{ date: paper.date, title: paper.title, ...primary }} chinese={chinese}
              paperHref={href + "?paper=" + dailyPaperLinkRef(scope, paper.date)} linked={isLinked} articleUrl={paperArticleUrl(paper.doi, paper.body)} preprint={paper.source === "preprint"}
              actions={paper.date >= cutoff && <form action={toggle.bind(null, paper.date, !archive)}><button type="submit" title={archive ? t("Restore") : t("Archive")} aria-label={archive ? t("Restore") : t("Archive")}
                className="flex size-8 items-center justify-center rounded-md text-muted hover:bg-elevated hover:text-text">{archive ? <ArchiveRestore size={16} /> : <Archive size={16} />}</button></form>} />;
          })}
        </div>
      </div>
    </div>
  );
}

export default function Page(props: Props) {
  return <Suspense fallback={null}><Papers {...props} /></Suspense>;
}
