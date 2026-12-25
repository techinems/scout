import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { authConfig } from "@/lib/auth/config";

export type Tx = Prisma.TransactionClient;

/** Any constant works, as long as nothing else in this database uses it. */
const LOCK_KEY = 5_208_861_174;

/**
 * Run a change to people's identity, roles or roster link in a transaction,
 * one at a time.
 *
 * One lock covers everyone rather than one per person, because a merge, a
 * rekey, an adoption or an address moving between people each touch two, and
 * the lock has to be held before it is known which. The transactions are a
 * handful of indexed queries, so the queue is short. The timeout covers the
 * wait too, and stays under Userman's own 20 seconds.
 */
export function withIdentityLock<T>(run: (tx: Tx) => Promise<T>): Promise<T> {
  return db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK_KEY}::bigint)`;
      return run(tx);
    },
    { maxWait: 15_000, timeout: 18_000 },
  );
}

export async function audit(
  tx: Tx,
  event: { actor: string; action: string; targetId: string; details?: Prisma.InputJsonObject },
): Promise<void> {
  await tx.auditEvent.create({ data: { ...event, details: event.details ?? {} } });
}

/**
 * The user holding an address, ignoring case. Written out because Prisma's
 * insensitive `equals` is an ILIKE, where the "_" in an address matches any
 * character.
 */
export async function userIdByEmail(tx: Tx, email: string): Promise<string | null> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "User" WHERE lower("email") = lower(${email.trim()}) ORDER BY "id" LIMIT 1`;
  return rows[0]?.id ?? null;
}

/** Roster entries with this address and no login account, ignoring case. */
export async function unlinkedPersonnelIds(tx: Tx, email: string): Promise<string[]> {
  if (!email.trim()) return [];
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "Personnel" WHERE "userId" IS NULL AND lower(trim("email")) = lower(${email.trim()})`;
  return rows.map((r) => r.id);
}

/** The synthetic AUTH_DISABLED user is never a real person's account. */
export function isDevUser(user: { sub: string | null; email: string | null }): boolean {
  return user.sub === null && user.email === authConfig.devUser.email;
}

/** "Ana Maria Silva" → "Ana Maria" + "Silva", for users with only a display name. */
export function splitName(name: string | null): { firstName: string; lastName: string } {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return { firstName: parts[0] ?? "", lastName: "" };
  return { firstName: parts.slice(0, -1).join(" "), lastName: parts[parts.length - 1] };
}
