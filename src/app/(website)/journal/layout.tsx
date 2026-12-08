import type { ReactNode } from "react";
import { JournalShell } from "@/components/website/journal/JournalShell";
import { getJournalTopics } from "@/lib/articles";

export const revalidate = 60;

export default async function JournalLayout({ children }: { children: ReactNode }) {
  const topics = await getJournalTopics();
  const navTopics = topics
    .filter((topic) => topic.publishedCount > 0)
    .map((topic) => ({ title: topic.title, slug: topic.slug }));

  return <JournalShell topics={navTopics}>{children}</JournalShell>;
}
