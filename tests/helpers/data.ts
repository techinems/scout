import { db } from "@/lib/db";
import { ALL_PERMISSIONS } from "@/lib/rbac/permissions";
import { sealSession, SESSION_COOKIE } from "@/lib/auth/session";
import { jar } from "./jar";

/** Empty every table, then add the three system roles as the seed does. */
export async function resetDatabase() {
  jar.clear();
  const tables = await db.$queryRaw<{ tablename: string }[]>`
    SELECT tablename::text FROM pg_tables WHERE schemaname = 'public'`;
  await db.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(", ")} CASCADE`);
  await db.role.create({
    data: {
      slug: "administrator",
      name: "Administrator",
      isSystem: true,
      permissions: { create: ALL_PERMISSIONS.map((permission) => ({ permission })) },
    },
  });
  await db.role.create({
    data: {
      slug: "team-member",
      name: "Team Member",
      isSystem: true,
      permissions: {
        create: ["mission.view", "mission.edit", "personnel.edit"].map((permission) => ({ permission })),
      },
    },
  });
  await db.role.create({
    data: { slug: "observer", name: "Observer", isSystem: true, permissions: { create: [{ permission: "mission.view" }] } },
  });
}

export async function signInAs(user: { sub: string; email: string; name?: string }) {
  jar.set(SESSION_COOKIE, await sealSession({ name: "Test", ...user }));
}

export async function createUser(data: {
  sub?: string | null;
  email?: string | null;
  name?: string;
  roles?: string[];
  isActive?: boolean;
}) {
  const { roles = [], name = "Local Person", sub = null, email = null, isActive } = data;
  return db.user.create({
    data: { sub, email, name, isActive, roles: { create: roles.map((slug) => ({ role: { connect: { slug } } })) } },
  });
}

export async function roleSlugs(userId: string): Promise<string[]> {
  const rows = await db.userRole.findMany({ where: { userId }, include: { role: true } });
  return rows.map((r) => r.role.slug).sort();
}

export async function addDevice(userId: string, endpoint = `https://push.example.test/${userId}`) {
  await db.pushSubscription.create({ data: { userId, endpoint, p256dh: "k", auth: "a" } });
}
