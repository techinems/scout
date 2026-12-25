import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { authConfig } from "@/lib/auth/config";
import { db } from "@/lib/db";
import { formatPhone } from "@/lib/phone";
import { settleAccessRequests } from "./access-requests";
import { mergeUsers } from "./merge";
import { ContractError, unknownSub, type AbsorbedSide, type PutRequest } from "./route";
import { audit, isDevUser, splitName, unlinkedPersonnelIds, userIdByEmail, withIdentityLock, type Tx } from "./store";

/**
 * Scout's side of the Userman provisioning contract. People are found by
 * Keycloak `sub`, or by a Scout id Userman already holds. An address only
 * ever stops a push; it never links two accounts.
 */

const ACTOR = "userman";
const PERSON_GRANT = "person";
const roleGrant = (slug: string) => `role:${slug}`;

// ─── Reads ──────────────────────────────────────────────────────────

export async function grantCatalogue() {
  const roles = await db.role.findMany({ orderBy: { name: "asc" }, select: { slug: true, name: true } });
  return {
    app: "scout",
    requiredRealmRole: authConfig.requiredRole,
    grants: [
      { key: PERSON_GRANT, label: "On the roster", group: "Scout" },
      ...roles.map((r) => ({ key: roleGrant(r.slug), label: r.name, group: "Roles" })),
    ],
  };
}

const USER_INCLUDE = {
  roles: { select: { roleId: true, role: { select: { slug: true } } } },
  personnel: { select: { id: true, isActive: true } },
} satisfies Prisma.UserInclude;

type UserRow = Prisma.UserGetPayload<{ include: typeof USER_INCLUDE }>;

function heldGrants(user: UserRow): string[] {
  const roles = user.roles.map((r) => roleGrant(r.role.slug)).sort();
  return user.personnel?.isActive ? [PERSON_GRANT, ...roles] : roles;
}

/** First and last name, worked out from the display name if never set. */
function nameParts(user: { name: string; firstName: string | null; lastName: string | null }) {
  if (user.firstName === null && user.lastName === null) return splitName(user.name);
  return { firstName: user.firstName ?? "", lastName: user.lastName ?? "" };
}

function toContractUser(user: UserRow) {
  return {
    id: user.id,
    sub: user.sub,
    active: user.isActive,
    profile: { ...nameParts(user), email: user.email, phone: user.phone, badgeNumber: user.badgeNumber },
    grants: heldGrants(user),
    managedByUserman: user.managedByUserman,
    lastLoginAt: user.lastLoginAt?.toISOString() ?? null,
  };
}

export async function listUsers(cursor: string | null, limit: number) {
  const rows = await db.user.findMany({
    where: {
      mergedIntoId: null,
      // Spelled out because `not` alone would also drop users with no address.
      OR: [{ email: null }, { email: { not: authConfig.devUser.email } }],
      ...(cursor ? { id: { gt: cursor } } : {}),
    },
    orderBy: { id: "asc" },
    take: limit + 1,
    include: USER_INCLUDE,
  });
  const page = rows.slice(0, limit);
  return {
    users: page.map(toContractUser),
    nextCursor: rows.length > limit ? page[page.length - 1].id : null,
  };
}

export async function getUser(sub: string) {
  const user = await db.user.findUnique({ where: { sub }, include: USER_INCLUDE });
  if (!user) throw unknownSub();
  return toContractUser(user);
}

// ─── Push ───────────────────────────────────────────────────────────

function collision(message: string, field: "email" | "knownId", existing: { id: string; sub: string | null }) {
  return new ContractError(409, message, {
    existing_id: existing.id,
    field,
    existing_has_sub: existing.sub !== null,
    existing_sub: existing.sub,
  });
}

/** The user Userman knows by Scout id, following any merge it went through. */
async function findByKnownId(tx: Tx, id: string): Promise<UserRow | null> {
  let user = await tx.user.findUnique({ where: { id }, include: USER_INCLUDE });
  while (user?.mergedIntoId) {
    user = await tx.user.findUnique({ where: { id: user.mergedIntoId }, include: USER_INCLUDE });
  }
  return user && !isDevUser(user) ? user : null;
}

