import { randomBytes } from "node:crypto";
import type { NextRequest } from "next/server";

import {
  CONTENT_VIEW_COOKIE,
  CONTENT_VIEW_COOKIE_MAX_AGE,
  CONTENT_VIEW_COOKIE_PATH,
  isContentViewVisitor,
} from "@/features/content-views/content-views.contract";
import { rejectContentViewRequest, viewResponse } from "@/features/content-views/content-views.http";

export const runtime = "nodejs";

export function POST(request: NextRequest) {
  const rejected = rejectContentViewRequest(request);
  if (rejected) return rejected;

  const existing = request.cookies.get(CONTENT_VIEW_COOKIE)?.value;
  const response = viewResponse(200, "visitor_ready");
  response.cookies.set(CONTENT_VIEW_COOKIE, isContentViewVisitor(existing) ? existing : randomBytes(32).toString("hex"), {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: CONTENT_VIEW_COOKIE_PATH,
    maxAge: CONTENT_VIEW_COOKIE_MAX_AGE,
  });
  return response;
}
