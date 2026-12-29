/**
 * Which of the things a med plan template prints are still missing from a
 * mission. Pure, so the checklist and the server agree on it.
 *
 * Only what a mission page lets you enter is asked for. Values that come from
 * elsewhere (a facility's phone, drive times) are left alone.
 */
export const PLAN_FIELDS = {
  target: { label: "Target address", kind: "form" },
  goTime: { label: "Go-time", kind: "inline" },
  medcon: { label: "Medical director", kind: "inline" },
  comms: { label: "Comms / channels", kind: "inline" },
  localEmsName: { label: "Local EMS service", kind: "inline" },
  localEmsDispatchPhone: { label: "Local EMS dispatch phone", kind: "inline" },
  localEmsPocName: { label: "Local EMS contact", kind: "inline" },
  localEmsPocPhone: { label: "Local EMS contact phone", kind: "inline" },
  crew: { label: "Crew", kind: "form" },
  crewMembers: { label: "Crew members", kind: "form" },
  staging: { label: "Local EMS staging", kind: "form" },
  lz: { label: "Landing zone", kind: "form" },
} as const satisfies Record<string, { label: string; kind: "inline" | "form" }>;

export type PlanFieldId = keyof typeof PLAN_FIELDS;
export type InlineFieldId = {
  [K in PlanFieldId]: (typeof PLAN_FIELDS)[K]["kind"] extends "inline" ? K : never;
}[PlanFieldId];

export const PLAN_FIELD_IDS = Object.keys(PLAN_FIELDS) as PlanFieldId[];

export function isInline(id: PlanFieldId): id is InlineFieldId {
  return PLAN_FIELDS[id].kind === "inline";
}

/** Template names that print each field. The target is always needed. */
const USED_BY: Record<Exclude<PlanFieldId, "target">, string[]> = {
  goTime: ["goTime", "goDate"],
  medcon: ["medcon"],
  comms: ["comms"],
  localEmsName: ["localEmsName"],
  localEmsDispatchPhone: ["localEmsDispatchPhone"],
  localEmsPocName: ["localEmsPocName"],
  localEmsPocPhone: ["localEmsPocPhone"],
  crew: ["crewSummary", "crewNames", "crews"],
  crewMembers: ["crewSummary", "crews"],
  staging: ["localEmsStaging", "localEmsStagingName", "localEmsStagingAddress"],
  lz: ["lzLabel", "lzName", "lzAddress", "lzDescription", "lzCoords"],
};

export type MissionFacts = {
  hasTarget: boolean;
  goTime: Date | null;
  medicalDirectors: number;
  comms: string;
  localEmsName: string;
  localEmsDispatchPhone: string;
  localEmsPocName: string;
  localEmsPocPhone: string;
  localEmsStagingName: string;
  localEmsStagingAddress: string;
  crews: number;
  /** Crews with at least one member. */
  staffedCrews: number;
  hasLz: boolean;
  /** An aeromedical row will be listed, which is where an LZ is printed. */
  listsAeromedical: boolean;
};

/** Fields the template prints that the mission has nothing for, in the order to ask. */
export function missingPlanFields(names: Set<string>, m: MissionFacts): PlanFieldId[] {
  const empty: Record<PlanFieldId, boolean> = {
    target: !m.hasTarget,
    goTime: m.goTime === null,
    medcon: m.medicalDirectors === 0,
    comms: !m.comms,
    localEmsName: !m.localEmsName,
    localEmsDispatchPhone: !m.localEmsDispatchPhone,
    localEmsPocName: !m.localEmsPocName,
    localEmsPocPhone: !m.localEmsPocPhone,
    crew: m.crews === 0,
    // Vehicles bring a crew each, so one without people is no surprise.
    crewMembers: m.crews > 0 && m.staffedCrews === 0,
    staging: !m.localEmsStagingName && !m.localEmsStagingAddress,
    lz: !m.hasLz && m.listsAeromedical,
  };
  return PLAN_FIELD_IDS.filter(
    (id) => empty[id] && (id === "target" || USED_BY[id].some((name) => names.has(name))),
  );
}
