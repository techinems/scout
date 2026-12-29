"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { db } from "@/lib/db";
import { assertPermission } from "@/lib/auth/current-user";
import { formatPhone } from "@/lib/phone";
import { resolveLocation, reverseGeocode } from "@/lib/google/geocode";
import { parseLocalDateTime, toDDM } from "@/lib/format";
import { emsToFill, townOf } from "@/lib/municipality";
import { learnTownEms, townAt } from "@/lib/municipality-store";
import type { InlineFieldId } from "@/lib/medplan/fields";
import type { ActionResult } from "@/app/(app)/facilities/actions";

const STATUSES = ["DRAFT", "PLANNED", "ACTIVE", "COMPLETE", "CANCELLED"] as const;

function parseGoTime(raw: FormDataEntryValue | null): Date | null | { error: string } {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) return null;
  const parsed = parseLocalDateTime(value);
  return parsed ?? { error: "Go-time is not a valid date/time." };
}

// ─── Mission basics ─────────────────────────────────────────────────

export async function createMission(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  let userId: string;
  try {
    userId = (await assertPermission("mission.edit")).id;
  } catch {
    return { ok: false, error: "You don't have permission to create missions." };
  }

  const name = String(formData.get("name") ?? "").trim();
  if (!name) return { ok: false, error: "Mission name is required." };
  const goTime = parseGoTime(formData.get("goTime"));
  if (goTime && "error" in goTime) return { ok: false, error: goTime.error };

  const mission = await db.mission.create({
    data: { name, goTime, createdById: userId, briefing: String(formData.get("briefing") ?? "").trim() },
  });

  revalidatePath("/missions");
  redirect(`/missions/${mission.id}`);
}

const basicsSchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1, "Mission name is required"),
  status: z.enum(STATUSES),
  goTime: z.string().optional(),
  briefing: z.string().trim().default(""),
  comms: z.string().trim().default(""),
});

export async function updateMissionBasics(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  try {
    await assertPermission("mission.edit");
  } catch {
    return { ok: false, error: "You don't have permission to edit missions." };
  }

  const parsed = basicsSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
  const goTime = parseGoTime(parsed.data.goTime ?? null);
  if (goTime && "error" in goTime) return { ok: false, error: goTime.error };

  await db.mission.update({
    where: { id: parsed.data.id },
    data: {
      name: parsed.data.name,
      status: parsed.data.status,
      goTime,
      briefing: parsed.data.briefing,
      comms: parsed.data.comms,
    },
  });

  revalidatePath(`/missions/${parsed.data.id}`);
  revalidatePath("/missions");
  return { ok: true };
}

export async function setMissionStatus(missionId: string, status: (typeof STATUSES)[number]): Promise<ActionResult> {
  try {
    await assertPermission("mission.edit");
  } catch {
    return { ok: false, error: "No permission." };
  }
  if (!STATUSES.includes(status)) return { ok: false, error: "Invalid status." };
  await db.mission.update({ where: { id: missionId }, data: { status } });
  revalidatePath(`/missions/${missionId}`);
  revalidatePath("/missions");
  return { ok: true };
}

export async function deleteMission(missionId: string): Promise<ActionResult> {
  try {
    await assertPermission("mission.edit");
  } catch {
    return { ok: false, error: "No permission." };
  }
  await db.mission.delete({ where: { id: missionId } });
  revalidatePath("/missions");
  redirect("/missions");
}

// ─── Local EMS ──────────────────────────────────────────────────────

// Left out of the form (as when only staging is being set), a field keeps
// its value; sent empty, it is cleared.
const optionalPhone = z
  .string()
  .trim()
  .transform(formatPhone)
  .optional();

const localEmsSchema = z.object({
  missionId: z.string().min(1),
  localEmsName: z.string().trim().optional(),
  localEmsDispatchPhone: optionalPhone,
  localEmsPocName: z.string().trim().optional(),
  localEmsPocPhone: optionalPhone,
  stagingName: z.string().trim().max(120).default(""),
  stagingAddress: z.string().trim().default(""),
  manualLat: z.string().optional(),
  manualLng: z.string().optional(),
});

/** Whether saving `next` enters a different agency. Omitted fields don't change. */
function emsChanged(
  before: { localEmsName: string; localEmsDispatchPhone: string },
  next: { localEmsName?: string; localEmsDispatchPhone?: string },
): boolean {
  return (["localEmsName", "localEmsDispatchPhone"] as const).some(
    (field) => next[field] !== undefined && next[field] !== before[field],
  );
}

