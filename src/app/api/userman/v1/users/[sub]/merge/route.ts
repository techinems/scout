import { mergeSchema, provisioning, readBody } from "@/lib/userman/route";
import { mergeInto } from "@/lib/userman/users";

export function POST(request: Request, { params }: { params: Promise<{ sub: string }> }) {
  return provisioning(request, async () => {
    const { absorbed } = await readBody(request, mergeSchema);
    return mergeInto((await params).sub, absorbed);
  });
}
