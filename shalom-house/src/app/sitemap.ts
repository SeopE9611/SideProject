import { writeCleanupLog } from "@/lib/cleanup-log.mjs";
import type { MetadataRoute } from "next";
import { getNewsRepository } from "@/features/news/news.repository";
import { getProgramRepository } from "@/features/programs/program.repository";
import { getGalleryRepository } from "@/features/gallery/gallery.repository";
import { findPublicTransparencyDocuments } from "@/features/transparency/transparency.repository";
import { publicSeoRoutes } from "@/features/seo/public-routes";
import { createAbsolutePublicUrl, isSearchIndexingEnabled } from "@/features/seo/site-url";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  if (!isSearchIndexingEnabled()) return [];
  const requests = [getNewsRepository().listPublishedSitemapEntries(), getProgramRepository().listPublishedSitemapEntries(), getGalleryRepository().listPublishedSitemapEntries(), Promise.resolve().then(findPublicTransparencyDocuments)];
  const domains = ["news", "programs", "gallery", "transparency"] as const;
  const prefixes = ["/news/", "/life/programs/", "/life/gallery/", "/transparency/"];
  const settled = await Promise.allSettled(requests);
  const entries: MetadataRoute.Sitemap = publicSeoRoutes.map(({ path }) => ({ url: createAbsolutePublicUrl(path) }));
  settled.forEach((result, index) => {
    if (result.status === "rejected") { writeCleanupLog(() => console.error("sitemap 조회에 실패했습니다.", { domain: domains[index], reason: "lookup_failed" })); return; }
    result.value.forEach((item) => entries.push({ url: createAbsolutePublicUrl(`${prefixes[index]}${encodeURIComponent(item.slug)}`), ...("lastModified" in item ? { lastModified: item.lastModified } : {}) }));
  });
  return [...new Map(entries.map((entry) => [entry.url, entry])).values()].sort((a, b) => a.url.localeCompare(b.url)).slice(0, 50_000);
}
