import { UUID_RE, authorize, readFile, removeFile } from "@/lib/vault";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  if (!UUID_RE.test(id)) return Response.json({ error: "ไม่พบไฟล์" }, { status: 404 });
  const auth = await authorize(req);
  if ("error" in auth) return auth.error;

  const found = await readFile(auth.key, id);
  if (!found) return Response.json({ error: "ไม่พบไฟล์" }, { status: 404 });

  const ascii = found.meta.name.replace(/[^\x20-\x7e]|["\\]/g, "_");
  return new Response(new Uint8Array(found.data), {
    headers: {
      // Never render user files inline: always force a download.
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(found.meta.name)}`,
      "Content-Length": String(found.data.length),
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
    },
  });
}

export async function DELETE(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  if (!UUID_RE.test(id)) return Response.json({ error: "ไม่พบไฟล์" }, { status: 404 });
  const auth = await authorize(req);
  if ("error" in auth) return auth.error;
  await removeFile(id);
  return Response.json({ ok: true });
}
