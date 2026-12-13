import { findParentNode, mergeAttributes, Node, type Editor } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";

/**
 * 保留 <figure><img><figcaption> 结构的轻量节点扩展。
 * 编辑器通过工具栏提供添加/移除图注命令，避免打开含图注的旧文章后保存时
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

/** 当前选区所在的 figure 节点（若有） */
export function getActiveFigure(editor: Editor) {
  return findParentNode((node) => node.type.name === "figure")(editor.state.selection);
}

/** 把当前选中的图片包进 figure，并在 figcaption 中放置光标 */
export function wrapSelectedImageInFigure(editor: Editor): boolean {
  const { state, view } = editor;
  const { selection } = state;

  if (!(selection instanceof NodeSelection) || selection.node.type.name !== "image") return false;
  // 已在 figure 内的图片不再重复包裹，避免嵌套
  if (getActiveFigure(editor)) return false;

  const figureType = state.schema.nodes.figure;
  const figcaptionType = state.schema.nodes.figcaption;
  if (!figureType || !figcaptionType) return false;

  const image = selection.node;
  const figure = figureType.create(null, [image, figcaptionType.create()]);
  const transaction = state.tr.replaceSelectionWith(figure);
  // figure 内容起点 → 图片节点之后 → figcaption 内第一个位置
  const captionPos = selection.from + 1 + image.nodeSize + 1;
  transaction.setSelection(TextSelection.create(transaction.doc, captionPos));
  view.dispatch(transaction);
  view.focus();
  return true;
}

/** 移除 figure 中的图注；若 figure 只有图片+图注，则还原为普通图片 */
export function removeFigureCaption(editor: Editor): boolean {
  const { state, view } = editor;
  const activeFigure = getActiveFigure(editor);
  if (!activeFigure) return false;

  const { node, pos } = activeFigure;
  let captionOffset = -1;
  for (let index = 0; index < node.childCount; index += 1) {
    if (node.child(index).type.name === "figcaption") {
      captionOffset = index;
      break;
    }
  }
  if (captionOffset < 0) return false;
  const captionNode = node.child(captionOffset);

  const image = node.firstChild;
  if (node.childCount === 2 && image?.type.name === "image") {
    const transaction = state.tr.replaceWith(pos, pos + node.nodeSize, image);
    transaction.setSelection(NodeSelection.create(transaction.doc, pos));
    view.dispatch(transaction);
  } else {
    const captionPos = pos + 1 + captionOffset;
    const transaction = state.tr.delete(captionPos, captionPos + captionNode.nodeSize);
    view.dispatch(transaction);
  }
  view.focus();
  return true;
}
