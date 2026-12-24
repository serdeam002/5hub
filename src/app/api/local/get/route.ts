import { authorize, bad } from "@/lib/vault";
import { getLocalStorage } from "@/lib/storage";

// Dev / single-server mode only: serves encrypted bytes with Range support.
export async function GET(req: Request) {
  const local = getLocalStorage();
  if (!local) return bad("ไม่พบ", 404);
  const denied = authorize(req);
  if (denied) return denied;
  const key = new URL(req.url).searchParams.get("key") ?? "";
  if (!/^files\/[0-9a-f-]{36}\.bin$/.test(key)) return bad("คำขอไม่ถูกต้อง");

  const m = /^bytes=(\d+)-(\d+)$/.exec(req.headers.get("range") ?? "");
  const range = m ? { start: Number(m[1]), end: Number(m[2]) } : undefined;
  const found = await local.stream(key, range);
  if (!found) return bad("ไม่พบไฟล์", 404);

  const end = range ? Math.min(range.end, found.size - 1) : found.size - 1;
  const headers = {
    "Content-Type": "application/octet-stream",
    "Content-Length": String(range ? end - range.start + 1 : found.size),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  };
  return range
    ? new Response(found.body, {
        status: 206,
        headers: { ...headers, "Content-Range": `bytes ${range.start}-${end}/${found.size}` },
      })
    : new Response(found.body, { headers });
}
