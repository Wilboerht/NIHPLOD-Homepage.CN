"use client";

import { useEffect, useRef, useState } from "react";
import { Paperclip, Send, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { Switch } from "@/components/ui/Switch";
import { Textarea } from "@/components/ui/Textarea";
import { useToast } from "@/components/ui/Toast";
import { deferInEffect } from "@/hooks/deferInEffect";
import { apiPost } from "@/lib/api-client";
import type { EmailAccountSummary } from "./types";

export interface ComposeInitial {
  accountId?: string;
  to?: string;
  subject?: string;
  inReplyToId?: string;
}

interface ComposeDialogProps {
  open: boolean;
  onClose: () => void;
  accounts: EmailAccountSummary[];
  defaultAccountId?: string;
  initial?: ComposeInitial;
  onSent: () => void;
}

const MAX_ATTACHMENTS = 10;
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const MAX_TOTAL_BYTES = 25 * 1024 * 1024;

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function ComposeDialog({
  open,
  onClose,
  accounts,
  defaultAccountId,
  initial,
  onSent,
}: ComposeDialogProps) {
  const toast = useToast();
  const enabledAccounts = accounts.filter((account) => account.isEnabled);
  const [accountId, setAccountId] = useState("");
  const [to, setTo] = useState("");
  const [cc, setCc] = useState("");
  const [bcc, setBcc] = useState("");
  const [subject, setSubject] = useState("");
  const [text, setText] = useState("");
  const [addSignature, setAddSignature] = useState(true);
  const [attachments, setAttachments] = useState<File[]>([]);
  const [sending, setSending] = useState(false);
  const [showCc, setShowCc] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    deferInEffect(() => {
      const usable = accounts.filter((account) => account.isEnabled);
      const fallback =
        initial?.accountId ||
        defaultAccountId ||
        usable.find((account) => account.isDefaultSender)?.id ||
        usable[0]?.id ||
        "";
      setAccountId(fallback);
      setTo(initial?.to ?? "");
      setSubject(initial?.subject ?? "");
      setText("");
      setCc("");
      setBcc("");
      setAttachments([]);
      setAddSignature(true);
      setShowCc(false);
    });
  }, [open, initial, defaultAccountId, accounts]);

  const selectedAccount = enabledAccounts.find((account) => account.id === accountId);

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
    if (fileRef.current) fileRef.current.value = "";
  };

  const submit = async () => {
    if (sending) return;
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
    if (!text.trim()) {
      toast.error("请填写邮件内容");
      return;
    }

    const form = new FormData();
    form.set("accountId", selectedAccount.id);
    form.set("to", to);
    form.set("cc", cc);
    form.set("bcc", bcc);
    form.set("subject", subject);
    form.set("text", text);
    form.set("addSignature", addSignature ? "1" : "0");
    if (initial?.inReplyToId) form.set("inReplyToId", initial.inReplyToId);
    for (const file of attachments) form.append("attachments", file);

    setSending(true);
    try {
      await apiPost("/api/admin/email/send", form, { timeoutMs: 120000 });
      toast.success("邮件已发送");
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
            <span className="text-xs text-ink-muted">{attachments.length}/10</span>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={onClose} disabled={sending}>
              取消
            </Button>
            <Button
              size="sm"
              leftIcon={<Send className="h-4 w-4" />}
              loading={sending}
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
        <Textarea
          label="正文"
          value={text}
          onChange={(event) => setText(event.target.value)}
          rows={10}
          className="resize-y"
          placeholder="输入邮件正文"
        />

        <Switch
          label="添加统一签名"
          checked={addSignature}
          onChange={setAddSignature}
          description="签名在「邮件服务 → 邮箱管理」中配置"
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
                  onClick={() => setAttachments((items) => items.filter((_, i) => i !== index))}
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
