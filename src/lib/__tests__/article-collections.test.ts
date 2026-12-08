import { describe, it, expect, vi, beforeEach } from "vitest";

const revalidateTag = vi.fn();
const revalidatePath = vi.fn();

vi.mock("next/cache", () => ({
  revalidateTag: (...args: unknown[]) => revalidateTag(...args),
  revalidatePath: (...args: unknown[]) => revalidatePath(...args),
}));

import { canCollectionBeIndexed, invalidateJournalCache } from "@/lib/article-collections";
import { JOURNAL_TOPIC_MIN_INDEXABLE_ARTICLES } from "@/config/journal";

describe("canCollectionBeIndexed", () => {
  const longDescription = "导语".repeat(30);

  it("必须开启索引、填写导语且达到最小文章数", () => {
    const min = JOURNAL_TOPIC_MIN_INDEXABLE_ARTICLES;
    expect(canCollectionBeIndexed({ indexable: true, description: longDescription }, min)).toBe(
      true
    );
    expect(canCollectionBeIndexed({ indexable: true, description: longDescription }, min - 1)).toBe(
      false
    );
    expect(
      canCollectionBeIndexed({ indexable: false, description: longDescription }, min + 1)
    ).toBe(false);
    expect(canCollectionBeIndexed({ indexable: true, description: "太短" }, min + 1)).toBe(false);
    expect(canCollectionBeIndexed({ indexable: true, description: null }, min + 1)).toBe(false);
  });
});

describe("invalidateJournalCache", () => {
  beforeEach(() => {
    revalidateTag.mockClear();
    revalidatePath.mockClear();
  });

  it("失效 JOURNAL_TAG、列表、专题、文章与 sitemap", () => {
    invalidateJournalCache({
      articleSlugs: ["new-slug", "old-slug"],
      topicSlugs: ["barrier-repair"],
    });

    expect(revalidateTag).toHaveBeenCalledWith("journal", { expire: 0 });
    expect(revalidateTag).toHaveBeenCalledWith("llms-docs", { expire: 0 });
    expect(revalidatePath).toHaveBeenCalledWith("/journal");
    expect(revalidatePath).toHaveBeenCalledWith("/sitemap.xml");
    expect(revalidatePath).toHaveBeenCalledWith("/journal/new-slug");
    expect(revalidatePath).toHaveBeenCalledWith("/journal/old-slug");
    expect(revalidatePath).toHaveBeenCalledWith("/journal/topics/barrier-repair");
  });

  it("空 slug 不会生成根路径失效", () => {
    invalidateJournalCache({ articleSlugs: [""], topicSlugs: [""] });
    expect(revalidatePath).not.toHaveBeenCalledWith("/journal/");
    expect(revalidatePath).not.toHaveBeenCalledWith("/journal/topics/");
  });
});
