import "server-only";
import { ADMIN_ROLE_SLUG } from "@/lib/rbac/role-slug";
import { recordAccessRequest, settleAccessRequests } from "@/lib/userman/access-requests";
import { isManaged, usermanConfig } from "@/lib/userman/config";
import { isDevUser, splitName, unlinkedPersonnelIds, userIdByEmail, withIdentityLock, type Tx } from "@/lib/userman/store";
import { authConfig } from "./config";

export type LoginIdentity = { issuer: string; sub: string; email: string; name: string };

/** Why a sign-in was refused; also the /login?error= code. */
export type LoginRefusal = "conflict" | "pending" | "inactive";

export type LoginResult = { ok: true; userId: string } | { ok: false; reason: LoginRefusal };

/**
 * Match a login to its Scout user by Keycloak `sub`, creating one where the
 * login policy allows it.
 *
 * An address never moves a login onto somebody else's account: a user with a
 * different `sub` is a different person until an administrator says otherwise.
 *
 * ADMIN_EMAILS stores the Administrator role on local users, as it always
 * has. For users Userman manages it applies per request instead (see
 * current-user.ts), and signing in changes nothing but `lastLoginAt`.
 */
export function syncUserFromLogin(input: LoginIdentity): Promise<LoginResult> {
  const login = { ...input, email: input.email.trim().toLowerCase() };
  return withIdentityLock(async (tx) => {
    const known = await tx.user.findUnique({ where: { sub: login.sub } });
    if (known) {
      if (!known.isActive) return { ok: false, reason: "inactive" };
      if (isManaged(known)) {
        await tx.user.update({ where: { id: known.id }, data: { lastLoginAt: new Date() } });
        return { ok: true, userId: known.id };
      }
      return updateLocalUser(tx, known.id, login);
    }

    const holderId = await userIdByEmail(tx, login.email);
    const mayBootstrap = authConfig.adminEmails.includes(login.email) && holderId === null;
    if (usermanConfig.strictLogin && !mayBootstrap) {
      await recordAccessRequest(tx, login);
      return { ok: false, reason: "pending" };
    }

    if (holderId) {
      // A user that has never had an identity can still be claimed by address
      // while the integration is off, as Scout has always done. With it on,
      // people are only ever matched by `sub`.
      const holder = await tx.user.findUniqueOrThrow({ where: { id: holderId } });
      const claimable = !usermanConfig.enabled && holder.sub === null && !isDevUser(holder);
      if (!claimable) return { ok: false, reason: "conflict" };
      if (!holder.isActive) return { ok: false, reason: "inactive" };
      await tx.user.update({ where: { id: holder.id }, data: { sub: login.sub } });
      return updateLocalUser(tx, holder.id, login);
    }

    const created = await tx.user.create({ data: { sub: login.sub, email: login.email, name: login.name } });
    await settleAccessRequests(tx, login.sub, "APPROVED", created.id);
    const result = await updateLocalUser(tx, created.id, login);
    await grantDefaultRole(tx, created.id);
    return result;
  });
}

async function updateLocalUser(tx: Tx, userId: string, login: LoginIdentity): Promise<LoginResult> {
  // An address changed in Keycloak follows the person, unless another user
  // has it. That is no reason to keep them out: their identity is the `sub`.
  const holderId = await userIdByEmail(tx, login.email);
  const emailFree = holderId === null || holderId === userId;
  if (!emailFree) console.warn(`[auth] user ${userId} signed in with an address user ${holderId} holds; keeping the old one`);

  await tx.user.update({
    where: { id: userId },
    data: {
      name: login.name,
      ...splitName(login.name),
      ...(emailFree ? { email: login.email } : {}),
      lastLoginAt: new Date(),
    },
  });

  // Link the roster entry with the same address so mission notifications can
  // reach this account. Two entries with it is a question for a person.
  if (emailFree && !(await tx.personnel.findUnique({ where: { userId }, select: { id: true } }))) {
    const matches = await unlinkedPersonnelIds(tx, login.email);
    if (matches.length === 1) await tx.personnel.update({ where: { id: matches[0] }, data: { userId } });
  }

  if (emailFree && authConfig.adminEmails.includes(login.email)) {
    const adminRole = await tx.role.findUnique({ where: { slug: ADMIN_ROLE_SLUG } });
    if (adminRole) {
      await tx.userRole.upsert({
        where: { userId_roleId: { userId, roleId: adminRole.id } },
        update: {},
        create: { userId, roleId: adminRole.id },
      });
    }
  }

  return { ok: true, userId };
}

/**
 * DEFAULT_ROLE is granted only when sign-in first creates the account, never
 * on later logins, so an admin who strips someone's roles isn't overridden.
 * Someone ADMIN_EMAILS has just made an administrator doesn't need it.
 */
async function grantDefaultRole(tx: Tx, userId: string): Promise<void> {
  if (!authConfig.defaultRole || (await tx.userRole.count({ where: { userId } })) > 0) return;
  const role = await tx.role.findUnique({ where: { name: authConfig.defaultRole } });
  if (!role) {
    console.warn(`[auth] DEFAULT_ROLE "${authConfig.defaultRole}" does not match any role; skipping`);
    return;
  }
  await tx.userRole.create({ data: { userId, roleId: role.id } });
}
