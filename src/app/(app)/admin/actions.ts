"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/lib/db";
import { assertPermission } from "@/lib/auth/current-user";
import { isPermission } from "@/lib/rbac/permissions";
import { ADMIN_ROLE_SLUG, newRoleSlug } from "@/lib/rbac/role-slug";
import { normalizeIssuer } from "@/lib/userman/access-requests";
import { isManaged, usermanConfig } from "@/lib/userman/config";
import { audit, splitName, userIdByEmail, withIdentityLock } from "@/lib/userman/store";
import { authConfig } from "@/lib/auth/config";
import { normalizeNewlines, renderTemplate } from "@/lib/medplan/template";
import { SAMPLE_CONTEXT } from "@/lib/medplan/sample-context";
import { MEDPLAN_TEMPLATE_KEY } from "@/lib/medplan/default-template";
import type { ActionResult } from "@/app/(app)/facilities/actions";

// ─── Roles ──────────────────────────────────────────────────────────

const roleSchema = z.object({
  id: z.string().optional(),
  name: z.string().trim().min(1, "Role name is required"),
  description: z.string().trim().default(""),
});

export async function saveRole(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  try {
    await assertPermission("admin.roles");
  } catch {
    return { ok: false, error: "You don't have permission to manage roles." };
  }

  const parsed = roleSchema.safeParse({
    id: formData.get("id") ?? undefined,
    name: formData.get("name"),
    description: formData.get("description"),
  });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
  const permissions = formData.getAll("permissions").map(String).filter(isPermission);
  const { id, name, description } = parsed.data;

  try {
    // The slug is set once and survives renames: Userman's grants refer to it.
    const role = id
      ? await db.role.update({ where: { id }, data: { name, description } })
      : await db.role.create({ data: { name, description, slug: await newRoleSlug(db, name) } });

    await db.rolePermission.deleteMany({ where: { roleId: role.id } });
    if (permissions.length > 0) {
      await db.rolePermission.createMany({ data: permissions.map((p) => ({ roleId: role.id, permission: p })) });
    }
  } catch {
    return { ok: false, error: "A role with that name already exists." };
  }

  revalidatePath("/admin");
  return { ok: true };
}

/**
 * With Userman connected, the caller has to say the role is already off every
 * team there: Userman's pushes naming a role Scout doesn't have are refused.
 */
export async function deleteRole(roleId: string, removedFromUserman = false): Promise<ActionResult> {
  try {
    await assertPermission("admin.roles");
  } catch {
    return { ok: false, error: "No permission." };
  }
  const role = await db.role.findUnique({ where: { id: roleId } });
  if (!role) return { ok: false, error: "Role not found." };
  if (role.isSystem) return { ok: false, error: "System roles can't be deleted." };
  if (usermanConfig.enabled && !removedFromUserman) {
    return { ok: false, error: "Remove this role from every team in Userman first, then confirm deleting it here." };
  }
  await db.role.delete({ where: { id: roleId } });
  revalidatePath("/admin");
  return { ok: true };
}

// ─── User role assignment ───────────────────────────────────────────

export async function setUserRoles(userId: string, roleIds: string[]): Promise<ActionResult> {
  let actor;
  try {
    actor = await assertPermission("admin.users");
  } catch {
    return { ok: false, error: "You don't have permission to manage users." };
  }

  // Guard: an admin can't remove their own Administrator role — prevents
  // locking everyone out of role management.
  if (actor.id === userId) {
    const adminRole = await db.role.findUnique({ where: { slug: ADMIN_ROLE_SLUG } });
    if (adminRole && !roleIds.includes(adminRole.id)) {
      return { ok: false, error: "You can't remove your own Administrator role." };
    }
  }

  // Under the lock, so a push can't take the user over between the check and
  // the write.
  const result = await withIdentityLock(async (tx): Promise<ActionResult> => {
    const user = await tx.user.findUnique({ where: { id: userId } });
    if (!user || user.mergedIntoId) return { ok: false, error: "User not found." };
    if (isManaged(user)) return { ok: false, error: "This user's roles are managed in Userman." };

    await tx.userRole.deleteMany({ where: { userId } });
    const valid = await tx.role.findMany({ where: { id: { in: roleIds } }, select: { id: true } });
    await tx.userRole.createMany({ data: valid.map((r) => ({ userId, roleId: r.id })) });
    return { ok: true };
  });

  if (result.ok) revalidatePath("/admin");
  return result;
}

// ─── Access requests ────────────────────────────────────────────────

