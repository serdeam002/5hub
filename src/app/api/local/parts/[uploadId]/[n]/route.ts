import { authorize, bad, MAX_PARTS } from "@/lib/vault";
import { getLocalStorage } from "@/lib/storage";

// Dev / single-server mode only: stands in for a presigned S3 part URL.
export async function PUT(req: Request, ctx: { params: Promise<{ uploadId: string; n: string }> }) {
  const local = getLocalStorage();
  if (!local) return bad("ไม่พบ", 404);
  const denied = authorize(req);
  if (denied) return denied;
  const { uploadId, n } = await ctx.params;
  const num = Number(n);
  if (!Number.isInteger(num) || num < 1 || num > MAX_PARTS) return bad("คำขอไม่ถูกต้อง");
  try {
    await local.putPart(uploadId, num, Buffer.from(await req.arrayBuffer()));
  } catch {
    return bad("ไม่พบการอัปโหลดนี้", 404);
  }
  return Response.json({ ok: true });
}
