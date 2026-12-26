"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { assertPermission } from "@/lib/auth/current-user";
import { formatPhone } from "@/lib/phone";
import { moveRosterHistory, ROSTER_HISTORY } from "@/lib/roster-merge";
import { isManaged } from "@/lib/userman/config";
import { audit, userIdByEmail, withIdentityLock, type Tx } from "@/lib/userman/store";
import type { ActionResult } from "@/app/(app)/facilities/actions";

const scoutFields = z.object({
  callsign: z.string().trim().default(""),
  title: z.string().trim().default(""),
  agency: z.string().trim().default(""),
});

const schema = scoutFields.extend({
  id: z.string().optional(),
  name: z.string().trim().min(1, "Name is required"),
  phone: z.string().trim().default("").transform(formatPhone),
  email: z.string().trim().default(""),
});

export async function savePersonnel(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  try {
    await assertPermission("personnel.edit");
  } catch {
    return { ok: false, error: "You don't have permission to edit personnel." };
  }
  const form = Object.fromEntries(formData);

  let result: ActionResult;
  try {
    // Under the lock, so a push can't take the entry over halfway through.
    result = await withIdentityLock(async (tx): Promise<ActionResult> => {
      const id = typeof form.id === "string" && form.id ? form.id : null;
      const current = id ? await tx.personnel.findUnique({ where: { id }, include: { user: true } }) : null;
      if (id && !current) return { ok: false, error: "Roster entry not found." };

      // Userman writes the name and contact details; the rest is ours to edit.
      if (current && isManaged(current.user)) {
        await tx.personnel.update({ where: { id: current.id }, data: scoutFields.parse(form) });
        return { ok: true };
      }

      const parsed = schema.safeParse(form);
      if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
      const { name, callsign, title, agency, phone, email } = parsed.data;
      const record = { name, callsign, title, agency, phone, email };

      // An entry keeps the account it has unless its address changes.
      const sameEmail = current?.email.toLowerCase() === email.toLowerCase();
      const userId = current?.userId && sameEmail ? current.userId : await accountFor(tx, email);

      if (current) await tx.personnel.update({ where: { id: current.id }, data: { ...record, userId } });
      else await tx.personnel.create({ data: { ...record, userId } });
      return { ok: true };
    });
  } catch {
    return { ok: false, error: "That login account is already linked to another roster entry." };
  }

  if (result.ok) revalidatePath("/personnel");
  return result;
}

/**
 * The login account with an address, so notifications reach this person. Not
 * a managed one: whether they are on the roster is for Userman to say, and it
 * links the entry itself when they are.
 */
async function accountFor(tx: Tx, email: string): Promise<string | null> {
  const userId = email ? await userIdByEmail(tx, email) : null;
  if (!userId) return null;
  return isManaged(await tx.user.findUnique({ where: { id: userId } })) ? null : userId;
}

const MANAGED = "This person's place on the roster is managed in Userman.";

export async function setPersonnelActive(id: string, isActive: boolean): Promise<ActionResult> {
  try {
    await assertPermission("personnel.edit");
  } catch {
    return { ok: false, error: "No permission." };
  }
  const managed = await withIdentityLock(async (tx) => {
    const entry = await tx.personnel.findUnique({ where: { id }, include: { user: true } });
    if (isManaged(entry?.user)) return true;
    await tx.personnel.update({ where: { id }, data: { isActive } });
    return false;
  });
  if (managed) return { ok: false, error: MANAGED };
  revalidatePath("/personnel");
  return { ok: true };
}

export async function deletePersonnel(id: string): Promise<ActionResult> {
  try {
    await assertPermission("personnel.edit");
  } catch {
    return { ok: false, error: "No permission." };
  }
  const managed = await withIdentityLock(async (tx) => {
    const entry = await tx.personnel.findUnique({ where: { id }, include: { user: true } });
    if (isManaged(entry?.user)) return true;
    await tx.personnel.delete({ where: { id } });
    return false;
  });
  if (managed) return { ok: false, error: MANAGED };
  revalidatePath("/personnel");
  return { ok: true };
}

/**
 * Fold a duplicate roster entry into another and delete it. Only an entry
 * without a login account can go: two accounts are two sign-ins, which is
 * more than a roster edit can settle.
 */
export async function mergePersonnel(dropId: string, keepId: string): Promise<ActionResult> {
  let actor: string;
  try {
    actor = (await assertPermission("personnel.edit")).id;
  } catch {
    return { ok: false, error: "You don't have permission to edit personnel." };
  }
  if (dropId === keepId) return { ok: false, error: "Choose a different entry to keep." };

  let result: ActionResult;
  try {
    result = await withIdentityLock(async (tx): Promise<ActionResult> => {
      // Holds off mission edits, so nobody is assigned to the entry between
      // moving its missions and deleting it.
      await tx.$queryRaw`SELECT "id" FROM "Personnel" WHERE "id" IN (${dropId}, ${keepId}) ORDER BY "id" FOR UPDATE`;
      const drop = await tx.personnel.findUnique({ where: { id: dropId }, include: ROSTER_HISTORY });
      const keep = await tx.personnel.findUnique({ where: { id: keepId }, include: { ...ROSTER_HISTORY, user: true } });
      if (!drop || !keep) return { ok: false, error: "Roster entry not found. Reload the page and try again." };
      if (drop.userId) {
        return { ok: false, error: `${drop.name} has a login account. Merge the other entry into this one instead.` };
      }

      await moveRosterHistory(tx, { keep, drop });
      await tx.personnel.delete({ where: { id: drop.id } });
      await tx.personnel.update({
        where: { id: keep.id },
        data: {
          callsign: keep.callsign || drop.callsign,
          title: keep.title || drop.title,
          agency: keep.agency || drop.agency,
          // Contact details and being on the roster are Userman's to say.
          ...(isManaged(keep.user)
            ? {}
            : {
                phone: keep.phone || drop.phone,
                email: keep.email || drop.email,
                isActive: keep.isActive || drop.isActive,
              }),
        },
      });

      const { assignments, medicalDirections, ...entry } = drop;
      await audit(tx, {
        actor,
        action: "personnel.merge",
        targetId: keep.id,
        // Enough to put it back by hand, since the entry is gone.
        details: {
          deleted: entry,
          assignments: assignments.map(({ missionId, crewId, role }) => ({ missionId, crewId, role })),
          directed: medicalDirections.map((d) => d.missionId),
        },
      });
      return { ok: true };
    });
  } catch (err) {
    console.error("[personnel] merge failed:", err);
    return { ok: false, error: "The entries couldn't be merged. Nothing was changed." };
  }

  if (result.ok) revalidatePath("/personnel");
  return result;
}