export async function saveLocalEms(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  let user;
  try {
    user = await assertPermission("mission.edit");
  } catch {
    return { ok: false, error: "You don't have permission to edit missions." };
  }

  const parsed = localEmsSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
  const data = parsed.data;

  const mission = await db.mission.findUnique({ where: { id: data.missionId } });
  if (!mission) return { ok: false, error: "Mission not found." };

  // Resolve staging coordinates only when the address changed or manual
  // coords were supplied; clearing the address clears the coordinates.
  let stagingLat: number | null = mission.localEmsStagingLat;
  let stagingLng: number | null = mission.localEmsStagingLng;
  let stagingAddress = data.stagingAddress;
  const hasManual = Boolean(data.manualLat?.trim() && data.manualLng?.trim());
  if (!stagingAddress && !hasManual) {
    stagingLat = null;
    stagingLng = null;
  } else if (stagingAddress !== mission.localEmsStagingAddress || hasManual) {
    const loc = await resolveLocation({ address: stagingAddress, manualLat: data.manualLat, manualLng: data.manualLng });
    if (!loc.ok) return loc;
    stagingLat = loc.lat;
    stagingLng = loc.lng;
    // A bare pin gets its street address, falling back to coordinates.
    if (!loc.address) loc.address = (await reverseGeocode(loc.lat, loc.lng).catch(() => null)) ?? "";
    stagingAddress = loc.address || stagingAddress || toDDM(loc.lat, loc.lng);
  }

  await db.mission.update({
    where: { id: data.missionId },
    data: {
      localEmsName: data.localEmsName,
      localEmsDispatchPhone: data.localEmsDispatchPhone,
      localEmsPocName: data.localEmsPocName,
      localEmsPocPhone: data.localEmsPocPhone,
      localEmsStagingName: data.stagingName,
      localEmsStagingAddress: stagingAddress,
      localEmsStagingLat: stagingLat,
      localEmsStagingLng: stagingLng,
    },
  });

  await learnTownEms(data.missionId, {
    entered: emsChanged(mission, data),
    mayReplace: user.permissions.has("municipality.edit"),
  });
  revalidatePath(`/missions/${data.missionId}`);
  revalidatePath("/municipalities");
  return { ok: true };
}

/** Fill the mission's empty Local EMS fields from the target's town. */
export async function fillTownEms(missionId: string): Promise<ActionResult> {
  try {
    await assertPermission("mission.edit");
  } catch {
    return { ok: false, error: "No permission." };
  }
  const mission = await db.mission.findUnique({
    where: { id: missionId },
    include: { locations: { where: { kind: "TARGET" }, orderBy: { sortOrder: "asc" }, take: 1 } },
  });
  const town = mission?.locations[0] ? await townAt(mission.locations[0].address) : null;
  if (!mission || !town) return { ok: false, error: "Nothing is saved for this town." };

  await db.mission.update({ where: { id: missionId }, data: emsToFill(mission, town.ems) });
  revalidatePath(`/missions/${missionId}`);
  return { ok: true };
}

// ─── Locations ──────────────────────────────────────────────────────

const KINDS_WITH_LZ = ["MEET", "BRIEF", "STAGING", "TARGET", "LZ", "OTHER"] as const;

const locationSchema = z.object({
  id: z.string().optional(),
  missionId: z.string().min(1),
  kind: z.enum(KINDS_WITH_LZ),
  label: z.string().trim().default(""),
  address: z.string().trim().default(""),
  notes: z.string().trim().default(""),
  manualLat: z.string().optional(),
  manualLng: z.string().optional(),
});

