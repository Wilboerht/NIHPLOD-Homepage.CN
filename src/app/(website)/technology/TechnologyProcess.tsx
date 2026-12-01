import Image from "next/image";
import { Fragment } from "react";

const STEPS = [
  {
    title: "包裹",
    src: "/images/technology/membrane-encapsulation.webp",
    width: 243,
    height: 252,
    alt: "脂质体包裹活性成分示意",
  },
  {
    title: "渗透",
    src: "/images/technology/membrane-penetration.webp",
    width: 307,
    height: 196,
    alt: "脂质体渗透皮肤层次示意",
  },
  {
    title: "释放",
    src: "/images/technology/membrane-release-v2.webp",
    width: 286,
    height: 271,
    alt: "脂质体释放活性成分示意",
  },
];

function FlowArrow() {
  return (
    <svg
      viewBox="0 0 32 12"
      fill="none"
      className="h-3 w-8 text-brand-charcoal/40"
      aria-hidden="true"
    >
      <path
        d="M1 6h28M25 2l5 4-5 4"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function TechnologyProcess() {
  return (
    <div className="mt-6 rounded-2xl border border-brand-charcoal/[0.08] bg-white/35 p-1.5">
      <div className="rounded-[10px] border border-brand-charcoal/[0.05] bg-brand-beige/20 px-5 py-4 sm:px-10 sm:py-5">
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-[1fr_auto_1fr_auto_1fr] sm:items-start sm:gap-4">
          {STEPS.map((step, index) => (
            <Fragment key={step.title}>
              <div className="flex items-center gap-4 sm:flex-col sm:justify-center sm:gap-0 sm:text-center">
                <span className="flex h-14 shrink-0 items-center justify-center sm:h-[88px]">
                  <Image
                    src={step.src}
                    alt={step.alt}
                    width={step.width}
                    height={step.height}
                    sizes="(max-width: 640px) 90px, 140px"
                    className="h-full w-auto max-w-full object-contain"
                  />
                </span>
                <span className="text-[14px] font-normal tracking-[0.12em] text-brand-charcoal sm:mt-3">
                  {step.title}
                </span>
              </div>
              {index < STEPS.length - 1 && (
                <div
                  aria-hidden="true"
                  className="hidden items-center justify-center pt-[38px] sm:flex"
                >
                  <FlowArrow />
                </div>
              )}
            </Fragment>
          ))}
        </div>
      </div>
    </div>
  );
}
