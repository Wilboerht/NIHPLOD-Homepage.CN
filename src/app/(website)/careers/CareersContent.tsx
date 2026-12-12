"use client";

import { useState, useRef, useEffect } from "react";
import Link from "next/link";
import Image from "next/image";
import { AnimatePresence, m } from "framer-motion";
import {
  MapPin,
  Briefcase,
  X,
  Upload,
  FileText,
  Send,
  Loader2,
  Home,
  Menu,
  ChevronDown,
} from "lucide-react";
import { sanitizeHtml } from "@/lib/html-sanitize";
import { apiPost, ApiError } from "@/lib/api-client";
import { Checkbox } from "@/components/ui/Checkbox";

// ============================================
// Types
// ============================================

export interface Job {
  id: string;
  title: string;
  titleEn: string | null;
  location: string;
  type: string;
  description: string;
  requirements: string;
  salary: string | null;
  longitude?: number | null;
  latitude?: number | null;
  createdAt: Date;
  updatedAt: Date;
}

const jobTypeMap: Record<string, { label: string; color: string }> = {
  fulltime: { label: "全职", color: "bg-brand-primary/15 text-brand-primary" },
  parttime: { label: "兼职", color: "bg-brand-charcoal/10 text-brand-charcoal/70" },
  intern: { label: "实习", color: "bg-brand-beige text-brand-charcoal/70" },
};

interface CareersPageContent {
  title?: { en: string; zh: string };
  description?: string;
  contactEmail?: string;
  submitTip?: { title: string; content: string };
}

interface CareersContentProps {
  jobs: Job[];
  content?: CareersPageContent;
  amapEnabled?: boolean;
  amapKey?: string;
  amapSecurityCode?: string;
}

// ============================================
// Utilities
// ============================================

const extractCity = (location: string) => {
  const directCity = location.match(/^(北京|上海|天津|重庆)/);
  if (directCity) return directCity[1];
  const cityMatch = location.match(/^(?:.*?省|.*?自治区)?(.*?市)/);
  if (cityMatch) return cityMatch[1].replace(/市$/, "");
  return location.split(/[区县]/)[0]?.replace(/市$/, "") || location;
};

function normalizeJobHtml(html: string): string {
  let result = html;
  result = result.replace(/<p[^>]*>\s*(?:<br\s*\/?>)*\s*<\/p>/gi, "");
  // 清理 <p> 上的内联样式和 class，统一由外层 CSS 控制
  result = result.replace(/<p\b[^>]*>/gi, "<p>");
  const pattern = /(<p[^>]*>\s*\d+[\.．。、\s]+.*?<\/p>\s*){2,}/gi;
  result = result.replace(pattern, (match) => {
    const items: string[] = [];
    const itemRegex = /<p[^>]*>\s*\d+[\.．。、\s]+(.*?)<\/p>/gi;
    let m;
    while ((m = itemRegex.exec(match)) !== null) {
      items.push(`<li>${m[1].trim()}</li>`);
    }
    return `<ol class="list-decimal pl-5">${items.join("")}</ol>`;
  });
  result = result.replace(/<ol[^>]*>/gi, '<ol class="list-decimal pl-5">');
  return result;
}

// ============================================
// Main Component
// ============================================

