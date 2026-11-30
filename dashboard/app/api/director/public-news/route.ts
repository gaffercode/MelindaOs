import { guard } from "@/lib/access/guard";
import { createPublicNewsDraft, listPublicNewsForStaff } from "@/lib/public-news/public-news-api";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = guard((request: Request) => listPublicNewsForStaff(request));
export const POST = guard((request: Request) => createPublicNewsDraft(request));
