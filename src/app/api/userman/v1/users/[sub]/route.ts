import { ContractError, provisioning, putSchema, readBody } from "@/lib/userman/route";
import { deactivateUser, getUser, putUser } from "@/lib/userman/users";

type Context = { params: Promise<{ sub: string }> };

export function GET(request: Request, { params }: Context) {
  return provisioning(request, async () => getUser((await params).sub));
}

/** An upsert, so never a 404: Userman reads one as Scout being down. */
export function PUT(request: Request, { params }: Context) {
  return provisioning(request, async () => {
    const body = await readBody(request, putSchema);
    if (body.sub !== (await params).sub) throw new ContractError(400, "The sub in the body doesn't match the path");
    return putUser(body);
  });
}

export function DELETE(request: Request, { params }: Context) {
  return provisioning(request, async () => deactivateUser((await params).sub));
}
