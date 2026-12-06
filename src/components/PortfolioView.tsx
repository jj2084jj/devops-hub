import { useQuery } from "@tanstack/react-query";
import { Activity, AlertTriangle, ArrowUpRight, Layers, Users } from "lucide-react";
import { cmsApi } from "../lib/api";

interface Props {
  days: number;
  env: string;
  onSelectService: (id: string) => void;
}

export function PortfolioView({ days, env, onSelectService }: Props) {
  const { data, isLoading, error } = useQuery({
    queryKey: ["portfolio", days, env],
    queryFn: () => cmsApi.portfolio(days, env),
  });

  if (isLoading) {
    return <div className="text-sm text-slate-400 py-12">전체 현황 불러오는 중...</div>;
  }
  if (error || !data) {
    return (
      <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-300">
        데이터 로드 실패: {error instanceof Error ? error.message : "알 수 없는 오류"}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* KPI 요약 카드 */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard
          label="등록 서비스"
          value={`${data.total_services}개`}
          icon={<Layers className="h-4 w-4 text-indigo-400" />}
        />
        <KpiCard
          label={`기간 총 방문자 (${days}일)`}
          value={data.total_uv.toLocaleString()}
          icon={<Users className="h-4 w-4 text-emerald-400" />}
        />
        <KpiCard
          label={`기간 총 이벤트 (${days}일)`}
          value={data.total_events.toLocaleString()}
          icon={<Activity className="h-4 w-4 text-sky-400" />}
        />
        <KpiCard
          label="큐 드롭 이벤트"
          value={data.dropped_events.toLocaleString()}
          icon={
            <AlertTriangle
              className={`h-4 w-4 ${data.dropped_events > 0 ? "text-amber-400" : "text-slate-500"}`}
            />
          }
          sub={data.dropped_events === 0 ? "정상 (유실 없음)" : "DB 부하 점검 필요"}
        />
      </div>

      {/* 서비스별 카드 그리드 */}
      <div data-tour="portfolio-cards">
        <h2 className="text-sm font-semibold text-slate-200 mb-3">서비스별 현황</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {data.services.map((svc) => {
            const diff = svc.today_uv - svc.yesterday_uv;
            const diffLabel =
              svc.yesterday_uv === 0
                ? svc.today_uv > 0
                  ? "+NEW"
                  : "변동 없음"
                : `${diff >= 0 ? "+" : ""}${Math.round((diff / svc.yesterday_uv) * 100)}%`;

            return (
              <button
                key={svc.id}
                onClick={() => onSelectService(svc.id)}
                className="group text-left rounded-xl border border-slate-800 bg-slate-900/70 hover:border-indigo-500/60 hover:bg-slate-900 p-5 transition"
              >
                <div className="flex items-start justify-between mb-4">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-white">{svc.name}</span>
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[11px] font-mono text-slate-400">
                        {svc.id}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 mt-1">
                      최근 수신:{" "}
                      {svc.last_event_at
                        ? new Date(svc.last_event_at).toLocaleString("ko-KR")
                        : "아직 수신 없음"}
                    </p>
                  </div>
                  <ArrowUpRight className="h-4 w-4 text-slate-600 group-hover:text-indigo-400 transition" />
                </div>

                <div className="grid grid-cols-3 gap-2 pt-3 border-t border-slate-800/80">
                  <div>
                    <p className="text-[11px] text-slate-400">오늘 UV</p>
                    <p className="text-base font-semibold text-white">
                      {svc.today_uv.toLocaleString()}
                    </p>
                    <p
                      className={`text-[11px] ${
                        diff > 0
                          ? "text-emerald-400"
                          : diff < 0
                            ? "text-rose-400"
                            : "text-slate-500"
                      }`}
                    >
                      전일비 {diffLabel}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-400">{days}일 UV</p>
                    <p className="text-base font-semibold text-slate-200">
                      {svc.period_uv.toLocaleString()}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-400">{days}일 이벤트</p>
                    <p className="text-base font-semibold text-slate-200">
                      {svc.period_events.toLocaleString()}
                    </p>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function KpiCard({
  label,
  value,
  icon,
  sub,
}: {
  label: string;
  value: string;
  icon: React.ReactNode;
  sub?: string;
}) {
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
      <div className="flex items-center justify-between mb-2">
        <span className="text-xs text-slate-400">{label}</span>
        {icon}
      </div>
      <div className="text-2xl font-bold text-white">{value}</div>
      {sub && <div className="text-[11px] text-slate-500 mt-1">{sub}</div>}
    </div>
  );
}
