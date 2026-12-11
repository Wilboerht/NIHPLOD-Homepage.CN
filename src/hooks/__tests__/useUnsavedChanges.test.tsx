// @vitest-environment jsdom

import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ToastProvider } from "@/components/ui/Toast";
import { ConfirmProvider } from "@/components/ui/ConfirmProvider";
import { useUnsavedChanges } from "@/hooks/useUnsavedChanges";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

function Consumer({ dirty }: { dirty: boolean }) {
  const { guard, confirmClose, guardClose } = useUnsavedChanges(dirty, "有未保存的修改");
  const [log, setLog] = useState<string[]>([]);
  return (
    <div>
      <button type="button" onClick={() => guard(() => setLog((prev) => [...prev, "guarded"]))}>
        guard
      </button>
      <button
        type="button"
        onClick={() =>
          void confirmClose().then((ok) =>
            setLog((prev) => [...prev, ok ? "close-ok" : "close-cancel"])
          )
        }
      >
        close
      </button>
      <button
        type="button"
        onClick={() => {
          const pending = guardClose(() => setLog((prev) => [...prev, "guard-close"]));
          setLog((prev) => [...prev, pending ? "guard-close-allowed" : "guard-close-blocked"]);
        }}
      >
        guard-close
      </button>
      <p data-testid="log">{log.join(",")}</p>
    </div>
  );
}

function renderConsumer(dirty: boolean) {
  return render(
    <ToastProvider>
      <ConfirmProvider>
        <Consumer dirty={dirty} />
      </ConfirmProvider>
    </ToastProvider>
  );
}

describe("useUnsavedChanges", () => {
  it("无未保存修改时 guard 立即执行", () => {
    renderConsumer(false);
    fireEvent.click(screen.getByRole("button", { name: "guard" }));
    expect(screen.getByTestId("log")).toHaveTextContent("guarded");
  });

  it("有未保存修改时 guard 先确认再执行", async () => {
    renderConsumer(true);
    fireEvent.click(screen.getByRole("button", { name: "guard" }));
    expect(await screen.findByRole("alertdialog", { name: "离开当前页面？" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "放弃修改" }));
    await waitFor(() => expect(screen.getByTestId("log")).toHaveTextContent("guarded"));
  });

  it("confirmClose 以确认结果 resolve", async () => {
    renderConsumer(true);
    fireEvent.click(screen.getByRole("button", { name: "close" }));
    fireEvent.click(await screen.findByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.getByTestId("log")).toHaveTextContent("close-cancel"));

    fireEvent.click(screen.getByRole("button", { name: "close" }));
    fireEvent.click(await screen.findByRole("button", { name: "放弃修改" }));
    await waitFor(() => expect(screen.getByTestId("log")).toHaveTextContent("close-ok"));
  });

  it("guardClose 在 dirty 时阻断并确认后执行", async () => {
    renderConsumer(true);
    fireEvent.click(screen.getByRole("button", { name: "guard-close" }));
    expect(screen.getByTestId("log")).toHaveTextContent("guard-close-blocked");
    fireEvent.click(await screen.findByRole("button", { name: "放弃修改" }));
    await waitFor(() => expect(screen.getByTestId("log")).toHaveTextContent("guard-close"));
  });

  it("浏览器后退时先确认，取消后留在当前页", async () => {
    renderConsumer(true);
    fireEvent.popState(window);
    expect(await screen.findByRole("alertdialog", { name: "离开当前页面？" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() =>
      expect(screen.queryByRole("alertdialog", { name: "离开当前页面？" })).not.toBeInTheDocument()
    );
  });
});
