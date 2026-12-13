// @vitest-environment jsdom

import { Editor } from "@tiptap/core";
import Image from "@tiptap/extension-image";
import StarterKit from "@tiptap/starter-kit";
import { afterEach, describe, expect, it } from "vitest";
import {
  Figcaption,
  Figure,
  getActiveFigure,
  removeFigureCaption,
  wrapSelectedImageInFigure,
} from "../rich-text-figure";

interface EditorContext {
  editor: Editor;
  element: HTMLElement;
}

const contexts: EditorContext[] = [];

function createEditor(content: string): EditorContext {
  const element = document.createElement("div");
  document.body.appendChild(element);
  const editor = new Editor({
    element,
    extensions: [
      StarterKit,
      Image.configure({
        allowBase64: false,
      }),
      Figure,
      Figcaption,
    ],
    content,
  });
  const context = { editor, element };
  contexts.push(context);
  return context;
}

afterEach(() => {
  for (const { editor, element } of contexts) {
    editor.destroy();
    element.remove();
  }
  contexts.length = 0;
});

describe("rich-text-figure", () => {
  it("包裹选中的图片并在图注中放置光标，移除后还原为图片", () => {
    const { editor } = createEditor('<img src="/uploads/articles/a.webp" alt="图">');
    editor.commands.setNodeSelection(0);

    expect(wrapSelectedImageInFigure(editor)).toBe(true);
    expect(editor.getHTML()).toContain("<figure>");
    expect(editor.getHTML()).toContain("<figcaption></figcaption>");
    expect(getActiveFigure(editor)).toBeTruthy();
    expect(editor.state.selection.empty).toBe(true);
    expect(editor.state.selection.$from.parent.type.name).toBe("figcaption");

    expect(removeFigureCaption(editor)).toBe(true);
    expect(editor.getHTML()).not.toContain("<figure>");
    expect(editor.getHTML()).not.toContain("<figcaption>");
    expect(editor.getHTML()).toContain('src="/uploads/articles/a.webp"');
    expect(getActiveFigure(editor)).toBeUndefined();
  });

  it("非图片选区不会包裹 figure", () => {
    const { editor } = createEditor("<p>text</p>");
    editor.commands.setTextSelection(1);

    expect(wrapSelectedImageInFigure(editor)).toBe(false);
    expect(removeFigureCaption(editor)).toBe(false);
    expect(editor.getHTML()).not.toContain("<figure>");
  });
});
