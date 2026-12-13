// @vitest-environment jsdom

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { sanitizeArticleHtml } from "@/lib/html-sanitize";
import { RichTextEditor } from "../RichTextEditor";

vi.mock("@tiptap/react/menus", () => ({
  BubbleMenu: () => null,
}));

// jsdom 未实现这些布局 API，ProseMirror 的选区滚动会用到
const zeroRect = {
  x: 0,
  y: 0,
  top: 0,
  left: 0,
  right: 0,
  bottom: 0,
  width: 0,
  height: 0,
  toJSON: () => ({}),
} as DOMRect;
const emptyRectList = {
  length: 0,
  item: () => null,
  [Symbol.iterator]: [][Symbol.iterator],
} as unknown as DOMRectList;

if (!(Node.prototype as unknown as { getClientRects?: unknown }).getClientRects) {
  (Node.prototype as unknown as { getClientRects: () => DOMRectList }).getClientRects = () =>
    emptyRectList;
}
if (!(Node.prototype as unknown as { getBoundingClientRect?: unknown }).getBoundingClientRect) {
  (Node.prototype as unknown as { getBoundingClientRect: () => DOMRect }).getBoundingClientRect =
    () => zeroRect;
}
if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {};
}
if (!(Range.prototype as unknown as { getClientRects?: unknown }).getClientRects) {
  (Range.prototype as unknown as { getClientRects: () => DOMRectList }).getClientRects = () =>
    emptyRectList;
}
if (!(Range.prototype as unknown as { getBoundingClientRect?: unknown }).getBoundingClientRect) {
  (Range.prototype as unknown as { getBoundingClientRect: () => DOMRect }).getBoundingClientRect =
    () => zeroRect;
}

function renderEditor(props?: Partial<React.ComponentProps<typeof RichTextEditor>>) {
  const onChange = vi.fn();
  const renderResult = render(
    <RichTextEditor value="<p>正文</p>" onChange={onChange} {...props} />
  );
  return { onChange, ...renderResult };
}

