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

  return (
    <div className={cn("text-center", mobile ? "mb-4" : "mb-10")}>
      <div className="flex justify-center">
        <Image
          src="/images/NIHPLOD-logo.svg"
          alt="NIHPLOD"
          width={mobile ? 110 : 180}
          height={mobile ? 31 : 52}
          className={cn("w-auto object-contain", mobile ? "h-[31px]" : "h-[52px]")}
          priority
        />
      </div>
      {context && (
        <div className="mx-auto mt-5 rounded-lg border border-brand-charcoal/10 bg-brand-charcoal/[0.025] px-4 py-3 text-sm leading-6 text-brand-charcoal/75">
          {context}
        </div>
      )}
      <h1
        className={cn(
          "font-light tracking-[0.15em] text-brand-charcoal",
          mobile ? "mt-4 text-2xl" : "mt-5 text-[2rem]"
        )}
      >
        {title}
      </h1>
      {description && (
        <p className="mx-auto mt-3 max-w-md text-sm leading-6 text-brand-charcoal/65">
          {description}
        </p>
      )}
    </div>
  );
}
