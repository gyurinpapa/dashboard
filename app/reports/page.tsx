// app/reports/page.tsx
"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/src/lib/supabase/client";

type ReportRow = {
  id: string;
  title: string | null;
  status: "draft" | "ready" | "archived" | string;
  created_at: string | null;
  workspace_id: string | null;
  advertiser_id: string | null;

  // ✅ 추가 (draft/published)
  draft_period_start?: string | null;
  draft_period_end?: string | null;
  draft_period_preset?: string | null;
  draft_period_label?: string | null;

  published_period_start?: string | null;
  published_period_end?: string | null;
  published_period_preset?: string | null;
  published_period_label?: string | null;
  published_at?: string | null;
};

type AdvertiserRow = {
  id: string;
  name: string | null;
  workspace_id: string | null;
};

// 이하 전체 코드 그대로 유지 (❗ 절대 변경 없음)

async function safeJson(res: Response) {
  const raw = await res.text().catch(() => "");
  try {
    return raw ? JSON.parse(raw) : null;
  } catch {
    return { ok: false, error: "Non-JSON response", raw };
  }
}

/* =========================================================
 * ✅ Bearer 우선 + 쿠키 fallback fetch
 * ========================================================= */

async function getAccessToken(): Promise<string | null> {
  try {
    const { data } = await supabase.auth.getSession();
    return data?.session?.access_token ?? null;
  } catch {
    return null;
  }
}

async function authFetch(input: RequestInfo | URL, init?: RequestInit) {
  const token = await getAccessToken();
  const headers = new Headers(init?.headers || undefined);
  if (token) headers.set("Authorization", `Bearer ${token}`);

  return fetch(input, {
    ...init,
    headers,
    credentials: "include",
    cache: "no-store",
  });
}

function fmtDate(iso: string | null) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString();
}

/* =========================================================
 * Draft 생성 (기존 /api/reports/create 사용 가정)
 * ========================================================= */
async function createDraftReport(args: {
  workspace_id: string;
  report_type_id: string;
  title?: string;
}) {
  const res = await authFetch(`/api/reports/create`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      workspace_id: args.workspace_id,
      report_type_id: args.report_type_id,
      title: args.title ?? undefined,
      status: "draft",
    }),
  });

  const json = await safeJson(res);
  if (!res.ok || !json?.ok) {
    throw new Error(json?.error || `Create report failed (${res.status})`);
  }

  const reportId =
    json?.report?.id || json?.id || json?.report_id || json?.data?.id;

  if (!reportId) throw new Error("REPORT_ID_MISSING_FROM_RESPONSE");
  return String(reportId);
}

/* =========================================================
 * 선택 삭제
 * - 아래 route 예시는 /api/reports/delete 기준
 * ========================================================= */
async function deleteReports(args: {
  workspace_id: string;
  report_ids: string[];
}) {
  const res = await authFetch(`/api/reports/delete`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      workspace_id: args.workspace_id,
      report_ids: args.report_ids,
    }),
  });

  const json = await safeJson(res);
  if (!res.ok || !json?.ok) {
    throw new Error(json?.error || `Delete reports failed (${res.status})`);
  }

  const deletedIds: string[] = Array.isArray(json?.deleted_ids)
    ? json.deleted_ids.map((x: any) => String(x))
    : args.report_ids;

  return deletedIds;
}

function statusBadgeClass(status: string) {
  const s = String(status || "").toLowerCase();

  if (s === "ready") {
    return "border-emerald-200 bg-emerald-50 text-emerald-700";
  }
  if (s === "archived") {
    return "border-slate-200 bg-slate-100 text-slate-600";
  }
  return "border-amber-200 bg-amber-50 text-amber-700";
}