export async function saveLocation(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  try {
    await assertPermission("mission.edit");
  } catch {
    return { ok: false, error: "You don't have permission to edit missions." };
  }

  const parsed = locationSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
  const data = parsed.data;

  const hasCoords = Boolean(data.manualLat?.trim() && data.manualLng?.trim());
  if (!data.address && !hasCoords) {
    return {
      ok: false,
      error: data.kind === "LZ" ? "Pick the LZ on the map or enter coordinates." : "Address is required.",
    };
  }

  const existing = data.id ? await db.missionLocation.findUnique({ where: { id: data.id } }) : null;
  let lat: number, lng: number, address: string;
  if (existing && data.address && existing.address === data.address && !hasCoords) {
    ({ lat, lng, address } = existing);
  } else {
    const loc = await resolveLocation(data);
    if (!loc.ok) return loc;
    ({ lat, lng, address } = loc);
  }
  // An LZ picked straight off the map may have no text description — the
  // DDM coordinates become the address.
  if (!address) address = toDDM(lat, lng);

  // An agency entered before the target had a town is saved for it now. Not
  // when the target moves: the agency is then still the last town's.
  const targets = await db.missionLocation.findMany({
    where: { missionId: data.missionId, kind: "TARGET" },
    select: { address: true },
  });
  const firstTown = data.kind === "TARGET" && !targets.some((t) => townOf(t.address));

  const record = { kind: data.kind, label: data.label, address, lat, lng, notes: data.notes };
  if (existing) {
    await db.missionLocation.update({ where: { id: existing.id }, data: record });
  } else {
    await db.missionLocation.create({ data: { ...record, missionId: data.missionId } });
  }
  if (firstTown) {
    await learnTownEms(data.missionId, { entered: false, mayReplace: false });
    revalidatePath("/municipalities");
  }

  revalidatePath(`/missions/${data.missionId}`);
  return { ok: true };
}

export async function deleteLocation(missionId: string, locationId: string): Promise<ActionResult> {
  try {
    await assertPermission("mission.edit");
  } catch {
    return { ok: false, error: "No permission." };
  }
  await db.missionLocation.delete({ where: { id: locationId } });
  revalidatePath(`/missions/${missionId}`);
  return { ok: true };
}

// ─── Crews ──────────────────────────────────────────────────────────

const crewSchema = z.object({
  id: z.string().optional(),
  missionId: z.string().min(1),
  name: z.string().trim().min(1, "Crew name is required"),
  vehicleId: z.string().optional(),
  notes: z.string().trim().default(""),
});

export async function saveCrew(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  try {
    await assertPermission("mission.edit");
  } catch {
    return { ok: false, error: "You don't have permission to edit missions." };
  }

  const parsed = crewSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
  const { id, missionId, name, notes } = parsed.data;
  const vehicleId = parsed.data.vehicleId || null;

  if (id) {
    await db.missionCrew.update({ where: { id }, data: { name, vehicleId, notes } });
  } else {
    await db.missionCrew.create({ data: { missionId, name, vehicleId, notes } });
  }

  revalidatePath(`/missions/${missionId}`);
  return { ok: true };
}

export async function deleteCrew(missionId: string, crewId: string): Promise<ActionResult> {
  try {
    await assertPermission("mission.edit");
  } catch {
    return { ok: false, error: "No permission." };
  }
  await db.missionCrew.delete({ where: { id: crewId } });
  revalidatePath(`/missions/${missionId}`);
  return { ok: true };
}

// ─── Assignments ────────────────────────────────────────────────────

const assignmentSchema = z.object({
  missionId: z.string().min(1),
  personnelId: z.string().min(1, "Pick a team member"),
  role: z.string().trim().default(""),
  crewId: z.string().optional(),
});

export async function saveAssignment(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  try {
    await assertPermission("mission.edit");
  } catch {
    return { ok: false, error: "You don't have permission to edit missions." };
  }

  const parsed = assignmentSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
  const { missionId, personnelId, role } = parsed.data;
  const crewId = parsed.data.crewId || null;

  await db.missionAssignment.upsert({
    where: { missionId_personnelId: { missionId, personnelId } },
    update: { role, crewId },
    create: { missionId, personnelId, role, crewId },
  });

  revalidatePath(`/missions/${missionId}`);
  return { ok: true };
}

export async function removeAssignment(missionId: string, assignmentId: string): Promise<ActionResult> {
  try {
    await assertPermission("mission.edit");
  } catch {
    return { ok: false, error: "No permission." };
  }
  await db.missionAssignment.delete({ where: { id: assignmentId } });
  revalidatePath(`/missions/${missionId}`);
  return { ok: true };
}

// ─── Vehicles on mission ────────────────────────────────────────────

/**
 * Each vehicle starts out with a crew named after it, linked like any other,
 * so it can be renamed, moved to another vehicle or removed from then on.
 */
