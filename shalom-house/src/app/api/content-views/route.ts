import type { NextRequest } from "next/server";

import { CONTENT_VIEW_COOKIE, isContentViewVisitor } from "@/features/content-views/content-views.contract";
import { readContentViewTarget, rejectContentViewRequest, viewResponse } from "@/features/content-views/content-views.http";
import { countPublicContentView } from "@/features/content-views/content-views.repository";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const rejected = rejectContentViewRequest(request);
  if (rejected) return rejected;

  const target = await readContentViewTarget(request);
  if (!target) return viewResponse(400, "invalid_request");

  const visitor = request.cookies.get(CONTENT_VIEW_COOKIE)?.value;
  if (!isContentViewVisitor(visitor)) return viewResponse(409, "visitor_required");

  try {
    const outcome = await countPublicContentView(target, visitor);
    return outcome.result === "not_found"
      ? viewResponse(404, outcome.result)
      : viewResponse(200, outcome.result, outcome.viewCount);
  } catch {
    return viewResponse(503, "unavailable");
  }
}
