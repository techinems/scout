import "server-only";
import type { Prisma } from "@/generated/prisma/client";

/** What a roster entry has to be loaded with before it can be merged. */
export const ROSTER_HISTORY = { assignments: true, medicalDirections: true } satisfies Prisma.PersonnelInclude;

type Entry = Prisma.PersonnelGetPayload<{ include: typeof ROSTER_HISTORY }>;

/**
 * Move one roster entry's missions and medical direction to another.
 *
 * A mission can list someone once: where both are on it, the kept entry's
 * place stays, filled in with whatever only the other one said.
 */
export async function moveRosterHistory(
  tx: Prisma.TransactionClient,
  { keep, drop }: { keep: Entry; drop: Entry },
): Promise<void> {
  for (const theirs of drop.assignments) {
    const ours = keep.assignments.find((a) => a.missionId === theirs.missionId);
    if (ours) {
      await tx.missionAssignment.delete({ where: { id: theirs.id } });
      await tx.missionAssignment.update({
        where: { id: ours.id },
        data: { crewId: ours.crewId ?? theirs.crewId, role: ours.role || theirs.role },
      });
    } else {
      await tx.missionAssignment.update({ where: { id: theirs.id }, data: { personnelId: keep.id } });
    }
  }
  const directed = keep.medicalDirections.map((d) => d.missionId);
  await tx.missionMedicalDirector.deleteMany({ where: { personnelId: drop.id, missionId: { in: directed } } });
  await tx.missionMedicalDirector.updateMany({ where: { personnelId: drop.id }, data: { personnelId: keep.id } });
}
