import { runSync } from "./worker";
export const runtime = "nodejs";
export const maxDuration = 300;
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  return runSync(request);
}