export function CareersContent({
  jobs,
  content,
  amapEnabled = true,
  amapKey,
  amapSecurityCode,
}: CareersContentProps) {
  const [selectedJob, setSelectedJob] = useState<Job | null>(null);
  const [filterType, setFilterType] = useState<string>("all");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const mobileMenuRef = useRef<HTMLDivElement>(null);
  const [desktopMenuOpen, setDesktopMenuOpen] = useState(false);
  const desktopMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (desktopMenuRef.current && !desktopMenuRef.current.contains(event.target as Node)) {
        setDesktopMenuOpen(false);
      }
    };

    if (desktopMenuOpen) {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [desktopMenuOpen]);

  const title = content?.title || { en: "JOIN US", zh: "加入我们" };
  const description =
    content?.description || "我们正在寻找那些希望将想法转化为创新体验和解决方案的人";
  // 手机端两行显示：在“转化为”处语义断行（md+ 隐藏 br，PC 保持单行）；文案不含该词时自动降级为单行
  const [descLine1, descLine2] = description.split("转化为");
  const submitTip = content?.submitTip || {
    title: "简历投递",
    content: "请将简历直接投递到在招岗位的投递提交表单中\n简历命名格式：【应聘】职位名称 - 姓名",
  };

  const filterItems = [
    { id: "all", label: "全部职位", count: jobs.length },
    { id: "fulltime", label: "全职", count: jobs.filter((j) => j.type === "fulltime").length },
    { id: "parttime", label: "兼职", count: jobs.filter((j) => j.type === "parttime").length },
    { id: "intern", label: "实习", count: jobs.filter((j) => j.type === "intern").length },
  ];

  const filteredJobs = filterType === "all" ? jobs : jobs.filter((job) => job.type === filterType);

  return (
    <>
      <div className="mb-[-7rem] flex min-h-dvh flex-col bg-[#fefcf8] lg:mb-[-6rem]">
        {/* Top Bar */}
        <nav
          className="fixed left-0 right-0 top-0 z-50 flex w-full items-center bg-[#fefcf8]/80 px-6 py-6 backdrop-blur-md md:px-20"
          style={{ pointerEvents: "none" }}
          aria-label="主导航"
        >
          <div
            className="relative flex w-full items-center justify-center md:justify-between"
            style={{ pointerEvents: "auto" }}
          >
            {/* Logo + Page Title */}
            <div className="flex items-center gap-4">
              <Link href="/">
                <div className="relative h-[30px] w-[107px] md:h-[40px] md:w-[143px]">
                  <Image
                    src="/images/NIHPLOD-logo.svg"
                    alt="NIHPLOD"
                    fill
                    className="object-contain object-center md:object-left"
                    priority
                  />
                </div>
              </Link>
              <div className="h-5 w-px bg-brand-charcoal/20 md:h-6" />
              <span className="text-[13px] font-light tracking-[0.15em] text-brand-charcoal/70 md:text-[15px]">
                加入我们
              </span>
            </div>

            <div className="hidden items-center gap-1 md:flex">
              <Link
                href="/contact"
                className="group relative px-3 py-2 text-[15px] font-light tracking-[0.15em] text-brand-charcoal transition-colors duration-500 hover:text-brand-charcoal-light"
              >
                联系我们
                <span className="absolute bottom-1 left-1/2 h-[1px] w-0 -translate-x-1/2 bg-current transition-all duration-500 group-hover:w-[calc(100%-1.5rem)]" />
              </Link>
              <Link
                href="/terms"
                className="group relative px-3 py-2 text-[15px] font-light tracking-[0.15em] text-brand-charcoal transition-colors duration-500 hover:text-brand-charcoal-light"
              >
                服务条款
                <span className="absolute bottom-1 left-1/2 h-[1px] w-0 -translate-x-1/2 bg-current transition-all duration-500 group-hover:w-[calc(100%-1.5rem)]" />
              </Link>
              <Link
                href="/privacy"
                className="group relative px-3 py-2 text-[15px] font-light tracking-[0.15em] text-brand-charcoal transition-colors duration-500 hover:text-brand-charcoal-light"
              >
                隐私政策
                <span className="absolute bottom-1 left-1/2 h-[1px] w-0 -translate-x-1/2 bg-current transition-all duration-500 group-hover:w-[calc(100%-1.5rem)]" />
              </Link>
              {/* Desktop More Menu */}
              <div ref={desktopMenuRef} className="relative">
                <button
                  type="button"
                  onClick={() => setDesktopMenuOpen((prev) => !prev)}
                  className="group inline-flex items-center gap-1.5 px-3 py-2 text-[15px] font-light tracking-[0.15em] text-brand-charcoal transition-colors duration-500 hover:text-brand-charcoal-light"
                  aria-expanded={desktopMenuOpen}
                  aria-controls="careers-desktop-menu"
                  aria-label="更多页面"
                >
                  菜单
                  <ChevronDown
                    className={`h-4 w-4 transition-transform duration-500 ${desktopMenuOpen ? "rotate-180" : ""}`}
                  />
                </button>

                <AnimatePresence>
                  {desktopMenuOpen && (
                    <m.div
                      id="careers-desktop-menu"
                      initial={{ opacity: 0, y: 10, scale: 0.95 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0, y: 10, scale: 0.95 }}
                      transition={{ duration: 0.2, ease: [0.4, 0, 0.2, 1] }}
                      className="absolute right-0 top-full z-50 mt-2 w-56 rounded-2xl border border-brand-charcoal/5 bg-[#FBF8F0] p-2 shadow-[0_2px_4px_-1px_rgba(0,38,62,0.05),0_8px_16px_-2px_rgba(0,38,62,0.08),0_24px_48px_-6px_rgba(0,38,62,0.06)]"
                    >
                      <Link
                        href="/products"
                        onClick={() => setDesktopMenuOpen(false)}
                        className="block rounded-xl px-4 py-3 text-[15px] font-light tracking-[0.15em] text-brand-charcoal transition-colors hover:bg-brand-charcoal/5"
                      >
                        产品系列
                      </Link>
                      <div className="h-px origin-top scale-y-50 bg-brand-charcoal/[0.04]" />
                      <Link
                        href="/guide"
                        onClick={() => setDesktopMenuOpen(false)}
                        className="block rounded-xl px-4 py-3 text-[15px] font-light tracking-[0.15em] text-brand-charcoal transition-colors hover:bg-brand-charcoal/5"
                      >
                        护肤指南
                      </Link>
                      <div className="h-px origin-top scale-y-50 bg-brand-charcoal/[0.04]" />
                      <Link
                        href="/faq"
                        onClick={() => setDesktopMenuOpen(false)}
                        className="block rounded-xl px-4 py-3 text-[15px] font-light tracking-[0.15em] text-brand-charcoal transition-colors hover:bg-brand-charcoal/5"
                      >
                        常见问题
                      </Link>
                      <div className="h-px origin-top scale-y-50 bg-brand-charcoal/[0.04]" />
                      <Link
                        href="/about"
                        onClick={() => setDesktopMenuOpen(false)}
                        className="block rounded-xl px-4 py-3 text-[15px] font-light tracking-[0.15em] text-brand-charcoal transition-colors hover:bg-brand-charcoal/5"
                      >
                        品牌故事
                      </Link>
                    </m.div>
                  )}
                </AnimatePresence>
              </div>

              <Link
                href="/"
                className="group relative inline-flex items-center gap-2 px-3 py-2 text-[15px] font-light tracking-[0.15em] text-brand-charcoal transition-colors duration-500 hover:text-brand-charcoal-light"
              >
                <Home className="h-4 w-4" /> 返回首页
                <span className="absolute bottom-1 left-1/2 h-[1px] w-0 -translate-x-1/2 bg-current transition-all duration-500 group-hover:w-[calc(100%-1.5rem)]" />
              </Link>
            </div>

            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="absolute left-0 flex h-10 w-10 items-center justify-center md:hidden"
              aria-label="打开菜单"
              aria-expanded={mobileMenuOpen}
              aria-controls="careers-nav-panel"
            >
              <Menu className="h-6 w-6 text-brand-charcoal" />
            </button>

            {/* 手机端返回首页按钮 - 与左侧菜单镜像 */}
            <Link
              href="/"
              className="absolute right-0 flex h-10 w-10 items-center justify-center rounded-full transition-colors active:bg-brand-charcoal/5 md:hidden"
              aria-label="返回首页"
            >
              <Home className="h-5 w-5 text-brand-charcoal" strokeWidth={1.5} />
            </Link>
          </div>
        </nav>

        <div
          id="careers-nav-panel"
          ref={mobileMenuRef}
          role="dialog"
          aria-modal={mobileMenuOpen}
          aria-label="导航菜单"
          className={`fixed inset-0 z-[100] transition-all duration-500 md:hidden ${mobileMenuOpen ? "visible opacity-100" : "invisible opacity-0"}`}
        >
          <div
            className="absolute inset-0 bg-brand-charcoal/20 backdrop-blur-sm"
            onClick={() => setMobileMenuOpen(false)}
          />
          <div
            className={`absolute left-0 top-0 h-full w-[min(300px,80vw)] transform rounded-r-3xl bg-[#fefcf8] pb-[calc(1.25rem+env(safe-area-inset-bottom,16px))] pt-[calc(1.25rem+env(safe-area-inset-top,0px))] shadow-2xl transition-transform duration-500 ease-out ${mobileMenuOpen ? "translate-x-0" : "-translate-x-full"}`}
          >
            <div className="flex h-full flex-col px-6">
              {/* Logo + 关闭按钮同行 */}
              <div className="mb-8 flex items-center justify-between rounded-xl px-4 py-4">
                <Link href="/" onClick={() => setMobileMenuOpen(false)}>
                  <div className="relative h-[30px] w-[107px]">
                    <Image
                      src="/images/NIHPLOD-logo.svg"
                      alt="NIHPLOD"
                      fill
                      className="object-contain object-left"
                    />
                  </div>
                </Link>
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(false)}
                  className="flex h-10 w-10 items-center justify-center rounded-full transition-colors active:bg-brand-charcoal/5"
                  aria-label="关闭菜单"
                >
                  <X className="h-5 w-5 text-brand-charcoal" strokeWidth={1.5} />
                </button>
              </div>

              <div className="flex flex-1 flex-col gap-2 overflow-y-auto overscroll-contain [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                <Link
                  href="/contact"
                  onClick={() => setMobileMenuOpen(false)}
                  className="flex h-12 items-center rounded-xl px-4 text-[15px] font-light tracking-[0.08em] text-brand-charcoal transition-colors active:bg-brand-charcoal/5"
                >
                  联系我们
                </Link>
                <Link
                  href="/terms"
                  onClick={() => setMobileMenuOpen(false)}
                  className="flex h-12 items-center rounded-xl px-4 text-[15px] font-light tracking-[0.08em] text-brand-charcoal transition-colors active:bg-brand-charcoal/5"
                >
                  服务条款
                </Link>
                <Link
                  href="/privacy"
                  onClick={() => setMobileMenuOpen(false)}
                  className="flex h-12 items-center rounded-xl px-4 text-[15px] font-light tracking-[0.08em] text-brand-charcoal transition-colors active:bg-brand-charcoal/5"
                >
                  隐私政策
                </Link>
              </div>

              <Link
                href="/"
                onClick={() => setMobileMenuOpen(false)}
                className="mt-8 flex h-12 items-center gap-2 rounded-xl px-4 text-[15px] font-light tracking-[0.08em] text-brand-charcoal transition-colors active:bg-brand-charcoal/5"
              >
                <Home className="h-5 w-5" />
                返回首页
              </Link>
            </div>
          </div>
        </div>

        {/* Spacer */}
        <div className="h-[88px] shrink-0 md:h-[88px]" />

        {/* Header */}
        <div className="pb-8 pt-8 text-center md:pb-12 md:pt-20">
          <h1 className="mb-2 text-[22px] font-normal leading-[1.3] tracking-[0.08em] text-brand-charcoal sm:text-[26px] md:mb-4">
            {title.zh}
          </h1>
          <div className="mx-auto mb-4 w-[70px] border-b border-brand-primary md:hidden" />
          <p className="mx-auto max-w-2xl px-6 text-[14px] font-light leading-[1.9] tracking-[0.04em] text-brand-charcoal/70 md:px-0">
            {descLine1}
            {descLine2 !== undefined && (
              <>
                <br className="md:hidden" />
                {`转化为${descLine2}`}
              </>
            )}
          </p>
        </div>

        {/* Filter Tabs */}
        <div className="container mx-auto px-6 md:px-8 lg:px-12 xl:px-16">
          <div className="mx-auto max-w-2xl">
            <div className="mb-6 flex items-center justify-center gap-1.5 md:mb-8 md:gap-2">
              {filterItems.map((item) => (
                <button
                  key={item.id}
                  onClick={() => setFilterType(item.id)}
                  className={`rounded-full px-3 py-1.5 text-[14px] font-light tracking-[0.04em] transition-colors md:px-4 md:py-2 md:text-[15px] md:tracking-[0.04em] ${
                    filterType === item.id
                      ? "bg-[#00263E]/10 text-brand-charcoal"
                      : "text-brand-charcoal/70 hover:text-brand-charcoal/70"
                  }`}
                >
                  {item.label}
                  <span className="ml-1 opacity-60 md:ml-1.5">{item.count}</span>
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Job List */}
        <main className="container mx-auto flex-1 px-6 pb-10 md:px-8 md:pb-16 lg:px-12 xl:px-16">
          <div className="mx-auto max-w-2xl">
            {filteredJobs.length === 0 ? (
              <div className="flex min-h-[30vh] flex-col items-center justify-center text-center">
                <Briefcase className="mx-auto mb-3 h-10 w-10 text-[#E4DFD9]" />
                <p className="text-[14px] font-light tracking-[0.04em] text-brand-charcoal/70 md:text-[15px]">
                  暂无开放职位，请稍后再来查看
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3">
                {filteredJobs.map((job) => (
                  <JobCard key={job.id} job={job} onClick={() => setSelectedJob(job)} />
                ))}
              </div>
            )}
          </div>
        </main>

        {/* Page Footer */}
        <footer className="md:border-t md:border-brand-charcoal/10">
          <div className="container mx-auto px-6 py-6 text-center md:px-8 md:py-10 lg:px-12 xl:px-16">
            <p className="text-[11px] font-light tracking-[0.08em] text-brand-charcoal/70 md:tracking-[0.15em]">
              &copy; {new Date().getFullYear()} NIHPLOD. All Rights Reserved.
            </p>
          </div>
        </footer>
      </div>

      {/* Job Detail Modal */}
      <AnimatePresence>
        {selectedJob && (
          <JobModal
            job={selectedJob}
            onClose={() => setSelectedJob(null)}
            submitTip={submitTip}
            amapEnabled={amapEnabled}
            amapKey={amapKey}
            amapSecurityCode={amapSecurityCode}
          />
        )}
      </AnimatePresence>

      <style jsx global>{`
        .amap-marker-label {
          border: none !important;
          background: transparent !important;
          padding: 0 !important;
        }
        .amap-custom-label {
          padding: 6px 12px;
          background: white;
          border: 1px solid #ebe8db;
          border-radius: 6px;
          font-size: 13px;
          color: #333;
          white-space: nowrap;
          box-shadow: 0 4px 12px rgba(0, 0, 0, 0.08);
          font-family: inherit;
        }
        .amap-custom-label::after {
          content: "";
          position: absolute;
          top: -6px;
          left: 50%;
          transform: translateX(-50%);
          border-left: 6px solid transparent;
          border-right: 6px solid transparent;
          border-bottom: 6px solid white;
        }
      `}</style>
    </>
  );
}

