"use client";

import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { SETTINGS_PAGE, SETTINGS_SCROLL, SETTINGS_TITLE } from "@/lib/page-chrome";
import { useEffect, useState } from "react";
import { useT } from "./i18n-context";
import { fileSizeLabel, timeAgo } from "@/lib/format";

export type TransferJobView = {
  id: string;
  kind: "export" | "import";
  status: "queued" | "running" | "done" | "failed";
  phase: string;
  progress: number;
  summary: Record<string, unknown>;
  error: string | null;
  artifactName: string | null;
  artifactBytes: number | null;
  targetWorkspaceId: string | null;
  downloadUrl: string | null;
  createdAt: string;
  finishedAt: string | null;
};

const RUNNING = new Set(["queued", "running"]);

function jobCounts(job: TransferJobView): Record<string, number> {
  const counts = job.summary.counts;
  return counts && typeof counts === "object" && !Array.isArray(counts)
    ? (counts as Record<string, number>)
    : {};
}

export function ExportView({
  workspaceId,
  initialJobs,
  capBytes,
}: {
  workspaceId: string;
  workspaceName?: string;
  initialJobs: TransferJobView[];
  capBytes: number;
}) {
  const t = useT();
  const [jobs, setJobs] = useState(initialJobs);
  const [job, setJob] = useState<TransferJobView | null>(
    initialJobs.find((entry) => RUNNING.has(entry.status)) ?? null
  );
  const [includeAttachments, setIncludeAttachments] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activeJobId = job && RUNNING.has(job.status) ? job.id : null;
  useEffect(() => {
    if (!activeJobId) return;
    const jobId = activeJobId;
    const timer = setInterval(() => {
      void fetch(`/api/export/workspace/${jobId}`, { cache: "no-store" })
        .then(async (response) => {
          const data = (await response.json()) as TransferJobView & { error?: string };
          if (!response.ok) throw new Error(data.error ?? "Could not read export progress.");
          setJob(data);
          setJobs((previous) => [data, ...previous.filter((entry) => entry.id !== data.id)]);
          if (!RUNNING.has(data.status)) setBusy(false);
        })
        .catch((fetchError) => {
          setError(fetchError instanceof Error ? fetchError.message : "Could not read export progress.");
          setBusy(false);
        });
    }, 1000);
    return () => clearInterval(timer);
  }, [activeJobId]);

  async function start() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/export/workspace", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId, includeAttachments }),
      });
      const data = (await response.json()) as TransferJobView & { error?: string };
      if (!response.ok) throw new Error(data.error ?? "Could not start the export.");
      setJob(data);
      setJobs((previous) => [data, ...previous.filter((entry) => entry.id !== data.id)]);
    } catch (startError) {
      setError(startError instanceof Error ? startError.message : "Could not start the export.");
      setBusy(false);
    }
  }

  const counts = job ? jobCounts(job) : {};
  const omitted = job?.summary.attachments
    ? (job.summary.attachments as { omittedCount?: number }).omittedCount ?? 0
    : 0;
  return (
    <div className={SETTINGS_SCROLL} data-testid="export-page">
      <div className={`max-w-[640px] ${SETTINGS_PAGE}`}>
        <div className="space-y-2">
          <Link href={`/${workspaceId}/settings#advanced`} className="inline-flex items-center gap-1 text-small text-faint transition-colors hover:text-text">
            <ArrowLeft size={13} aria-hidden />
            {t("Back to Advanced")}
          </Link>
          <h1 className={SETTINGS_TITLE}>{t("Export workspace")}</h1>
        </div>

        <section className="space-y-3">
          <label className="flex items-center gap-2 text-body">
            <input
              type="checkbox"
              checked={includeAttachments}
              disabled={busy}
              onChange={(event) => setIncludeAttachments(event.target.checked)}
              data-testid="export-attachments"
            />
            {t("Include attachments (up to {size})", { size: fileSizeLabel(capBytes) })}
          </label>
          <p className="text-small leading-relaxed text-faint">
            {t("Files over the cap are listed in the archive manifest and skipped. No passwords, API key hashes or model keys are ever included.")}
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={busy || Boolean(job && RUNNING.has(job.status))}
              onClick={() => void start()}
              data-testid="export-start"
              className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small bg-accent font-medium text-white transition-[color,background-color,opacity,scale] duration-120 ease-out hover:bg-accent-hover active:enabled:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
            >
              {job && RUNNING.has(job.status) ? t("Exporting…") : t("Start export")}
            </button>
            {job && RUNNING.has(job.status) && (
              <span className="text-small text-muted">{t("You can leave this page; the export keeps running.")}</span>
            )}
          </div>
          {error && (
            <p role="alert" data-testid="export-error" className="text-small text-danger">
              {error}
            </p>
          )}
        </section>

        {job && (
          <section className="space-y-2">
            <h2 className="text-small font-semibold text-muted">{t("Export progress")}</h2>
            <div className="space-y-2 rounded-lg border border-border p-3" data-testid="export-progress">
              {job.status === "done" ? (
                <div className="flex flex-wrap items-center gap-3">
                  <span className="min-w-0 flex-1 text-body tabular-nums">
                    {t("{tasks} tasks · {documents} documents · {attachments} attachments", {
                      tasks: counts.tasks ?? 0,
                      documents: counts.documents ?? 0,
                      attachments: counts.attachments ?? 0,
                    })}
                    <span className="mt-1 block text-small text-faint">
                      {t("The download link works for 15 minutes. Start another export to get a fresh one.")}
                    </span>
                  </span>
                  <a
                    href={job.downloadUrl ?? "#"}
                    data-testid="export-download"
                    className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small border border-border text-text transition-colors bg-bg hover:bg-active"
                  >
                    {t("Download")}
                  </a>
                </div>
              ) : (
                <>
                  <div className="flex items-baseline justify-between gap-3 text-small">
                    <span data-testid="export-phase">{t(job.phase || "Queued")}</span>
                    <span className="tabular-nums text-muted">{job.progress}%</span>
                  </div>
                  <div
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={job.progress}
                    aria-label={t("Export progress")}
                    className="h-1.5 overflow-hidden rounded-full bg-elevated"
                  >
                    <div
                      className={`h-full rounded-full ${job.status === "failed" ? "bg-danger" : "bg-accent"}`}
                      style={{ width: `${job.progress}%` }}
                    />
                  </div>
                </>
              )}
              {omitted > 0 && (
                <p className="text-small tabular-nums text-muted">
                  {t("{count} attachments were left out of the archive.", { count: omitted })}
                </p>
              )}
              {job.status === "failed" && job.error && (
                <p role="alert" data-testid="export-error" className="text-small text-danger">
                  {job.error}
                </p>
              )}
            </div>
          </section>
        )}

        <section className="space-y-2" data-testid="export-history">
          <h2 className="text-small font-semibold text-muted">{t("Recent exports")}</h2>
          {jobs.length === 0 ? (
            <p className="text-small text-muted">{t("No exports yet.")}</p>
          ) : (
            <ul className="space-y-0.5 rounded-xl border border-border bg-bg p-1.5">
              {jobs.map((entry) => (
                <li key={entry.id} data-testid="export-job-row" className="flex items-center gap-3 rounded-lg px-3 py-2 transition-colors hover:bg-surface">
                  <span className="min-w-0 flex-1 text-body tabular-nums">
                    {timeAgo(entry.createdAt)}
                    <span className="mt-0.5 block truncate text-small tabular-nums text-faint">
                      {entry.status === "done"
                        ? entry.artifactBytes !== null ? fileSizeLabel(entry.artifactBytes) : t("Done")
                        : entry.status === "failed" ? t("Failed") : `${t(entry.phase || "Queued")} · ${entry.progress}%`}
                    </span>
                  </span>
                  {entry.downloadUrl && (
                    <a
                      href={entry.downloadUrl}
                      className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small border border-border text-text transition-colors bg-bg hover:bg-active"
                    >
                      {t("Download")}
                    </a>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
