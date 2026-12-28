import Image from "next/image";
import { cn } from "@/lib/utils";

interface AuthHeaderProps {
  variant: "pc" | "mobile";
  title: string;
  description?: string;
  context?: React.ReactNode;
  /** 移动端由顶部栏承载 Logo 时隐藏本组件内 Logo */
  hideLogo?: boolean;
}

export function AuthHeader({
  variant,
  title,
  description,
  context,
  hideLogo = false,
}: AuthHeaderProps) {
  const mobile = variant === "mobile";

  if (mobile) {
    return (
      <div className="mb-4 text-center">
        {!hideLogo && (
          <div className="flex justify-center">
            <Image
              src="/images/NIHPLOD-logo.svg"
              alt="NIHPLOD"
              width={120}
              height={30}
              sizes="120px"
              className="h-7 w-auto object-contain"
              priority
            />
          </div>
        )}
        <h1
          className={cn(
            "text-[20px] font-medium leading-[1.4] tracking-[0.01em] text-brand-charcoal",
            !hideLogo && "mt-4"
          )}
        >
          {title}
        </h1>
        {context && (
          <div className="mt-2.5 rounded-[14px] bg-brand-surface-warm/55 px-3.5 py-2.5 text-center text-[12.5px] font-light leading-[1.75] text-brand-ink-soft">
            {context}
          </div>
        )}
        {description && (
          <p className="mt-2 text-center text-[13px] font-light leading-[1.8] text-brand-ink-soft">
            {description}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="mb-10 text-center">
      <div className="flex justify-center">
        <Image
          src="/images/NIHPLOD-logo.svg"
          alt="NIHPLOD"
          width={180}
          height={52}
          className="h-[52px] w-auto object-contain"
          priority
        />
      </div>
      {context && (
        <div className="mx-auto mt-5 rounded-lg border border-brand-charcoal/10 bg-brand-charcoal/[0.025] px-4 py-3 text-sm leading-6 text-brand-charcoal/75">
          {context}
        </div>
      )}
      <h1 className="mt-5 text-[2rem] font-light tracking-[0.15em] text-brand-charcoal">{title}</h1>
      {description && (
        <p className="mx-auto mt-3 max-w-md text-sm leading-6 text-brand-charcoal/65">
          {description}
        </p>
      )}
    </div>
  );
}
