import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { townKey, townOf, type TownRecord } from "./municipality";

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
      localEmsPocName: row.localEmsPocName,
      localEmsPocPhone: row.localEmsPocPhone,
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
