"use client";

import { useEffect, useRef, useState } from "react";
import { Paperclip, Send, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { Switch } from "@/components/ui/Switch";
import dynamic from "next/dynamic";
import { useToast } from "@/components/ui/Toast";
import { deferInEffect } from "@/hooks/deferInEffect";
import { apiPatch, apiPost } from "@/lib/api-client";
import type { EmailAccountSummary, EmailStepUpRunner } from "./types";

export interface ComposeInitial {
  draftId?: string;
  accountId?: string;
  to?: string;
  cc?: string;
  bcc?: string;
  subject?: string;
  bodyHtml?: string;
  addSignature?: boolean;
  draftAttachments?: {
    id: string;
    filename: string;
    contentType: string;
    sizeBytes: number;
  }[];
  inReplyToId?: string;
}

interface ComposeDialogProps {
  open: boolean;
  onClose: () => void;
  accounts: EmailAccountSummary[];
  defaultAccountId?: string;
  initial?: ComposeInitial;
  onSent: () => void;
  withStepUp?: EmailStepUpRunner;
}

const RichTextEditor = dynamic(
  () => import("@/components/ui/RichTextEditor").then((module) => module.RichTextEditor),
  { ssr: false }
);

const MAX_ATTACHMENTS = 10;
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const MAX_TOTAL_BYTES = 25 * 1024 * 1024;

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function htmlToPlainText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/[ \t]+/g, " ")
    .trim();
}

