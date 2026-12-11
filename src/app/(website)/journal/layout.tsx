import type { ReactNode } from "react";
import { JournalShell } from "@/components/website/journal/JournalShell";

export default function JournalLayout({ children }: { children: ReactNode }) {
  return <JournalShell>{children}</JournalShell>;
}
