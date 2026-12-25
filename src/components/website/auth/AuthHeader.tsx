import Image from "next/image";
import { cn } from "@/lib/utils";

interface AuthHeaderProps {
  variant: "pc" | "mobile";
  title: string;
  description?: string;
  context?: React.ReactNode;
}

export function AuthHeader({ variant, title, description, context }: AuthHeaderProps) {
  const mobile = variant === "mobile";

  if (mobile) {
    return (
      <div className="mb-5 text-center">
        <div className="flex justify-center">
          <Image
            src="/images/NIHPLOD-logo.svg"
            alt="NIHPLOD"
            width={96}
            height={27}
            className="h-[27px] w-auto object-contain"
            priority
          />
        </div>
        <h1 className="mt-4 text-[22px] font-light leading-tight tracking-[0.12em] text-brand-charcoal">
          {title}
        </h1>
        {context && (
          <div className="mx-auto mt-2.5 max-w-[300px] text-[13px] font-light leading-5 text-brand-charcoal/55">
            {context}
          </div>
        )}
        {description && (
          <p className="mx-auto mt-2 max-w-[320px] text-[13px] leading-5 text-brand-charcoal/55">
            {description}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className={cn("text-center", "mb-10")}>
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
