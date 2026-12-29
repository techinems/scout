"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
import { assertPermission } from "@/lib/auth/current-user";
import { haversineMeters } from "@/lib/google/routes";
import { appConfig } from "@/lib/app-config";
import { medconPeople } from "@/lib/medcon";
import { townAt } from "@/lib/municipality-store";
import { loadPlanFields, type PlanFields } from "@/lib/medplan/plan-fields";
import { parseRoutes, planRoutes } from "@/lib/medplan/plan-routes";
import { displayAddress } from "@/lib/address";
import {
  formatGoDate,
  formatGoTime,
  formatDateTime,
  formatDistance,
  timezoneShort,
  minutesToHuman,
  toDDM,
  townFromAddress,
} from "@/lib/format";
import type { TemplateContext } from "@/lib/medplan/template";
import { loadTemplate, renderWithFallback } from "@/lib/medplan/load-template";
import {
  HOSPITAL_SLUG,
  NONE,
  TRAUMA_SLUG,
  buildPicker,
  facilityContext,
  planInputs,
  parseChoices,
  parseSnapshot,
  type Candidate,
  type FacilityChoices,
  type PickerCategory,
  type PlanSnapshot,
} from "@/lib/medplan/plan";

export type GenerateResult =
  | { ok: true; content: string; picker: PickerCategory[] }
  | { ok: false; error: string };

/** LZ for the aeromedical rows. A map-picked LZ without a description stores its DDM as the address — skip that. */
function lzSnapshot(l: { label: string; address: string; lat: number; lng: number }) {
  const coords = toDDM(l.lat, l.lng);
  const address = l.address === coords ? "" : displayAddress(l.address);
  return { label: l.label || address || coords, name: l.label, address, coords };
}

/** What the med plan is still missing, for the checklist shown before generating. */
export async function getPlanFields(missionId: string): Promise<PlanFields | null> {
  try {
    await assertPermission("mission.view");
  } catch {
    return null;
  }
  return loadPlanFields(missionId);
}

/** Final note text: snapshot context + picked facilities, through the current template. */
async function render(snapshot: PlanSnapshot, choices: FacilityChoices) {
  const { template, version } = await loadTemplate();
  const context = {
    ...snapshot.context,
    ...facilityContext(snapshot, choices),
    generatedAt: `${formatDateTime(new Date())} ${timezoneShort()}`,
  };
  return { content: renderWithFallback(template, context), templateVersion: version };
}

/**
 * Build the med plan. Every active facility gets a drive time from the target
 * (traffic-aware at go-time when routable); aeromedical bases also get a
 * request→landing estimate (launch + straight-line flight to the LZ, or the
 * target if there's no LZ). Each category lists the closest facility unless
 * the mission has a saved pick; the snapshot lets the user switch picks
 * without re-routing. Regenerating reuses the last plan's drive times unless
 * the target, staging or go-time has changed significantly, or `freshTimes`.
 *
 * `leaveBlank` names missing fields the user has decided not to fill in, so
 * they aren't asked about on this mission again.
 */
