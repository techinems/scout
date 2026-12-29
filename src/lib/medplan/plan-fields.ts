import "server-only";
import { db } from "@/lib/db";
import { medconPeople } from "@/lib/medcon";
import { emsToFill, type LocalEms } from "@/lib/municipality";
import { townAt } from "@/lib/municipality-store";
import { DEFAULT_MEDPLAN_TEMPLATE } from "./default-template";
import { missingPlanFields, type PlanFieldId } from "./fields";
import { loadTemplate } from "./load-template";
import { NONE, parseChoices } from "./plan";
import { templateNames } from "./template";

export type PlanFields = {
  /** Printed by the template and not filled in, in the order to ask. */
  missing: PlanFieldId[];
  /** The ones of those somebody already chose to leave blank. */
  blank: PlanFieldId[];
  /** Local EMS details saved for the target's town, for the empty fields. */
  suggested: { town: string; ems: Partial<LocalEms> } | null;
};

export async function loadPlanFields(missionId: string): Promise<PlanFields | null> {
  const [mission, { template }, aeromedical] = await Promise.all([
    db.mission.findUnique({
      where: { id: missionId },
      include: {
        locations: { orderBy: [{ kind: "asc" }, { sortOrder: "asc" }] },
        crews: { select: { _count: { select: { members: true } } } },
        assignments: { include: { personnel: true } },
        medicalDirectors: { include: { personnel: true } },
      },
    }),
    loadTemplate(),
    db.facilityCategory.findMany({
      where: { isAeromedical: true, facilities: { some: { isActive: true } } },
      select: { id: true },
    }),
  ]);
  if (!mission) return null;

  let names: Set<string>;
  try {
    names = templateNames(template);
  } catch {
    // The plan itself falls back to the default for a broken template.
    names = templateNames(DEFAULT_MEDPLAN_TEMPLATE);
  }

  const target = mission.locations.find((l) => l.kind === "TARGET");
  const choices = parseChoices(mission.facilityChoices);
  const missing = missingPlanFields(names, {
    ...mission,
    hasTarget: Boolean(target),
    medicalDirectors: medconPeople(mission).length,
    crews: mission.crews.length,
    staffedCrews: mission.crews.filter((c) => c._count.members > 0).length,
    hasLz: mission.locations.some((l) => l.kind === "LZ"),
    listsAeromedical: aeromedical.some((c) => choices[c.id] !== NONE),
  });

  const town = target ? await townAt(target.address) : null;
  return {
    missing,
    blank: missing.filter((id) => mission.planBlanks.includes(id)),
    suggested: town ? { town: town.name, ems: emsToFill(mission, town.ems) } : null,
  };
}
