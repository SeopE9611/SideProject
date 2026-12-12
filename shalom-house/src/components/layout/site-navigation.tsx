"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import { LineIcon } from "@/components/ui/line-icon";
import { siteConfig } from "@/config/site";
import { createTelephoneHref } from "@/features/site-content/site-content.types";
import styles from "./public-header.module.css";

const DESKTOP_MEDIA_QUERY = "(min-width: 1200px)";
const ADMISSION_ID = "admission";
const ADMISSION_HASH = `#${ADMISSION_ID}`;
const ADMISSION_HREF = `/${ADMISSION_HASH}`;

function isCurrentSection(pathname: string, href: string) {
  return pathname === href || pathname.startsWith(`${href}/`);
}

function isCurrentPage(pathname: string, href: string) {
  return pathname === href;
}

type NavigationItem = (typeof siteConfig.mainNavigation)[number];

function isCurrentNavigationItem(pathname: string, item: NavigationItem) {
  return isCurrentSection(pathname, item.href) || item.children.some((child) => isCurrentSection(pathname, child.href));
}

type SiteNavigationContentProps = {
  pathname: string;
  phone: string;
  onLinkNavigate: (href: string) => void;
};

function SubmenuLinks({ item, pathname, id, hidden, includeOverview, onLinkNavigate }: {
  item: NavigationItem;
  pathname: string;
  id: string;
  hidden?: boolean;
  includeOverview?: boolean;
  onLinkNavigate: (href: string) => void;
}) {
  const links = includeOverview && !item.children.some((child) => child.href === item.href)
    ? [{ href: item.href, label: "전체 보기" }, ...item.children]
    : item.children;

  return (
    <ul id={id} aria-label={item.label} className={styles.submenu} hidden={hidden}>
      {links.map((child) => (
        <li key={child.href}>
          <Link
            aria-current={isCurrentPage(pathname, child.href) ? "page" : undefined}
            href={child.href}
            onNavigate={() => onLinkNavigate(child.href)}
          >
            {child.label}
          </Link>
        </li>
      ))}
    </ul>
  );
}

type DesktopPanel = {
  exploredHref: string;
  activation: { href: string; keyboardGroup: number | null } | null;
};

