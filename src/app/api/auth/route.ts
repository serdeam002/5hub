import { authorize } from "@/lib/vault";

// Verifies the passcode (rate-limited) without touching any files.
export async function POST(req: Request) {
  const auth = await authorize(req);
  if ("error" in auth) return auth.error;
  return Response.json({ ok: true });
}
