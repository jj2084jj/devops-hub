import React, { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { PlusCircle, Save } from "lucide-react";
import { cmsApi, ServiceRecord } from "../lib/api";

interface Props {
  services: ServiceRecord[];
  onCreated: (id: string) => void;
}

export function RegistryView({ services, onCreated }: Props) {
  const qc = useQueryClient();
  const [id, setId] = useState("");
  const [name, setName] = useState("");
  const [origins, setOrigins] = useState("http://localhost:5173");
  const [funnelSteps, setFunnelSteps] = useState("page_view, signup, core_action, share_click");
  const [error, setError] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: cmsApi.upsertService,
    onSuccess: (saved) => {
      qc.invalidateQueries({ queryKey: ["services"] });
      qc.invalidateQueries({ queryKey: ["portfolio"] });
      setId("");
      setName("");
      setError(null);
      onCreated(saved.id);
    },
    onError: (err) => {
      setError(err instanceof Error ? err.message : "저장 실패");
    },
  });

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    mutation.mutate({
      id,
      name,
      allowed_origins: origins
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      funnel_steps: funnelSteps
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      is_active: true,
    });
  }

  function loadForEdit(svc: ServiceRecord) {
    setId(svc.id);
    setName(svc.name);
    setOrigins((svc.allowed_origins ?? []).join(", "));
    setFunnelSteps((svc.funnel_steps ?? []).join(", "));
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      <div
        data-tour="registry-form"
        className="rounded-xl border border-slate-800 bg-slate-900/70 p-6"
      >
        <div className="flex items-center gap-2 mb-4">
          <PlusCircle className="h-4 w-4 text-indigo-400" />
          <h2 className="text-sm font-semibold text-white">새 서비스 등록 / 퍼널 수정</h2>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs text-slate-400 mb-1">
              서비스 ID (영문/숫자/-/_)
            </label>
            <input
              value={id}
              onChange={(e) => setId(e.target.value)}
              placeholder="예: my-blog"
              required
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white font-mono focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs text-slate-400 mb-1">서비스 표시명</label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="예: 내 기술 블로그"
              required
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs text-slate-400 mb-1">
              허용 Origin (쉼표로 구분)
            </label>
            <input
              value={origins}
              onChange={(e) => setOrigins(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white font-mono focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs text-slate-400 mb-1">
              핵심 퍼널 단계 이벤트명 (순서대로 쉼표 구분, 최대 8개)
            </label>
            <input
              value={funnelSteps}
              onChange={(e) => setFunnelSteps(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white font-mono focus:border-indigo-500 focus:outline-none"
            />
          </div>

          {error && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs text-rose-300">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={mutation.isPending}
            className="flex items-center justify-center gap-2 w-full rounded-lg bg-indigo-600 hover:bg-indigo-500 py-2.5 text-sm font-medium text-white transition"
          >
            <Save className="h-4 w-4" />
            {mutation.isPending ? "저장 중..." : "서비스 저장 및 대시보드 열기"}
          </button>
        </form>
      </div>

      <div
        data-tour="registry-list"
        className="rounded-xl border border-slate-800 bg-slate-900/70 p-6"
      >
        <h2 className="text-sm font-semibold text-white mb-4">
          등록된 서비스 목록 ({services.length})
        </h2>
        <div className="space-y-3">
          {services.map((svc) => (
            <div
              key={svc.id}
              className="rounded-lg border border-slate-800 bg-slate-950/70 p-4 flex items-start justify-between gap-3"
            >
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-sm text-white">{svc.name}</span>
                  <span className="font-mono text-[11px] text-indigo-300">{svc.id}</span>
                </div>
                <p className="text-[11px] text-slate-400 font-mono">
                  퍼널: {(svc.funnel_steps ?? []).join(" → ")}
                </p>
                <p className="text-[11px] text-slate-500 font-mono">
                  key: {svc.write_key}
                </p>
              </div>
              <button
                onClick={() => loadForEdit(svc)}
                className="rounded-md border border-slate-700 px-2.5 py-1 text-xs text-slate-300 hover:border-indigo-500 hover:text-white"
              >
                편집
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
