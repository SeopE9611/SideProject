import "server-only";
import { NextResponse } from "next/server";

import { getSiteOrigin } from "@/features/seo/site-url";
import { isContentViewCountingEnabled, parseContentViewTarget } from "./content-views.contract";

const MAX_BODY_BYTES = 512;

export function viewResponse(status: number, result: string, viewCount?: number) {
  return NextResponse.json({ result, viewCount }, { status, headers: { "Cache-Control": "no-store" } });
}

export function rejectContentViewRequest(request: Request) {
  if (!isContentViewCountingEnabled()) return viewResponse(404, "disabled");
  try {
    const origin = request.headers.get("origin");
    if (origin !== getSiteOrigin() || origin !== new URL(request.url).origin) {
      return viewResponse(403, "forbidden");
    }
    return null;
  } catch {
    return viewResponse(503, "unavailable");
  }
}

export async function readContentViewTarget(request: Request) {
  const type = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (type !== "application/json" || !request.body) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BODY_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    const input: unknown = JSON.parse(Buffer.concat(chunks, bytes).toString("utf8"));
    return parseContentViewTarget(input);
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}
