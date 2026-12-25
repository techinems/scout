import "server-only";
import { z } from "zod";
import { refuseProvisioner } from "./auth";

/** A refusal with a considered answer. `extra` lands at the top of the body. */
export class ContractError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "ContractError";
  }
}

/** No Scout user has the `sub` in the path. */
export function unknownSub(): ContractError {
  // The code tells Userman "no such user" from "no such route".
  return new ContractError(404, "No Scout user has that Keycloak id", { code: "NOT_FOUND" });
}

/** Authenticate, run, and answer in the contract's error shape. */
export async function provisioning(request: Request, run: () => Promise<unknown>): Promise<Response> {
  const refusal = await refuseProvisioner(request);
  if (refusal) {
    return Response.json({ message: refusal }, { status: 401, headers: { "WWW-Authenticate": "Bearer" } });
  }
  try {
    return Response.json(await run());
  } catch (err) {
    if (err instanceof ContractError) {
      return Response.json({ ...err.extra, message: err.message }, { status: err.status });
    }
    if (err instanceof z.ZodError) {
      const issue = err.issues[0];
      const where = issue?.path.join(".");
      return Response.json(
        { message: `Invalid request: ${where ? `${where}: ` : ""}${issue?.message ?? "bad body"}` },
        { status: 400 },
      );
    }
    console.error("[userman] provisioning request failed:", err);
    return Response.json({ message: "Internal error" }, { status: 500 });
  }
}

export async function readBody<T>(request: Request, schema: z.ZodType<T>): Promise<T> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw new ContractError(400, "The body is not valid JSON");
  }
  return schema.parse(body);
}

const sub = z.string().trim().min(1).max(255);

/** Absent stays undefined ("leave unchanged"); null and blank mean "clear". */
const profileField = z
  .string()
  .max(255)
  .transform((v) => v.trim() || null)
  .nullable()
  .optional();

export const putSchema = z.object({
  sub,
  active: z.boolean(),
  profile: z
    .object({
      firstName: profileField,
      lastName: profileField,
      email: profileField,
      phone: profileField,
      badgeNumber: profileField,
    })
    .default({}),
  grants: z.array(z.string().max(255)),
  source: z.object({
    personId: z.string().optional(),
    version: z.number().int().nonnegative(),
    knownId: z.string().max(255).nullish(),
  }),
});

export const rekeySchema = z.object({ newSub: sub });

const absorbedField = z.string().trim().max(255).nullish();

export const mergeSchema = z.object({
  absorbed: z.object({ sub: absorbedField, knownId: absorbedField, email: absorbedField, phone: absorbedField }),
});

export type PutRequest = z.output<typeof putSchema>;
export type AbsorbedSide = z.output<typeof mergeSchema>["absorbed"];
