"use client";

import * as React from "react";
import { apiFetch, apiWrite } from "@neton/application-client-runtime/client";
import { useDescribeError } from "@neton/application-client-runtime/errors";
import { useQuery, useQueryClient } from "@neton/application-client-runtime/client-context";
import { useT, type Translate } from "@neton/application-client-runtime/i18n";
import { useTabTitle } from "@neton/application-client-runtime/workspace";
import { formatDateTime } from "@neton/application-client-runtime/types";
import {
  Alert, Button, Checkbox, ConfirmDialog, DataTable, PageHeader, Pagination, RowActions, StatusBadge,
  type DataColumn,
} from "@neton/application-client-kit";

/** 与后端 AccountAccessSessionVO 对齐（以后端为准）。 */
interface AccessSession {
  id: number; sessionId: string; clientType: string; ip?: string | null; region?: string | null;
  kind: string; revoked: boolean; current: boolean; createdAt: number; lastSeenAt: number;
}
/** dto.PageResponse：字段是 list（不是 items）。 */
interface PageResult { list: AccessSession[]; total: number; page: number; size: number; totalPages: number }
interface RevokeResult { revoked: number }

const CLIENT_KEYS: Record<string, string> = {
  web: "sessions.client.web",
  android: "sessions.client.android",
  ios: "sessions.client.ios",
  harmony: "sessions.client.harmony",
  unknown: "sessions.client.unknown",
};

function clientLabel(type: string, t: Translate): string {
  const key = CLIENT_KEYS[type];
  return key ? t(key) : type;
}

function kindLabel(kind: string, t: Translate): string {
  if (kind === "login") return t("sessions.kind.login");
  if (kind === "access") return t("sessions.kind.access");
  return kind;
}

/**
 * 活跃会话管理：账号的登录 / 访问 IP 台账（参考 Qoder「活跃会话管理」）。
 *
 * 记录粒度由后端决定：登录落一条 login 锚点，访问 IP 变化再追加一条 access，同 IP 连续访问只刷新
 * 最近活跃时间。这里逐行展示这些观测记录，并支持按会话精确注销（单个 / 批量）——注销复用后端
 * SessionRevocation，把该 ssn 踢下线并标记其全部台账行。注销当前会话会退出登录（下一次请求 401，
 * apiFetch 自动跳登录页）。选择按 sessionId 聚合：同一会话的多行共享勾选态，批量注销按去重后的会话数。
 */
