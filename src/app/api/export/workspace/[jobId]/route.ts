import { errorResponse } from "@/lib/api-auth";
import { getSessionUser } from "@/lib/auth";
import { TacosError } from "@/lib/tacos-error";
import { getTransferJob, toJobView } from "@/lib/transfer/jobs";
import { requireTransferRole } from "@/lib/transfer/permissions";

export async function GET(_req: Request, ctx: { params: Promise<{ jobId: string }> }) {
  try {
    const user = await getSessionUser();
    if (!user) throw new TacosError("Export not found", 404);
    const { jobId } = await ctx.params;
    const job = await getTransferJob(jobId);
    if (!job || job.kind !== "export") throw new TacosError("Export not found", 404);
    try {
      await requireTransferRole(job.workspaceId);
    } catch {
      throw new TacosError("Export not found", 404);
    }
    return Response.json(toJobView(job), { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}
