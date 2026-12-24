import { UUID_RE, authorize, bad, cancelUpload, validUploadId } from "@/lib/vault";

// Abort an unfinished upload.
export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const uploadId = new URL(req.url).searchParams.get("uploadId");
  if (!UUID_RE.test(id) || !validUploadId(uploadId)) return bad("คำขอไม่ถูกต้อง");
  const denied = authorize(req);
  if (denied) return denied;
  await cancelUpload(id, uploadId);
  return Response.json({ ok: true });
}
