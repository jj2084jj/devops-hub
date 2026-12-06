import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ExternalLink,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  ShieldAlert,
  Square,
  Terminal,
  X,
} from "lucide-react";
import type { ManagedServer } from "../vite-env";

export function ServerManagerView() {
  const qc = useQueryClient();
  const ops = window.desktopOps;
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [logTarget, setLogTarget] = useState<ManagedServer | null>(null);
  const [showAdd, setShowAdd] = useState(false);

  // 새 서버 등록 폼
  const [formId, setFormId] = useState("");
  const [formName, setFormName] = useState("");
  const [formPort, setFormPort] = useState("4000");
  const [formCwd, setFormCwd] = useState("");
  const [formCmd, setFormCmd] = useState("npm");
  const [formArgs, setFormArgs] = useState("run dev");
  const [formProd, setFormProd] = useState(false);

  const serversQ = useQuery({
    queryKey: ["desktop-servers"],
    queryFn: () => ops!.listServers(),
    enabled: Boolean(ops),
    refetchInterval: 4000,
    staleTime: 2000,
  });

  const logsQ = useQuery({
    queryKey: ["desktop-server-logs", logTarget?.id],
    queryFn: () => ops!.readLogs(logTarget!.id),
    enabled: Boolean(ops && logTarget),
    refetchInterval: 2000,
  });

  if (!ops) {
    return (
      <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-6 text-sm text-slate-300 space-y-2">
        <p className="font-semibold text-white">데스크탑 앱 전용 기능입니다</p>
        <p className="text-xs text-slate-400">
          로컬 서버 시작/중지/로그 제어는 맥북에 설치된 <strong>DevOps Hub.app</strong> 데스크탑 앱에서 바로 동작합니다.
        </p>
      </div>
    );
  }

  async function runAction(
    srv: ManagedServer,
    action: "start" | "stop" | "restart"
  ) {
    if (
      srv.isProduction &&
      (action === "stop" || action === "restart") &&
      !window.confirm(
        `⚠️ [${srv.name}]는 상용 도메인(${srv.url})에 연결되어 있습니다.\n정말 ${action === "stop" ? "중지" : "재시작"}할까요?`
      )
    ) {
      return;
    }

    setErrorMsg(null);
    setBusyId(srv.id);
    try {
      if (action === "start") await ops!.startServer(srv.id);
      if (action === "stop") await ops!.stopServer(srv.id);
      if (action === "restart") await ops!.restartServer(srv.id);
      await new Promise((r) => setTimeout(r, 900));
      qc.invalidateQueries({ queryKey: ["desktop-servers"] });
      qc.invalidateQueries({ queryKey: ["auth-me"] });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "작업 실패");
    } finally {
      setBusyId(null);
    }
  }

  async function handleAddServer(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    try {
      await ops!.addServer({
        id: formId,
        name: formName,
        port: Number(formPort),
        cwd: formCwd,
        command: formCmd,
        args: formArgs.split(/\s+/).filter(Boolean),
        url: `http://localhost:${formPort}`,
        isProduction: formProd,
        description: "사용자 등록 로컬 서버",
      });
      setShowAdd(false);
      setFormId("");
      setFormName("");
      setFormCwd("");
      qc.invalidateQueries({ queryKey: ["desktop-servers"] });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "등록 실패");
    }
  }

  const servers = serversQ.data ?? [];
  const runningCount = servers.filter((s) => s.running).length;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-white">로컬 & 상용 서버 관리</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            전체 {servers.length}개 중{" "}
            <span className="text-emerald-400 font-semibold">{runningCount}개 실행 중</span> · 3초마다 자동 갱신
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            data-tour="server-add-btn"
            onClick={() => setShowAdd((v) => !v)}
            className="flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 px-3 py-1.5 text-xs font-medium text-white transition"
          >
            <Plus className="h-3.5 w-3.5" />
            서버 추가
          </button>
          <button
            onClick={() => qc.invalidateQueries({ queryKey: ["desktop-servers"] })}
            className="rounded-lg border border-slate-700 bg-slate-900 hover:border-indigo-500 p-1.5 text-slate-300"
            title="상태 새로고침"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-300">
          {errorMsg}
        </div>
      )}

      {showAdd && (
        <form
          onSubmit={handleAddServer}
          className="rounded-xl border border-indigo-500/40 bg-slate-900/90 p-5 grid grid-cols-1 md:grid-cols-3 gap-3 text-xs"
        >
          <input
            value={formId}
            onChange={(e) => setFormId(e.target.value)}
            placeholder="ID (예: my-app)"
            required
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white font-mono"
          />
          <input
            value={formName}
            onChange={(e) => setFormName(e.target.value)}
            placeholder="표시 이름"
            required
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
          />
          <input
            type="number"
            value={formPort}
            onChange={(e) => setFormPort(e.target.value)}
            placeholder="포트 (예: 4000)"
            required
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white font-mono"
          />
          <input
            value={formCwd}
            onChange={(e) => setFormCwd(e.target.value)}
            placeholder="작업 폴더 절대경로 (예: /path/to/my-app)"
            required
            className="md:col-span-2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white font-mono"
          />
          <div className="flex gap-2">
            <input
              value={formCmd}
              onChange={(e) => setFormCmd(e.target.value)}
              placeholder="명령 (npm)"
              required
              className="w-24 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white font-mono"
            />
            <input
              value={formArgs}
              onChange={(e) => setFormArgs(e.target.value)}
              placeholder="인자 (run dev)"
              className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white font-mono"
            />
          </div>
          <label className="flex items-center gap-2 text-slate-300">
            <input
              type="checkbox"
              checked={formProd}
              onChange={(e) => setFormProd(e.target.checked)}
            />
            상용 보호 (중지 시 2중 확인)
          </label>
          <div className="md:col-span-2 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowAdd(false)}
              className="rounded-lg border border-slate-700 px-3 py-1.5 text-slate-300"
            >
              취소
            </button>
            <button
              type="submit"
              className="rounded-lg bg-indigo-600 hover:bg-indigo-500 px-4 py-1.5 font-medium text-white"
            >
              등록
            </button>
          </div>
        </form>
      )}

      <div data-tour="server-list" className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        {servers.map((srv) => {
          const isBusy = busyId === srv.id;
          return (
            <div
              key={srv.id}
              className={`rounded-xl border p-5 transition ${
                srv.running
                  ? "border-emerald-500/30 bg-slate-900/80"
                  : "border-slate-800 bg-slate-900/40"
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span
                      className={`h-2.5 w-2.5 rounded-full ${
                        srv.running
                          ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]"
                          : "bg-slate-600"
                      }`}
                    />
                    <h3 className="text-sm font-semibold text-white">{srv.name}</h3>
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] text-sky-300">
                      :{srv.port}
                    </span>
                    {srv.isProduction && (
                      <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 border border-amber-500/30 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                        <ShieldAlert className="h-3 w-3" />
                        상용 연결됨
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-400 mt-1">{srv.description}</p>
                  <p className="text-[11px] font-mono text-slate-500 mt-1 truncate">
                    {srv.cwd} · {srv.command} {srv.args.join(" ")}
                    {srv.pids.length > 0 && ` · PID ${srv.pids.join(",")}`}
                  </p>
                </div>

                <button
                  onClick={() => ops.openExternal(srv.url)}
                  className="shrink-0 rounded-lg border border-slate-700 p-1.5 text-slate-400 hover:border-indigo-500 hover:text-white"
                  title={`${srv.url} 열기`}
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                </button>
              </div>

              <div className="mt-4 pt-3 border-t border-slate-800/80 flex flex-wrap items-center gap-2">
                {!srv.running ? (
                  <button
                    disabled={isBusy || !srv.exists}
                    onClick={() => runAction(srv, "start")}
                    className="flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 px-3 py-1.5 text-xs font-medium text-white transition"
                  >
                    <Play className="h-3.5 w-3.5" />
                    {isBusy ? "시작 중..." : "시작"}
                  </button>
                ) : (
                  <>
                    <button
                      disabled={isBusy}
                      onClick={() => runAction(srv, "restart")}
                      className="flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 px-3 py-1.5 text-xs font-medium text-white transition"
                    >
                      <RotateCw className="h-3.5 w-3.5" />
                      재시작
                    </button>
                    <button
                      disabled={isBusy}
                      onClick={() => runAction(srv, "stop")}
                      className="flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 disabled:opacity-40 px-3 py-1.5 text-xs font-medium text-rose-300 transition"
                    >
                      <Square className="h-3.5 w-3.5" />
                      중지
                    </button>
                  </>
                )}

                <button
                  onClick={() => setLogTarget(srv)}
                  className="ml-auto flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 hover:border-slate-500 px-3 py-1.5 text-xs text-slate-300 transition"
                >
                  <Terminal className="h-3.5 w-3.5" />
                  로그 보기
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* 로그 뷰어 모달 */}
      {logTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-4xl rounded-2xl border border-slate-700 bg-slate-950 shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3 bg-slate-900">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <Terminal className="h-4 w-4 text-indigo-400" />
                {logTarget.name} 로그 (`~/.devops-hub/logs/{logTarget.id}.log`)
              </div>
              <button
                onClick={() => setLogTarget(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <pre className="h-[60vh] overflow-auto p-4 text-[11px] font-mono text-slate-300 leading-relaxed whitespace-pre-wrap">
              {logsQ.data ?? "로그 불러오는 중..."}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}
