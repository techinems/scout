"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/lib/db";
import { assertPermission } from "@/lib/auth/current-user";
import { formatPhone } from "@/lib/phone";
import { townKey, type TownRecord } from "@/lib/municipality";
import { townAt } from "@/lib/municipality-store";
import type { ActionResult } from "@/app/(app)/facilities/actions";

const DENIED = "You don't have permission to edit municipality notes.";

const text = z.string().trim().min(1, "Write the note first").max(2000, "Keep a note under 2,000 characters");

const townSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Town name is required")
    .max(120)
    // An address splits on commas, so a name with one could never match.
    .refine((n) => !n.includes(","), "Enter the town on its own, with the state next to it"),
  state: z
    .string()
    .trim()
    .regex(/^[A-Za-z]{2}$/, "Use the two-letter state, like MA")
    .transform((s) => s.toUpperCase()),
});

const municipalitySchema = townSchema.extend({
  id: z.string().optional(),
  localEmsName: z.string().trim().max(120).default(""),
  localEmsDispatchPhone: z.string().trim().default("").transform(formatPhone),
  localEmsPocName: z.string().trim().max(120).default(""),
  localEmsPocPhone: z.string().trim().default("").transform(formatPhone),
  note: z.string().trim().max(2000, "Keep a note under 2,000 characters").default(""),
});

function refresh() {
  revalidatePath("/municipalities");
  // Mission pages show the notes for their target's town.
  revalidatePath("/missions/[id]", "page");
}

async function editor(): Promise<string | null> {
  try {
    return (await assertPermission("municipality.edit")).id;
  } catch {
    return null;
  }
}

export async function saveMunicipality(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  const userId = await editor();
  if (!userId) return { ok: false, error: DENIED };
  const parsed = municipalitySchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
  const { id, note, ...town } = parsed.data;

  const key = townKey(town);
  const holder = await db.municipality.findUnique({ where: { key }, select: { id: true } });
  if (holder && holder.id !== id) return { ok: false, error: `${town.name}, ${town.state} is already saved.` };

  const data = { ...town, key };
  if (id) await db.municipality.update({ where: { id }, data });
  else {
    await db.municipality.create({
      data: { ...data, notes: note ? { create: { text: note, createdById: userId } } : undefined },
    });
  }
  refresh();
  return { ok: true };
}

export async function deleteMunicipality(id: string): Promise<ActionResult> {
  if (!(await editor())) return { ok: false, error: DENIED };
  await db.municipality.delete({ where: { id } });
  refresh();
  return { ok: true };
}

/** Add a note to a town, saving the town if this is its first, or edit one. */
export async function saveMunicipalityNote(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  const userId = await editor();
  if (!userId) return { ok: false, error: DENIED };
  const form = Object.fromEntries(formData);
  const parsedText = text.safeParse(form.text);
  if (!parsedText.success) return { ok: false, error: parsedText.error.issues[0]?.message ?? "Invalid input" };

  if (typeof form.id === "string" && form.id) {
    await db.municipalityNote.update({ where: { id: form.id }, data: { text: parsedText.data } });
  } else {
    const town = townSchema.safeParse(form);
    if (!town.success) return { ok: false, error: town.error.issues[0]?.message ?? "Invalid input" };
    const key = townKey(town.data);
    const { id } = await db.municipality.upsert({ where: { key }, update: {}, create: { ...town.data, key } });
    await db.municipalityNote.create({
      data: { municipalityId: id, text: parsedText.data, createdById: userId },
    });
  }
  refresh();
  return { ok: true };
}

export async function deleteMunicipalityNote(id: string): Promise<ActionResult> {
  if (!(await editor())) return { ok: false, error: DENIED };
  await db.municipalityNote.delete({ where: { id } });
  refresh();
  return { ok: true };
}

/** What's saved for the town in a target address, as it is being entered. */
export async function lookUpTown(address: string): Promise<TownRecord | null> {
  try {
    await assertPermission("mission.view");
  } catch {
    return null;
  }
  return typeof address === "string" ? townAt(address) : null;
}