/** Create a user Scout looks after itself, for someone who asked to join. */
export async function approveAccessRequest(requestId: string, roleIds: string[]): Promise<ActionResult> {
  let actor;
  try {
    actor = await assertPermission("admin.users");
  } catch {
    return { ok: false, error: "You don't have permission to manage users." };
  }
  if (!usermanConfig.enabled) return { ok: false, error: "Access requests aren't in use." };

  const result = await withIdentityLock(async (tx): Promise<ActionResult> => {
    const request = await tx.accessRequest.findUnique({ where: { id: requestId } });
    if (!request || request.status !== "PENDING") {
      return { ok: false, error: "This request has already been dealt with." };
    }
    // A `sub` only means anything in the realm that issued it.
    if (request.issuer !== normalizeIssuer(authConfig.issuer)) {
      return { ok: false, error: "This request came from a different sign-in server. Ask the person to sign in again." };
    }
    if (await tx.user.findUnique({ where: { sub: request.sub }, select: { id: true } })) {
      return { ok: false, error: "This person already has a Scout user." };
    }
    if (request.email && (await userIdByEmail(tx, request.email))) {
      return { ok: false, error: "Another Scout user already has this email address. Accounts are never linked by email." };
    }

    const name = request.name || request.email || "New user";
    const roles = await tx.role.findMany({ where: { id: { in: roleIds } }, select: { id: true, slug: true } });
    const user = await tx.user.create({
      data: {
        sub: request.sub,
        email: request.email?.toLowerCase() ?? null,
        name,
        ...splitName(name),
        roles: { create: roles.map((r) => ({ roleId: r.id })) },
      },
    });
    await tx.accessRequest.update({ where: { id: requestId }, data: { status: "APPROVED", decidedAt: new Date() } });
    await audit(tx, {
      actor: actor.id,
      action: "access-request.approve",
      targetId: requestId,
      details: { userId: user.id, roles: roles.map((r) => r.slug) },
    });
    return { ok: true };
  });

  revalidatePath("/admin");
  return result;
}

export async function rejectAccessRequest(requestId: string): Promise<ActionResult> {
  let actor;
  try {
    actor = await assertPermission("admin.users");
  } catch {
    return { ok: false, error: "You don't have permission to manage users." };
  }
  if (!usermanConfig.enabled) return { ok: false, error: "Access requests aren't in use." };

  const result = await withIdentityLock(async (tx): Promise<ActionResult> => {
    const { count } = await tx.accessRequest.updateMany({
      where: { id: requestId, status: "PENDING" },
      data: { status: "REJECTED", decidedAt: new Date() },
    });
    if (count === 0) return { ok: false, error: "This request has already been dealt with." };
    await audit(tx, { actor: actor.id, action: "access-request.reject", targetId: requestId });
    return { ok: true };
  });

  revalidatePath("/admin");
  return result;
}

// ─── Med plan template ──────────────────────────────────────────────

export async function saveMedplanTemplate(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  try {
    await assertPermission("note.configure");
  } catch {
    return { ok: false, error: "You don't have permission to edit the med plan template." };
  }

  const template = normalizeNewlines(String(formData.get("template") ?? ""));
  if (!template.trim()) return { ok: false, error: "Template can't be empty — use Reset to restore the default." };

  try {
    renderTemplate(template, SAMPLE_CONTEXT);
  } catch (err) {
    return { ok: false, error: `Template error: ${err instanceof Error ? err.message : "invalid syntax"}` };
  }

  await db.appSetting.upsert({
    where: { key: MEDPLAN_TEMPLATE_KEY },
    update: { value: template },
    create: { key: MEDPLAN_TEMPLATE_KEY, value: template },
  });

  revalidatePath("/admin");
  return { ok: true };
}

export async function resetMedplanTemplate(): Promise<ActionResult> {
  try {
    await assertPermission("note.configure");
  } catch {
    return { ok: false, error: "No permission." };
  }
  await db.appSetting.deleteMany({ where: { key: MEDPLAN_TEMPLATE_KEY } });
  revalidatePath("/admin");
  return { ok: true };
}

// ─── Crew status types ──────────────────────────────────────────────

const statusTypeSchema = z.object({
  id: z.string().optional(),
  name: z.string().trim().min(1, "Name is required"),
  shortCode: z.string().trim().min(1, "Short code is required").max(10, "Keep the short code brief"),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, "Color must be a hex value"),
});

export async function saveStatusType(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  try {
    await assertPermission("status.configure");
  } catch {
    return { ok: false, error: "You don't have permission to manage status types." };
  }

  const parsed = statusTypeSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
  const { id, name, shortCode, color } = parsed.data;

  try {
    if (id) {
      await db.crewStatusType.update({ where: { id }, data: { name, shortCode, color } });
    } else {
      const max = await db.crewStatusType.aggregate({ _max: { sortOrder: true } });
      await db.crewStatusType.create({
        data: { name, shortCode, color, sortOrder: (max._max.sortOrder ?? 0) + 1 },
      });
    }
  } catch {
    return { ok: false, error: "A status with that name already exists." };
  }

  revalidatePath("/admin");
  return { ok: true };
}

export async function deleteStatusType(id: string): Promise<ActionResult> {
  try {
    await assertPermission("status.configure");
  } catch {
    return { ok: false, error: "No permission." };
  }
  const type = await db.crewStatusType.findUnique({
    where: { id },
    include: { _count: { select: { events: true } } },
  });
  if (!type) return { ok: false, error: "Status not found." };
  if (type._count.events > 0) {
    // History references it — retire instead of deleting.
    await db.crewStatusType.update({ where: { id }, data: { isActive: false } });
  } else {
    await db.crewStatusType.delete({ where: { id } });
  }
  revalidatePath("/admin");
  return { ok: true };
}

export async function restoreStatusType(id: string): Promise<ActionResult> {
  try {
    await assertPermission("status.configure");
  } catch {
    return { ok: false, error: "No permission." };
  }
  await db.crewStatusType.update({ where: { id }, data: { isActive: true } });
  revalidatePath("/admin");
  return { ok: true };
}
