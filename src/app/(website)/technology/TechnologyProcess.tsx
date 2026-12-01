import { Fragment } from "react";

const STEPS = ["包裹", "渗透", "释放"];

function EncapsulationIcon() {
  return (
    <svg viewBox="0 0 96 96" fill="none" className="h-full w-full" aria-hidden="true">
      <circle cx="48" cy="48" r="30" stroke="currentColor" strokeOpacity="0.55" strokeWidth="1.4" />
      <circle cx="48" cy="48" r="24" stroke="currentColor" strokeOpacity="0.3" strokeWidth="1.1" />
      <circle cx="38" cy="41" r="2.8" fill="#B8A47B" />
      <circle cx="54" cy="37" r="2.1" fill="#B8A47B" />
      <circle cx="52" cy="52" r="2.4" fill="#B8A47B" />
      <circle cx="40" cy="56" r="1.8" fill="#B8A47B" />
      <circle cx="60" cy="49" r="1.6" fill="#B8A47B" />
    </svg>
  );
}

function PenetrationIcon() {
  return (
    <svg viewBox="0 0 96 96" fill="none" className="h-full w-full" aria-hidden="true">
      <path d="M12 36H84" stroke="currentColor" strokeOpacity="0.22" strokeWidth="1" />
      <path d="M12 52H84" stroke="currentColor" strokeOpacity="0.22" strokeWidth="1" />
      <path d="M12 68H84" stroke="currentColor" strokeOpacity="0.22" strokeWidth="1" />
      <circle
        cx="40"
        cy="28"
        r="10"
        fill="#FFFDF9"
        stroke="currentColor"
        strokeOpacity="0.6"
        strokeWidth="1.4"
      />
      <circle cx="40" cy="28" r="7" stroke="currentColor" strokeOpacity="0.3" strokeWidth="1.1" />
      <path
        d="M40 39V67"
        stroke="currentColor"
        strokeOpacity="0.35"
        strokeWidth="1"
        strokeDasharray="2 4"
      />
      <path
        d="M35 62l5 6 5-6"
        stroke="currentColor"
        strokeOpacity="0.5"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="40" cy="52" r="2.4" fill="#B8A47B" />
      <circle cx="31" cy="62" r="1.8" fill="#B8A47B" />
      <circle cx="49" cy="60" r="1.6" fill="#B8A47B" />
    </svg>
  );
}

function ReleaseIcon() {
  return (
    <svg viewBox="0 0 96 96" fill="none" className="h-full w-full" aria-hidden="true">
      <circle
        cx="48"
        cy="26"
        r="13"
        fill="#FFFDF9"
        stroke="currentColor"
        strokeOpacity="0.6"
        strokeWidth="1.4"
      />
      <circle cx="48" cy="26" r="9" stroke="currentColor" strokeOpacity="0.3" strokeWidth="1.1" />
      <path
        d="M40 35l4 9M56 35l-4 9M48 41v7"
        stroke="currentColor"
        strokeOpacity="0.35"
        strokeWidth="1"
        strokeLinecap="round"
      />
      <path d="M12 70H84" stroke="currentColor" strokeOpacity="0.22" strokeWidth="1" />
      <circle cx="40" cy="58" r="2.6" fill="#B8A47B" />
      <circle cx="52" cy="63" r="2.2" fill="#B8A47B" />
      <circle cx="60" cy="55" r="1.9" fill="#B8A47B" />
      <circle cx="47" cy="66" r="1.6" fill="#B8A47B" />
      <circle cx="36" cy="65" r="1.4" fill="#B8A47B" />
    </svg>
  );
}

const ICONS = [EncapsulationIcon, PenetrationIcon, ReleaseIcon];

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
    <div className="mt-6 rounded-xl border border-brand-charcoal/[0.07] bg-brand-beige/20 px-5 py-6 sm:px-10 sm:py-7">
      <div className="grid grid-cols-1 gap-5 sm:grid-cols-[1fr_auto_1fr_auto_1fr] sm:items-start sm:gap-4">
        {STEPS.map((step, index) => {
          const Icon = ICONS[index];
          return (
            <Fragment key={step}>
              <div className="flex items-center gap-4 sm:flex-col sm:justify-center sm:gap-0 sm:text-center">
                <span className="flex h-14 w-14 shrink-0 items-center justify-center text-brand-charcoal sm:h-20 sm:w-20">
                  <Icon />
                </span>
                <span className="text-[14px] font-normal tracking-[0.12em] text-brand-charcoal sm:mt-4">
                  {step}
                </span>
              </div>
              {index < STEPS.length - 1 && (
                <div
                  aria-hidden="true"
                  className="hidden items-center justify-center pt-[34px] sm:flex"
                >
                  <FlowArrow />
                </div>
              )}
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}
