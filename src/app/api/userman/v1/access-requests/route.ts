import type { AccessRequestStatus } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { ContractError, provisioning } from "@/lib/userman/route";
import { splitName } from "@/lib/userman/store";

const STATUSES: Record<string, AccessRequestStatus> = {
  pending: "PENDING",
  approved: "APPROVED",
  rejected: "REJECTED",
};

export function GET(request: Request) {
  return provisioning(request, async () => {
    const status = STATUSES[new URL(request.url).searchParams.get("status") ?? "pending"];
    if (!status) throw new ContractError(400, "status must be pending, approved or rejected");
    const rows = await db.accessRequest.findMany({ where: { status }, orderBy: { lastSeenAt: "desc" } });
    return {
      requests: rows.map((r) => ({
        id: r.id,
        sub: r.sub,
        issuer: r.issuer,
        email: r.email,
        ...splitName(r.name),
        firstSeenAt: r.firstSeenAt.toISOString(),
        lastSeenAt: r.lastSeenAt.toISOString(),
        status: r.status.toLowerCase(),
      })),
    };
  });
}
