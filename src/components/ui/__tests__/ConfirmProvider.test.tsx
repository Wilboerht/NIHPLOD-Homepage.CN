// @vitest-environment jsdom

import { useState } from "react";
import { describe, expect, it } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ToastProvider } from "@/components/ui/Toast";
import { ConfirmProvider, useConfirmDialog } from "@/components/ui/ConfirmProvider";

function Consumer() {
  const confirm = useConfirmDialog();
  const [result, setResult] = useState<string>("idle");

  return (
    <button
      type="button"
      onClick={() => {
        void confirm({
          title: "离开当前页面？",
          description: "有未保存的修改",
          confirmText: "放弃修改",
        }).then((ok) => setResult(ok ? "confirmed" : "cancelled"));
      }}
    >
      {result}
    </button>
  );
}

describe("ConfirmProvider", () => {
  it("确认后 resolve true，取消后 resolve false", async () => {
    render(
      <ToastProvider>
        <ConfirmProvider>
          <Consumer />
        </ConfirmProvider>
      </ToastProvider>
    );

    fireEvent.click(screen.getByRole("button", { name: "idle" }));
    expect(await screen.findByRole("alertdialog", { name: "离开当前页面？" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "放弃修改" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "confirmed" })).toBeInTheDocument()
    );

    fireEvent.click(screen.getByRole("button", { name: "confirmed" }));
    fireEvent.click(await screen.findByRole("button", { name: "取消" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "cancelled" })).toBeInTheDocument()
    );
  });
});
