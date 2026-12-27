import fs from "node:fs";
import path from "node:path";
import { createGunzip } from "node:zlib";
import { Readable } from "node:stream";
import { requireAdmin } from "@/lib/auth";
import { harnessLogDir } from "@/lib/harness/turn-log";
const MAX_DIAGNOSTICS_BYTES = 64 * 1024 * 1024;

function redactLogText(text: string): string {
  return text
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1[REDACTED]")
    .replace(/\b(sk-[A-Za-z0-9_-]{12,}|tacos_[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{12,}|AKIA[0-9A-Z]{16})\b/g, "[REDACTED]")
    .replace(/((?:api[_-]?key|auth[_-]?token|password|secret|runner[_-]?token|session[_-]?token)\s*["']?\s*[:=]\s*["']?)[^\s"',}\n]{6,}/gi, "$1[REDACTED]");
}

export async function GET(_request:Request,{params}:{params:Promise<{workspaceId:string}>}){
 try{const {workspaceId}=await params,{user}=await requireAdmin(workspaceId);if(user.siteRole!=="admin")return new Response(null,{status:403});
  const root=path.dirname(harnessLogDir());
  async function* contents():AsyncGenerator<Buffer>{
    let emitted = 0;
    const stack=[root];
    while(stack.length && emitted < MAX_DIAGNOSTICS_BYTES){
      const dir=stack.pop()!;
      let entries;
      try{entries=await fs.promises.readdir(dir,{withFileTypes:true});}catch{continue;}
      for(const entry of entries){
        if(emitted >= MAX_DIAGNOSTICS_BYTES) break;
        const file=path.join(dir,entry.name);
        if(entry.isSymbolicLink()) continue;
        if(entry.isDirectory()){stack.push(file);continue;}
        if(!entry.isFile()||!/\.log(?:\.gz)?$/.test(entry.name)) continue;
        const header = Buffer.from(`\n===== ${path.relative(root,file)} =====\n`);
        emitted += header.length;
        yield header;
        try{
          const stream=fs.createReadStream(file);
          const content=entry.name.endsWith(".gz")?stream.pipe(createGunzip()):stream;
          try {
            for await(const chunk of content){
              const text = redactLogText(Buffer.from(chunk).toString("utf8"));
              const out = Buffer.from(text, "utf8");
              emitted += out.length;
              if (emitted > MAX_DIAGNOSTICS_BYTES) {
                yield out.subarray(0, Math.max(0, out.length - (emitted - MAX_DIAGNOSTICS_BYTES)));
                yield Buffer.from("\n[diagnostics truncated at 64 MB]\n");
                return;
              }
              yield out;
            }
          } finally {
            content.destroy();
            stream.destroy();
          }
        }catch{yield Buffer.from("\nLog rotated during export. Retry to include the latest archive.\n");}
      }
    }
  }
  return new Response(Readable.toWeb(Readable.from(contents())) as ReadableStream,{headers:{"Content-Type":"text/plain; charset=utf-8","Content-Disposition":"attachment; filename=diagnostics.txt","Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
 }catch{return new Response(null,{status:403});}
}
