import { guard } from "@/lib/access/guard";
import { changePublicNewsStatus, updatePublicNewsDraft } from "@/lib/public-news/public-news-api";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };

export const PUT = guard(async (request: Request, context: Context) => updatePublicNewsDraft(request, (await context.params).id));
export const POST = guard(async (request: Request, context: Context) => changePublicNewsStatus(request, (await context.params).id));
