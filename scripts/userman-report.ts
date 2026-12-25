/**
 * What to tidy up before connecting Userman, so nobody ends up with a second
 * roster entry. Reads only: it runs in a transaction Postgres itself refuses
 * writes in.
 *
 *   npx tsx scripts/userman-report.ts
 *
 * Works the same in the production container. The output contains names and
 * addresses, so mind where it goes.
 */
import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";

const DEV_USER_EMAIL = "dev@scout.local";

type Person = { id: string; name: string; email: string | null; phone: string | null };

const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });

const lower = (s: string | null) => (s ?? "").trim().toLowerCase();
const digits = (s: string | null) => (s ?? "").replace(/\D/g, "").slice(-10);

/** "Reyes, Jordan (EMT-P)" and "Jordan M. Reyes" → ["jordan", "reyes"]. */
function nameKey(name: string): string[] {
  const plain = name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\(.*?\)/g, " ");
  const [last, first] = plain.split(",");
  // "Last, First" only when what follows the comma isn't a credential.
  const ordered = first && last.trim().split(/\s+/).length === 1 ? `${first} ${last}` : last;
  const words = ordered.replace(/[^a-z\s'-]/g, " ").split(/\s+/).filter((w) => w.length > 1);
  return words.length > 1 ? [words[0], words[words.length - 1]] : words;
}

/** Why two records are probably one person, or null. */
function likeness(a: Person, b: Person): string | null {
  const reasons: string[] = [];
  const [x, y] = [nameKey(a.name), nameKey(b.name)];
  if (x.length > 0 && x.join(" ") === y.join(" ")) reasons.push("same name");
  else if (x.length === 2 && y.length === 2 && x[1] === y[1] && x[0][0] === y[0][0]) {
    reasons.push("same last name and first initial");
  }
  const local = lower(a.email).split("@")[0];
  if (local && local === lower(b.email).split("@")[0]) reasons.push("same address before the @");
  if (digits(a.phone).length === 10 && digits(a.phone) === digits(b.phone)) reasons.push("same phone");
  return reasons.length > 0 ? reasons.join(", ") : null;
}

const show = (p: Person) => `${p.name} <${p.email || "no email"}> [${p.id}]`;

function section(title: string, hint: string, lines: string[]) {
  console.log(`\n${title}: ${lines.length}`);
  if (lines.length === 0) return;
  console.log(`  ${hint}`);
  for (const line of lines) console.log(`  - ${line}`);
}

async function main() {
  const { users, entries } = await db.$transaction(async (tx) => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    return {
      users: (
        await tx.user.findMany({ where: { mergedIntoId: null }, orderBy: { name: "asc" }, include: { personnel: true } })
      ).filter((u) => !(u.sub === null && u.email === DEV_USER_EMAIL)),
      entries: await tx.personnel.findMany({ where: { userId: null }, orderBy: { name: "asc" } }),
    };
  });

  const offRoster = users.filter((u) => !u.personnel);
  console.log(`${users.length} users, ${entries.length} roster entries with no linked user.`);

  section(
    "Users without a Keycloak id",
    "They get one by signing in while USERMAN_ENABLED is off.",
    users.filter((u) => u.sub === null).map(show),
  );

  section(
    "Roster entries with no linked user",
    "Fine for people outside Userman. The rest need the address Userman will send.",
    entries.map((e) => {
      const user = offRoster.find((u) => u.email && lower(u.email) === lower(e.email));
      const notes = [e.isActive ? null : "inactive", user ? "same address as a user" : null].filter(Boolean);
      return show(e) + (notes.length ? ` (${notes.join(", ")})` : "");
    }),
  );

  section(
    "Likely the same person under different addresses",
    "Change the roster entry's email to the user's; saving it in Scout links them.",
    offRoster.flatMap((u) =>
      entries.flatMap((e) => {
        const why = lower(u.email) !== lower(e.email) ? likeness(u, e) : null;
        return why ? [`user ${show(u)}\n    roster ${show(e)}\n    ${why}`] : [];
      }),
    ),
  );

  const byEmail = new Map<string, Person[]>();
  for (const e of entries) if (lower(e.email)) byEmail.set(lower(e.email), [...(byEmail.get(lower(e.email)) ?? []), e]);
  section(
    "Addresses on more than one unlinked roster entry",
    "Userman can't tell which is meant and would add another. Leave the address on one.",
    [...byEmail.values()].filter((group) => group.length > 1).map((group) => group.map(show).join("\n    ")),
  );
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
