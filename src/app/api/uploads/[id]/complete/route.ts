import { UUID_RE, authorize, bad, finishUpload, readJson, validUploadId } from "@/lib/vault";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const denied = authorize(req);
  if (denied) return denied;
  const body = await readJson(req);
  if (!UUID_RE.test(id) || !body || !validUploadId(body.uploadId) || typeof body.meta !== "string") {
    return bad("คำขอไม่ถูกต้อง");
  }
  try {
    await finishUpload(id, body.uploadId, Buffer.from(body.meta, "base64"));
  } catch (e) {
    if (e instanceof RangeError) return bad("metadata ไม่ถูกต้อง");
    console.error(`[uploads] complete failed for ${id}:`, e);
    const reason = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
    return bad(`ปิดการอัปโหลดไม่สำเร็จ (${reason.slice(0, 200)})`, 409);
  }
  return Response.json({ ok: true }, { status: 201 });
}
