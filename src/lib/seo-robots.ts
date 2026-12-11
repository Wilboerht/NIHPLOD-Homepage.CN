import type { Metadata } from "next";

/**
 * 页面级 robots 会整体覆盖根布局的 robots（Next metadata 为浅合并），
 * 因此所有需要索引的页面都要显式带上 googleBot 配置，避免丢失大图预览等权限。
 */
export const INDEXABLE_ROBOTS: Metadata["robots"] = {
  index: true,
  follow: true,
  googleBot: {
    index: true,
    follow: true,
    "max-video-preview": -1,
    "max-image-preview": "large",
    "max-snippet": -1,
  },
};

export const NOINDEX_FOLLOW_ROBOTS: Metadata["robots"] = {
  index: false,
  follow: true,
};
