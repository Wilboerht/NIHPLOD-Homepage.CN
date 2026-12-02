"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { SegmentedControl } from "./SegmentedControl";

export function MessagesSourceTabs({
  showMain,
  showBa,
}: {
  showMain: boolean;
  showBa: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const source = showMain && searchParams.get("source") !== "ba" ? "main" : "ba";

  if (!showMain || !showBa) return null;

  const switchTo = (next: "main" | "ba") => {
    if (next === source) return;
    router.push(next === "ba" ? `${pathname}?source=ba` : pathname, { scroll: false });
  };

  return (
    <SegmentedControl
      ariaLabel="留言来源"
      value={source}
      onChange={(next) => switchTo(next)}
      options={[
        { value: "main", label: "主站留言" },
        { value: "ba", label: "BA 举报" },
      ]}
    />
  );
}
