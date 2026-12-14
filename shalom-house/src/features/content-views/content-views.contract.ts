export const CONTENT_VIEW_WINDOW_MS = 24 * 60 * 60 * 1000;
export const CONTENT_VIEW_COOKIE = "shalom_content_visitor";
export const CONTENT_VIEW_COOKIE_PATH = "/api/content-views";
export const CONTENT_VIEW_COOKIE_MAX_AGE = CONTENT_VIEW_WINDOW_MS * 2 / 1000;

const contentTypes = ["news", "program", "gallery", "transparency"] as const;
export type ContentViewType = (typeof contentTypes)[number];
export type ContentViewTarget = { contentType: ContentViewType; slug: string; contentId: string };

function isContentViewType(value: unknown): value is ContentViewType {
  return contentTypes.some((type) => type === value);
}

export function isContentViewVisitor(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

export function parseContentViewTarget(input: unknown): ContentViewTarget | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return null;
  if (!("contentType" in input) || !("slug" in input) || !("contentId" in input) || Object.keys(input).length !== 3) return null;
  const { contentType, slug, contentId } = input;
  if (!isContentViewType(contentType) ||
    typeof slug !== "string" || slug.length > 128 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) ||
    (contentType === "transparency" && slug.length > 80) ||
    typeof contentId !== "string" || !/^[a-f0-9]{24}$/.test(contentId)) return null;
  return { contentType, slug, contentId };
}

export function isContentViewCountingEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV === "production" &&
    env.VERCEL_ENV === "production" &&
    env.SHALOM_CONTENT_SOURCE === "mongodb" &&
    env.SHALOM_CONTENT_VIEWS_ENABLED === "1";
}

export function isValidContentViewCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function readStoredContentViewCount(value: unknown): number | null {
  if (value === undefined) return 0;
  return isValidContentViewCount(value) ? value : null;
}

export function toContentViewDetails(contentType: ContentViewType, document: {
  id?: string; slug: string; viewCount?: number | null;
}) {
  if (!isContentViewCountingEnabled() || !isValidContentViewCount(document.viewCount)) return undefined;
  return {
    initialCount: document.viewCount,
    target: parseContentViewTarget({ contentType, slug: document.slug, contentId: document.id }),
  };
}
