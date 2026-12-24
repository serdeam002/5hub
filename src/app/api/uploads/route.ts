import { authorize, startUpload } from "@/lib/vault";

export async function POST(req: Request) {
  const denied = authorize(req);
  if (denied) return denied;
  return Response.json(await startUpload());
}