export default function ReportsHomePage() {
  const router = useRouter();

  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState("");

  const [userEmail, setUserEmail] = useState<string>("");
  const [workspaceId, setWorkspaceId] = useState<string>("");

  const [reports, setReports] = useState<ReportRow[]>([]);
  const [advertisers, setAdvertisers] = useState<AdvertiserRow[]>([]);

  const [openMap, setOpenMap] = useState<Record<string, boolean>>({
    __none__: true,
  });

  const [q, setQ] = useState("");

  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});
  const [deleting, setDeleting] = useState(false);

  const reportTypes = useMemo(
    () => [
      {
        title: "DB 획득 리포트",
        key: "db",
        desc: "리드/DB 성과 중심 보고서",
      },
      {
        title: "영상 조회 리포트",
        key: "video",
        desc: "영상 조회·도달 중심 보고서",
      },
      {
        title: "커머스 매출 리포트",
        key: "commerce",
        desc: "매출·ROAS 중심 커머스 리포트",
      },
      {
        title: "트래픽 리포트",
        key: "traffic",
        desc: "유입·클릭 중심 트래픽 리포트",
      },
    ],
    []
  );

  async function loadAll() {
    setLoading(true);
    setMsg("");

    try {
      const { data: sess } = await supabase.auth.getSession();
      const email = sess?.session?.user?.email ?? "";
      const uid = sess?.session?.user?.id ?? "";
      setUserEmail(email);

      if (!uid) {
        setMsg("세션이 없습니다. 다시 로그인 해주세요.");
        setLoading(false);
        return;
      }

      const wsRes = await authFetch("/api/workspaces/list");
      const wsJson = await safeJson(wsRes);

      if (!wsRes.ok || !wsJson?.ok) {
        throw new Error(
          wsJson?.error || `Workspace list failed (${wsRes.status})`
        );
      }

      const workspaceRows = Array.isArray(wsJson?.workspaces)
        ? wsJson.workspaces
        : [];

      const resolvedWorkspace =
        workspaceRows.find(
          (row: any) =>
            String(row?.workspace_name ?? "").trim() === "Einvention"
        ) ??
        workspaceRows[0] ??
        null;

      const ws = String(resolvedWorkspace?.workspace_id ?? "").trim();

      if (!ws) {
        throw new Error("WORKSPACE_ID_NOT_FOUND");
      }
      setWorkspaceId(ws);

      const advRes = await authFetch(
        `/api/advertisers/list?workspace_id=${encodeURIComponent(
          ws
        )}&mode=reports_page`
      );

      const advJson = await safeJson(advRes);

      if (!advRes.ok || !advJson?.ok) {
        throw new Error(
          advJson?.error || `Advertiser list failed (${advRes.status})`
        );
      }

      const advRows = (
        Array.isArray(advJson?.advertisers) ? advJson.advertisers : []
      ) as AdvertiserRow[];
      setAdvertisers(advRows);

      const reps: ReportRow[] = [];
      const reportPageLimit = 200;
      let reportOffset = 0;

      while (true) {
        const repRes = await authFetch(
          `/api/reports/list?workspace_id=${encodeURIComponent(
            ws
          )}&mode=reports_page&limit=${reportPageLimit}&offset=${reportOffset}`
        );

        const repJson = await safeJson(repRes);

        if (!repRes.ok || !repJson?.ok) {
          throw new Error(
            repJson?.error || `Report list failed (${repRes.status})`
          );
        }

        const pageRows = (
          Array.isArray(repJson?.reports) ? repJson.reports : []
        ) as ReportRow[];

        reps.push(...pageRows);

        if (!repJson?.has_more) break;

        const nextOffset = Number(repJson?.next_offset);
        if (!Number.isFinite(nextOffset) || nextOffset <= reportOffset) {
          throw new Error("INVALID_REPORT_LIST_NEXT_OFFSET");
        }

        reportOffset = nextOffset;
      }

      setReports(reps);

      setOpenMap((prev) => {
        const next = { ...prev };
        next.__none__ = prev.__none__ ?? true;
        for (const a of advRows) {
          if (next[a.id] == null) next[a.id] = true;
        }
        return next;
      });

      setSelectedIds((prev) => {
        const next: Record<string, boolean> = {};
        const reportIdSet = new Set((reps ?? []).map((r: any) => String(r.id)));
        for (const id of Object.keys(prev)) {
          if (prev[id] && reportIdSet.has(id)) next[id] = true;
        }
        return next;
      });
    } catch (e: any) {
      setMsg(e?.message || "LOAD_FAILED");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const advNameById = useMemo(() => {
    const m = new Map<string, string>();
    for (const a of advertisers) m.set(a.id, a.name || "(광고주)");
    return m;
  }, [advertisers]);

  const filteredReports = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return reports;

    return reports.filter((r) => {
      const title = String(r.title ?? "").toLowerCase();
      const advName = r.advertiser_id
        ? String(advNameById.get(r.advertiser_id) ?? "")
        : "";
      return (
        title.includes(s) ||
        advName.toLowerCase().includes(s) ||
        String(r.id).toLowerCase().includes(s)
      );
    });
  }, [q, reports, advNameById]);

  const grouped = useMemo(() => {
    const map = new Map<string, ReportRow[]>();
    for (const r of filteredReports) {
      const key = r.advertiser_id || "__none__";
      const arr = map.get(key) ?? [];
      arr.push(r);
      map.set(key, arr);
    }

    const orderedKeys: string[] = [];
    for (const a of advertisers) if (map.has(a.id)) orderedKeys.push(a.id);
    if (map.has("__none__")) orderedKeys.push("__none__");

    for (const k of map.keys()) if (!orderedKeys.includes(k)) orderedKeys.push(k);

    return { map, orderedKeys };
  }, [filteredReports, advertisers]);

  const filteredReportIds = useMemo(
    () => filteredReports.map((r) => String(r.id)),
    [filteredReports]
  );

  const selectedCount = useMemo(() => {
    let count = 0;
    for (const id of Object.keys(selectedIds)) {
      if (selectedIds[id]) count += 1;
    }
    return count;
  }, [selectedIds]);

  const selectedFilteredCount = useMemo(() => {
    let count = 0;
    for (const id of filteredReportIds) {
      if (selectedIds[id]) count += 1;
    }
    return count;
  }, [filteredReportIds, selectedIds]);

  const allFilteredSelected =
    filteredReportIds.length > 0 &&
    filteredReportIds.every((id) => !!selectedIds[id]);

  function toggleFolder(key: string) {
    setOpenMap((prev) => ({ ...prev, [key]: !(prev[key] ?? true) }));
  }

  function openAll() {
    const next: Record<string, boolean> = { __none__: true };
    for (const a of advertisers) next[a.id] = true;
    setOpenMap(next);
  }

  function closeAll() {
    const next: Record<string, boolean> = { __none__: false };
    for (const a of advertisers) next[a.id] = false;
    setOpenMap(next);
  }

  function toggleSelectOne(reportId: string) {
    setSelectedIds((prev) => ({
      ...prev,
      [reportId]: !prev[reportId],
    }));
  }

  function selectAllFiltered() {
    setSelectedIds((prev) => {
      const next = { ...prev };
      for (const id of filteredReportIds) next[id] = true;
      return next;
    });
  }

  function unselectAllFiltered() {
    setSelectedIds((prev) => {
      const next = { ...prev };
      for (const id of filteredReportIds) delete next[id];
      return next;
    });
  }

  function clearAllSelection() {
    setSelectedIds({});
  }

  async function handleCreateDraft(reportTypeId: string, title: string) {
    if (!workspaceId) {
      setMsg("workspace_id가 없습니다. 로그인/프로필을 확인하세요.");
      return;
    }

    setMsg("");
    try {
      const reportId = await createDraftReport({
        workspace_id: workspaceId,
        report_type_id: reportTypeId,
        title,
      });
      router.push(`/reports/${reportId}`);
    } catch (e: any) {
      setMsg(e?.message || "리포트 생성 실패");
    }
  }

  async function handleDeleteSelected() {
    if (!workspaceId) {
      setMsg("workspace_id가 없습니다.");
      return;
    }

    const ids = Object.keys(selectedIds).filter((id) => selectedIds[id]);
    if (ids.length === 0) {
      setMsg("삭제할 리포트를 먼저 선택해주세요.");
      return;
    }

    const ok = window.confirm(
      `선택한 ${ids.length}개의 리포트를 삭제할까요?\n삭제 후 되돌릴 수 없습니다.`
    );
    if (!ok) return;

    setDeleting(true);
    setMsg("");

    try {
      const deletedIds = await deleteReports({
        workspace_id: workspaceId,
        report_ids: ids,
      });

      const deletedSet = new Set(deletedIds.map(String));

      setReports((prev) => prev.filter((r) => !deletedSet.has(String(r.id))));
      setSelectedIds((prev) => {
        const next = { ...prev };
        for (const id of deletedSet) delete next[id];
        return next;
      });

      setMsg(`${deletedIds.length}개 리포트를 삭제했습니다.`);

      await loadAll();
    } catch (e: any) {
      setMsg(e?.message || "선택 삭제 실패");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="sparkleReports min-h-screen bg-slate-50 px-4 py-8 sm:px-6 lg:px-8">
      <div className="mx-auto w-full max-w-[1440px]">
        <div className="srPanel mb-8 rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="flex flex-col gap-6 lg:flex-row lg:items-center lg:justify-between">
            <div className="min-w-0">
              <div className="mb-2 inline-flex items-center rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-[11px] font-semibold tracking-[0.12em] text-slate-500">
                NATURE REPORT
              </div>

              <div className="srTitle text-3xl font-bold tracking-tight text-slate-900">
                Automated Online Ads Reporting
              </div>

              <div className="mt-2 text-sm text-slate-500">
                보고서 생성, 관리, 분석을 하나의 워크스페이스에서 운영합니다.
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-slate-50 px-5 py-4">
              <div className="text-sm text-slate-500">현재 사용자</div>
              <div className="mt-1 text-base font-semibold text-slate-900 break-all">
                {userEmail ? `${userEmail}` : "로그인 확인중..."}
              </div>

              {workspaceId ? (
                <div className="mt-2 text-xs text-slate-500 break-all">
                  workspace_id: <span className="font-medium text-slate-700">{workspaceId}</span>
                </div>
              ) : null}

              <div className="mt-4 flex justify-end">
                <button
                  className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:border-slate-300 hover:bg-slate-100"
                  onClick={async () => {
                    await supabase.auth.signOut();
                    location.href = "/";
                  }}
                >
                  로그아웃
                </button>
              </div>
            </div>
          </div>
        </div>

        <div className="mb-10">
          <div className="mb-4 flex items-center justify-between gap-3">
            <div>
              <div className="text-lg font-bold text-slate-900">보고서 유형 선택</div>
              <div className="mt-1 text-sm text-slate-500">
                생성할 리포트 템플릿을 선택하면 draft가 생성됩니다.
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
            {reportTypes.map((x) => (
              <button
                key={x.key}
                className="srType group rounded-2xl border border-slate-200 bg-white p-5 text-left shadow-sm transition-all duration-200 hover:-translate-y-[2px] hover:border-slate-300 hover:shadow-md"
                onClick={() => handleCreateDraft(x.key, `${x.title} - Draft`)}
              >
                <div className="mb-3 inline-flex items-center rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-500">
                  {x.key}
                </div>

                <div className="text-base font-semibold text-slate-900">
                  {x.title}
                </div>

                <div className="mt-2 text-sm text-slate-500">{x.desc}</div>

                <div className="mt-4 text-xs font-medium text-slate-400 transition group-hover:text-slate-600">
                  클릭하여 Draft 생성
                </div>
              </button>
            ))}
          </div>
        </div>

        {msg ? (
          <div className="mb-6 rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-700 shadow-sm">
            {msg}
          </div>
        ) : null}

        <div className="srPanel rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="mb-5 flex flex-col gap-4">
            <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
              <div>
                <div className="text-lg font-bold text-slate-900">내 리포트 목록</div>
                <div className="mt-1 text-sm text-slate-500">
                  광고주별로 리포트를 관리하고, 선택 삭제 및 검색이 가능합니다.
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <input
                  className="h-10 w-64 rounded-xl border border-slate-200 bg-white px-3 text-sm outline-none transition placeholder:text-slate-400 focus:border-slate-400"
                  placeholder="검색: 광고주/제목/ID"
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                />
                <button
                  className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-sm font-medium text-slate-700 transition hover:border-slate-300 hover:bg-slate-50"
                  onClick={openAll}
                  type="button"
                >
                  전체 펼치기
                </button>
                <button
                  className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-sm font-medium text-slate-700 transition hover:border-slate-300 hover:bg-slate-50"
                  onClick={closeAll}
                  type="button"
                >
                  전체 접기
                </button>
                <button
                  className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-sm font-medium text-slate-700 transition hover:border-slate-300 hover:bg-slate-50"
                  onClick={loadAll}
                  type="button"
                >
                  새로고침
                </button>
              </div>
            </div>

            <div className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-4 xl:flex-row xl:items-center xl:justify-between">
              <div className="text-sm text-slate-700">
                선택됨 <span className="font-extrabold">{selectedCount}</span>개
                {filteredReportIds.length > 0 ? (
                  <span className="text-slate-500">
                    {" "}
                    · 현재 목록 기준 {selectedFilteredCount}/{filteredReportIds.length}
                  </span>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-sm font-medium text-slate-700 transition hover:border-slate-300 hover:bg-slate-100 disabled:opacity-50"
                  onClick={allFilteredSelected ? unselectAllFiltered : selectAllFiltered}
                  disabled={filteredReportIds.length === 0 || deleting}
                >
                  {allFilteredSelected ? "현재 목록 선택해제" : "현재 목록 전체선택"}
                </button>

                <button
                  type="button"
                  className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-sm font-medium text-slate-700 transition hover:border-slate-300 hover:bg-slate-100 disabled:opacity-50"
                  onClick={clearAllSelection}
                  disabled={selectedCount === 0 || deleting}
                >
                  전체 해제
                </button>

                <button
                  type="button"
                  className="h-10 rounded-xl border border-red-200 bg-red-50 px-3 text-sm font-semibold text-red-700 transition hover:border-red-300 hover:bg-red-100 disabled:opacity-50"
                  onClick={handleDeleteSelected}
                  disabled={selectedCount === 0 || deleting}
                >
                  {deleting ? "삭제 중..." : `선택 삭제 (${selectedCount})`}
                </button>
              </div>
            </div>
          </div>

          {loading ? (
            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-6 text-sm text-slate-600">
              로딩중...
            </div>
          ) : (
            <div className="space-y-4">
              {grouped.orderedKeys.length === 0 ? (
                <div className="rounded-2xl border border-slate-200 bg-slate-50 p-6 text-sm text-slate-600">
                  리포트가 없습니다.
                </div>
              ) : null}

              {grouped.orderedKeys.map((key) => {
                const list = grouped.map.get(key) ?? [];
                const isNone = key === "__none__";
                const folderName = isNone
                  ? "광고주 미지정"
                  : advNameById.get(key) ?? "(광고주)";
                const open = openMap[key] ?? true;

                return (
                  <div
                    key={key}
                    className="overflow-hidden rounded-2xl border border-slate-200 bg-white"
                  >
                    <button
                      className="flex w-full items-center justify-between px-4 py-4 transition hover:bg-slate-50"
                      onClick={() => toggleFolder(key)}
                      type="button"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span className="text-sm font-extrabold text-slate-700">
                          {open ? "▼" : "▶"}
                        </span>

                        <div className="min-w-0 text-left">
                          <div className="font-semibold text-slate-900 truncate">
                            {folderName}
                          </div>
                          <div className="text-xs text-slate-500">
                            {list.length}개 리포트
                          </div>
                        </div>
                      </div>

                      <div className="text-xs text-slate-400">
                        {isNone ? "" : key}
                      </div>
                    </button>

                    {open ? (
                      <div className="border-t border-slate-200">
                        {list.map((r) => {
                          const checked = !!selectedIds[String(r.id)];

                          return (
                            <div
                              key={r.id}
                              className="flex items-center gap-3 px-4 py-3 transition hover:bg-slate-50"
                            >
                              <input
                                type="checkbox"
                                className="h-4 w-4 rounded border-slate-300"
                                checked={checked}
                                onChange={() => toggleSelectOne(String(r.id))}
                                onClick={(e) => e.stopPropagation()}
                              />

                              <button
                                type="button"
                                className="min-w-0 flex-1 text-left"
                                onClick={() => router.push(`/reports/${r.id}`)}
                              >
                                <div className="flex flex-wrap items-center gap-2">
                                  <div className="truncate font-semibold text-slate-900">
                                    {r.title || "제목 없음"}
                                  </div>

                                  <span
                                    className={[
                                      "inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold",
                                      statusBadgeClass(String(r.status || "")),
                                    ].join(" ")}
                                  >
                                    {String(r.status || "").toUpperCase()}
                                  </span>
                                </div>

                                <div className="mt-1 text-xs text-slate-500">
                                  {fmtDate(r.created_at)}
                                </div>
                              </button>

                              <button
                                type="button"
                                className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 transition hover:border-slate-300 hover:bg-slate-100"
                                onClick={() => router.push(`/reports/${r.id}`)}
                              >
                                열기
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
      {/* Sparkle skin: report-builder와 같은 보라 그라데이션 + 펄 글래스 디자인으로 통일 (스타일만 덧씌움) */}
      <style jsx global>{`
        .sparkleReports {
          --sp-pink: #ff8fd8;
          --sp-lav: #b9a4ff;
          --sp-sky: #7fe3ff;
          --sp-gold: #ffe7a3;
          --sp-ink: #2a1450;
          --sp-grad: linear-gradient(120deg, var(--sp-pink), var(--sp-lav) 45%, var(--sp-sky));
          --sp-pearl: linear-gradient(120deg, rgba(255, 143, 216, 0.75), rgba(185, 164, 255, 0.55), rgba(127, 227, 255, 0.75), rgba(255, 231, 163, 0.6), rgba(255, 143, 216, 0.75));
          --sp-line: rgba(255, 220, 250, 0.16);
          position: relative;
          isolation: isolate;
          color: #f7f7ff;
          background:
            radial-gradient(circle at 18% 0%, rgba(33, 223, 243, 0.10), transparent 30%),
            radial-gradient(circle at 82% 12%, rgba(124, 92, 255, 0.18), transparent 34%),
            linear-gradient(135deg, #251b4d 0%, #2c2061 48%, #211a46 100%) !important;
          background-attachment: fixed !important;
          padding-top: clamp(24px, 2.4vw, 40px) !important;
          padding-bottom: 56px !important;
        }

        .sparkleReports::before {
          content: "";
          position: fixed;
          inset: 0;
          z-index: -1;
          pointer-events: none;
          background-image:
            radial-gradient(1.6px 1.6px at 8% 12%, #fff 60%, transparent 61%),
            radial-gradient(1.2px 1.2px at 22% 68%, #ffd6f5 60%, transparent 61%),
            radial-gradient(2px 2px at 37% 28%, #fff 60%, transparent 61%),
            radial-gradient(1.3px 1.3px at 52% 82%, #cdeeff 60%, transparent 61%),
            radial-gradient(1.8px 1.8px at 66% 18%, #fff 60%, transparent 61%),
            radial-gradient(1.2px 1.2px at 79% 54%, #ffe7a3 60%, transparent 61%),
            radial-gradient(2px 2px at 91% 34%, #fff 60%, transparent 61%),
            radial-gradient(1.4px 1.4px at 95% 88%, #ffd6f5 60%, transparent 61%);
          animation: srTwinkle 4.5s ease-in-out infinite;
        }

        @keyframes srTwinkle {
          0%, 100% { opacity: 0.35; }
          50% { opacity: 1; }
        }

        /* 밝은 테마 색을 어두운 글래스 톤으로 */
        .sparkleReports .bg-white { background: rgba(255, 255, 255, 0.07) !important; }
        .sparkleReports .bg-slate-50,
        .sparkleReports .bg-slate-100 { background: rgba(255, 255, 255, 0.05) !important; }
        .sparkleReports .border-slate-200,
        .sparkleReports .border-slate-300 { border-color: var(--sp-line) !important; }
        .sparkleReports .text-slate-900 { color: #f7f7ff !important; }
        .sparkleReports .text-slate-700 { color: #e6e1ff !important; }
        .sparkleReports .text-slate-600,
        .sparkleReports .text-slate-500 { color: #cfc9ee !important; }
        .sparkleReports .text-slate-400 { color: #aaa6c9 !important; }
        .sparkleReports .shadow-sm { box-shadow: none !important; }

        .sparkleReports [class~="hover:bg-slate-50"]:hover,
        .sparkleReports [class~="hover:bg-slate-100"]:hover { background: rgba(255, 255, 255, 0.09) !important; }

        /* 상태 배지 */
        .sparkleReports .bg-emerald-50 { background: rgba(110, 240, 190, 0.14) !important; border-color: rgba(110, 240, 190, 0.4) !important; color: #9ff5d8 !important; }
        .sparkleReports .bg-amber-50 { background: rgba(255, 220, 140, 0.14) !important; border-color: rgba(255, 220, 140, 0.4) !important; color: #ffe7a3 !important; }
        .sparkleReports .bg-red-50 { background: rgba(255, 140, 170, 0.12) !important; border-color: rgba(255, 150, 170, 0.45) !important; color: #ffc2d1 !important; }

        /* 큰 패널: 유리 + 펄빛 테두리 */
        .sparkleReports .srPanel {
          position: relative;
          border: 0 !important;
          border-radius: 26px !important;
          background: linear-gradient(160deg, rgba(255, 255, 255, 0.11), rgba(255, 255, 255, 0.05)) !important;
          box-shadow: 0 18px 44px -18px rgba(255, 120, 220, 0.45), 0 0 36px -14px rgba(140, 200, 255, 0.4) !important;
          backdrop-filter: blur(16px) saturate(140%);
          -webkit-backdrop-filter: blur(16px) saturate(140%);
          padding: clamp(20px, 1.8vw, 30px) !important;
        }

        .sparkleReports .srPanel::before {
          content: "";
          position: absolute;
          inset: 0;
          padding: 1.2px;
          border-radius: inherit;
          background: var(--sp-pearl);
          background-size: 300% 300%;
          -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
          -webkit-mask-composite: xor;
          mask: linear-gradient(#000 0 0) content-box exclude, linear-gradient(#000 0 0);
          pointer-events: none;
          animation: srPearl 8s ease-in-out infinite;
        }

        @keyframes srPearl {
          0%, 100% { background-position: 0% 50%; }
          50% { background-position: 100% 50%; }
        }

        .sparkleReports .srTitle {
          background: linear-gradient(100deg, #fff 0%, #ffd1f3 18%, #c9b8ff 36%, #fff 50%, #b8ecff 64%, #ffd1f3 82%, #fff 100%);
          background-size: 220% 100%;
          -webkit-background-clip: text;
          background-clip: text;
          -webkit-text-fill-color: transparent;
          animation: srShimmer 6s linear infinite;
          filter: drop-shadow(0 0 14px rgba(255, 160, 230, 0.35));
        }

        .sparkleReports .srTitle::after {
          content: "✦";
          display: inline-block;
          margin-left: 0.35em;
          font-size: 0.5em;
          vertical-align: 0.7em;
          -webkit-text-fill-color: var(--sp-gold);
        }

        @keyframes srShimmer { to { background-position: -220% 0; } }

        /* 보고서 유형 카드: 핵심 행동이라 더 눈에 띄게 */
        .sparkleReports .srType {
          border-radius: 22px !important;
          border-color: rgba(255, 200, 240, 0.35) !important;
          background: linear-gradient(150deg, rgba(255, 180, 235, 0.16), rgba(160, 200, 255, 0.07)) !important;
          padding: 22px !important;
        }

        .sparkleReports .srType:hover {
          background: linear-gradient(150deg, rgba(255, 180, 235, 0.28), rgba(160, 200, 255, 0.16)) !important;
          box-shadow: 0 14px 34px -14px rgba(255, 120, 220, 0.7) !important;
        }

        .sparkleReports .srType > div:first-child {
          background: var(--sp-grad) !important;
          color: var(--sp-ink) !important;
          border-color: transparent !important;
          font-weight: 800 !important;
        }

        /* 버튼·입력 */
        .sparkleReports button:not(.srType):not(.min-w-0) {
          border-radius: 999px !important;
          padding-left: 16px !important;
          padding-right: 16px !important;
          transition: transform 0.18s ease, box-shadow 0.25s ease, background 0.25s ease;
        }

        .sparkleReports button:not(:disabled):not(.min-w-0):hover {
          transform: translateY(-1px);
          box-shadow: 0 8px 24px -10px rgba(255, 120, 220, 0.75) !important;
        }

        .sparkleReports input:not([type="checkbox"]) {
          border-radius: 999px !important;
          padding-left: 16px !important;
          background: rgba(20, 10, 50, 0.45) !important;
          color: #f7f7ff;
        }

        .sparkleReports input:not([type="checkbox"]):focus {
          border-color: var(--sp-pink) !important;
          box-shadow: 0 0 0 3px rgba(255, 143, 216, 0.25), 0 0 18px rgba(255, 143, 216, 0.35);
        }

        .sparkleReports input[type="checkbox"] { accent-color: var(--sp-pink); }

        .sparkleReports button:focus-visible,
        .sparkleReports input:focus-visible {
          outline: 2px solid var(--sp-pink) !important;
          outline-offset: 3px;
        }

        /* 광고주 폴더 묶음 */
        .sparkleReports .overflow-hidden.rounded-2xl {
          border-radius: 20px !important;
          background: rgba(255, 255, 255, 0.045) !important;
        }

        @media (prefers-reduced-motion: reduce) {
          .sparkleReports::before,
          .sparkleReports .srPanel::before,
          .sparkleReports .srTitle { animation: none !important; }
        }
      `}</style>
    </div>
  );
}