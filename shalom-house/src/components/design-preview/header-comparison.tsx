"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useId, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

import { LineIcon } from "@/components/ui/line-icon";
import { siteConfig } from "@/config/site";
import { createTelephoneHref } from "@/features/site-content/site-content.types";
import styles from "./header-comparison.module.css";

const navigation = siteConfig.mainNavigation;
type NavigationGroup = (typeof navigation)[number];
type Variant = "b" | "c";
type DesktopPanel = { index: number; source: "hover" | "toggle" };
const desktopMedia = "(min-width: 1200px)";
const currentPageOptions = new Map(
  navigation.flatMap((item): [string, string][] => [
    [item.href, item.label],
    ...item.children.map((child): [string, string] => [child.href, `${item.label} · ${child.label}`]),
  ]),
);

function SubmenuLinks({ item, id, currentPath, hidden, onNavigate }: {
  item: NavigationGroup;
  id?: string;
  currentPath: string;
  hidden?: boolean;
  onNavigate: () => void;
}) {
  return (
    <ul id={id} hidden={hidden} aria-label={item.label} className={styles.submenu} data-submenu>
      {item.children.map((child) => (
        <li key={child.href}>
          <Link href={child.href} aria-current={child.href === currentPath ? "page" : undefined} onNavigate={onNavigate}>
            {child.label}
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function HeaderComparison({ variant, requestedPath }: { variant: Variant; requestedPath: string }) {
  const id = useId();
  const desktopNav = useRef<HTMLElement>(null);
  const desktopTriggers = useRef<(HTMLButtonElement | null)[]>([]);
  const mobileNav = useRef<HTMLDivElement>(null);
  const mobileToggle = useRef<HTMLButtonElement>(null);
  const focusColumn = useRef<number | null>(null);
  const [desktopPanel, setDesktopPanel] = useState<DesktopPanel | null>(null);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [mobileGroup, setMobileGroup] = useState<number | null>(null);
  const currentPath = currentPageOptions.has(requestedPath) ? requestedPath : "";
  const currentGroup = navigation.findIndex(
    (item) => item.href === currentPath || item.children.some((child) => child.href === currentPath),
  );
  const query = currentPath ? `?${new URLSearchParams({ current: currentPath })}` : "";
  const comparisonPath = "/design-preview/header";
  const openIndex = desktopPanel?.index;
  const megaId = `${id}-all`;
  const mobileId = `${id}-mobile`;

  useEffect(() => {
    const media = window.matchMedia(desktopMedia);
    function resetMenus() {
      setDesktopPanel(null);
      setMobileOpen(false);
      setMobileGroup(null);
    }
    media.addEventListener("change", resetMenus);
    return () => media.removeEventListener("change", resetMenus);
  }, []);

  useEffect(() => {
    if (openIndex === undefined && !mobileOpen) return;

    function closeOnOutsidePress(event: PointerEvent) {
      if (!(event.target instanceof Node)) return;
      if (!desktopNav.current?.contains(event.target)) setDesktopPanel(null);
      if (!mobileNav.current?.contains(event.target)) setMobileOpen(false);
    }
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      if (openIndex !== undefined) {
        setDesktopPanel(null);
        desktopTriggers.current[openIndex]?.focus();
      } else {
        setMobileOpen(false);
        mobileToggle.current?.focus();
      }
    }
    document.addEventListener("pointerdown", closeOnOutsidePress);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePress);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [openIndex, mobileOpen]);

  useLayoutEffect(() => {
    const index = focusColumn.current;
    if (index === null) return;
    focusColumn.current = null;
    document.getElementById(`${id}-column-${index}`)?.querySelector("a")?.focus();
  }, [desktopPanel, id]);

  function openOnHover(event: ReactPointerEvent, index: number) {
    if (event.pointerType !== "mouse" || !window.matchMedia("(any-hover: hover)").matches) return;
    if (desktopNav.current?.querySelector("[data-submenu]:focus-within")) return;

    setDesktopPanel((panel) => panel?.index === index || (variant === "c" && panel?.source === "toggle")
      ? panel
      : { index, source: "hover" });
  }

  function toggleDesktop(index: number, keyboard: boolean) {
    if (desktopPanel?.source === "toggle" && (variant === "c" || openIndex === index)) {
      setDesktopPanel(null);
      return;
    }
    if (variant === "c" && keyboard) focusColumn.current = index;
    setDesktopPanel({ index, source: "toggle" });
  }

  function closeDesktop() {
    setDesktopPanel(null);
  }

  function closeMobile() {
    setMobileOpen(false);
  }

  return (
    <>
      <header className={styles.header}>
        <div className={styles.headerInner}>
          <Link href="/" aria-label={`${siteConfig.name} 홈`} className={styles.logo}>
            <Image src="/brand/logo-header.svg" width={1400} height={360} alt="" unoptimized />
          </Link>

          <nav
            aria-label="주요 메뉴"
            className={styles.desktop}
            ref={desktopNav}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) closeDesktop();
            }}
            onPointerLeave={(event) => {
              if (variant === "c" && event.pointerType === "mouse" && !event.currentTarget.contains(document.activeElement)) {
                setDesktopPanel((panel) => panel?.source === "hover" ? null : panel);
              }
            }}
          >
            <ul className={styles.desktopRow}>
              {navigation.map((item, index) => {
                const controls = variant === "c" ? megaId : `${id}-group-${index}`;
                const expanded = variant === "c" ? desktopPanel !== null : openIndex === index;
                return (
                  <li
                    key={item.href}
                    className={styles.desktopGroup}
                    onPointerEnter={item.children.length ? (event) => openOnHover(event, index) : undefined}
                    onPointerLeave={(event) => {
                      if (variant === "b" && event.pointerType === "mouse" && !event.currentTarget.querySelector("[data-submenu]:focus-within")) {
                        setDesktopPanel((panel) => panel?.index === index && panel.source === "hover" ? null : panel);
                      }
                    }}
                    onBlur={(event) => {
                      if (variant === "b" && !event.currentTarget.contains(event.relatedTarget)) {
                        setDesktopPanel((panel) => panel?.index === index ? null : panel);
                      }
                    }}
                  >
                    <div className={styles.groupRow} data-current={currentGroup === index} data-open={openIndex === index}>
                      <Link href={item.href} aria-current={item.href === currentPath ? "page" : undefined} onNavigate={closeDesktop}>
                        {item.label}
                      </Link>
                      {item.children.length > 0 && (
                        <button
                          type="button"
                          aria-label={variant === "c" ? `${item.label} · 전체 하위 메뉴` : `${item.label} 하위 메뉴`}
                          aria-expanded={expanded}
                          aria-controls={controls}
                          ref={(node) => { desktopTriggers.current[index] = node; }}
                          onClick={(event) => toggleDesktop(index, event.detail === 0)}
                        >
                          <LineIcon name="chevron-right" size={18} className={styles.chevron} />
                        </button>
                      )}
                    </div>
                    {variant === "b" && item.children.length > 0 && (
                      <div className={styles.dropdown} id={controls} hidden={!expanded}>
                        <SubmenuLinks item={item} currentPath={currentPath} onNavigate={closeDesktop} />
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
            {variant === "c" && (
              <div id={megaId} className={styles.megaPanel} hidden={!desktopPanel} role="group" aria-label="전체 하위 메뉴">
                <div className={styles.megaInner}>
                  <div className={styles.megaColumns}>
                    {navigation.map((item, index) => item.children.length > 0 ? (
                      <SubmenuLinks key={item.href} id={`${id}-column-${index}`} item={item} currentPath={currentPath} onNavigate={closeDesktop} />
                    ) : <div key={item.href} aria-hidden="true" />)}
                  </div>
                </div>
              </div>
            )}
          </nav>

          <Link href="/support/contact" className={styles.contact} aria-current={currentPath === "/support/contact" ? "page" : undefined}>
            문의·방문 <LineIcon name="arrow-right" size={16} />
          </Link>

          <div
            className={styles.mobile}
            ref={mobileNav}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) closeMobile();
            }}
          >
            <button
              ref={mobileToggle}
              type="button"
              className={styles.mobileToggle}
              aria-label={mobileOpen ? "주요 메뉴 닫기" : "주요 메뉴 열기"}
              aria-expanded={mobileOpen}
              aria-controls={mobileId}
              onClick={() => {
                if (!mobileOpen) setMobileGroup(currentGroup >= 0 ? currentGroup : null);
                setMobileOpen(!mobileOpen);
              }}
            >
              <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <path d={mobileOpen ? "M6 6l12 12M18 6 6 18" : "M4 7h16M4 12h16M4 17h16"} />
              </svg>
              {mobileOpen ? "닫기" : "메뉴"}
            </button>
            <nav id={mobileId} aria-label="모바일 주요 메뉴" className={styles.mobilePanel} hidden={!mobileOpen}>
              <div className={styles.mobileInner}>
                <ul className={styles.mobileGroups}>
                  {navigation.map((item, index) => {
                    const expanded = mobileGroup === index;
                    const controls = `${mobileId}-group-${index}`;
                    return (
                      <li key={item.href}>
                        <div className={styles.groupRow} data-current={currentGroup === index} data-open={expanded}>
                          <Link href={item.href} aria-current={item.href === currentPath ? "page" : undefined} onNavigate={closeMobile}>
                            {item.label}
                          </Link>
                          {item.children.length > 0 && (
                            <button type="button" aria-expanded={expanded} aria-controls={controls} aria-label={`${item.label} 하위 메뉴`}
                              onClick={() => setMobileGroup(expanded ? null : index)}>
                              <LineIcon name="chevron-right" size={18} className={styles.chevron} />
                            </button>
                          )}
                        </div>
                        {item.children.length > 0 && (
                          <SubmenuLinks id={controls} hidden={!expanded} item={item} currentPath={currentPath} onNavigate={closeMobile} />
                        )}
                      </li>
                    );
                  })}
                </ul>
                <div className={styles.mobileContact}>
                  <a href={createTelephoneHref(siteConfig.phone)} onClick={closeMobile}>전화하기</a>
                  <Link href="/about/directions" onNavigate={closeMobile}>찾아오시는 길</Link>
                </div>
              </div>
            </nav>
          </div>
        </div>
      </header>

      <aside className={styles.reviewBar} aria-label="헤더 시안 비교">
        <p>디자인 검토용 테스트 화면 · 실제 기관 자료 아님</p>
        <div className={styles.reviewControls}>
          <Link href={`${comparisonPath}/b${query}`} aria-current={variant === "b" ? "page" : undefined}>B안 보기</Link>
          <Link href={`${comparisonPath}/c${query}`} aria-current={variant === "c" ? "page" : undefined}>C안 보기</Link>
          <Link href="/">현재 공개 홈페이지 Preview 보기</Link>
          <form method="get" action={`${comparisonPath}/${variant}`} className={styles.reviewForm}>
            <label htmlFor={`${id}-current`}>현재 메뉴 설정</label>
            <select id={`${id}-current`} name="current" key={currentPath} defaultValue={currentPath}>
              <option value="">선택 없음</option>
              {Array.from(currentPageOptions, ([path, label]) => <option key={path} value={path}>{label}</option>)}
            </select>
            <button type="submit">적용</button>
          </form>
        </div>
      </aside>

      <main className={styles.example}>
        <h1>공개 페이지 예시</h1>
        <p>{siteConfig.description}</p>
      </main>
    </>
  );
}