export default function Page() {
  const describeError = useDescribeError("account");
  const t = useT("account");
  useTabTitle(t("sessions.title"));
  const client = useQueryClient();

  const [page, setPage] = React.useState(1);
  const [pageSize, setPageSize] = React.useState(20);
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [confirm, setConfirm] = React.useState<{ sessionIds: string[]; includesCurrent: boolean } | null>(null);

  const q = useQuery({
    queryKey: ["account-sessions", page, pageSize],
    queryFn: () => apiFetch<PageResult>(`/app/account/sessions/page?pageNo=${page}&pageSize=${pageSize}`),
    placeholderData: (prev) => prev,
  });
  const rows = q.data?.list ?? [];
  const total = q.data?.total ?? 0;
  const loading = q.isLoading;

  // 只允许勾选未注销的会话；同一 ssn 的多行共享勾选态。
  const selectableSessions = React.useMemo(
    () => [...new Set(rows.filter((r) => !r.revoked).map((r) => r.sessionId))],
    [rows],
  );
  const allSelected = selectableSessions.length > 0 && selectableSessions.every((s) => selected.has(s));
  const someSelected = selectableSessions.some((s) => selected.has(s));

  function toggleSession(sessionId: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(sessionId)) next.delete(sessionId); else next.add(sessionId);
      return next;
    });
  }

  function toggleAll() {
    setSelected((prev) => {
      const next = new Set(prev);
      if (allSelected) selectableSessions.forEach((s) => next.delete(s));
      else selectableSessions.forEach((s) => next.add(s));
      return next;
    });
  }

  // 翻页 / 改每页条数时清空选择：选择始终落在当前页，批量注销的「含当前会话」判定才准确。
  function changePage(next: number) { setPage(next); setSelected(new Set()); }
  function changePageSize(next: number) { setPageSize(next); setPage(1); setSelected(new Set()); }

  function askRevoke(sessionIds: string[]) {
    if (sessionIds.length === 0) return;
    const includesCurrent = rows.some((r) => r.current && sessionIds.includes(r.sessionId));
    setError(null); setNotice(null);
    setConfirm({ sessionIds, includesCurrent });
  }

  async function runRevoke() {
    if (!confirm) return;
    const { sessionIds } = confirm;
    setBusy(true); setError(null); setNotice(null);
    try {
      const single = sessionIds.length === 1;
      const result = await apiWrite<RevokeResult>(
        single ? "/app/account/sessions/revoke" : "/app/account/sessions/revoke-batch",
        "POST",
        single ? { sessionId: sessionIds[0] } : { sessionIds },
      );
      setConfirm(null);
      setSelected(new Set());
      setNotice(t("sessions.revoke.done", { count: result.revoked }));
      // 注销了当前会话时，这次失效重拉会 401，apiFetch 自动跳登录页。
      void client.invalidateQueries({ queryKey: ["account-sessions"] });
    } catch (cause) {
      setError(describeError(cause));
      setConfirm(null);
    } finally {
      setBusy(false);
    }
  }

  const columns: DataColumn<AccessSession>[] = [
    {
      key: "select",
      header: (
        <Checkbox
          aria-label={t("sessions.selectAll")}
          checked={allSelected ? true : someSelected ? "indeterminate" : false}
          disabled={selectableSessions.length === 0}
          onCheckedChange={toggleAll}
        />
      ),
      headerClassName: "w-10",
      className: "w-10",
      cell: (r) => (
        <Checkbox
          aria-label={t("sessions.action.revoke")}
          checked={selected.has(r.sessionId)}
          disabled={r.revoked}
          onCheckedChange={() => toggleSession(r.sessionId)}
        />
      ),
    },
    {
      key: "client",
      header: t("sessions.col.client"),
      cell: (r) => (
        <span className="flex items-center gap-2">
          <span className="font-medium text-[var(--foreground)]">{clientLabel(r.clientType, t)}</span>
          {r.current && <StatusBadge active>{t("sessions.current")}</StatusBadge>}
        </span>
      ),
    },
    { key: "region", header: t("sessions.col.location"), cell: (r) => r.region || t("sessions.location.unknown") },
    { key: "ip", header: t("sessions.col.ip"), cell: (r) => <span className="tabular-nums">{r.ip || "—"}</span> },
    { key: "kind", header: t("sessions.col.kind"), cell: (r) => kindLabel(r.kind, t) },
    { key: "createdAt", header: t("sessions.col.createdAt"), cell: (r) => formatDateTime(r.createdAt) },
    { key: "lastSeenAt", header: t("sessions.col.lastSeenAt"), cell: (r) => formatDateTime(r.lastSeenAt) },
    {
      key: "actions",
      header: t("sessions.col.actions"),
      headerClassName: "text-right",
      className: "text-right",
      cell: (r) => r.revoked
        ? <StatusBadge active={false}>{t("sessions.revoked")}</StatusBadge>
        : <RowActions primary={[{ label: t("sessions.action.revoke"), kind: "disable", danger: true, onClick: () => askRevoke([r.sessionId]) }]} />,
    },
  ];

  const confirmCount = confirm?.sessionIds.length ?? 0;
  const confirmDescription = confirm
    ? confirmCount === 1
      ? confirm.includesCurrent ? t("sessions.revoke.descCurrent") : t("sessions.revoke.desc")
      : confirm.includesCurrent
        ? `${t("sessions.batch.desc", { count: confirmCount })} ${t("sessions.batch.descCurrent")}`
        : t("sessions.batch.desc", { count: confirmCount })
    : "";

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        eyebrow="ACCOUNT"
        title={t("sessions.title")}
        description={t("sessions.description")}
        actions={
          <>
            <Button
              variant="destructive"
              disabled={selected.size === 0 || busy}
              onClick={() => askRevoke([...selected])}
            >
              {t("sessions.action.batchRevoke")}{selected.size > 0 ? ` (${selected.size})` : ""}
            </Button>
            <Button variant="outline" disabled={loading} onClick={() => { setSelected(new Set()); void client.invalidateQueries({ queryKey: ["account-sessions"] }); }}>
              {t("sessions.action.refresh")}
            </Button>
          </>
        }
      />
      {error ?? q.error ? <Alert tone="error">{error ?? describeError(q.error)}</Alert> : null}
      {notice ? <Alert tone="info">{notice}</Alert> : null}

      <DataTable
        columns={columns}
        rows={rows}
        rowKey={(r) => r.id}
        loading={loading}
        minWidth={1000}
        emptyTitle={t("sessions.empty.title")}
        emptyDescription={t("sessions.empty.desc")}
      />
      <Pagination
        page={page}
        pageSize={pageSize}
        total={total}
        loading={loading}
        onPageChange={changePage}
        onPageSizeChange={changePageSize}
      />

      <ConfirmDialog
        open={confirm !== null}
        title={confirmCount === 1 ? t("sessions.revoke.title") : t("sessions.batch.title")}
        description={confirmDescription}
        confirmLabel={t("sessions.action.revoke")}
        pending={busy}
        onCancel={() => setConfirm(null)}
        onConfirm={() => void runRevoke()}
      />
    </div>
  );
}