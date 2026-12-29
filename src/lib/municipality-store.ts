import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { emsToLearn, townKey, townOf, type TownRecord } from "./municipality";

export const TOWN_INCLUDE = {
  notes: { orderBy: { createdAt: "asc" }, include: { createdBy: { select: { name: true } } } },
} satisfies Prisma.MunicipalityInclude;

type Row = Prisma.MunicipalityGetPayload<{ include: typeof TOWN_INCLUDE }>;

export function toTownRecord(row: Row): TownRecord {
  return {
    id: row.id,
    name: row.name,
    state: row.state,
    ems: {
      localEmsName: row.localEmsName,
      localEmsDispatchPhone: row.localEmsDispatchPhone,
    },
    notes: row.notes.map((n) => ({ id: n.id, text: n.text, by: n.createdBy?.name ?? "" })),
  };
}

/** What is saved about the town an address is in, if anything. */
export async function townAt(address: string): Promise<TownRecord | null> {
  const town = townOf(address);
  if (!town) return null;
  const row = await db.municipality.findUnique({ where: { key: townKey(town) }, include: TOWN_INCLUDE });
  return row ? toTownRecord(row) : null;
}

/**
 * Keep the EMS agency entered on a mission for its target's town. `entered`
 * is false when the agency was already on the mission and something else was
 * saved: it may then date from an earlier target, so it only fills a gap, and
 * not if it is known to be another town's.
 *
 * The mission is already saved by now, so a failure here is only logged.
 */
export async function learnTownEms(
  missionId: string,
  { entered, mayReplace }: { entered: boolean; mayReplace: boolean },
): Promise<void> {
  try {
    const mission = await db.mission.findUnique({
      where: { id: missionId },
      select: {
        localEmsName: true,
        localEmsDispatchPhone: true,
        locations: { where: { kind: "TARGET" }, orderBy: { sortOrder: "asc" }, take: 1, select: { address: true } },
      },
    });
    const town = mission?.locations[0] ? townOf(mission.locations[0].address) : null;
    if (!mission?.localEmsName || !town) return;

    const key = townKey(town);
    if (!entered) {
      const elsewhere = await db.municipality.findFirst({
        where: { key: { not: key }, localEmsName: { equals: mission.localEmsName, mode: "insensitive" } },
        select: { id: true },
      });
      if (elsewhere) return;
    }
    const saved = await db.municipality.findUnique({ where: { key } });
    const data = emsToLearn(saved ?? { localEmsName: "", localEmsDispatchPhone: "" }, mission, entered && mayReplace);
    if (Object.keys(data).length === 0) return;
    await db.municipality.upsert({ where: { key }, update: data, create: { ...town, key, ...data } });
  } catch (err) {
    console.error("Saving the town's EMS agency failed:", err);
  }
}
