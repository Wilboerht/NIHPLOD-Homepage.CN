"use client";

import { useEffect, useRef, type ReactNode } from "react";
import Image from "next/image";
import { usePathname } from "next/navigation";
import { Link } from "next-view-transitions";
import { ChevronLeft } from "lucide-react";
import { DrawerPageContainer } from "@/components/ui/DrawerPageContainer";
import { cn } from "@/lib/utils";

export interface JournalNavTopic {
  title: string;
  slug: string;
}

interface JournalShellProps {
  topics: JournalNavTopic[];
  children: ReactNode;
}

export function JournalShell({ topics, children }: JournalShellProps) {
  const pathname = usePathname();
  const scrollRef = useRef<HTMLDivElement>(null);
  const isDetail = pathname !== "/journal";

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [pathname]);

  return (
    <DrawerPageContainer>
      <div className="texture-overlay absolute inset-0" />

      <div className="relative z-10 flex h-full flex-col overflow-hidden">
        <div className="relative flex h-[88px] w-full shrink-0 items-center justify-center bg-brand-cream/95 px-6 lg:hidden">
          <div className="texture-overlay absolute inset-0 z-[-1]" />
          {isDetail && (
            <Link
              href="/journal"
              className="absolute left-4 flex h-10 items-center gap-0.5 text-[13px] font-light tracking-[0.04em] text-brand-charcoal/60 transition-colors active:text-brand-charcoal"
              aria-label="返回品牌动态"
            >
              <ChevronLeft size={16} strokeWidth={1.5} />
              返回
            </Link>
          )}
          <Link href="/" className="flex items-center justify-center">
            <div className="relative h-[28px] w-[100px]">
              <Image
                src="/images/NIHPLOD-logo.svg"
                alt="NIHPLOD"
                fill
                className="object-contain"
                priority
              />
            </div>
          </Link>
        </div>

        <nav className="relative hidden h-[88px] shrink-0 grid-cols-[150px_1fr_150px] items-center border-b border-brand-charcoal/[0.05] px-10 lg:grid xl:px-[8%]">
          <Link href="/">
            <div className="relative h-9 w-[150px] opacity-90 transition-opacity hover:opacity-70">
              <Image
                src="/images/NIHPLOD-logo.svg"
                alt="NIHPLOD"
                fill
                className="object-contain"
                priority
              />
            </div>
          </Link>

          <div className="scrollbar-hide flex min-w-0 items-center justify-center gap-3 overflow-x-auto whitespace-nowrap xl:gap-6">
            <Link
              href="/journal"
              className={cn(
                "group relative py-1 text-[13px] font-light tracking-[0.08em] transition-all hover:opacity-80 xl:text-[15px] xl:tracking-[0.15em]",
                pathname === "/journal" ? "text-brand-charcoal" : "text-brand-charcoal/60"
              )}
            >
              全部
              <span
                className={cn(
                  "absolute bottom-0 left-0 h-px bg-brand-primary transition-all duration-500",
                  pathname === "/journal" ? "w-full" : "w-0 group-hover:w-full"
                )}
              />
            </Link>
            {topics.map((topic) => {
              const active = pathname === `/journal/topics/${topic.slug}`;
              return (
                <Link
                  key={topic.slug}
                  href={`/journal/topics/${topic.slug}`}
                  className={cn(
                    "group relative py-1 text-[13px] font-light tracking-[0.08em] transition-all hover:opacity-80 xl:text-[15px] xl:tracking-[0.15em]",
                    active ? "text-brand-charcoal" : "text-brand-charcoal/60"
                  )}
                >
                  {topic.title}
                  <span
                    className={cn(
                      "absolute bottom-0 left-0 h-px bg-brand-primary transition-all duration-500",
                      active ? "w-full" : "w-0 group-hover:w-full"
                    )}
                  />
                </Link>
              );
            })}
          </div>

          <div className="flex justify-end">
            {isDetail && (
              <Link
                href="/journal"
                className="group inline-flex items-center gap-1.5 py-1 text-[13px] font-light tracking-[0.08em] text-brand-charcoal transition-opacity hover:opacity-70 xl:text-[15px] xl:tracking-[0.12em]"
              >
                <ChevronLeft className="h-4 w-4" />
                返回品牌动态
              </Link>
            )}
          </div>
        </nav>

        <div
          ref={scrollRef}
          className="scrollbar-hide min-h-0 flex-1 overflow-y-auto overscroll-contain"
        >
          <div className="mx-auto flex min-h-full w-full max-w-[1920px] flex-col px-6 pb-8 pt-6 lg:pl-[51px] lg:pr-10 xl:pl-[calc(8%_+_11px)] xl:pr-[8%]">
            {children}
          </div>
        </div>
      </div>
    </DrawerPageContainer>
  );
}
