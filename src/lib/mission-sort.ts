import type { Prisma } from "@/generated/prisma/client";

const UPDATED = { updatedAt: "desc" } as const;

/** Missions without a go-time come last whichever way go-time is sorted. */
export const MISSION_SORTS = {
  latest: { label: "Latest go-time first", orderBy: [{ goTime: { sort: "desc", nulls: "last" } }, UPDATED] },
  earliest: { label: "Earliest go-time first", orderBy: [{ goTime: { sort: "asc", nulls: "last" } }, UPDATED] },
  updated: { label: "Recently updated", orderBy: [UPDATED] },
  name: { label: "Name (A–Z)", orderBy: [UPDATED] },
} satisfies Record<string, { label: string; orderBy: Prisma.MissionOrderByWithRelationInput[] }>;

export type MissionSort = keyof typeof MISSION_SORTS;

/** The chosen sort, or else most recent first for finished missions and next up first for the rest. */
export function missionSort(chosen: unknown, filter: string): MissionSort {
  if (typeof chosen === "string" && Object.hasOwn(MISSION_SORTS, chosen)) return chosen as MissionSort;
  return filter === "COMPLETE" || filter === "CANCELLED" ? "latest" : "earliest";
}

/** By name, ignoring case and with "Op 2" before "Op 10", which the database's own order doesn't do. */
export const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, "en", { numeric: true, sensitivity: "base" });
