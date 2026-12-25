import "server-only";
import type { AccessRequestStatus } from "@/generated/prisma/client";
import { audit, type Tx } from "./store";

/** One spelling per realm, so a trailing slash never makes a second row. */
export function normalizeIssuer(issuer: string): string {
  return issuer.trim().replace(/\/+$/, "");
}

/**
 * Note that someone without a Scout user tried to sign in. Repeat attempts
 * update the same row. A rejected request stays rejected; an approved one
 * whose user has since gone (rekeyed away, say) is a fresh question.
 */
export async function recordAccessRequest(
  tx: Tx,
  person: { issuer: string; sub: string; email: string; name: string },
): Promise<void> {
  const key = { issuer: normalizeIssuer(person.issuer), sub: person.sub };
  const seen = { email: person.email, name: person.name, lastSeenAt: new Date() };
  const row = await tx.accessRequest.upsert({
    where: { issuer_sub: key },
    update: seen,
    create: { ...key, ...seen },
  });
  if (row.status === "APPROVED") {
    await tx.accessRequest.update({ where: { id: row.id }, data: { status: "PENDING", decidedAt: null } });
  }
}

/** Close the pending request of someone who now has a user, however they got it. */
export async function settleAccessRequests(
  tx: Tx,
  sub: string,
  status: Exclude<AccessRequestStatus, "PENDING">,
  actor: string,
): Promise<void> {
  const open = await tx.accessRequest.findMany({ where: { sub, status: "PENDING" }, select: { id: true } });
  for (const { id } of open) {
    await tx.accessRequest.update({ where: { id }, data: { status, decidedAt: new Date() } });
    await audit(tx, { actor, action: `access-request.${status === "APPROVED" ? "approve" : "reject"}`, targetId: id });
  }
}