function SiteNavigationContent({ pathname, phone, onLinkNavigate }: SiteNavigationContentProps) {
  const id = useId();
  const mobileMenuId = `${id}-mobile`;
  const desktopMenuId = `${id}-desktop`;
  const mobileButtonRef = useRef<HTMLButtonElement>(null);
  const navigationRef = useRef<HTMLDivElement>(null);
  const desktopPanelRef = useRef<HTMLDivElement>(null);
  const desktopButtonRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const activeExpandableItem = siteConfig.mainNavigation.find(
    (item) => item.children.length > 0 && isCurrentNavigationItem(pathname, item),
  );
  const [isMobileOpen, setIsMobileOpen] = useState(false);
  const [desktopPanel, setDesktopPanel] = useState<DesktopPanel | null>(null);
  const [openMobileHref, setOpenMobileHref] = useState<string | null>(activeExpandableItem?.href ?? null);
  const desktopActivation = desktopPanel?.activation;
  const desktopTriggerHref = desktopActivation?.href ?? desktopPanel?.exploredHref;

  useEffect(() => {
    const desktopMediaQuery = window.matchMedia(DESKTOP_MEDIA_QUERY);

    function handleDesktopChange(event: MediaQueryListEvent) {
      if (event.matches) {
        setIsMobileOpen(false);
      } else {
        setDesktopPanel(null);
      }
    }

    desktopMediaQuery.addEventListener("change", handleDesktopChange);

    return () => desktopMediaQuery.removeEventListener("change", handleDesktopChange);
  }, []);

  useEffect(() => {
    if (!isMobileOpen && desktopTriggerHref === undefined) return;

    function handlePointerDown(event: PointerEvent) {
      if (event.target instanceof Node && !navigationRef.current?.contains(event.target)) {
        setIsMobileOpen(false);
        setDesktopPanel(null);
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (desktopTriggerHref !== undefined) {
        if (desktopPanelRef.current?.contains(document.activeElement)) {
          event.preventDefault();
          desktopButtonRefs.current[desktopTriggerHref]?.focus({ preventScroll: true });
        } else if (navigationRef.current?.contains(document.activeElement)) {
          event.preventDefault();
        }
        setDesktopPanel(null);
        return;
      }

      event.preventDefault();
      setIsMobileOpen(false);
      mobileButtonRef.current?.focus();
    }

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isMobileOpen, desktopTriggerHref]);

  useLayoutEffect(() => {
    const index = desktopActivation?.keyboardGroup;
    if (index == null) return;
    document.getElementById(`${desktopMenuId}-${index}`)?.querySelector("a")?.focus();
  }, [desktopActivation, desktopMenuId]);

  function toggleDesktop(href: string, index: number, viaKeyboard: boolean) {
    if (desktopTriggerHref === href) {
      if (desktopPanelRef.current?.contains(document.activeElement)) {
        desktopButtonRefs.current[href]?.focus({ preventScroll: true });
      }
      setDesktopPanel(null);
      return;
    }

    setDesktopPanel({
      exploredHref: href,
      activation: { href, keyboardGroup: viaKeyboard ? index : null },
    });
  }

  function closeMobileMenu() {
    setIsMobileOpen(false);
  }

  function closeMenuOnNavigate(href: string) {
    if (desktopTriggerHref !== undefined && desktopPanelRef.current?.contains(document.activeElement)) {
      desktopButtonRefs.current[desktopTriggerHref]?.focus({ preventScroll: true });
    } else if (isMobileOpen && href === pathname) {
      mobileButtonRef.current?.focus();
    }
    setIsMobileOpen(false);
    setDesktopPanel(null);
    onLinkNavigate(href);
  }

  return (
    <div
      className={styles.navigation}
      ref={navigationRef}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setIsMobileOpen(false);
          setDesktopPanel(null);
        }
      }}
    >
      <nav
        aria-label="주요 메뉴"
        className={styles.desktopNav}
        onPointerLeave={(event) => {
          if (event.pointerType === "mouse" && !desktopPanelRef.current?.contains(document.activeElement)) {
            setDesktopPanel((panel) => panel?.activation ? panel : null);
          }
        }}
      >
        <ul className={styles.desktopRow}>
          {siteConfig.mainNavigation.map((item, index) => (
            <li key={item.href} className={styles.desktopGroup}>
              {item.children.length > 0 ? (
                <button
                  ref={(node) => { desktopButtonRefs.current[item.href] = node; }}
                  type="button"
                  className={styles.desktopControl}
                  data-current={isCurrentNavigationItem(pathname, item)}
                  data-open={desktopPanel?.exploredHref === item.href}
                  aria-controls={desktopMenuId}
                  aria-expanded={desktopPanel !== null}
                  onPointerEnter={(event) => {
                    if (event.pointerType !== "mouse" || !window.matchMedia(`${DESKTOP_MEDIA_QUERY} and (any-hover: hover)`).matches) return;
                    setDesktopPanel((panel) => ({
                      exploredHref: item.href,
                      activation: panel?.activation ?? null,
                    }));
                  }}
                  onClick={(event) => toggleDesktop(item.href, index, event.detail === 0)}
                >
                  {item.label}
                </button>
              ) : (
                <Link
                  className={styles.desktopControl}
                  data-current={isCurrentNavigationItem(pathname, item)}
                  aria-current={isCurrentPage(pathname, item.href) ? "page" : undefined}
                  href={item.href}
                  onNavigate={() => closeMenuOnNavigate(item.href)}
                >
                  {item.label}
                </Link>
              )}
            </li>
          ))}
        </ul>
        <div
          id={desktopMenuId}
          ref={desktopPanelRef}
          className={styles.desktopPanel}
          hidden={desktopPanel === null}
          role="group"
          aria-label="전체 하위 메뉴"
        >
          <div className={styles.panelInner}>
            <div className={styles.panelColumns}>
              {siteConfig.mainNavigation.map((item, index) => item.children.length > 0 ? (
                <SubmenuLinks
                  key={item.href}
                  id={`${desktopMenuId}-${index}`}
                  includeOverview
                  item={item}
                  pathname={pathname}
                  onLinkNavigate={closeMenuOnNavigate}
                />
              ) : <div key={item.href} aria-hidden="true" />)}
            </div>
          </div>
        </div>
      </nav>

      <button
        ref={mobileButtonRef}
        type="button"
        aria-controls={mobileMenuId}
        aria-expanded={isMobileOpen}
        aria-label={isMobileOpen ? "주요 메뉴 닫기" : "주요 메뉴 열기"}
        className={styles.mobileToggle}
        onClick={() => setIsMobileOpen((current) => !current)}
      >
        <svg
          aria-hidden="true"
          focusable="false"
          width="24"
          height="24"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d={isMobileOpen ? "M6 6l12 12M18 6 6 18" : "M4 7h16M4 12h16M4 17h16"} />
        </svg>
        <span>{isMobileOpen ? "닫기" : "메뉴"}</span>
      </button>

      <nav id={mobileMenuId} aria-label="모바일 주요 메뉴" className={styles.mobilePanel} hidden={!isMobileOpen}>
        <div className={styles.mobileInner}>
          <ul className={styles.mobileGroups}>
            {siteConfig.mainNavigation.map((item, index) => {
              const isSubmenuOpen = openMobileHref === item.href;
              const submenuId = `${mobileMenuId}-group-${index}`;
              return (
                <li key={item.href}>
                  <div
                    className={styles.menuRow}
                    data-current={isCurrentNavigationItem(pathname, item)}
                    data-open={isSubmenuOpen}
                  >
                    <Link
                      aria-current={isCurrentPage(pathname, item.href) ? "page" : undefined}
                      href={item.href}
                      onNavigate={() => closeMenuOnNavigate(item.href)}
                    >
                      {item.label}
                    </Link>
                    {item.children.length > 0 && (
                      <button
                        type="button"
                        aria-controls={submenuId}
                        aria-expanded={isSubmenuOpen}
                        aria-label={`${item.label} 하위 메뉴 ${isSubmenuOpen ? "닫기" : "열기"}`}
                        onClick={() => setOpenMobileHref((current) => current === item.href ? null : item.href)}
                      >
                        <LineIcon name="chevron-right" size={18} className={styles.chevron} />
                      </button>
                    )}
                  </div>
                  {item.children.length > 0 && (
                    <SubmenuLinks
                      id={submenuId}
                      hidden={!isSubmenuOpen}
                      item={item}
                      pathname={pathname}
                      onLinkNavigate={closeMenuOnNavigate}
                    />
                  )}
                </li>
              );
            })}
          </ul>
          <ul className={styles.mobileContact}>
            <li><a href={createTelephoneHref(phone)} onClick={closeMobileMenu}>전화하기</a></li>
            <li><Link href="/about/directions" onNavigate={() => closeMenuOnNavigate("/about/directions")}>찾아오시는 길</Link></li>
          </ul>
        </div>
      </nav>
    </div>
  );
}