export async function generateFacilityPlan(
  missionId: string,
  leaveBlank: string[] = [],
  freshTimes = false,
): Promise<GenerateResult> {
  let user;
  try {
    user = await assertPermission("note.generate");
  } catch {
    return { ok: false, error: "You don't have permission to generate notes." };
  }

  const mission = await db.mission.findUnique({
    where: { id: missionId },
    include: {
      // Same order as the mission page, so both pick the same TARGET.
      locations: { orderBy: [{ kind: "asc" }, { sortOrder: "asc" }] },
      crews: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }], include: { vehicle: true, members: { include: { personnel: true } } } },
      assignments: { include: { personnel: true } },
      vehicles: { include: { vehicle: true } },
      medicalDirectors: { include: { personnel: true }, orderBy: { createdAt: "asc" } },
      notes: { orderBy: { generatedAt: "desc" }, take: 1, select: { params: true } },
    },
  });
  if (!mission) return { ok: false, error: "Mission not found." };

  const target = mission.locations.find((l) => l.kind === "TARGET");
  if (!target) return { ok: false, error: "Set a TARGET location first — distances are computed from it." };

  const facilities = await db.facility.findMany({
    where: { isActive: true },
    include: { category: true },
    orderBy: { name: "asc" },
  });
  if (facilities.length === 0) return { ok: false, error: "No active facilities on file." };

  let matrix;
  try {
    matrix = await planRoutes({
      saved: freshTimes ? null : parseRoutes(mission.notes[0]?.params),
      target: { lat: target.lat, lng: target.lng },
      goTime: mission.goTime,
      facilities: facilities.map((f) => ({ lat: f.lat, lng: f.lng })),
      staging:
        mission.localEmsStagingLat !== null && mission.localEmsStagingLng !== null
          ? { lat: mission.localEmsStagingLat, lng: mission.localEmsStagingLng }
          : null,
    });
  } catch (err) {
    console.error("Route matrix failed:", err);
    return { ok: false, error: "Routing service failed — try again shortly." };
  }

  const categories = await db.facilityCategory.findMany({ orderBy: { sortOrder: "asc" } });

  // ── Locations ──
  const kindOrder = ["MEET", "BRIEF", "STAGING", "TARGET", "LZ", "OTHER"] as const;
  const kindLabel: Record<string, string> = {
    MEET: "MEET",
    BRIEF: "BRIEF",
    STAGING: "STAGE",
    TARGET: "TGT",
    LZ: "LZ",
    OTHER: "LOC",
  };
  const lzs = mission.locations.filter((l) => l.kind === "LZ");
  const locations = kindOrder.flatMap((kind) =>
    mission.locations
      .filter((l) => l.kind === kind)
      .map((l) => ({
        kindLabel: kindLabel[kind],
        label: l.label,
        address: displayAddress(l.address),
        notes: l.notes,
        ddm: kind === "LZ" ? toDDM(l.lat, l.lng) : "",
      })),
  );

  // ── Facility candidates, closest first ──
  const aero = appConfig.aeromedical;
  const cruiseMph = aero.cruiseSpeedKnots * 1.15078;
  // Aircraft fly to the LZ when one is set, else overhead the target.
  const flightDest = lzs[0] ?? target;

  type Scored = { candidate: Candidate; durationMin: number | null; distanceMeters: number; airTotal: number };
  const scored = new Map<string, Scored>();
  for (const [i, leg] of matrix.legs.entries()) {
    const f = facilities[i];
    let air = "";
    let airMin = "";
    let airTotal = Infinity;
    if (f.category.isAeromedical) {
      const flightMiles =
        haversineMeters({ lat: f.lat, lng: f.lng }, { lat: flightDest.lat, lng: flightDest.lng }) / 1609.344;
      const flightMin = (flightMiles / cruiseMph) * 60;
      airTotal = aero.launchMinutes + flightMin + aero.landingBufferMinutes;
      air =
        `~${Math.ceil(airTotal)} min (${aero.launchMinutes} launch + ${Math.ceil(flightMin)} flight @ ` +
        `${aero.cruiseSpeedKnots} kt + ${aero.landingBufferMinutes} land) to ${lzs[0] ? "LZ" : "TGT"}`;
      airMin = `${Math.ceil(airTotal)} min`;
    }
    scored.set(f.id, {
      durationMin: leg.durationMin,
      distanceMeters: leg.distanceMeters,
      airTotal,
      candidate: {
        id: f.id,
        name: f.name,
        categorySlug: f.category.slug,
        traumaLevel: f.traumaLevel,
        extras: [f.traumaLevel && `Lvl ${f.traumaLevel}`, f.hasHelipad && "helipad"].filter(Boolean).join(", "),
        address: displayAddress(f.address),
        eta:
          leg.durationMin !== null
            ? `${minutesToHuman(leg.durationMin)} / ${formatDistance(leg.distanceMeters)}`
            : `${formatDistance(leg.distanceMeters)} direct`,
        etaShort:
          leg.durationMin !== null ? minutesToHuman(leg.durationMin) : `${formatDistance(leg.distanceMeters)} direct`,
        phone: f.phone,
        air,
        airMin,
        lat: f.lat,
        lng: f.lng,
      },
    });
  }
  // Aero by flight time; otherwise routed drive time, with unroutable
  // (straight-line) facilities after every routed one.
  const byClosest = (a: Scored, b: Scored) => {
    if (a.airTotal !== b.airTotal) return a.airTotal - b.airTotal;
    if (a.durationMin !== null && b.durationMin !== null) return a.durationMin - b.durationMin;
    if (a.durationMin !== null) return -1;
    if (b.durationMin !== null) return 1;
    return a.distanceMeters - b.distanceMeters;
  };

  const traumaCategoryId = categories.find((c) => c.slug === TRAUMA_SLUG)?.id;
  const snapshotCategories = categories.map((category) => {
    // The Hospital row also considers trauma centers — they're hospitals too.
    const inCategory = (f: (typeof facilities)[number]) =>
      f.categoryId === category.id || (category.slug === HOSPITAL_SLUG && f.categoryId === traumaCategoryId);
    return {
      id: category.id,
      slug: category.slug,
      name: category.name,
      label: category.noteLabel,
      isAero: category.isAeromedical,
      candidates: facilities
        .filter(inCategory)
        .map((f) => scored.get(f.id))
        .filter((s): s is Scored => Boolean(s))
        .sort(byClosest)
        .map((s) => s.candidate),
    };
  });

  // ── Crew & medical direction ──
  const crews = mission.crews.map((crew) => ({
    name: crew.name,
    vehicle: crew.vehicle?.designator ?? "",
    members:
      crew.members
        .map((m) => {
          const cs = m.personnel.callsign ? ` [${m.personnel.callsign}]` : "";
          const role = m.role ? ` (${m.role})` : "";
          return `${m.personnel.name}${cs}${role}`;
        })
        .join(", ") || "unstaffed",
  }));
  const pool = mission.assignments.filter((a) => !a.crewId);
  const looseVehicles = mission.vehicles.filter((mv) => !mission.crews.some((c) => c.vehicleId === mv.vehicleId));

  // Town: from the meet location, falling back to the target.
  const meet = mission.locations.find((l) => l.kind === "MEET");
  const missionTown = townFromAddress(meet?.address ?? "") || townFromAddress(target.address);

  const medcon = medconPeople(mission).map((p) => ({ name: p.name, phone: p.phone }));
  const town = await townAt(target.address);

  // ── Local EMS ──
  // Staging ETA to target, traffic-aware when routable.
  let localEmsStagingEta = "";
  if (matrix.staging) {
    const { durationMin, distanceMeters } = matrix.staging;
    localEmsStagingEta =
      durationMin !== null
        ? `${minutesToHuman(durationMin)} / ${formatDistance(distanceMeters)} to TGT`
        : `${formatDistance(distanceMeters)} direct to TGT`;
  }
  const stagingAddress = displayAddress(mission.localEmsStagingAddress);
  const stagingName = mission.localEmsStagingName;
  const hasLocalEms = Boolean(
    mission.localEmsName ||
      mission.localEmsDispatchPhone ||
      mission.localEmsPocName ||
      mission.localEmsStagingAddress ||
      stagingName,
  );

  // Crew line: member last names. One crew → "Smith/Greene";
  // several → "Alpha: Smith/Greene" per line. Unstaffed crews are skipped.
  const lastName = (name: string) => name.trim().split(/\s+/).pop() ?? name;
  const staffed = mission.crews.filter((c) => c.members.length > 0);
  const crewSummary =
    staffed.length === 1
      ? staffed[0].members.map((m) => lastName(m.personnel.name)).join("/")
      : staffed
          .map((c) => `${c.name}: ${c.members.map((m) => lastName(m.personnel.name)).join("/")}`)
          .join("\n");

  const context: TemplateContext = {
    missionName: mission.name,
    missionTown,
    planTitle: missionTown || mission.name,
    goDate: formatGoDate(mission.goTime),
    crewNames: mission.crews.map((c) => c.name).join("/"),
    crewSummary,
    hasMedcon: medcon.length > 0,
    medcon,
    targetAddress: displayAddress(target.address),
    townNotes: town?.notes.map((n) => n.text).join("\n") ?? "",
    comms: mission.comms,
    goTime: `${formatGoTime(mission.goTime)} ${timezoneShort()}`,
    trafficNote: matrix.trafficAware ? "drive from TGT @ go-time" : "straight-line — routing unavailable",
    generatedBy: user.name,
    hasLocations: locations.length > 0,
    locations,
    hasCrews: mission.crews.length > 0 || mission.assignments.length > 0,
    crews,
    unassigned: pool.map((a) => a.personnel.name).join(", "),
    looseVehicles: looseVehicles.map((mv) => mv.vehicle.designator).join(", "),
    hasLocalEms,
    localEmsName: mission.localEmsName,
    localEmsDispatchPhone: mission.localEmsDispatchPhone,
    localEmsPocName: mission.localEmsPocName,
    localEmsPocPhone: mission.localEmsPocPhone,
    localEmsStaging: [stagingName, stagingAddress].filter(Boolean).join(" — "),
    localEmsStagingName: stagingName,
    localEmsStagingAddress: stagingAddress,
    localEmsStagingEta,
    localEmsStagingEtaShort: localEmsStagingEta.split(" / ")[0].replace(" direct to TGT", " direct"),
  };

  const snapshot: PlanSnapshot = {
    version: 1,
    context,
    categories: snapshotCategories,
    lz: lzs[0] ? lzSnapshot(lzs[0]) : null,
    origin: { lat: target.lat, lng: target.lng },
  };
  const choices = parseChoices(mission.facilityChoices);
  const { content, templateVersion } = await render(snapshot, choices);

  // Only fields still missing stay on the list, so one that is filled in and
  // later cleared is asked about again.
  const fields = await loadPlanFields(missionId);
  const planBlanks = fields?.missing.filter((id) => fields.blank.includes(id) || leaveBlank.includes(id)) ?? [];
  await db.mission.update({ where: { id: missionId }, data: { planBlanks } });

  await db.missionNote.create({
    data: {
      missionId,
      content,
      generatedById: user.id,
      params: {
        origin: { lat: target.lat, lng: target.lng, address: target.address },
        // What the times were computed from — the page flags the plan when these change.
        inputs: planInputs(mission),
        departureTime: mission.goTime?.toISOString() ?? null,
        trafficAware: matrix.trafficAware,
        routes: matrix.routes,
        facilityCount: facilities.length,
        templateVersion,
        // Template values are JSON-safe (strings, numbers, booleans, arrays, objects).
        snapshot: snapshot as unknown as Prisma.InputJsonValue,
      },
    },
  });

  revalidatePath(`/missions/${missionId}`);
  return { ok: true, content, picker: buildPicker(snapshot, choices) };
}