describe("RichTextEditor", () => {
  it("初始挂载不会把规范化结果回写为变更（图片属性不再触发脏值）", async () => {
    const content =
      '<p>正文</p><p><img src="/uploads/articles/a.webp" alt="图" loading="lazy" decoding="async"></p>';
    const onChange = vi.fn();

    render(<RichTextEditor value={content} onChange={onChange} enableImages />);

    const editorRoot = await screen.findByRole("textbox");
    expect(editorRoot.className).toContain("rich-text-content");
    await waitFor(() => expect(onChange).not.toHaveBeenCalled());
  });

  it("外部 value 变化时同步内容但不触发 onChange", async () => {
    const onChange = vi.fn();
    const { rerender } = render(<RichTextEditor value="<p>旧内容</p>" onChange={onChange} />);

    await screen.findByRole("textbox");
    rerender(<RichTextEditor value="<p>新内容</p>" onChange={onChange} />);

    await waitFor(() => {
      expect(screen.getByRole("textbox").innerHTML).toContain("新内容");
    });
    expect(onChange).not.toHaveBeenCalled();
  });

  it("列表按钮生成 ul/ol 并同步按下态", async () => {
    const { onChange } = renderEditor({ value: "<p>第一项</p><p>第二项</p>" });
    const editorRoot = await screen.findByRole("textbox");

    fireEvent.click(screen.getByRole("button", { name: "无序列表" }));
    await waitFor(() => expect(editorRoot.querySelector("ul")).toBeTruthy());
    expect(editorRoot.querySelector("ol")).toBeNull();
    expect(onChange).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "无序列表" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );

    fireEvent.click(screen.getByRole("button", { name: "有序列表" }));
    await waitFor(() => expect(editorRoot.querySelector("ol")).toBeTruthy());
    expect(editorRoot.querySelector("ul")).toBeNull();
  });

  it("Link 扩展只注册一次，点击链接不会打开新窗口", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const open = vi.spyOn(window, "open").mockImplementation(() => null);

    const { unmount } = renderEditor({
      value: '<p><a href="https://example.com">链接</a></p>',
    });
    const editorRoot = await screen.findByRole("textbox");
    const anchor = editorRoot.querySelector("a");
    expect(anchor).toBeTruthy();

    fireEvent.click(anchor!);

    expect(open).not.toHaveBeenCalled();
    const warningText = warn.mock.calls.map((call) => call.join(" ")).join(" ");
    expect(warningText).not.toContain("Duplicate extension names");

    unmount();
    warn.mockRestore();
    open.mockRestore();
  });

  it("图片上传后通过内联输入填写替代文本再插入", async () => {
    const onImageUpload = vi.fn().mockResolvedValue("/uploads/articles/new.webp");
    const onUploadingChange = vi.fn();
    const { onChange } = renderEditor({
      value: "<p>正文</p>",
      enableImages: true,
      onImageUpload,
      onImageUploadingChange: onUploadingChange,
    });
    const editorRoot = await screen.findByRole("textbox");

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(["image"], "a.png", { type: "image/png" });
    fireEvent.change(fileInput, { target: { files: [file] } });

    await waitFor(() => expect(onImageUpload).toHaveBeenCalledWith(file));
    const altInput = await screen.findByLabelText("图片替代文本（可留空）");
    expect(onUploadingChange).toHaveBeenCalledWith(true);

    fireEvent.change(altInput, { target: { value: "产品图" } });
    fireEvent.click(screen.getByRole("button", { name: "插入" }));

    await waitFor(() => expect(editorRoot.querySelector("img")).toBeTruthy());
    expect(editorRoot.querySelector("img")?.getAttribute("alt")).toBe("产品图");
    expect(onUploadingChange).toHaveBeenLastCalledWith(false);
    const html = onChange.mock.calls.at(-1)?.[0] as string;
    expect(html).toContain('alt="产品图"');
  });

  it("选中图片后可添加与移除图注", async () => {
    renderEditor({
      value: '<img src="/uploads/articles/a.webp" alt="图">',
      enableImages: true,
    });
    const editorRoot = await screen.findByRole("textbox");
    const image = editorRoot.querySelector("img");
    expect(image).toBeTruthy();

    fireEvent.click(image!);

    const addCaption = await screen.findByRole("button", { name: "添加图注" });
    fireEvent.click(addCaption);
    await waitFor(() => expect(editorRoot.querySelector("figure")).toBeTruthy());
    expect(editorRoot.querySelector("figcaption")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "移除图注" }));
    await waitFor(() => expect(editorRoot.querySelector("figure")).toBeNull());
    expect(editorRoot.querySelector("img")).toBeTruthy();
  });

  it("链接弹层支持点击外部与 Esc 关闭", async () => {
    renderEditor({ value: "<p>正文</p>" });
    await screen.findByRole("textbox");

    fireEvent.click(screen.getByRole("button", { name: "添加链接" }));
    expect(await screen.findByLabelText("链接地址")).toBeInTheDocument();

    act(() => {
      document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
    await waitFor(() => expect(screen.queryByLabelText("链接地址")).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: "添加链接" }));
    expect(await screen.findByLabelText("链接地址")).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByLabelText("链接地址")).toBeNull());
  });

  it("工具栏隐藏的标题级别仍保留已有内容", async () => {
    renderEditor({ value: "<p>正文</p><h4>四级标题</h4>" });
    const editorRoot = await screen.findByRole("textbox");

    await waitFor(() => expect(editorRoot.querySelector("h4")).toBeTruthy());
    expect(editorRoot.querySelector("h4")?.textContent).toBe("四级标题");
    expect(screen.queryByRole("button", { name: "四级标题" })).toBeNull();
  });

  it("保留已有 figure/figcaption 图注结构", async () => {
    const { onChange } = renderEditor({
      value:
        '<p>正文</p><figure><img src="/uploads/articles/a.webp" alt="图"><figcaption>图注</figcaption></figure>',
      enableImages: true,
      enableTables: true,
    });
    const editorRoot = await screen.findByRole("textbox");

    await waitFor(() => expect(editorRoot.querySelector("figure")).toBeTruthy());
    expect(editorRoot.querySelector("figcaption")?.textContent).toBe("图注");

    fireEvent.click(screen.getByRole("button", { name: "插入表格（3×3）" }));
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    const html = onChange.mock.calls.at(-1)?.[0] as string;
    expect(html).toContain("<figure>");
    expect(html).toContain("<figcaption>图注</figcaption>");
    const sanitized = sanitizeArticleHtml(html);
    expect(sanitized).toContain("<figure>");
    expect(sanitized).toContain("<figcaption>图注</figcaption>");
  });

  it("启用表格后可解析已有表格内容且不丢失结构", async () => {
    const onChange = vi.fn();
    render(
      <RichTextEditor
        value="<table><tbody><tr><th>A</th></tr><tr><td>1</td></tr></tbody></table>"
        onChange={onChange}
        enableTables
      />
    );

    const editorRoot = await screen.findByRole("textbox");
    await waitFor(() => expect(editorRoot.querySelector("table")).toBeTruthy());
    expect(editorRoot.querySelectorAll("th").length).toBe(1);
    expect(editorRoot.querySelectorAll("td").length).toBe(1);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("启用表格后可插入 3×3 表格并输出 table 结构", async () => {
    const { onChange } = renderEditor({ value: "<p>正文</p>", enableTables: true });
    const editorRoot = await screen.findByRole("textbox");

    fireEvent.click(screen.getByRole("button", { name: "插入表格（3×3）" }));

    await waitFor(() => expect(editorRoot.querySelector("table")).toBeTruthy());
    // 处于表格内时不再展示“插入表格”，避免嵌套表格
    expect(screen.queryByRole("button", { name: "插入表格（3×3）" })).toBeNull();
    expect(screen.getByRole("button", { name: "在下方插入行" })).toBeInTheDocument();
    const html = onChange.mock.calls.at(-1)?.[0] as string;
    expect(html).toContain("<table");
    expect(html).toContain("<th");
    // 服务端消毒后表格结构仍需保留，避免编辑保存即丢表格
    const sanitized = sanitizeArticleHtml(html);
    expect(sanitized).toContain("<table>");
    expect(sanitized).toContain("<th");
    expect(sanitized).toContain("<td");
  });
});
