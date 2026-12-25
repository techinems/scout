import { provisioning } from "@/lib/userman/route";
import { listUsers } from "@/lib/userman/users";

export function GET(request: Request) {
  return provisioning(request, () => {
    const query = new URL(request.url).searchParams;
    const limit = Math.trunc(Number(query.get("limit"))) || 200;
    return listUsers(query.get("cursor") || null, Math.min(Math.max(limit, 1), 500));
  });
}