export function putUser(input: PutRequest) {
  return withIdentityLock(async (tx) => {
    const roleIds = new Map(
      (await tx.role.findMany({ select: { id: true, slug: true } })).map((r) => [roleGrant(r.slug), r.id]),
    );
    const unknown = [...new Set(input.grants)].filter((key) => key !== PERSON_GRANT && !roleIds.has(key));
    if (unknown.length > 0) {
      throw new ContractError(422, `Scout doesn't know these grants: ${unknown.join(", ")}`, { unknown });
    }

    let user = await tx.user.findUnique({ where: { sub: input.sub }, include: USER_INCLUDE });
    if (!user && input.source.knownId) {
      user = await findByKnownId(tx, input.source.knownId);
      if (user?.sub) {
        throw collision("The Scout user Userman holds for this person has a different Keycloak id", "knownId", user);
      }
    }

    const version = BigInt(input.source.version);
    if (user && user.usermanVersion !== null && user.usermanVersion > version) {
      return { applied: false, id: user.id, granted: [], revoked: [] };
    }

    const profile = { ...input.profile, email: input.profile.email?.toLowerCase() ?? input.profile.email };
    if (!user && !profile.email) throw new ContractError(422, "An email address is required to create a Scout user");
    if (profile.email) {
      const holderId = await userIdByEmail(tx, profile.email);
      if (holderId && holderId !== user?.id) {
        const holder = await tx.user.findUniqueOrThrow({ where: { id: holderId }, select: { id: true, sub: true } });
        throw collision("Another Scout user already has this email address", "email", holder);
      }
    }

    const data = {
      ...profileUpdate(user, profile),
      sub: input.sub,
      isActive: input.active,
      managedByUserman: true,
      usermanVersion: version,
      lastPushedAt: new Date(),
    };
    const saved = user
      ? await tx.user.update({ where: { id: user.id }, data, include: USER_INCLUDE })
      : await tx.user.create({ data: { ...data, name: data.name ?? profile.email! }, include: USER_INCLUDE });

    const { granted, revoked } = await applyGrants(tx, saved, input.active ? input.grants : [], roleIds, profile);
    if (!input.active) await tx.pushSubscription.deleteMany({ where: { userId: saved.id } });
    await settleAccessRequests(tx, input.sub, input.active ? "APPROVED" : "REJECTED", ACTOR);

    // Userman repeats itself; only what changed is worth a line in the log.
    const fields = (["sub", "name", "email", "phone", "badgeNumber", "isActive", "managedByUserman"] as const).filter(
      (f) => user?.[f] !== saved[f],
    );
    if (fields.length > 0 || granted.length > 0 || revoked.length > 0) {
      await audit(tx, {
        actor: ACTOR,
        action: user ? "user.update" : "user.create",
        targetId: saved.id,
        details: { active: input.active, fields, granted, revoked, personId: input.source.personId ?? null },
      });
    }
    return { applied: true, id: saved.id, granted, revoked };
  });
}

/** The columns a push changes. Fields it leaves out stay out of the update. */
function profileUpdate(
  user: { name: string; firstName: string | null; lastName: string | null; email: string | null } | null,
  profile: PutRequest["profile"],
) {
  const { firstName, lastName, email, phone, badgeNumber } = profile;
  const contact = { email, phone, badgeNumber };
  if (firstName === undefined && lastName === undefined) return { ...contact, name: undefined };

  const current = user ? nameParts(user) : { firstName: "", lastName: "" };
  const next = {
    firstName: firstName === undefined ? current.firstName : (firstName ?? ""),
    lastName: lastName === undefined ? current.lastName : (lastName ?? ""),
  };
  const name = [next.firstName, next.lastName].filter(Boolean).join(" ");
  // A name is required, so somebody with none goes by their address.
  return { ...contact, ...next, name: name || email || user?.email || user?.name };
}

/** Make the roles and roster entry match the complete set of grants. */
async function applyGrants(
  tx: Tx,
  user: UserRow,
  grants: string[],
  roleIds: Map<string, string>,
  profile: PutRequest["profile"],
) {
  const held = new Set(heldGrants(user));
  const wanted = new Set(grants);
  const granted = [...wanted].filter((g) => !held.has(g)).sort();
  const revoked = [...held].filter((g) => !wanted.has(g)).sort();

  const wantedRoles = [...wanted].filter((g) => g !== PERSON_GRANT).map((g) => roleIds.get(g)!);
  await tx.userRole.deleteMany({ where: { userId: user.id, roleId: { notIn: wantedRoles } } });
  await tx.userRole.createMany({
    data: wantedRoles.map((roleId) => ({ userId: user.id, roleId })),
    skipDuplicates: true,
  });

  await syncRosterEntry(tx, user, wanted.has(PERSON_GRANT), profile);
  return { granted, revoked };
}

/**
 * Keep the roster entry in step: Userman writes name, phone, email and
 * whether it is active. Callsign, title and agency are Scout's.
 */