// ============================================
// Job Card
// ============================================

function JobCard({ job, onClick }: { job: Job; onClick: () => void }) {
  const typeInfo = jobTypeMap[job.type] || { label: job.type, color: "bg-gray-100 text-gray-700" };
  const cityName = extractCity(job.location);
  const plainDescription = job.description
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const descriptionSummary =
    plainDescription.length > 80 ? plainDescription.slice(0, 80) + "..." : plainDescription;

  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full rounded-xl border border-zinc-200/60 p-4 text-left transition-all duration-200 active:scale-[0.98] active:bg-brand-charcoal/[0.02] md:p-5 md:hover:border-[#00263E]/30 md:hover:bg-white/50"
    >
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-[16px] font-normal leading-[1.5] tracking-[0.06em] text-brand-charcoal md:text-[18px]">
          {job.title}
        </h3>
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="shrink-0 text-zinc-300"
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </div>
      <div className="mt-2.5 flex items-center gap-2.5 text-[14px] font-light tracking-[0.04em] text-brand-charcoal/70 md:text-[15px]">
        <span className="font-light text-brand-charcoal/70">{typeInfo.label}</span>
        <span className="text-zinc-300">|</span>
        {job.salary && (
          <>
            <span className="text-brand-charcoal/70">{job.salary}</span>
            <span className="text-zinc-300">|</span>
          </>
        )}
        <span className="flex items-center gap-1">
          <MapPin className="h-3.5 w-3.5" />
          {cityName}
        </span>
      </div>
      {descriptionSummary && (
        <p className="mt-2.5 line-clamp-1 text-[14px] leading-[1.9] tracking-[0.04em] text-brand-charcoal/70 md:text-[15px]">
          {descriptionSummary}
        </p>
      )}
    </button>
  );
}

