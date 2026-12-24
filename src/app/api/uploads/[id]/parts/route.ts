import { UUID_RE, authorize, bad, partTarget, readJson, validUploadId } from "@/lib/vault";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const denied = authorize(req);
  if (denied) return denied;
  const body = await readJson(req);
  if (!UUID_RE.test(id) || !body || !validUploadId(body.uploadId) || typeof body.n !== "number") {
    return bad("คำขอไม่ถูกต้อง");
  }
  try {
    return Response.json(await partTarget(id, body.uploadId, body.n));
  } catch (e) {
    if (e instanceof RangeError) return bad("ไฟล์ใหญ่เกินกำหนด (เกินจำนวนชิ้นสูงสุด)", 413);
    throw e;
  }
}
