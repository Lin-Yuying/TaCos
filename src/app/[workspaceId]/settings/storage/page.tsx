import { ListSkeleton } from "@/components/ui/skeleton";
import { Suspense } from "react";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { getSessionUser, requireWorkspace } from "@/lib/auth";
import { StorageView } from "@/components/storage-view";
async function View({params}:{params:Promise<{workspaceId:string}>}){await connection();const {workspaceId}=await params;const user=await getSessionUser();if(!user)redirect("/login");const context=await requireWorkspace(workspaceId);return <StorageView workspaceId={workspaceId} admin={context.role==="admin"||context.workspace.createdBy===user.id}/>;}
export default function StoragePage(props:{params:Promise<{workspaceId:string}>}){return <Suspense fallback={<ListSkeleton />}><View {...props}/></Suspense>;}