export async function addMissionVehicle(missionId: string, vehicleId: string): Promise<ActionResult> {
  try {
    await assertPermission("mission.edit");
  } catch {
    return { ok: false, error: "No permission." };
  }
  const vehicle = await db.vehicle.findUnique({ where: { id: vehicleId }, select: { designator: true } });
  if (!vehicle) return { ok: false, error: "Vehicle not found." };

  await db.$transaction(async (tx) => {
    const added = await tx.missionVehicle.createMany({ data: { missionId, vehicleId }, skipDuplicates: true });
    if (added.count === 0) return; // Already on the mission.

    // Taking a vehicle off leaves its crew behind, so adding it back finds it.
    const waiting = await tx.missionCrew.findFirst({
      where: { missionId, vehicleId: null, name: vehicle.designator },
      orderBy: { id: "asc" },
    });
    if (waiting) await tx.missionCrew.update({ where: { id: waiting.id }, data: { vehicleId } });
    else await tx.missionCrew.create({ data: { missionId, name: vehicle.designator, vehicleId } });
  });
  revalidatePath(`/missions/${missionId}`);
  return { ok: true };
}

export async function removeMissionVehicle(missionId: string, vehicleId: string): Promise<ActionResult> {
  try {
    await assertPermission("mission.edit");
  } catch {
    return { ok: false, error: "No permission." };
  }
  await db.missionVehicle.delete({ where: { missionId_vehicleId: { missionId, vehicleId } } });
  // Crews pointing at this vehicle keep their vehicleId — clear it if it was mission-scoped.
  await db.missionCrew.updateMany({ where: { missionId, vehicleId }, data: { vehicleId: null } });
  revalidatePath(`/missions/${missionId}`);
  return { ok: true };
}

// ─── Medical direction ──────────────────────────────────────────────

export async function addMedicalDirector(missionId: string, personnelId: string): Promise<ActionResult> {
  try {
    await assertPermission("mission.edit");
  } catch {
    return { ok: false, error: "No permission." };
  }
  if (!personnelId) return { ok: false, error: "Pick a medical director." };
  await db.missionMedicalDirector.upsert({
    where: { missionId_personnelId: { missionId, personnelId } },
    update: {},
    create: { missionId, personnelId },
  });
  revalidatePath(`/missions/${missionId}`);
  return { ok: true };
}

export async function removeMedicalDirector(missionId: string, personnelId: string): Promise<ActionResult> {
  try {
    await assertPermission("mission.edit");
  } catch {
    return { ok: false, error: "No permission." };
  }
  await db.missionMedicalDirector.delete({ where: { missionId_personnelId: { missionId, personnelId } } });
  revalidatePath(`/missions/${missionId}`);
  return { ok: true };
}

// ─── Med plan checklist ─────────────────────────────────────────────

const planFieldsSchema = z.object({
  goTime: z.string().optional(),
  medcon: z.string().optional(),
  comms: z.string().trim().optional(),
  localEmsName: z.string().trim().optional(),
  localEmsDispatchPhone: optionalPhone,
  localEmsPocName: z.string().trim().optional(),
  localEmsPocPhone: optionalPhone,
}) satisfies z.ZodType<Partial<Record<InlineFieldId, string>>, Partial<Record<InlineFieldId, string>>>;

/** Save what was typed into the med plan checklist. Empty fields are left alone. */
export async function savePlanFields(
  missionId: string,
  values: Partial<Record<InlineFieldId, string>>,
): Promise<ActionResult> {
  let user;
  try {
    user = await assertPermission("mission.edit");
  } catch {
    return { ok: false, error: "You don't have permission to edit missions." };
  }
  const parsed = planFieldsSchema.safeParse(values);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
  const { goTime: rawGoTime, medcon, ...text } = parsed.data;
  const goTime = parseGoTime(rawGoTime ?? null);
  if (goTime && "error" in goTime) return { ok: false, error: goTime.error };
  if (medcon && !(await db.personnel.findUnique({ where: { id: medcon }, select: { id: true } }))) {
    return { ok: false, error: "That person is no longer on the roster." };
  }

  const mission = await db.mission.findUnique({ where: { id: missionId } });
  if (!mission) return { ok: false, error: "Mission not found." };
  const typed: typeof text = Object.fromEntries(Object.entries(text).filter(([, v]) => v));

  await db.mission.update({
    where: { id: missionId },
    data: {
      ...typed,
      ...(goTime ? { goTime } : {}),
      ...(medcon
        ? {
            medicalDirectors: {
              connectOrCreate: {
                where: { missionId_personnelId: { missionId, personnelId: medcon } },
                create: { personnelId: medcon },
              },
            },
          }
        : {}),
    },
  });
  if (emsChanged(mission, typed)) {
    await learnTownEms(missionId, { entered: true, mayReplace: user.permissions.has("municipality.edit") });
    revalidatePath("/municipalities");
  }
  revalidatePath(`/missions/${missionId}`);
  revalidatePath("/missions");
  return { ok: true };
}
