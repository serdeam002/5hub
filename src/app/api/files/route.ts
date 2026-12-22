import { authorize, listFiles, maxUploadBytes, saveFile } from "@/lib/vault";

export async function GET(req: Request) {
  const auth = await authorize(req);
  if ("error" in auth) return auth.error;
  return Response.json({ files: await listFiles(auth.key) });
}

export async function POST(req: Request) {
  const auth = await authorize(req);
  if ("error" in auth) return auth.error;

  const limit = maxUploadBytes();
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > limit + 1024 * 1024) {
    return Response.json({ error: "ไฟล์ใหญ่เกินกำหนด" }, { status: 413 });
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return Response.json({ error: "คำขอไม่ถูกต้อง" }, { status: 400 });
  }
  const file = form.get("file");
  if (!(file instanceof File)) {
    return Response.json({ error: "ไม่พบไฟล์" }, { status: 400 });
  }
  if (file.size > limit) {
    return Response.json(
      { error: `ไฟล์ใหญ่เกิน ${Math.round(limit / 1024 / 1024)} MB` },
      { status: 413 },
    );
  }

  const meta = await saveFile(auth.key, {
    name: file.name || "unnamed",
    type: file.type,
    data: Buffer.from(await file.arrayBuffer()),
  });
  return Response.json({ file: meta }, { status: 201 });
}
