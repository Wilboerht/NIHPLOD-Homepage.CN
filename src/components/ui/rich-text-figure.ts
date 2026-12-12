import { mergeAttributes, Node } from "@tiptap/core";

/**
 * 保留 <figure><img><figcaption> 结构的轻量节点扩展。
 * 编辑器没有单独的图注录入 UI，但必须避免打开含图注的旧文章后保存时
 * 把 figure/figcaption 压平成普通段落（与文章消毒白名单保持一致）。
 */
export const Figure = Node.create({
  name: "figure",
  group: "block",
  content: "block+",
  parseHTML() {
    return [{ tag: "figure" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["figure", mergeAttributes(HTMLAttributes), 0];
  },
});

export const Figcaption = Node.create({
  name: "figcaption",
  group: "block",
  content: "inline*",
  parseHTML() {
    return [{ tag: "figcaption" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["figcaption", mergeAttributes(HTMLAttributes), 0];
  },
});
