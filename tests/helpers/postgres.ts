import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { Client } from "pg";

/** Every database the tests touch is created here, under this prefix. */
export const TEST_DB_PREFIX = "scout_test_";

export async function withClient<T>(url: string, run: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

/** Create a database on a server, empty or copied from another, and return its URL. */
export async function createDatabase(serverUrl: string, templateUrl?: string): Promise<string> {
  const name = TEST_DB_PREFIX + randomBytes(6).toString("hex");
  const template = templateUrl ? ` TEMPLATE ${new URL(templateUrl).pathname.slice(1)}` : "";
  await withClient(serverUrl, (c) => c.query(`CREATE DATABASE ${name}${template}`));
  const url = new URL(serverUrl);
  url.pathname = `/${name}`;
  return url.toString();
}

export async function dropDatabase(serverUrl: string, databaseUrl: string): Promise<void> {
  const name = new URL(databaseUrl).pathname.slice(1);
  if (!name.startsWith(TEST_DB_PREFIX)) throw new Error(`Refusing to drop ${name}`);
  await withClient(serverUrl, (c) => c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`));
}

/** Migration names, oldest first. */
export function migrations(): string[] {
  return readdirSync("prisma/migrations", { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
}

export async function applyMigrations(databaseUrl: string, names: string[]): Promise<void> {
  await withClient(databaseUrl, async (c) => {
    for (const name of names) await c.query(readFileSync(`prisma/migrations/${name}/migration.sql`, "utf8"));
  });
}

/** Start a Postgres that keeps nothing on disk. */
export async function startPostgres(): Promise<{ url: string; stop: () => void }> {
  const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8" }).trim();
  const id = docker(
    "run", "-d", "--rm", "--label", "scout-tests",
    "-p", "127.0.0.1::5432",
    "--tmpfs", "/var/lib/postgresql/data",
    "-e", "POSTGRES_PASSWORD=test",
    "postgres:16-alpine",
  );
  const stop = () => void docker("rm", "-f", id);
  try {
    const port = docker("port", id, "5432/tcp").split("\n")[0].split(":").pop();
    const url = `postgresql://postgres:test@127.0.0.1:${port}/postgres`;
    for (let attempt = 0; ; attempt++) {
      try {
        await withClient(url, (c) => c.query("SELECT 1"));
        return { url, stop };
      } catch (err) {
        if (attempt >= 60) throw err;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
  } catch (err) {
    stop();
    throw err;
  }
}
