import { authorize, listFiles } from "@/lib/vault";

export async function GET(req: Request) {
  const denied = authorize(req);
  if (denied) return denied;
  return Response.json({ files: await listFiles() });
}