// ============================================
// Job Detail Modal
// ============================================

function JobModal({
  job,
  onClose,
  submitTip,
  amapEnabled,
  amapKey,
  amapSecurityCode,
}: {
  job: Job;
  onClose: () => void;
  submitTip?: { title: string; content: string };
  amapEnabled?: boolean;
  amapKey?: string;
  amapSecurityCode?: string;
}) {
  const [formData, setFormData] = useState({ name: "", phone: "" });
  const [resumeFile, setResumeFile] = useState<File | null>(null);
  const [consent, setConsent] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitStatus, setSubmitStatus] = useState<"idle" | "success" | "error">("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [mapError, setMapError] = useState(false);
  const [isDesktop, setIsDesktop] = useState(
    () => typeof window !== "undefined" && window.matchMedia("(min-width: 768px)").matches
  );
  const fileInputRef = useRef<HTMLInputElement>(null);
  const honeypotRef = useRef<HTMLInputElement>(null);
  const modalRef = useRef<HTMLDivElement>(null);
  const typeInfo = jobTypeMap[job.type] || { label: job.type, color: "bg-gray-100 text-gray-700" };

  const PHONE_REGEX = /^1[3-9]\d{9}$/;
  const MAX_RESUME_SIZE = 10 * 1024 * 1024;

  const validateField = (name: string, value: string): string | null => {
    if (name === "name") {
      if (!value || value.trim().length < 2) return "姓名至少2个字符";
      if (value.trim().length > 50) return "姓名最多50个字符";
    }
    if (name === "phone") {
      if (!value || !PHONE_REGEX.test(value)) return "请输入有效的手机号";
    }
    return null;
  };

  const handleResumeChange = (file: File | null) => {
    if (!file) {
      setResumeFile(null);
      setFieldErrors((prev) => ({ ...prev, resume: "" }));
      return;
    }
    if (file.size > MAX_RESUME_SIZE) {
      setResumeFile(null);
      setFieldErrors((prev) => ({ ...prev, resume: "简历文件大小不能超过 10MB" }));
      if (fileInputRef.current) fileInputRef.current.value = "";
      return;
    }
    if (!/\.pdf$/i.test(file.name)) {
      setResumeFile(null);
      setFieldErrors((prev) => ({ ...prev, resume: "仅支持 PDF 格式的简历" }));
      if (fileInputRef.current) fileInputRef.current.value = "";
      return;
    }
    setResumeFile(file);
    setFieldErrors((prev) => ({ ...prev, resume: "" }));
  };

  useEffect(() => {
    const mql = window.matchMedia("(min-width: 768px)");
    const handler = (e: MediaQueryListEvent) => setIsDesktop(e.matches);
    mql.addEventListener("change", handler);
    return () => mql.removeEventListener("change", handler);
  }, []);

  useEffect(() => {
    if (!amapEnabled || !amapKey || !job.location) return;
    let cancelled = false;

    const loadAmap = () => {
      if (window.AMap) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        window._AMapSecurityConfig = { securityJsCode: amapSecurityCode ?? "" };
        const existing = document.getElementById("amap-script") as HTMLScriptElement | null;
        if (existing) {
          if (window.AMap) resolve();
          else {
            existing.addEventListener("load", () => resolve(), { once: true });
            existing.addEventListener("error", () => reject(new Error("AMAP_LOAD_FAILED")), {
              once: true,
            });
          }
          return;
        }
        const script = document.createElement("script");
        script.id = "amap-script";
        script.async = true;
        script.src = `https://webapi.amap.com/maps?v=2.0&key=${encodeURIComponent(amapKey)}&plugin=AMap.Geocoder`;
        script.addEventListener("load", () => resolve(), { once: true });
        script.addEventListener("error", () => reject(new Error("AMAP_LOAD_FAILED")), {
          once: true,
        });
        document.head.appendChild(script);
      });
    };

    const initMap = () => {
      if (cancelled) return;
      const amap = window.AMap;
      const container = document.getElementById(`map-${job.id}`);
      if (!amap || !container) return;

      amap.plugin(["AMap.Geocoder", "AMap.PlaceSearch"], () => {
        const initRender = (lng: number, lat: number) => {
          if (cancelled) return;
          const map = new amap.Map(container, {
            zoom: 16,
            center: [lng, lat],
            viewMode: "2D",
          });
          const label = document.createElement("div");
          label.className = "amap-custom-label";
          label.textContent = job.location;
          const marker = new amap.Marker({
            position: [lng, lat],
            title: job.location,
            label: {
              content: label.outerHTML,
              direction: "bottom",
              offset: new amap.Pixel(0, 10),
            },
          });
          map.add(marker);
        };

        if (job.longitude && job.latitude) {
          initRender(job.longitude, job.latitude);
          return;
        }

        const geocoder = new amap.Geocoder({ city: "021" });
        const ps = new amap.PlaceSearch({ city: "021", pageSize: 1 });
        const rawLocation = job.location.split(" ").shift() || job.location;
        const pureBuilding = rawLocation.split(/[a-zA-Z0-9-]/)[0] || rawLocation;
        ps.search(pureBuilding, (status: string, result: AMap.PlaceSearchResult) => {
          if (status === "complete" && result?.poiList?.pois?.length) {
            const poi = result.poiList.pois[0];
            initRender(poi.location.lng, poi.location.lat);
          } else {
            geocoder.getLocation(job.location, (status: string, result: AMap.GeocoderResult) => {
              if (status === "complete" && result.geocodes.length) {
                const geo = result.geocodes[0];
                initRender(geo.location.lng, geo.location.lat);
              } else {
                initRender(121.4899, 31.2402);
              }
            });
          }
        });
      });
    };

    loadAmap()
      .then(() => {
        if (!cancelled) setTimeout(initMap, 0);
      })
      .catch(() => {
        if (!cancelled) setMapError(true);
      });

    return () => {
      cancelled = true;
    };
  }, [job.id, job.location, job.longitude, job.latitude, amapEnabled, amapKey, amapSecurityCode]);

  // 弹窗打开时锁定背景滚动，关闭时恢复
  useEffect(() => {
    const original = document.body.style.overflow;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    document.body.style.overflow = "hidden";
    const timer = window.setTimeout(() => {
      const first = modalRef.current?.querySelector<HTMLElement>(
        "button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled])"
      );
      first?.focus();
    }, 50);
    return () => {
      window.clearTimeout(timer);
      document.body.style.overflow = original;
      previouslyFocused?.focus();
    };
  }, []);

  // 焦点陷阱 + Escape 关闭
  const isFormDirty = Boolean(formData.name || formData.phone || resumeFile || consent);
  const requestClose = () => {
    if (isSubmitting) return;
    if (isFormDirty && !window.confirm("表单尚未提交，确定要关闭吗？")) return;
    onClose();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      requestClose();
      return;
    }
    if (e.key === "Tab") {
      const focusable = modalRef.current?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      );
      if (!focusable || focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey) {
        if (document.activeElement === first) {
          e.preventDefault();
          last.focus();
        }
      } else {
        if (document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    // 客户端字段校验
    const errors: Record<string, string> = {};
    const nameErr = validateField("name", formData.name);
    const phoneErr = validateField("phone", formData.phone);
    if (nameErr) errors.name = nameErr;
    if (phoneErr) errors.phone = phoneErr;
    if (!resumeFile) errors.resume = "请上传简历";
    if (!consent) errors.consent = "请阅读并同意隐私政策";
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) return;

    setIsSubmitting(true);
    setSubmitStatus("idle");
    setErrorMessage(null);

    try {
      if (!resumeFile) return;
      const data = new FormData();
      data.append("jobId", job.id);
      data.append("name", formData.name);
      data.append("phone", formData.phone);
      data.append("consent", "true");
      data.append("website", honeypotRef.current?.value ?? "");
      data.append("resume", resumeFile);

      await apiPost("/api/careers/apply", data, { timeoutMs: 120_000 });
      setSubmitStatus("success");
      setFormData({ name: "", phone: "" });
      setResumeFile(null);
      setConsent(false);
      setFieldErrors({});
      setErrorMessage(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      if (honeypotRef.current) honeypotRef.current.value = "";
    } catch (err) {
      setSubmitStatus("error");
      if (err instanceof ApiError) {
        setErrorMessage(err.message);
        // 提取服务端返回的字段级错误信息
        if (err.details && typeof err.details === "object") {
          const serverFieldErrors: Record<string, string> = {};
          const details = err.details as Record<string, string[]>;
          for (const [key, msgs] of Object.entries(details)) {
            if (Array.isArray(msgs) && msgs.length > 0) {
              serverFieldErrors[key] = msgs[0];
            }
          }
          setFieldErrors(serverFieldErrors);
        }
      } else {
        setErrorMessage("投递失败，请稍后重试");
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const descriptionHtml = normalizeJobHtml(job.description);
  const requirementsHtml = normalizeJobHtml(job.requirements);

  return (
    <m.div
      ref={modalRef}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.3 }}
      style={{ willChange: "opacity" }}
      className="fixed inset-0 z-[200] flex items-end justify-center md:items-center md:p-4"
      onKeyDown={handleKeyDown}
    >
      <div className="absolute inset-0 bg-black/40 backdrop-blur-sm" onClick={requestClose} />
      <m.div
        initial={isDesktop ? { opacity: 0 } : { opacity: 0, y: "100%" }}
        animate={isDesktop ? { opacity: 1 } : { opacity: 1, y: 0 }}
        exit={isDesktop ? { opacity: 0 } : { opacity: 0, y: "100%" }}
        transition={{ duration: 0.3, delay: 0.05, ease: [0.32, 0.72, 0, 1] }}
        style={{ willChange: "transform, opacity" }}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`job-modal-title-${job.id}`}
        className="relative flex h-[92dvh] w-full flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl md:h-auto md:max-h-[90vh] md:max-w-2xl md:rounded-2xl"
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-zinc-100 p-4 md:p-6">
          <div>
            <h2
              id={`job-modal-title-${job.id}`}
              className="text-[18px] font-normal leading-[1.5] tracking-[0.06em] text-brand-charcoal"
            >
              {job.title}
            </h2>
            <div className="mt-2 flex items-center gap-2 text-[14px] font-light tracking-[0.04em] text-brand-charcoal/70 md:text-[15px]">
              <span className={`rounded-full px-2 py-0.5 text-xs ${typeInfo.color}`}>
                {typeInfo.label}
              </span>
              <span className="flex items-center gap-1">
                <MapPin className="h-3.5 w-3.5" />
                {extractCity(job.location)}
              </span>
              {job.salary && <span>{job.salary}</span>}
            </div>
          </div>
          <button
            onClick={requestClose}
            aria-label="关闭"
            className="rounded-full p-2 transition-colors hover:bg-zinc-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-6 overflow-y-auto p-4 md:p-6">
          {/* Map */}
          {amapEnabled && job.location && (
            <div>
              <div
                id={`map-${job.id}`}
                role="img"
                aria-label={`${job.location} 地图`}
                className="h-48 w-full rounded-xl border border-zinc-100"
              />
              {mapError && (
                <p className="mt-2 text-xs leading-relaxed text-brand-charcoal/70">
                  地图暂不可用，工作地点：{job.location}
                </p>
              )}
            </div>
          )}

          {/* Description */}
          <div>
            <h3 className="mb-3 text-[16px] font-normal leading-[1.5] tracking-[0.06em] text-brand-charcoal md:text-[18px]">
              职位描述
            </h3>
            <div
              className="rich-text-content max-w-none font-light text-brand-charcoal/80 [&_li]:text-[14px] [&_li]:leading-[1.9] [&_li]:tracking-[0.04em] md:[&_li]:text-[15px] [&_ol]:space-y-1 [&_p]:text-[14px] [&_p]:leading-[1.9] [&_p]:tracking-[0.04em] md:[&_p]:text-[15px]"
              dangerouslySetInnerHTML={{
                __html: sanitizeHtml(descriptionHtml),
              }}
            />
          </div>

          {/* Requirements */}
          {job.requirements && (
            <div>
              <h3 className="mb-3 text-[16px] font-normal leading-[1.5] tracking-[0.06em] text-brand-charcoal md:text-[18px]">
                任职要求
              </h3>
              <div
                className="rich-text-content max-w-none font-light text-brand-charcoal/80 [&_li]:text-[14px] [&_li]:leading-[1.9] [&_li]:tracking-[0.04em] md:[&_li]:text-[15px] [&_ol]:space-y-1 [&_p]:text-[14px] [&_p]:leading-[1.9] [&_p]:tracking-[0.04em] md:[&_p]:text-[15px]"
                dangerouslySetInnerHTML={{
                  __html: sanitizeHtml(requirementsHtml),
                }}
              />
            </div>
          )}

          {/* Application Form */}
          <div className="border-t border-zinc-100 pt-6">
            <h3 className="mb-4 text-[16px] font-normal leading-[1.5] tracking-[0.06em] text-brand-charcoal md:text-[18px]">
              投递简历
            </h3>
            <p className="mb-4 whitespace-pre-line text-[14px] font-light leading-[1.9] tracking-[0.04em] text-brand-charcoal/70 md:text-[15px]">
              {submitTip?.content}
            </p>

            {submitStatus === "success" ? (
              <div className="rounded-xl bg-green-50 p-6 text-center">
                <p className="text-[15px] font-light text-green-700">投递成功！</p>
                <p className="mt-1 text-[13px] text-green-600">我们会尽快查看您的简历</p>
              </div>
            ) : (
              <form onSubmit={handleSubmit} className="space-y-4">
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="mb-1.5 block text-[14px] font-light tracking-[0.04em] text-brand-charcoal/80 md:text-[15px]">
                      姓名 *
                    </label>
                    <input
                      type="text"
                      value={formData.name}
                      maxLength={50}
                      autoComplete="name"
                      aria-invalid={Boolean(fieldErrors.name)}
                      onChange={(e) => {
                        setFormData((d) => ({ ...d, name: e.target.value }));
                        setFieldErrors((prev) => ({ ...prev, name: "" }));
                      }}
                      onBlur={() => {
                        const err = validateField("name", formData.name);
                        setFieldErrors((prev) => (err ? { ...prev, name: err } : prev));
                      }}
                      className="w-full rounded-xl border border-zinc-200 px-4 py-2.5 text-[15px] tracking-[0.04em] outline-none transition-all placeholder:text-[15px] focus:border-[#00263E]/40 focus:ring-4 focus:ring-[#00263E]/10"
                      placeholder="您的姓名"
                    />
                    {fieldErrors.name && (
                      <p className="mt-1 text-xs text-red-500">{fieldErrors.name}</p>
                    )}
                  </div>
                  <div>
                    <label className="mb-1.5 block text-[14px] font-light tracking-[0.04em] text-brand-charcoal/80 md:text-[15px]">
                      电话 *
                    </label>
                    <input
                      type="tel"
                      value={formData.phone}
                      maxLength={11}
                      inputMode="tel"
                      autoComplete="tel"
                      aria-invalid={Boolean(fieldErrors.phone)}
                      onChange={(e) => {
                        setFormData((d) => ({ ...d, phone: e.target.value }));
                        setFieldErrors((prev) => ({ ...prev, phone: "" }));
                      }}
                      onBlur={() => {
                        const err = validateField("phone", formData.phone);
                        setFieldErrors((prev) => (err ? { ...prev, phone: err } : prev));
                      }}
                      className="w-full rounded-xl border border-zinc-200 px-4 py-2.5 text-[15px] tracking-[0.04em] outline-none transition-all placeholder:text-[15px] focus:border-[#00263E]/40 focus:ring-4 focus:ring-[#00263E]/10"
                      placeholder="您的手机号"
                    />
                    {fieldErrors.phone && (
                      <p className="mt-1 text-xs text-red-500">{fieldErrors.phone}</p>
                    )}
                  </div>
                </div>

                <div>
                  <label className="mb-1.5 block text-[14px] font-light tracking-[0.04em] text-brand-charcoal/80 md:text-[15px]">
                    简历 *
                  </label>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".pdf,application/pdf"
                    onChange={(e) => handleResumeChange(e.target.files?.[0] ?? null)}
                    className="hidden"
                  />
                  <div
                    role="button"
                    tabIndex={0}
                    aria-label={resumeFile ? `已选择简历 ${resumeFile.name}` : "上传简历 PDF"}
                    onClick={() => fileInputRef.current?.click()}
                    onKeyDown={(e) => {
                      if (e.target !== e.currentTarget) return;
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        fileInputRef.current?.click();
                      }
                    }}
                    className="flex w-full cursor-pointer items-center gap-3 rounded-xl border border-dashed border-zinc-300 px-4 py-4 text-[14px] font-light tracking-[0.04em] text-brand-charcoal/80 transition-colors hover:border-[#00263E]/40 hover:text-brand-charcoal focus:outline-none focus:ring-2 focus:ring-[#00263E]/20 md:text-[15px]"
                  >
                    {resumeFile ? (
                      <>
                        <FileText className="h-5 w-5 shrink-0 text-brand-charcoal" />
                        <span className="flex-1 truncate text-left text-brand-charcoal">
                          {resumeFile.name}
                        </span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            setResumeFile(null);
                            setFieldErrors((prev) => ({ ...prev, resume: "" }));
                            if (fileInputRef.current) fileInputRef.current.value = "";
                          }}
                          className="ml-auto shrink-0 rounded-full p-0.5 transition-colors hover:bg-zinc-200"
                          aria-label="移除文件"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </>
                    ) : (
                      <>
                        <Upload className="h-5 w-5" />
                        <span>上传简历 (PDF)</span>
                      </>
                    )}
                  </div>
                  <p className="mt-1 text-xs font-light text-brand-charcoal/70">
                    仅支持 PDF，文件大小不超过 10MB
                  </p>
                  {fieldErrors.resume && (
                    <p className="mt-1 text-xs text-red-500" role="alert">
                      {fieldErrors.resume}
                    </p>
                  )}
                </div>

                {/* 蜜罐字段：真实用户不可见，机器人填充后服务端静默丢弃 */}
                <div
                  className="pointer-events-none absolute -left-[9999px] top-auto h-px w-px overflow-hidden"
                  aria-hidden="true"
                >
                  <label htmlFor="apply-website">Website</label>
                  <input
                    ref={honeypotRef}
                    id="apply-website"
                    name="website"
                    type="text"
                    tabIndex={-1}
                    autoComplete="off"
                    defaultValue=""
                  />
                </div>

                <div>
                  <Checkbox
                    id="careers-consent"
                    checked={consent}
                    onChange={(checked) => {
                      setConsent(checked);
                      setFieldErrors((prev) => ({ ...prev, consent: "" }));
                    }}
                    aria-invalid={Boolean(fieldErrors.consent)}
                    label={
                      <span className="text-pretty text-[14px] font-light leading-[1.9] text-brand-charcoal/80">
                        我已阅读并同意
                        <Link
                          href="/privacy"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="underline decoration-brand-charcoal/30 underline-offset-2 transition-colors hover:text-brand-charcoal"
                        >
                          《隐私政策》
                        </Link>
                        ，同意公司为招聘目的处理我的姓名、电话和简历信息。
                      </span>
                    }
                  />
                  {fieldErrors.consent && (
                    <p className="mt-1 pl-[28px] text-xs text-red-500" role="alert">
                      {fieldErrors.consent}
                    </p>
                  )}
                </div>

                {errorMessage && (
                  <p className="text-sm text-red-500" role="alert">
                    {errorMessage}
                  </p>
                )}

                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#00263E] px-6 py-3 text-[15px] font-light tracking-[0.15em] text-white transition-colors hover:bg-[#00263E]/90 disabled:opacity-50"
                >
                  {isSubmitting ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      提交中...
                    </>
                  ) : (
                    <>
                      <Send className="h-4 w-4" />
                      提交申请
                    </>
                  )}
                </button>
              </form>
            )}
          </div>
        </div>
      </m.div>
    </m.div>
  );
}