/**
 * Change which facility a category lists (facilityId, "none" to omit, or
 * "default" for the closest). Saved on the mission so regenerating keeps it,
 * and the latest plan is re-rendered from its snapshot — also picking up
 * any template change.
 */
export async function setFacilityChoice(
  missionId: string,
  categoryId: string,
  value: string,
): Promise<GenerateResult> {
  try {
    await assertPermission("note.generate");
  } catch {
    return { ok: false, error: "You don't have permission to change the med plan." };
  }

  const mission = await db.mission.findUnique({
    where: { id: missionId },
    select: { facilityChoices: true, notes: { orderBy: { generatedAt: "desc" }, take: 1 } },
  });
  if (!mission) return { ok: false, error: "Mission not found." };
  const note = mission.notes[0];
  const snapshot = note ? parseSnapshot(note.params) : null;
  if (!note || !snapshot) return { ok: false, error: "Regenerate the med plan first." };

  const category = snapshot.categories.find((c) => c.id === categoryId);
  if (!category) return { ok: false, error: "Unknown facility category." };
  if (value !== "default" && value !== NONE && !category.candidates.some((c) => c.id === value)) {
    return { ok: false, error: "That facility isn't an option for this category." };
  }

  const choices = parseChoices(mission.facilityChoices);
  if (value === "default") delete choices[categoryId];
  else choices[categoryId] = value;

  const { content, templateVersion } = await render(snapshot, choices);
  await db.$transaction([
    db.mission.update({ where: { id: missionId }, data: { facilityChoices: choices } }),
    db.missionNote.update({
      where: { id: note.id },
      data: { content, params: { ...(note.params as object), templateVersion } },
    }),
  ]);

  revalidatePath(`/missions/${missionId}`);
  return { ok: true, content, picker: buildPicker(snapshot, choices) };
}

/** Re-render the latest plan with the current template, without re-routing. */
export async function refreshPlanTemplate(missionId: string): Promise<GenerateResult> {
  try {
    await assertPermission("note.generate");
  } catch {
    return { ok: false, error: "You don't have permission to change the med plan." };
  }
  const mission = await db.mission.findUnique({
    where: { id: missionId },
    select: { facilityChoices: true, notes: { orderBy: { generatedAt: "desc" }, take: 1 } },
  });
  const note = mission?.notes[0];
  const snapshot = note ? parseSnapshot(note.params) : null;
  if (!mission || !note || !snapshot) return generateFacilityPlan(missionId);

  const choices = parseChoices(mission.facilityChoices);
  const { content, templateVersion } = await render(snapshot, choices);
  await db.missionNote.update({
    where: { id: note.id },
    data: { content, params: { ...(note.params as object), templateVersion } },
  });
  revalidatePath(`/missions/${missionId}`);
  return { ok: true, content, picker: buildPicker(snapshot, choices) };
}
