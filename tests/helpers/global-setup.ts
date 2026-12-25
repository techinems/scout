import type { TestProject } from "vitest/node";
import { applyMigrations, createDatabase, dropDatabase, migrations, startPostgres } from "./postgres";

declare module "vitest" {
  interface ProvidedContext {
    serverUrl: string;
    /** Migrated and empty. Each test file works in its own copy. */
    templateUrl: string;
  }
}

/**
 * A throwaway Postgres for the run: a Docker container, or a server named by
 * TEST_POSTGRES_URL (for CI). Either way the tests only ever use databases
 * they create themselves. DATABASE_URL and .env are never read.
 */
export default async function setup(project: TestProject) {
  const given = process.env.TEST_POSTGRES_URL;
  const server = given ? { url: given, stop: () => {} } : await startPostgres();
  try {
    const templateUrl = await createDatabase(server.url);
    await applyMigrations(templateUrl, migrations());
    project.provide("serverUrl", server.url);
    project.provide("templateUrl", templateUrl);
    return async () => {
      if (given) await dropDatabase(server.url, templateUrl);
      server.stop();
    };
  } catch (err) {
    server.stop();
    throw err;
  }
}
