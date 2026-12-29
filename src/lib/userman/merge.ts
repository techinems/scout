import "server-only";
import { moveRosterHistory, ROSTER_HISTORY } from "@/lib/roster-merge";
import { settleAccessRequests } from "./access-requests";
import { audit, type Tx } from "./store";

/**
 * Fold one user into another. Used by both rekey and merge.
 *
 * Everything that refers to the absorbed user moves to the survivor. The
 * absorbed row stays, marked `mergedIntoId`, without its `sub` and address so
 * the survivor (or anyone else) can hold them.
 *
 * Whether the result is active is the survivor's call: a merge must not let
 * somebody deactivated back in, so an inactive survivor gains no roles and no
 * devices.
 */
export async function mergeUsers(
  tx: Tx,
  { survivorId, absorbedId, actor }: { survivorId: string; absorbedId: string; actor: string },
): Promise<void> {
  const survivor = await tx.user.findUniqueOrThrow({ where: { id: survivorId } });
  const absorbed = await tx.user.findUniqueOrThrow({ where: { id: absorbedId }, include: { roles: true } });

  const own = { createdById: absorbedId };
  const theirs = { createdById: survivorId };
  await tx.mission.updateMany({ where: own, data: theirs });
  await tx.crewStatusEvent.updateMany({ where: own, data: theirs });
  await tx.municipalityNote.updateMany({ where: own, data: theirs });
  await tx.missionNote.updateMany({ where: { generatedById: absorbedId }, data: { generatedById: survivorId } });
  await tx.user.updateMany({ where: { mergedIntoId: absorbedId }, data: { mergedIntoId: survivorId } });

  if (survivor.isActive) {
    await tx.pushSubscription.updateMany({ where: { userId: absorbedId }, data: { userId: survivorId } });
    await tx.userRole.createMany({
      data: absorbed.roles.map((r) => ({ userId: survivorId, roleId: r.roleId })),
      skipDuplicates: true,
    });
  } else {
    await tx.pushSubscription.deleteMany({ where: { userId: absorbedId } });
  }
  await tx.userRole.deleteMany({ where: { userId: absorbedId } });

  const roster = await mergeRosterEntries(tx, survivorId, absorbedId, survivor.isActive);

  // Free the unique columns before the survivor can take them over.
  await tx.user.update({
    where: { id: absorbedId },
    data: { sub: null, email: null, isActive: false, managedByUserman: false, mergedIntoId: survivorId },
  });
  await tx.user.update({
    where: { id: survivorId },
    data: {
      email: survivor.email ?? absorbed.email,
      phone: survivor.phone ?? absorbed.phone,
      badgeNumber: survivor.badgeNumber ?? absorbed.badgeNumber,
      lastLoginAt: later(survivor.lastLoginAt, absorbed.lastLoginAt),
      managedByUserman: survivor.managedByUserman || absorbed.managedByUserman,
      // A push older than either side's last one is stale for the pair.
      usermanVersion: later(survivor.usermanVersion, absorbed.usermanVersion),
      lastPushedAt: later(survivor.lastPushedAt, absorbed.lastPushedAt),
    },
  });

  if (survivor.sub) await settleAccessRequests(tx, survivor.sub, "APPROVED", actor);
  await audit(tx, {
    actor,
    action: "user.merge",
    targetId: survivorId,
    // Enough to undo it by hand, since the absorbed row no longer says.
    details: { absorbedId, sub: absorbed.sub, email: absorbed.email, roleIds: absorbed.roles.map((r) => r.roleId), roster },
  });
}

function later<T extends bigint | Date>(a: T | null, b: T | null): T | null {
  if (a === null || b === null) return a ?? b;
  return a >= b ? a : b;
}

/**
 * One person, one roster entry. The survivor's is kept and the other's
 * missions and medical direction move to it. The emptied entry stays on the
 * roster, inactive and unlinked, and without its address so nothing links it
 * again.
 */
async function mergeRosterEntries(tx: Tx, survivorId: string, absorbedId: string, active: boolean) {
  const keep = await tx.personnel.findUnique({ where: { userId: survivorId }, include: ROSTER_HISTORY });
  const drop = await tx.personnel.findUnique({ where: { userId: absorbedId }, include: ROSTER_HISTORY });
  if (!drop) return null;
  if (!keep) {
    await tx.personnel.update({
      where: { id: drop.id },
      data: { userId: survivorId, isActive: active && drop.isActive },
    });
    return { moved: drop.id };
  }

  await moveRosterHistory(tx, { keep, drop });
  await tx.personnel.update({ where: { id: drop.id }, data: { userId: null, isActive: false, email: "" } });
  await tx.personnel.update({
    where: { id: keep.id },
    data: {
      isActive: active && (keep.isActive || drop.isActive),
      callsign: keep.callsign || drop.callsign,
      title: keep.title || drop.title,
      agency: keep.agency || drop.agency,
      phone: keep.phone || drop.phone,
      email: keep.email || drop.email,
    },
  });
  return { kept: keep.id, emptied: drop.id, email: drop.email };
}