function splitAddressList(value: string): string[] {
  return value
    .split(/[,;，；\s]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function ComposeDialog({
  open,
  onClose,
  accounts,
  defaultAccountId,
  initial,
  onSent,
  withStepUp = async (action) => action(),
}: ComposeDialogProps) {
  const toast = useToast();
  const enabledAccounts = accounts.filter((account) => account.isEnabled);
  const [accountId, setAccountId] = useState("");
  const [to, setTo] = useState("");
  const [cc, setCc] = useState("");
  const [bcc, setBcc] = useState("");
  const [subject, setSubject] = useState("");
  const [bodyHtml, setBodyHtml] = useState("<p></p>");
  const [addSignature, setAddSignature] = useState(true);
  const [attachments, setAttachments] = useState<File[]>([]);
  const [sending, setSending] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [draftId, setDraftId] = useState<string | null>(null);
  const [loadingDraftAttachments, setLoadingDraftAttachments] = useState(false);
  const [draftAttachmentError, setDraftAttachmentError] = useState(false);
  const [autoSaveState, setAutoSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [attachmentsDirty, setAttachmentsDirty] = useState(false);
  const lastSavedRef = useRef<string | null>(null);
  const draftIdRef = useRef<string | null>(null);
  const saveChainRef = useRef<Promise<void>>(Promise.resolve());
  const [showCc, setShowCc] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const propsRef = useRef({ accounts, initial, defaultAccountId });

  useEffect(() => {
    propsRef.current = { accounts, initial, defaultAccountId };
  }, [accounts, initial, defaultAccountId]);

  useEffect(() => {
    if (!open) return;
    deferInEffect(() => {
      const {
        accounts: accountList,
        initial: seed,
        defaultAccountId: preferredId,
      } = propsRef.current;
      const usable = accountList.filter((account) => account.isEnabled);
      const fallback =
        seed?.accountId ||
        preferredId ||
        usable.find((account) => account.isDefaultSender)?.id ||
        usable[0]?.id ||
        "";
      setAccountId(fallback);
      setTo(seed?.to ?? "");
      setSubject(seed?.subject ?? "");
      setBodyHtml(seed?.bodyHtml ?? "<p></p>");
      setCc(seed?.cc ?? "");
      setBcc(seed?.bcc ?? "");
      setAddSignature(seed?.addSignature ?? true);
      setShowCc(Boolean(seed?.cc || seed?.bcc));
      draftIdRef.current = seed?.draftId ?? null;
      saveChainRef.current = Promise.resolve();
      setDraftId(seed?.draftId ?? null);
      const draftAttachments = seed?.draftAttachments ?? [];
      setAttachments([]);
      setDraftAttachmentError(false);
      setAutoSaveState("idle");
      setAttachmentsDirty(false);
      lastSavedRef.current = null;
      setLoadingDraftAttachments(draftAttachments.length > 0);
      if (seed?.draftId && draftAttachments.length > 0) {
        void Promise.all(
          draftAttachments.map(async (attachment) => {
            const response = await fetch(
              `/api/admin/email/drafts/${seed.draftId}/attachments/${attachment.id}`,
              { credentials: "include" }
            );
            if (!response.ok) throw new Error("附件加载失败");
            const blob = await response.blob();
            return new File([blob], attachment.filename, { type: attachment.contentType });
          })
        )
          .then((files) => setAttachments(files))
          .catch(() => {
            setDraftAttachmentError(true);
            toast.error("部分草稿附件加载失败");
          })
          .finally(() => setLoadingDraftAttachments(false));
      }
    });
  }, [open, toast]);

  const selectedAccount = enabledAccounts.find((account) => account.id === accountId);

  useEffect(() => {
    if (
      !open ||
      !selectedAccount ||
      sending ||
      savingDraft ||
      loadingDraftAttachments ||
      draftAttachmentError
    ) {
      return;
    }
    const payload = {
      accountId: selectedAccount.id,
      to: splitAddressList(to),
      cc: splitAddressList(cc),
      bcc: splitAddressList(bcc),
      subject,
      text: htmlToPlainText(bodyHtml),
      html: bodyHtml,
      addSignature,
      inReplyToId: initial?.inReplyToId ?? null,
    };
    if (!draftId && attachments.length > 0) return;
    const hasContent =
      payload.text.trim().length > 0 ||
      Boolean(draftId && (payload.to.length > 0 || payload.subject.trim().length > 0));
    if (!hasContent) return;
    const serialized = JSON.stringify(payload);
    if (serialized === lastSavedRef.current) return;

    const timer = window.setTimeout(() => {
      const run = async () => {
        setAutoSaveState("saving");
        try {
          const currentDraftId = draftIdRef.current;
          if (currentDraftId) {
            await apiPatch(`/api/admin/email/drafts/${currentDraftId}`, payload);
          } else {
            const result = await apiPost<{ draft: { id: string } }>(
              "/api/admin/email/drafts",
              payload
            );
            draftIdRef.current = result.draft.id;
            setDraftId(result.draft.id);
          }
          lastSavedRef.current = serialized;
          setAutoSaveState("saved");
        } catch {
          setAutoSaveState("error");
        }
      };
      // 串行化自动保存请求，避免网络乱序导致旧内容覆盖新内容。
      saveChainRef.current = saveChainRef.current.then(run, run);
    }, 2500);

    return () => window.clearTimeout(timer);
  }, [
    open,
    selectedAccount,
    to,
    cc,
    bcc,
    subject,
    bodyHtml,
    addSignature,
    sending,
    savingDraft,
    loadingDraftAttachments,
    draftAttachmentError,
    draftId,
    attachments.length,
    initial?.inReplyToId,
  ]);

  const addFiles = (files: FileList | null) => {
    if (!files) return;
    const next = [...attachments];
    for (const file of Array.from(files)) {
      if (next.length >= MAX_ATTACHMENTS) {
        toast.error(`最多添加 ${MAX_ATTACHMENTS} 个附件`);
        break;
      }
      if (file.size > MAX_ATTACHMENT_BYTES) {
        toast.error(`附件 ${file.name} 超过 10MB`);
        continue;
      }
      const total = next.reduce((sum, item) => sum + item.size, 0) + file.size;
      if (total > MAX_TOTAL_BYTES) {
        toast.error("附件总大小不能超过 25MB");
        break;
      }
      next.push(file);
    }
    setAttachments(next);
    if (next.length !== attachments.length) setAttachmentsDirty(true);
    if (fileRef.current) fileRef.current.value = "";
  };

  const saveDraft = async () => {
    if (savingDraft || sending || loadingDraftAttachments || draftAttachmentError) return;
    if (!selectedAccount) {
      toast.error("请选择发件邮箱");
      return;
    }
    const plainText = htmlToPlainText(bodyHtml);
    const payload = {
      accountId: selectedAccount.id,
      to: splitAddressList(to),
      cc: splitAddressList(cc),
      bcc: splitAddressList(bcc),
      subject,
      text: plainText,
      html: bodyHtml,
      addSignature,
      inReplyToId: initial?.inReplyToId ?? null,
    };

    setSavingDraft(true);
    try {
      let nextDraftId = draftId;
      if (draftId) {
        const result = await apiPatch<{ draft: { id: string } }>(
          `/api/admin/email/drafts/${draftId}`,
          payload
        );
        nextDraftId = result.draft.id;
        draftIdRef.current = result.draft.id;
        setDraftId(result.draft.id);
      } else {
        const result = await apiPost<{ draft: { id: string } }>("/api/admin/email/drafts", payload);
        nextDraftId = result.draft.id;
        draftIdRef.current = result.draft.id;
        setDraftId(result.draft.id);
      }

      if (nextDraftId && (draftId || attachments.length > 0)) {
        const form = new FormData();
        for (const file of attachments) form.append("attachments", file);
        await apiPost(`/api/admin/email/drafts/${nextDraftId}/attachments`, form, {
          timeoutMs: 120000,
        });
      }
      lastSavedRef.current = JSON.stringify(payload);
      setAutoSaveState("saved");
      setAttachmentsDirty(false);
      toast.success("草稿已保存");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "草稿保存失败");
    } finally {
      setSavingDraft(false);
    }
  };

  const submit = async () => {
    if (sending || savingDraft || loadingDraftAttachments || draftAttachmentError) return;
    if (!selectedAccount) {
      toast.error("请选择发件邮箱");
      return;
    }
    if (!to.trim()) {
      toast.error("请填写收件人");
      return;
    }
    if (!subject.trim()) {
      toast.error("请填写邮件主题");
      return;
    }
    const plainText = htmlToPlainText(bodyHtml);

    if (!plainText) {
      toast.error("请填写邮件内容");
      return;
    }

    const form = new FormData();
    form.set("accountId", selectedAccount.id);
    form.set("to", to);
    form.set("cc", cc);
    form.set("bcc", bcc);
    form.set("subject", subject);
    form.set("text", plainText);
    form.set("html", bodyHtml);
    form.set("addSignature", addSignature ? "1" : "0");
    if (initial?.inReplyToId) form.set("inReplyToId", initial.inReplyToId);
    const currentDraftId = draftIdRef.current;
    if (currentDraftId) form.set("draftId", currentDraftId);
    for (const file of attachments) form.append("attachments", file);

    setSending(true);
    try {
      const result = await withStepUp(() =>
        apiPost<{ queued?: boolean; jobId?: string }>("/api/admin/email/send", form, {
          timeoutMs: 120000,
        })
      );
      if (result === null) return;
      if (result?.queued) {
        toast.success("邮件已加入发送队列，完成后会出现在已发送");
      } else {
        toast.success("邮件已发送");
      }
      onSent();
      onClose();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "发送失败");
    } finally {
      setSending(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={initial?.inReplyToId ? "回复邮件" : "写邮件"}
      size="lg"
      mobileFullScreen
      closeGuard={() => {
        if (sending) return false;
        return true;
      }}
      footer={
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              leftIcon={<Paperclip className="h-4 w-4" />}
              onClick={() => fileRef.current?.click()}
            >
              添加附件
            </Button>
            <span className="text-xs text-ink-muted">
              {draftAttachmentError
                ? "附件加载失败"
                : loadingDraftAttachments
                  ? "附件加载中..."
                  : `${attachments.length}/10`}
            </span>
            {attachmentsDirty && <span className="text-xs text-ink-muted">附件待保存</span>}
            {autoSaveState !== "idle" && (
              <span className="text-xs text-ink-muted">
                {autoSaveState === "saving"
                  ? "自动保存中..."
                  : autoSaveState === "saved"
                    ? "正文已自动保存"
                    : "自动保存失败"}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              loading={savingDraft}
              disabled={sending || loadingDraftAttachments}
              onClick={() => void saveDraft()}
            >
              存草稿
            </Button>
            <Button variant="outline" size="sm" onClick={onClose} disabled={sending}>
              取消
            </Button>
            <Button
              size="sm"
              leftIcon={<Send className="h-4 w-4" />}
              loading={sending}
              disabled={loadingDraftAttachments}
              onClick={() => void submit()}
            >
              发送
            </Button>
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block space-y-1.5">
            <span className="text-sm font-medium text-ink">发件邮箱</span>
            <select
              value={accountId}
              onChange={(event) => setAccountId(event.target.value)}
              className="h-9 w-full rounded-control border border-line bg-surface px-3 text-sm text-ink"
            >
              {enabledAccounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.displayName
                    ? `${account.displayName} <${account.address}>`
                    : account.address}
                </option>
              ))}
            </select>
          </label>
          <Input
            label="收件人"
            value={to}
            onChange={(event) => setTo(event.target.value)}
            placeholder="多个地址用逗号分隔"
          />
        </div>

        {showCc ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <Input label="抄送" value={cc} onChange={(event) => setCc(event.target.value)} />
            <Input label="密送" value={bcc} onChange={(event) => setBcc(event.target.value)} />
          </div>
        ) : (
          <button
            type="button"
            className="text-xs text-brand-primary hover:underline"
            onClick={() => setShowCc(true)}
          >
            添加抄送/密送
          </button>
        )}

        <Input
          label="主题"
          value={subject}
          onChange={(event) => setSubject(event.target.value)}
          maxLength={500}
        />
        <RichTextEditor
          label="正文"
          value={bodyHtml}
          onChange={setBodyHtml}
          placeholder="输入邮件正文"
          minHeight="240px"
          enableImages={false}
        />

        <Switch
          label="添加统一签名"
          checked={addSignature}
          onChange={setAddSignature}
          description="公司签名在「邮件服务 → 邮箱管理」中配置（与 Co-data 一致）"
        />

        <input
          ref={fileRef}
          type="file"
          multiple
          className="hidden"
          onChange={(event) => addFiles(event.target.files)}
        />

        {attachments.length > 0 && (
          <ul className="space-y-1.5">
            {attachments.map((file, index) => (
              <li
                key={`${file.name}-${index}`}
                className="flex items-center justify-between gap-2 rounded-control border border-line px-3 py-2 text-sm"
              >
                <span className="min-w-0 truncate">
                  {file.name}
                  <span className="ml-2 text-xs text-ink-muted">{formatSize(file.size)}</span>
                </span>
                <button
                  type="button"
                  aria-label={`移除附件 ${file.name}`}
                  className="rounded p-1 text-ink-muted hover:bg-surface-muted"
                  onClick={() => {
                    setAttachments((items) => items.filter((_, i) => i !== index));
                    setAttachmentsDirty(true);
                  }}
                >
                  <X className="h-4 w-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}
