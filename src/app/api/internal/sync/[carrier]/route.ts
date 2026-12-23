import { runSync } from "../worker";
export const runtime = "nodejs";
export const maxDuration = 300;
export const dynamic = "force-dynamic";
export async function GET(
  request: Request,
  { params }: { params: Promise<{ carrier: string }> },
) {
  return runSync(request, (await params).carrier);
}
