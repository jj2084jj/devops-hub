import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Check, Code2, Copy, Filter, GitFork, List, TrendingUp, X } from "lucide-react";
import { cmsApi } from "../lib/api";
import { generateTrackingSnippet } from "../lib/snippet";

interface Props {
  serviceId: string;
  serviceName: string;
  writeKey?: string;
  days: number;
  env: string;
}

type TabKey = "overview" | "funnel" | "events" | "snippet";

export function ServiceDashboardView({ serviceId, serviceName, writeKey, days, env }: Props) {
  const [tab, setTab] = useState<TabKey>("overview");
  const [funnelMode, setFunnelMode] = useState<"strict" | "loose">("strict");
  const [eventFilter, setEventFilter] = useState("");
  const [visitorFilter, setVisitorFilter] = useState("");
  const [includeBots, setIncludeBots] = useState(false);
  const [copied, setCopied] = useState(false);

  const overviewQ = useQuery({
    queryKey: ["service-overview", serviceId, days, env],
    queryFn: () => cmsApi.serviceOverview(serviceId, days, env),
    enabled: tab === "overview",
  });

  const funnelQ = useQuery({
    queryKey: ["service-funnel", serviceId, days, env, funnelMode],
    queryFn: () => cmsApi.serviceFunnel(serviceId, days, env, funnelMode),
    enabled: tab === "funnel",
  });

  const eventsQ = useQuery({
    queryKey: ["service-events", serviceId, eventFilter, visitorFilter, env, includeBots],
    queryFn: () =>
      cmsApi.serviceEvents(serviceId, {
        event_name: eventFilter || undefined,
        visitor_id: visitorFilter || undefined,
        env,
        include_bots: includeBots,
        limit: 100,
      }),
    enabled: tab === "events",
  });

  const snippet = generateTrackingSnippet(serviceId, writeKey);

  function copySnippet() {
    navigator.clipboard.writeText(snippet);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-white flex items-center gap-2">
            {serviceName}
            <span className="rounded bg-slate-800 px-2 py-0.5 text-xs font-mono text-indigo-300">
              {serviceId}
            </span>
          </h2>
        </div>

        <div
          data-tour="service-tabs"
          className="flex items-center gap-1 rounded-xl border border-slate-800 bg-slate-900 p-1"
        >
          <TabBtn active={tab === "overview"} onClick={() => setTab("overview")} icon={<TrendingUp className="h-3.5 w-3.5" />} label="개요" />
          <TabBtn active={tab === "funnel"} onClick={() => setTab("funnel")} icon={<GitFork className="h-3.5 w-3.5" />} label="퍼널" />
          <TabBtn active={tab === "events"} onClick={() => setTab("events")} icon={<List className="h-3.5 w-3.5" />} label="실시간 로그" />
          <TabBtn active={tab === "snippet"} onClick={() => setTab("snippet")} icon={<Code2 className="h-3.5 w-3.5" />} label="연동 스니펫" />
        </div>
      </div>

      {/* 1. 개요 탭 */}
      <div data-tour="service-content">
      {tab === "overview" && (
        <div className="space-y-5">
          {overviewQ.isLoading && <div className="text-sm text-slate-400">집계 로딩 중...</div>}
          {overviewQ.data && (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <MiniKpi label="고유 방문자 (UV)" value={overviewQ.data.unique_visitors} />
                <MiniKpi label="고유 세션" value={overviewQ.data.unique_sessions} />
                <MiniKpi label="총 이벤트" value={overviewQ.data.total_events} />
              </div>

              <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5">
                <h3 className="text-sm font-semibold text-slate-200 mb-4">
                  일별 추이 (KST 기준)
                </h3>
                {overviewQ.data.daily_series.length === 0 ? (
                  <p className="text-xs text-slate-500 py-10 text-center">
                    선택한 기간/환경에 수집된 데이터가 없습니다.
                  </p>
                ) : (
                  <div className="h-64">
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart data={overviewQ.data.daily_series}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                        <XAxis dataKey="event_date_kst" stroke="#64748b" fontSize={11} />
                        <YAxis stroke="#64748b" fontSize={11} />
                        <Tooltip
                          contentStyle={{
                            backgroundColor: "#0f172a",
                            border: "1px solid #334155",
                            borderRadius: "8px",
                            fontSize: "12px",
                          }}
                        />
                        <Area
                          type="monotone"
                          dataKey="unique_visitors"
                          name="고유 방문자(UV)"
                          stroke="#6366f1"
                          fill="#6366f1"
                          fillOpacity={0.25}
                        />
                        <Area
                          type="monotone"
                          dataKey="total_events"
                          name="총 이벤트"
                          stroke="#10b981"
                          fill="#10b981"
                          fillOpacity={0.12}
                        />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                <RankTable title="이벤트 TOP 15" rows={overviewQ.data.top_events} />
                <RankTable title="유입 UTM Source" rows={overviewQ.data.top_utm_sources} />
                <RankTable title="유입 Referrer" rows={overviewQ.data.top_referrers} />
              </div>
            </>
          )}
        </div>
      )}

      {/* 2. 퍼널 탭 */}
      {tab === "funnel" && (
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-white">핵심 전환 퍼널</h3>
              <p className="text-xs text-slate-400 mt-0.5">
                {funnelMode === "strict"
                  ? "Strict 모드: 이전 단계를 통과한 방문자가 이후 시각에 다음 단계를 완료한 경우만 집계 (역전 방지)"
                  : "Loose 모드: 순서와 무관하게 각 단계별 고유 방문자 수 단순 집계"}
              </p>
            </div>
            <div className="flex rounded-lg border border-slate-700 bg-slate-950 p-0.5 text-xs">
              <button
                onClick={() => setFunnelMode("strict")}
                className={`px-3 py-1 rounded-md transition ${
                  funnelMode === "strict" ? "bg-indigo-600 text-white" : "text-slate-400"
                }`}
              >
                Strict (권장)
              </button>
              <button
                onClick={() => setFunnelMode("loose")}
                className={`px-3 py-1 rounded-md transition ${
                  funnelMode === "loose" ? "bg-indigo-600 text-white" : "text-slate-400"
                }`}
              >
                Loose
              </button>
            </div>
          </div>

          {funnelQ.isLoading && <div className="text-sm text-slate-400">퍼널 계산 중...</div>}
          {funnelQ.data && (
            <div className="space-y-3">
              {funnelQ.data.steps.map((s, idx) => (
                <div key={s.step} className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <div className="flex items-center gap-2">
                      <span className="flex h-5 w-5 items-center justify-center rounded-full bg-indigo-500/20 text-indigo-300 font-semibold text-[11px]">
                        {idx + 1}
                      </span>
                      <span className="font-mono text-slate-200">{s.step}</span>
                    </div>
                    <div className="flex items-center gap-4 text-slate-300">
                      <span className="font-semibold text-white">
                        {s.visitors.toLocaleString()}명
                      </span>
                      <span className="text-indigo-300 w-20 text-right">
                        전체 {s.conversion_from_first}%
                      </span>
                      {idx > 0 && (
                        <span className="text-slate-400 w-24 text-right">
                          전단계 {s.conversion_from_prev}%
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="h-3 w-full rounded-full bg-slate-800 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-sky-400 transition-all"
                      style={{ width: `${Math.min(100, s.conversion_from_first)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 3. 실시간 로그 & 방문자 타임라인 탭 */}
      {tab === "events" && (
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <Filter className="h-3.5 w-3.5" />
            </div>
            <input
              value={eventFilter}
              onChange={(e) => setEventFilter(e.target.value)}
              placeholder="이벤트명 필터 (예: page_view)"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
            />
            <div className="relative">
              <input
                value={visitorFilter}
                onChange={(e) => setVisitorFilter(e.target.value)}
                placeholder="visitor_id 여정 추적"
                className="rounded-lg border border-slate-700 bg-slate-950 pl-3 pr-7 py-1.5 text-xs text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
              />
              {visitorFilter && (
                <button
                  onClick={() => setVisitorFilter("")}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-white"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            <label className="flex items-center gap-1.5 text-xs text-slate-400 cursor-pointer">
              <input
                type="checkbox"
                checked={includeBots}
                onChange={(e) => setIncludeBots(e.target.checked)}
                className="rounded border-slate-700 bg-slate-950"
              />
              봇 트래픽 포함
            </label>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 text-slate-400">
                <tr>
                  <th className="py-2 pr-3">시각 (KST)</th>
                  <th className="py-2 pr-3">이벤트</th>
                  <th className="py-2 pr-3">방문자 (클릭 시 여정 보기)</th>
                  <th className="py-2 pr-3">경로 / UTM</th>
                  <th className="py-2">Properties</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {eventsQ.data?.map((ev) => (
                  <tr key={ev.id} className="hover:bg-slate-800/40">
                    <td className="py-2 pr-3 whitespace-nowrap text-slate-400 font-mono">
                      {new Date(ev.created_at).toLocaleString("ko-KR")}
                    </td>
                    <td className="py-2 pr-3 whitespace-nowrap">
                      <span className="rounded bg-indigo-500/15 px-2 py-0.5 font-mono text-indigo-300">
                        {ev.event_name}
                      </span>
                      {ev.is_bot && (
                        <span className="ml-1 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] text-amber-300">
                          BOT
                        </span>
                      )}
                    </td>
                    <td className="py-2 pr-3 whitespace-nowrap">
                      <button
                        onClick={() => setVisitorFilter(ev.visitor_id)}
                        className="font-mono text-sky-400 hover:underline"
                      >
                        {ev.visitor_id.slice(0, 18)}
                      </button>
                    </td>
                    <td className="py-2 pr-3 text-slate-300">
                      <div>{ev.page_path ?? "-"}</div>
                      {ev.utm_source && (
                        <div className="text-[11px] text-emerald-400">
                          utm: {ev.utm_source}
                        </div>
                      )}
                    </td>
                    <td className="py-2 font-mono text-[11px] text-slate-400 max-w-xs truncate">
                      {JSON.stringify(ev.properties)}
                    </td>
                  </tr>
                ))}
                {eventsQ.data?.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-10 text-center text-slate-500">
                      조건에 맞는 이벤트가 없습니다.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 4. 연동 스니펫 탭 */}
      {tab === "snippet" && (
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold text-white">
                {serviceName} 프론트엔드 트래킹 스니펫
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                이 파일을 서비스 프론트엔드에 붙여넣고 <code>trackEvent("page_view")</code> 형태로 호출하세요.
              </p>
            </div>
            <button
              onClick={copySnippet}
              className="flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 px-3 py-1.5 text-xs font-medium text-white transition"
            >
              {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? "복사 완료" : "스니펫 복사"}
            </button>
          </div>
          <pre className="overflow-x-auto rounded-lg border border-slate-800 bg-slate-950 p-4 text-xs text-slate-300 font-mono leading-relaxed">
            {snippet}
          </pre>
        </div>
      )}
      </div>
    </div>
  );
}

function TabBtn({
  active,
  onClick,
  icon,
  label,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
}) {
  return (
    <button
      onClick={onClick}
      className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
        active ? "bg-indigo-600 text-white" : "text-slate-400 hover:text-white"
      }`}
    >
      {icon}
      {label}
    </button>
  );
}

function MiniKpi({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
      <p className="text-xs text-slate-400">{label}</p>
      <p className="text-2xl font-bold text-white mt-1">{value.toLocaleString()}</p>
    </div>
  );
}

function RankTable({
  title,
  rows,
}: {
  title: string;
  rows: { label: string; total_events: number; unique_visitors: number }[];
}) {
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
      <h4 className="text-xs font-semibold text-slate-300 mb-3">{title}</h4>
      {rows.length === 0 ? (
        <p className="text-xs text-slate-500 py-4 text-center">데이터 없음</p>
      ) : (
        <div className="space-y-2">
          {rows.map((r) => (
            <div key={r.label} className="flex items-center justify-between text-xs gap-2">
              <span className="truncate font-mono text-slate-300">{r.label}</span>
              <span className="whitespace-nowrap text-slate-400">
                <strong className="text-white">{r.unique_visitors}</strong> UV · {r.total_events}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
