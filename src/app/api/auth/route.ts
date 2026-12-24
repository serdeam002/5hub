import { authorize, getVaultSalt } from "@/lib/vault";

// Verifies the passcode (rate-limited) and returns the public key-derivation salt.
export async function POST(req: Request) {
  const denied = authorize(req);
  if (denied) return denied;
  return Response.json({ salt: (await getVaultSalt()).toString("base64") });
}