export function SiteNavigation({ phone }: { phone: string }) {
  const pathname = usePathname();
  const pendingAdmissionFocus = useRef<AbortController | null>(null);

  useEffect(() => () => pendingAdmissionFocus.current?.abort(), []);

  useLayoutEffect(() => {
    const pending = pendingAdmissionFocus.current;
    if (!pending || pending.signal.aborted) return;

    pending.abort();
    if (pathname !== "/" || window.location.hash !== ADMISSION_HASH || window.location.search) return;

    // 홈의 입소 카드는 경로 전환이 커밋될 때 함께 렌더링된다.
    document.getElementById(ADMISSION_ID)?.focus({ preventScroll: true });
  }, [pathname]);

  function handleLinkNavigate(href: string) {
    pendingAdmissionFocus.current?.abort();
    if (href !== ADMISSION_HREF) return;

    if (pathname === "/") {
      const admission = document.getElementById(ADMISSION_ID);
      if (!window.location.search && window.location.hash === ADMISSION_HASH) {
        // 같은 URL을 다시 선택하면 Next.js에서 해시 스크롤이 실행되지 않는다.
        admission?.scrollIntoView();
      }
      admission?.focus({ preventScroll: true });
      return;
    }

    const pending = new AbortController();
    pendingAdmissionFocus.current = pending;
    const { signal } = pending;
    const cancel = () => pending.abort();

    document.addEventListener("pointerdown", cancel, { capture: true, signal });
    document.addEventListener("keydown", cancel, { capture: true, signal });
    document.addEventListener("focusin", (event) => {
      if (event.target !== document.body) cancel();
    }, { signal });
    window.addEventListener("popstate", cancel, { signal });
    window.addEventListener("pagehide", cancel, { signal });
  }

  return <SiteNavigationContent key={pathname} pathname={pathname} phone={phone} onLinkNavigate={handleLinkNavigate} />;
}
