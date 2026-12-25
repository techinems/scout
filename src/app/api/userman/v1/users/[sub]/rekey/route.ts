import { provisioning, readBody, rekeySchema } from "@/lib/userman/route";
import { rekeyUser } from "@/lib/userman/users";

export function POST(request: Request, { params }: { params: Promise<{ sub: string }> }) {
  return provisioning(request, async () => {
    const { newSub } = await readBody(request, rekeySchema);
    return rekeyUser((await params).sub, newSub);
  });
}
