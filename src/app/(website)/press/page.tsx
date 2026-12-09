import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import { AWARD_TITLES } from "@/config/awards";

export const revalidate = 3600;

export const metadata: Metadata = {
  title: "媒体资料",
  description:
    "NIHPLOD 旎柏官方媒体资料：品牌简介、快速事实、创始人与核心技术、荣誉奖项、品牌标识下载与媒体联络方式。",
  authors: [{ name: "NIHPLOD 官方" }],
  alternates: {
    canonical: "/press",
    languages: {
      "zh-CN": "/press",
      "x-default": "/press",
    },
  },
  openGraph: {
    type: "website",
    locale: "zh_CN",
    url: "/press",
    siteName: "NIHPLOD 旎柏",
    title: "媒体资料 | NIHPLOD 旎柏",
    description:
      "NIHPLOD 旎柏官方媒体资料：品牌简介、快速事实、创始人与核心技术、荣誉奖项、品牌标识下载与媒体联络方式。",
    images: [
      {
        url: "/images/og-image.png",
        width: 1200,
        height: 630,
        alt: "NIHPLOD 旎柏媒体资料",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "媒体资料 | NIHPLOD 旎柏",
    description: "品牌简介、快速事实、荣誉奖项、品牌标识下载与媒体联络方式。",
    images: ["/images/og-image.png"],
  },
};

const FACTS = [
  { label: "品牌", value: "NIHPLOD 旎柏" },
  { label: "创立", value: "2008 年，摩纳哥" },
  { label: "注册 / 生产地", value: "法国" },
  { label: "创始人", value: "TWK 朵科资本 × Dr. Stefan Rokem 博士" },
  { label: "核心科技", value: "脂质体技术（Dolphin-Skin）" },
  { label: "官方站点", value: "https://nihplod.cn" },
  { label: "媒体联络", value: "contact@nihplod.cn" },
];

const DOWNLOADS = [
  {
    label: "品牌标识（SVG）",
    description: "矢量格式，适合印刷与网页",
    href: "/images/NIHPLOD-logo.svg",
  },
  {
    label: "品牌标识（PNG）",
    description: "512 × 144，适合常规数字物料",
    href: "/images/NIHPLOD-logo.png",
  },
  {
    label: "品牌主视觉（PNG）",
    description: "1200 × 630，适合社交分享",
    href: "/images/og-image.png",
  },
];

function SectionHeading({ id, children }: { id: string; children: ReactNode }) {
  return (
    <h2 id={id} className="text-[14px] font-normal tracking-[0.08em] text-brand-charcoal">
      {children}
    </h2>
  );
}

export default function PressPage() {
  return (
    <div className="mx-auto w-full max-w-5xl px-6 pb-16 pt-10 lg:px-10 lg:pt-16">
      <div className="rounded-3xl border border-brand-charcoal/[0.06] bg-brand-cream/95 p-6 shadow-panel backdrop-blur lg:p-10">
        <header>
          <h1 className="text-[22px] font-normal tracking-[0.08em] text-brand-charcoal sm:text-[26px]">
            媒体资料
          </h1>
          <p className="mt-4 max-w-3xl text-[14px] font-light leading-[1.9] tracking-[0.04em] text-brand-charcoal/70">
            NIHPLOD 旎柏是源自摩纳哥的高端护肤品牌，2008 年由 TWK 朵科资本与 Dr. Stefan Rokem
            博士联合创立。品牌以脂质体技术（Dolphin-Skin）为核心，坚持「Less but
            better」的精简护肤理念，通过前沿科技与珍贵成分，为用户提供简单、高效的护肤体验。
          </p>
        </header>

        <section className="mt-10" aria-labelledby="press-facts">
          <SectionHeading id="press-facts">快速事实</SectionHeading>
          <dl className="mt-4 grid gap-x-8 gap-y-3 sm:grid-cols-2">
            {FACTS.map((fact) => (
              <div
                key={fact.label}
                className="flex items-baseline justify-between gap-4 border-b border-brand-charcoal/[0.06] py-2"
              >
                <dt className="shrink-0 text-[14px] font-light tracking-[0.04em] text-brand-charcoal/50">
                  {fact.label}
                </dt>
                <dd className="text-right text-[14px] font-light tracking-[0.04em] text-brand-charcoal/70">
                  {fact.value}
                </dd>
              </div>
            ))}
          </dl>
        </section>

        <section className="mt-10" aria-labelledby="press-science">
          <SectionHeading id="press-science">创始人与核心技术</SectionHeading>
          <div className="mt-4 space-y-4 text-[14px] font-light leading-[1.9] tracking-[0.04em] text-brand-charcoal/70">
            <p>
              Dr. Stefan Rokem 博士与 TWK 朵科资本于 2008 年在摩纳哥共同创立
              NIHPLOD，品牌注册及生产地位于法国。品牌将医药级脂质体技术应用于护肤，并与 NexStar
              联合实验室合作，围绕成分的稳定性、渗透性与控释能力进行配方设计。
            </p>
            <p>
              脂质体（Liposome）是由磷脂双分子层构成的微型囊泡，可包裹并保护活性成分，使其更稳定地到达皮肤表皮与真皮层并释放。相关技术可在世界知识产权组织
              PATENTSCOPE 检索（EP0272091、AU1991091780、US5817334）。
            </p>
            <p>
              更多信息请见{" "}
              <Link
                href="/technology"
                className="text-brand-primary underline decoration-brand-primary/40 underline-offset-2 transition-colors hover:decoration-brand-primary"
              >
                脂质体技术
              </Link>{" "}
              与{" "}
              <Link
                href="/about"
                className="text-brand-primary underline decoration-brand-primary/40 underline-offset-2 transition-colors hover:decoration-brand-primary"
              >
                品牌故事
              </Link>
              。
            </p>
          </div>
        </section>

        <section className="mt-10" aria-labelledby="press-awards">
          <SectionHeading id="press-awards">荣誉奖项</SectionHeading>
          <ul className="mt-4 space-y-2">
            {AWARD_TITLES.map((award) => (
              <li
                key={award}
                className="border-b border-brand-charcoal/[0.06] py-2 text-[14px] font-light leading-[1.9] tracking-[0.04em] text-brand-charcoal/70"
              >
                {award}
              </li>
            ))}
          </ul>
        </section>

        <section className="mt-10" aria-labelledby="press-assets">
          <SectionHeading id="press-assets">品牌资产下载</SectionHeading>
          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            {DOWNLOADS.map((asset) => (
              <a
                key={asset.href}
                href={asset.href}
                download
                className="rounded-xl border border-brand-charcoal/[0.08] bg-white/60 p-4 transition-colors hover:border-brand-charcoal/20 hover:bg-white"
              >
                <span className="block text-[14px] font-normal tracking-[0.04em] text-brand-charcoal">
                  {asset.label}
                </span>
                <span className="mt-1 block text-[13px] font-light leading-[1.9] tracking-[0.04em] text-brand-charcoal/50">
                  {asset.description}
                </span>
              </a>
            ))}
          </div>
          <p className="mt-4 text-[14px] font-light leading-[1.9] tracking-[0.04em] text-brand-charcoal/50">
            以上标识仅限用于对 NIHPLOD
            旎柏的新闻报道、评测与官方合作物料，请勿修改图形、比例或颜色。
          </p>
        </section>

        <section className="mt-10" aria-labelledby="press-contact">
          <SectionHeading id="press-contact">媒体联络</SectionHeading>
          <div className="mt-4 text-[14px] font-light leading-[1.9] tracking-[0.04em] text-brand-charcoal/70">
            <p>
              媒体采访、素材申请与品牌合作请联系：{" "}
              <a
                href="mailto:contact@nihplod.cn"
                className="text-brand-primary underline decoration-brand-primary/40 underline-offset-2 transition-colors hover:decoration-brand-primary"
              >
                contact@nihplod.cn
              </a>
            </p>
          </div>
          <div className="mt-6 flex flex-wrap gap-x-6 gap-y-2 text-[13px] font-light tracking-[0.04em]">
            <Link href="/journal" className="text-brand-charcoal/60 hover:text-brand-charcoal">
              品牌动态
            </Link>
            <Link href="/about" className="text-brand-charcoal/60 hover:text-brand-charcoal">
              品牌故事
            </Link>
            <Link href="/technology" className="text-brand-charcoal/60 hover:text-brand-charcoal">
              脂质体技术
            </Link>
            <Link href="/products" className="text-brand-charcoal/60 hover:text-brand-charcoal">
              产品系列
            </Link>
          </div>
        </section>
      </div>
    </div>
  );
}
