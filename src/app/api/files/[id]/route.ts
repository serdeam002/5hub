import { UUID_RE, authorize, bad, fileTarget, removeFile } from "@/lib/vault";

type Ctx = { params: Promise<{ id: string }> };

// Returns where the browser can fetch the encrypted object (it decrypts locally).
export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  if (!UUID_RE.test(id)) return bad("ไม่พบไฟล์", 404);
  const denied = authorize(req);
  if (denied) return denied;
  return Response.json(await fileTarget(id));
}

export async function DELETE(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  if (!UUID_RE.test(id)) return bad("ไม่พบไฟล์", 404);
  const denied = authorize(req);
  if (denied) return denied;
  await removeFile(id);
  return Response.json({ ok: true });
}
