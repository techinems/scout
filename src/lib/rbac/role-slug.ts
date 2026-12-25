import type { Prisma } from "@/generated/prisma/client";

/** The built-in Administrator role. Slugs never change, names can. */
export const ADMIN_ROLE_SLUG = "administrator";

export function slugify(name: string): string {
  return (
    name
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "role"
  );
}

/** A slug for a new role, numbered when another role already has it. */
export async function newRoleSlug(tx: Pick<Prisma.TransactionClient, "role">, name: string): Promise<string> {
  const base = slugify(name);
  const taken = new Set(
    (await tx.role.findMany({ where: { slug: { startsWith: base } }, select: { slug: true } })).map((r) => r.slug),
  );
  let slug = base;
  for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
  return slug;
}
