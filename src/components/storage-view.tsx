"use client";
import { useEffect,useState } from "react";
import { SETTINGS_PAGE, SETTINGS_SCROLL, SETTINGS_TITLE } from "@/lib/page-chrome";
import { storageUsageAction,auditAttachmentsAction,listRunArchivesAction,artifactStorageConfigAction,saveArtifactStorageConfigAction } from "@/app/storage-actions";
import { useUI } from "./ui-context";
import { useT } from "./i18n-context";
import { clearLocalDraft,exportLocalDrafts,localDraftEntries } from "@/lib/use-stored-json";
import { clearSyncedCollabCache,exportCollabCache,listCollabCaches,type CacheInfo } from "@/lib/ui/collab-cache-management";
type Usage=Extract<Awaited<ReturnType<typeof storageUsageAction>>,{ok:true}>["data"];
const size=(bytes:number)=>bytes<1024?`${bytes}\u00A0B`:bytes<1024*1024?`${(bytes/1024).toFixed(1)}\u00A0KB`:`${(bytes/1024/1024).toFixed(2)}\u00A0MB`;
const INTERNAL_DRAFT_RE = /^(agent-failed-(accepted|attachments|turn)\.|create-task\.fields$|agent-new\.new$|create-new-(issue|project)-dialog\.tsx\.(assigneeIds|projectId|status|priority)$)/;
function isEmptyDraftValue(rawValue: string): boolean {
  const trimmed = rawValue.trim();
  return !trimmed || trimmed === '""' || trimmed === "{}" || trimmed === "[]" || trimmed === "null";
}
function friendlyDraftName(raw: string, t: ReturnType<typeof useT>): string {
  if (raw.startsWith("create-new-issue-dialog.tsx.")) {
    const field = raw.slice("create-new-issue-dialog.tsx.".length);
    const label = field === "title" ? t("Title") : field === "projectId" ? t("Project") : field === "description" ? t("Description") : field === "assigneeIds" ? t("Assignee") : field;
    return `${t("New task")} · ${label}`;
  }
  if (raw.startsWith("create-new-project-dialog.tsx.")) {
    const field = raw.slice("create-new-project-dialog.tsx.".length);
    const label = field === "name" ? t("Name") : field === "description" ? t("Description") : field;
    return `${t("New project")} · ${label}`;
  }
  if (raw.startsWith("task.")) return `${t("Task")} · ${raw.slice(5)}`;
  if (raw.startsWith("doc.")) return `${t("Document")} · ${raw.slice(4)}`;
  return raw;
}
function download(blob:Blob,name:string){const url=URL.createObjectURL(blob),link=document.createElement("a");link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
export function StorageView({workspaceId,admin}:{workspaceId:string;admin:boolean}){
 const t=useT(),{scope,confirm}=useUI(),[error,setError]=useState<string|null>(null),[usage,setUsage]=useState<Usage|null>(null),[busy,setBusy]=useState(false),[drafts,setDrafts]=useState<ReturnType<typeof localDraftEntries>>([]),[caches,setCaches]=useState<CacheInfo[]>([]),[audit,setAudit]=useState<Awaited<ReturnType<typeof auditAttachmentsAction>>|null>(null),[runs,setRuns]=useState<{id:string;status:string;createdAt:string;error:string|null}[]>([]),[more,setMore]=useState(true);
 const [artifactCfg,setArtifactCfg]=useState<{serverMode:boolean;provider:"disk"|"s3";endpoint:string;region:string;bucket:string;accessKeyId:string;secretAccessKey:string;pathStyle:boolean}|null>(null);
 const [cfgSaved,setCfgSaved]=useState<string|null>(null);
 const loadLocal=async()=>{
  const prefix = `tacos.draft.v1.${scope}.`;
  setDrafts(localDraftEntries(scope).filter((entry) => {
    const raw = entry.key.startsWith(prefix) ? entry.key.slice(prefix.length) : entry.key;
    if (INTERNAL_DRAFT_RE.test(raw)) return false;
    if (isEmptyDraftValue(entry.value)) return false;
    return true;
  }));
  setCaches(await listCollabCaches(scope));
 };
 async function refresh(){setBusy(true);setError(null);try{await loadLocal();if(admin){const [result,artRes]=await Promise.all([storageUsageAction(workspaceId),artifactStorageConfigAction(workspaceId)]);if(result.ok)setUsage(result.data);else setError(result.error);if(artRes.ok)setArtifactCfg({serverMode:artRes.data.serverMode,provider:artRes.data.config.provider,endpoint:artRes.data.config.endpoint,region:artRes.data.config.region,bucket:artRes.data.config.bucket,accessKeyId:artRes.data.config.accessKeyId,secretAccessKey:"",pathStyle:artRes.data.config.pathStyle});}}catch(error){setError(String(error));}finally{setBusy(false);}}
 async function saveArtifactStorage(){if(!artifactCfg)return;setBusy(true);setError(null);setCfgSaved(null);try{const res=await saveArtifactStorageConfigAction(workspaceId,{provider:artifactCfg.provider,endpoint:artifactCfg.endpoint,region:artifactCfg.region,bucket:artifactCfg.bucket,accessKeyId:artifactCfg.accessKeyId,secretAccessKey:artifactCfg.secretAccessKey,pathStyle:artifactCfg.pathStyle});if(res.ok){setArtifactCfg({...artifactCfg,provider:res.data.config.provider,secretAccessKey:""});setCfgSaved(t("Artifact storage saved"));}else setError(res.error);}finally{setBusy(false);}}
 async function loadRuns(){const last=runs.at(-1),result=await listRunArchivesAction(workspaceId,last?last.createdAt+last.id:undefined);if(result.ok){setMore(result.data.length>50);setRuns(previous=>[...previous,...result.data.slice(0,50)]);}else setError(result.error);}
 useEffect(()=>{void Promise.resolve().then(refresh);},[scope,workspaceId]);
 const row=(label:string,bytes:number)=><div key={label} className="flex items-center justify-between gap-4 rounded-lg px-3 py-2 transition-colors hover:bg-surface"><dt>{label}</dt><dd className="text-small tabular-nums text-faint">{size(bytes)}</dd></div>;
 const stat=(label:string,bytes:number)=><div key={label} className="flex flex-col gap-0.5 rounded-xl border border-border px-3.5 py-3"><b className="whitespace-nowrap text-title font-semibold tabular-nums">{size(bytes)}</b><span className="text-meta text-faint">{label}</span></div>;
 const button="inline-flex h-[30px] items-center justify-center rounded-lg border border-border bg-bg px-2.5 text-small text-muted transition-[color,background-color,border-color,opacity,scale] duration-120 ease-out hover:bg-active hover:text-text active:enabled:scale-[0.98] disabled:opacity-50";
 const heading="text-small font-semibold text-muted";
 return <div className={SETTINGS_SCROLL}><div className={`max-w-[864px] pb-10 ${SETTINGS_PAGE}`}>
  <header className="flex flex-wrap items-center justify-between gap-3"><h1 className={SETTINGS_TITLE}>{t("Storage and recovery")}</h1><button className={button} disabled={busy} onClick={()=>void refresh()}>{t("Refresh")}</button></header>
  {error&&<p role="alert" className="text-danger">{t(error)}</p>}
  {admin&&artifactCfg&&<section className="space-y-3 rounded-xl border border-border bg-bg p-4" data-testid="artifact-storage-section">
   <div className="flex flex-wrap items-center justify-between gap-2">
    <div>
     <h2 className={heading}>{t("Artifact storage")}</h2>
     <p className="mt-1 max-w-[58ch] text-small leading-relaxed text-faint">{artifactCfg.serverMode?t("Self-hosted team mode: store published agent artifacts on the server disk or your team S3 / OBS / OSS / MinIO bucket via presigned URLs."):t("Local desktop mode: published artifacts reference local paths directly with zero cloud setup.")}</p>
    </div>
    <span className="rounded-full bg-surface px-2.5 py-0.5 text-caption text-muted">{artifactCfg.serverMode?t("Team server mode"):t("Local direct mode")}</span>
   </div>
   <div className="flex flex-wrap items-center gap-2">
    {(["disk","s3"] as const).map((mode)=><button key={mode} type="button" onClick={()=>setArtifactCfg({...artifactCfg,provider:mode})} className={`h-[30px] rounded-lg border px-3 text-small transition-colors ${artifactCfg.provider===mode?"border-control-accent/40 bg-reaction-mine font-medium text-reaction-mine-text":"border-border bg-bg text-muted hover:bg-surface"}`}>{mode==="disk"?t("Local / Server disk"):t("S3-compatible (S3 · OBS · OSS · MinIO)")}</button>)}
   </div>
   {artifactCfg.provider==="s3"&&<div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
    <input value={artifactCfg.endpoint} onChange={(e)=>setArtifactCfg({...artifactCfg,endpoint:e.target.value})} placeholder="https://s3.amazonaws.com" aria-label={t("Endpoint URL")} className="h-[34px] rounded-lg border border-border bg-bg px-2.5 text-small text-text"/>
    <input value={artifactCfg.region} onChange={(e)=>setArtifactCfg({...artifactCfg,region:e.target.value})} placeholder="us-east-1" aria-label={t("Region")} className="h-[34px] rounded-lg border border-border bg-bg px-2.5 text-small text-text"/>
    <input value={artifactCfg.bucket} onChange={(e)=>setArtifactCfg({...artifactCfg,bucket:e.target.value})} placeholder={t("Bucket name")} aria-label={t("Bucket name")} className="h-[34px] rounded-lg border border-border bg-bg px-2.5 text-small text-text"/>
    <input value={artifactCfg.accessKeyId} onChange={(e)=>setArtifactCfg({...artifactCfg,accessKeyId:e.target.value})} placeholder={t("Access key ID")} aria-label={t("Access key ID")} className="h-[34px] rounded-lg border border-border bg-bg px-2.5 text-small text-text"/>
    <input type="password" value={artifactCfg.secretAccessKey} onChange={(e)=>setArtifactCfg({...artifactCfg,secretAccessKey:e.target.value})} placeholder={t("Secret access key (leave blank to keep)")} aria-label={t("Secret access key")} className="h-[34px] rounded-lg border border-border bg-bg px-2.5 text-small text-text sm:col-span-2"/>
   </div>}
   <div className="flex items-center gap-3">
    <button type="button" disabled={busy} onClick={()=>void saveArtifactStorage()} className={button}>{t("Save")}</button>
    {cfgSaved&&<span className="text-small text-muted">{cfgSaved}</span>}
   </div>
  </section>}
  {usage&&<section className="space-y-3"><h2 className={heading}>{t("Workspace storage")}</h2><div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">{stat(t("Attachments"),usage.attachments.bytes)}{stat(t("Incomplete uploads"),usage.attachments.unfinishedBytes)}{stat(t("Document history"),usage.logical.history)}{stat(t("Collaboration"),usage.logical.collaboration)}{stat(t("Run archives"),usage.logical.runs)}</div><button disabled={busy} onClick={()=>{setBusy(true);void auditAttachmentsAction(workspaceId).then(setAudit).finally(()=>setBusy(false));}} className={button}>{t("Scan attachment references")}</button>{audit&&(audit.ok?<p className="max-w-[65ch] text-small tabular-nums text-muted">{t("{count} unreferenced uploads ({size}) are protected for drafts and offline edits.",{count:audit.data.protectedFiles,size:size(audit.data.protectedBytes)})}</p>:<p role="alert">{t(audit.error)}</p>)}<p className="max-w-[65ch] text-small leading-relaxed text-faint">{t("Reference scans include current content, Trash, retained history and collaboration. Completed uploads stay available for offline drafts until their owning document or workspace is permanently deleted. Files retained by other content are reclaimed only after their last reference ends and a seven-day grace period.")}</p></section>}
  {usage?.host&&<section className="space-y-3"><h2 className={heading}>{t("Server storage")}</h2><dl className="space-y-0.5 rounded-xl border border-border bg-bg p-1.5 text-body">{row(t("Database file"),usage.host.main)}{row(t("Database used pages"),usage.host.effectivePages)}{row(t("Database reusable pages"),usage.host.freePages)}{row(t("WAL"),usage.host.wal)}{row(t("Upload files"),usage.host.uploads.logical)}{row(t("Backup files"),usage.host.backups.logical)}{row(t("Backup disk allocation"),usage.host.backups.physical)}{row(t("Logs"),usage.host.logs.logical)}</dl><p className="max-w-[65ch] text-small leading-relaxed text-faint">{t("Reusable database pages are available for future writes. Backups retain the existing recovery points. Database compaction belongs in a maintenance window after verifying a restorable backup.")}</p><a className={button} href={`/api/internal/${workspaceId}/storage/logs`}>{t("Export diagnostics")}</a></section>}
  <section className="space-y-3"><h2 className={heading}>{t("Local drafts")}</h2><button className={button} onClick={()=>exportLocalDrafts(scope)}>{t("Export drafts")}</button>{drafts.length === 0 ? <p className="text-small text-faint">{t("No unsaved local drafts.")}</p> : <div className="max-h-80 space-y-0.5 overflow-auto rounded-xl border border-border bg-bg p-1.5">{drafts.map(draft=>{const raw = draft.key.slice(`tacos.draft.v1.${scope}.`.length); return <div key={draft.key} className="flex flex-wrap items-center gap-3 rounded-[6px] px-3 py-2 text-small transition-colors hover:bg-surface"><span title={raw} className="min-w-0 flex-1 truncate text-text">{friendlyDraftName(raw, t)}</span><span className="tabular-nums text-faint">{size(draft.bytes)} {draft.volatile?t("Not saved to disk"):""}</span><button className="text-muted hover:text-text" onClick={()=>download(new Blob([draft.value],{type:"application/json"}),"draft.json")}>{t("Export")}</button><button className="text-muted hover:text-danger" onClick={()=>void confirm(t("Permanently discard this local draft?"),{ body: t("Export it first if you need a copy."), action: t("Discard") }).then(ok=>{if(ok){clearLocalDraft(draft.key);void loadLocal();}})}>{t("Delete")}</button></div>;})}</div>}</section>
  <section className="space-y-3"><h2 className={heading}>{t("Offline document cache")}</h2><p className="max-w-[65ch] text-small leading-relaxed text-muted">{t("Unsynced edits are protected. Close a synced document in every tab before clearing its cache.")}</p><div className="max-h-80 space-y-2 overflow-auto">{caches.map(cache=><div key={cache.key} className="flex flex-wrap items-center gap-3 rounded border border-border p-2 text-small"><span className="min-w-0 flex-1 break-all font-mono text-meta">{cache.key.slice(`tacos.collab.v1.${scope}.`.length)}</span><span className="tabular-nums text-faint">{size(cache.bytes)} · {t(cache.synced?"Synced":"Pending sync")}</span><button className="text-muted hover:text-text" onClick={()=>void exportCollabCache(cache.key).then(blob=>download(blob,"document-cache.yjs")).catch(error=>setError(String(error)))}>{t("Export")}</button><button className="text-muted hover:text-text disabled:opacity-40" disabled={!cache.synced} onClick={()=>void confirm(t("Clear this synced document cache?"),{ body: t("The server copy is kept."), action: t("Clear") }).then(async ok=>{if(!ok)return;try{await clearSyncedCollabCache(cache.key);await loadLocal();}catch(error){setError(String(error));}})}>{t("Clear cache")}</button></div>)}</div></section>
  <section className="space-y-3"><h2 className={heading}>{t("Run archives")}</h2><div className="max-h-80 space-y-2 overflow-auto">{runs.map(run=><a key={run.id} className="block rounded border border-border p-2 font-mono text-meta tabular-nums" href={`/api/internal/${workspaceId}/storage/runs/${run.id}`}>{run.createdAt} · {run.status} · {t("Export")}</a>)}</div>{more&&<button className={button} onClick={()=>void loadRuns()}>{t("Load more")}</button>}</section>
  {usage&&usage.jobs.length>0&&<section><h2 className={`mb-3 ${heading}`}>{t("Cleanup jobs")}</h2><ul className="max-h-80 space-y-2 overflow-auto text-small">{usage.jobs.map(job=><li key={job.id} className="rounded border border-border p-3"><p>{t(job.id.startsWith("project:")?"Project":job.id.startsWith("page:")?"Document":"Workspace")} · {t(job.state==="done"?"Done":job.state==="failed"?"Failed":"Cleaning…")}</p><p className="tabular-nums">{t("{count} records removed",{count:job.completed})} · {job.updatedAt}</p>{job.error&&<p role="alert" className="break-words text-danger">{job.error}</p>}</li>)}</ul></section>}
 </div></div>;
}