async function syncRosterEntry(tx: Tx, user: UserRow, onRoster: boolean, profile: PutRequest["profile"]) {
  let entryId = user.personnel?.id;
  if (!entryId && onRoster && user.email) {
    // The one place an address links anything: it connects a contact record
    // to an account that already exists, and grants no access.
    const matches = await unlinkedPersonnelIds(tx, user.email);
    if (matches.length === 1) entryId = matches[0];
  }

  if (entryId) {
    const renamed = profile.firstName !== undefined || profile.lastName !== undefined;
    await tx.personnel.update({
      where: { id: entryId },
      data: {
        userId: user.id,
        isActive: onRoster,
        name: renamed ? user.name : undefined,
        email: profile.email === undefined ? undefined : (profile.email ?? ""),
        phone: profile.phone === undefined ? undefined : formatPhone(profile.phone ?? ""),
      },
    });
  } else if (onRoster) {
    await tx.personnel.create({
      data: { userId: user.id, name: user.name, email: user.email ?? "", phone: formatPhone(user.phone ?? "") },
    });
  }
}

// ─── Deactivate, rekey, merge ───────────────────────────────────────

export function deactivateUser(sub: string) {
  return withIdentityLock(async (tx) => {
    const user = await tx.user.findUnique({ where: { sub }, include: USER_INCLUDE });
    if (!user) throw unknownSub();
    // Managed from here on, even if it was local: only Userman can undo this.
    await tx.user.update({
      where: { id: user.id },
      data: { isActive: false, managedByUserman: true, lastPushedAt: new Date() },
    });
    const { revoked } = await applyGrants(tx, user, [], new Map(), {});
    await tx.pushSubscription.deleteMany({ where: { userId: user.id } });
    await settleAccessRequests(tx, sub, "REJECTED", ACTOR);
    if (user.isActive || revoked.length > 0) {
      await audit(tx, { actor: ACTOR, action: "user.deactivate", targetId: user.id, details: { revoked } });
    }
    return { applied: true, id: user.id, granted: [], revoked };
  });
}

/** Move a person to a new Keycloak id, folding them into whoever has it. */
export function rekeyUser(sub: string, newSub: string) {
  return withIdentityLock(async (tx) => {
    const user = await tx.user.findUnique({ where: { sub }, select: { id: true } });
    if (!user) throw unknownSub();
    if (newSub === sub) return { id: user.id, merged: false };

    const target = await tx.user.findUnique({ where: { sub: newSub }, select: { id: true } });
    if (target) {
      await mergeUsers(tx, { survivorId: target.id, absorbedId: user.id, actor: ACTOR });
      return { id: target.id, merged: true };
    }
    await tx.user.update({ where: { id: user.id }, data: { sub: newSub } });
    await settleAccessRequests(tx, newSub, "APPROVED", ACTOR);
    await audit(tx, { actor: ACTOR, action: "user.rekey", targetId: user.id, details: { from: sub, to: newSub } });
    return { id: user.id, merged: false };
  });
}

/** Fold the user Userman names into the one with this `sub`. */
export function mergeInto(survivorSub: string, absorbed: AbsorbedSide) {
  return withIdentityLock(async (tx) => {
    const survivor = await tx.user.findUnique({ where: { sub: survivorSub }, select: { id: true } });
    if (!survivor) throw unknownSub();

    const match = await findAbsorbed(tx, absorbed);
    if (!match || match.user.id === survivor.id || match.user.mergedIntoId || isDevUser(match.user)) {
      // Nothing there, or already folded in: a repeat is not an error.
      return { merged: false, absorbedId: match?.user.mergedIntoId === survivor.id ? match.user.id : null };
    }
    if (match.user.sub !== null && match.user.sub !== absorbed.sub) {
      throw collision("The user to absorb has a different Keycloak id", match.field, match.user);
    }
    await mergeUsers(tx, { survivorId: survivor.id, absorbedId: match.user.id, actor: ACTOR });
    return { merged: true, absorbedId: match.user.id };
  });
}

/** By `sub`, then Scout id, then address. A phone number proves nothing. */
async function findAbsorbed(tx: Tx, side: AbsorbedSide) {
  const bySub = side.sub ? await tx.user.findUnique({ where: { sub: side.sub } }) : null;
  if (bySub) return { user: bySub, field: "knownId" as const };
  const byId = side.knownId ? await tx.user.findUnique({ where: { id: side.knownId } }) : null;
  if (byId) return { user: byId, field: "knownId" as const };
  const emailId = side.email ? await userIdByEmail(tx, side.email) : null;
  if (!emailId) return null;
  return { user: await tx.user.findUniqueOrThrow({ where: { id: emailId } }), field: "email" as const };
}
