import { authorize, bad, startUpload } from "@/lib/vault";

// Must match FORMAT_VERSION in src/lib/transfer.ts
const FORMAT_VERSION = "3";

export async function POST(req: Request) {
  const denied = authorize(req);
  if (denied) return denied;
  if (req.headers.get("x-format") !== FORMAT_VERSION) {
    // a tab opened before a deploy still runs the old chunking code
    return bad("หน้าเว็บเป็นเวอร์ชันเก่า กรุณารีเฟรชหน้า (Ctrl+Shift+R / Cmd+Shift+R) แล้วลองใหม่", 426);
  }
  return Response.json(await startUpload());
}
