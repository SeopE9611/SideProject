import Image from "next/image";
import Link from "next/link";
import { unstable_rethrow } from "next/navigation";

import { FooterInquiryLink } from "@/components/layout/footer-inquiry-link";
import { LineIcon } from "@/components/ui/line-icon";
import { siteConfig } from "@/config/site";
import { getCurrentAdmin } from "@/features/admin-auth/admin-auth.service";
import { getPublicContactInformation } from "@/features/site-content/site-content.repository";
import { createTelephoneHref } from "@/features/site-content/site-content.types";

export async function SiteFooter() {
  const [contact, admin] = await Promise.all([
    getPublicContactInformation(),
    getCurrentAdmin().catch((error) => {
      unstable_rethrow(error);
      console.error("푸터 관리자 상태 조회 실패");
      return null;
    }),
  ]);
  return (
    <footer className="site-footer">
      <div className="mx-auto max-w-site px-page py-7 sm:px-page-wide sm:py-9">
        <nav aria-label="푸터 이용 안내">
          <ul className="flex flex-wrap gap-x-6 gap-y-1 border-b border-primary-foreground/20 pb-4">
            {siteConfig.footerNavigation.map((item) => {
              const FooterLink = item.href === "/support/contact#inquiry-form" ? FooterInquiryLink : Link;

              return (
                <li key={item.href}>
                  <FooterLink
                    className="inline-flex min-h-11 items-center rounded-control px-1.5 text-small hover:bg-primary-foreground/15 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-surface"
                    href={item.href}
                  >
                    {item.label}
                  </FooterLink>
                </li>
              );
            })}
            {contact.showInstagram && contact.instagramUrl ? (
              <li>
                <a
                  className="inline-flex min-h-11 items-center gap-2 rounded-control px-1.5 text-small hover:bg-primary-foreground/15 focus-visible:outline-2 focus-visible:outline-surface"
                  href={contact.instagramUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  <span>인스타그램 <span className="text-xs">(새 창)</span></span>
                  <LineIcon name="external-link" size={16} className="shrink-0" />
                </a>
              </li>
            ) : null}
          </ul>
        </nav>
        <div className="grid items-start gap-3 pt-5 sm:grid-cols-[auto_1fr] sm:gap-x-10">
          <Link
            className="inline-flex min-h-11 items-center rounded-control text-3xl font-semibold tracking-tight hover:bg-primary-foreground/15 focus-visible:outline-2 focus-visible:outline-surface"
            href="/"
            aria-label={siteConfig.name + " 홈"}
          >
            <Image src="/brand/logo-footer.svg" width={1400} height={360} alt="" className="site-footer-logo" />
          </Link>
          <div>
            <address className="text-safe-wrap text-small leading-7 not-italic text-primary-foreground/80">
              <p>{contact.address}</p>
              <p>
                대표 전화{" "}
                <a
                  className="inline-flex min-h-11 items-center rounded-control px-1 font-semibold hover:bg-primary-foreground/15 focus-visible:outline-2 focus-visible:outline-surface"
                  href={createTelephoneHref(contact.phone)}
                >
                  {contact.phone}
                </a>
              </p>
            </address>
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-primary-foreground/65">
              <p>
                © {new Date().getFullYear()} {siteConfig.name}
              </p>
              <Link
                href="/admin"
                prefetch={false}
                className="inline-flex min-h-11 items-center underline-offset-4 hover:text-primary-foreground hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-surface"
              >
                {admin ? "관리자 페이지" : "관리자 로그인"}
              </Link>
              {admin ? (
                <form method="post" action="/api/admin/auth/logout" className="inline-flex">
                  <button
                    type="submit"
                    className="inline-flex min-h-11 items-center underline-offset-4 hover:text-primary-foreground hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-surface"
                  >
                    로그아웃
                  </button>
                </form>
              ) : null}
            </div>
          </div>
        </div>
      </div>
    </footer>
  );
}
