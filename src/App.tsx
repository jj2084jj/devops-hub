import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BookOpen,
  Cpu,
  EyeOff,
  LayoutDashboard,
  LogOut,
  PlusSquare,
  RefreshCw,
  Server,
} from "lucide-react";
import { cmsApi } from "./lib/api";
import { LoginView } from "./components/LoginView";
import { PortfolioView } from "./components/PortfolioView";
import { ServiceDashboardView } from "./components/ServiceDashboardView";
import { RegistryView } from "./components/RegistryView";
import { ServerManagerView } from "./components/ServerManagerView";
import {
  OnboardingPageKey,
  PageOnboardingGuide,
  resetAllOnboardingGuides,
} from "./components/PageOnboardingGuide";

type Page =
  | { kind: "servers" }
  | { kind: "portfolio" }
  | { kind: "service"; id: string }
  | { kind: "registry" };

export default function App() {
  const qc = useQueryClient();
  const isDesktop = Boolean(window.desktopOps?.isDesktop);
  const [page, setPage] = useState<Page>({
    kind: isDesktop ? "servers" : "portfolio",
  });
  const [days, setDays] = useState<number>(7);
  const [env, setEnv] = useState<string>("prod");
  const [optOut, setOptOut] = useState<boolean>(
    () => localStorage.getItem("cms_opt_out") === "1"
  );
  const [guideRevision, setGuideRevision] = useState<number>(0);

  const authQ = useQuery({
    queryKey: ["auth-me"],
    queryFn: cmsApi.me,
    retry: false,
  });

  const authenticated = Boolean(authQ.data?.authenticated);

  const servicesQ = useQuery({
    queryKey: ["services"],
    queryFn: cmsApi.listServices,
    enabled: authenticated,
  });

  // 웹 브라우저 모드에서는 로그인 화면 먼저 표시
  // 데스크탑 앱 모드에서는 백엔드가 꺼져 있어도 '서버 관리' 탭으로 바로 진입 가능!
  if (!isDesktop && authQ.isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-950 text-sm text-slate-400">
        인증 상태 확인 중...
      </div>
    );
  }

  if (!isDesktop && !authenticated) {
    return (
      <LoginView
        onSuccess={() => {
          qc.invalidateQueries({ queryKey: ["auth-me"] });
        }}
      />
    );
  }

  const services = servicesQ.data ?? [];
  const activeService =
    page.kind === "service"
      ? services.find((s) => s.id === page.id)
      : undefined;

  function toggleOptOut() {
    const next = !optOut;
    setOptOut(next);
    if (next) {
      localStorage.setItem("cms_opt_out", "1");
    } else {
      localStorage.removeItem("cms_opt_out");
    }
  }

  async function handleLogout() {
    await cmsApi.logout().catch(() => {});
    qc.invalidateQueries({ queryKey: ["auth-me"] });
  }

  const needsAuthForCurrentPage = page.kind !== "servers" && !authenticated;
  const activeGuideKey: OnboardingPageKey = needsAuthForCurrentPage
    ? "login"
    : page.kind;

  function handleResetTutorials() {
    resetAllOnboardingGuides();
    setGuideRevision((v) => v + 1);
  }

  return (
    <div className="min-h-screen flex bg-slate-950 text-slate-100">
      {/* 좌측 사이드바 */}
      <aside className="w-60 shrink-0 border-r border-slate-800 bg-slate-900/60 flex flex-col justify-between p-4">
        <div className="space-y-6">
          <div>
            <h1 className="text-base font-bold text-white tracking-tight">
              DevOps Hub
            </h1>
            <p className="text-[11px] text-slate-500">
              {isDesktop ? "데스크탑 서버 & 트래킹 매니저" : "멀티 서비스 통합 트래킹"}
            </p>
          </div>

          <nav data-tour="sidebar-nav" className="space-y-1">
            {isDesktop && (
              <button
                onClick={() => setPage({ kind: "servers" })}
                className={`w-full flex items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-medium transition ${
                  page.kind === "servers"
                    ? "bg-indigo-600 text-white"
                    : "text-slate-300 hover:bg-slate-800"
                }`}
              >
                <Cpu className="h-4 w-4" />
                서버 관리
              </button>
            )}

            <button
              onClick={() => setPage({ kind: "portfolio" })}
              className={`w-full flex items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-medium transition ${
                page.kind === "portfolio"
                  ? "bg-indigo-600 text-white"
                  : "text-slate-300 hover:bg-slate-800"
              }`}
            >
              <LayoutDashboard className="h-4 w-4" />
              전체 트래킹 현황
            </button>

            <button
              onClick={() => setPage({ kind: "registry" })}
              className={`w-full flex items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-medium transition ${
                page.kind === "registry"
                  ? "bg-indigo-600 text-white"
                  : "text-slate-300 hover:bg-slate-800"
              }`}
            >
              <PlusSquare className="h-4 w-4" />
              서비스 관리
            </button>
          </nav>

          <div>
            <div className="px-3 mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              내 서비스 ({services.length})
            </div>
            <div className="space-y-1">
              {services.map((svc) => (
                <button
                  key={svc.id}
                  onClick={() => setPage({ kind: "service", id: svc.id })}
                  className={`w-full flex items-center gap-2.5 rounded-lg px-3 py-2 text-xs transition ${
                    page.kind === "service" && page.id === svc.id
                      ? "bg-slate-800 text-white font-medium"
                      : "text-slate-400 hover:bg-slate-800/60 hover:text-slate-200"
                  }`}
                >
                  <Server className="h-3.5 w-3.5 text-indigo-400 shrink-0" />
                  <span className="truncate">{svc.name}</span>
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="space-y-2 pt-4 border-t border-slate-800">
          <button
            onClick={handleResetTutorials}
            className="w-full flex items-center gap-2 rounded-lg px-3 py-2 text-xs text-slate-400 hover:bg-slate-800 hover:text-indigo-300 transition"
          >
            <BookOpen className="h-3.5 w-3.5" />
            튜토리얼 다시 보기
          </button>

          <button
            data-tour="opt-out-btn"
            onClick={toggleOptOut}
            className={`w-full flex items-center gap-2 rounded-lg px-3 py-2 text-xs transition ${
              optOut
                ? "bg-amber-500/15 text-amber-300 border border-amber-500/30"
                : "text-slate-400 hover:bg-slate-800"
            }`}
          >
            <EyeOff className="h-3.5 w-3.5" />
            {optOut ? "내 트래킹 제외됨" : "내 브라우저 제외"}
          </button>

          {authenticated && (
            <button
              onClick={handleLogout}
              className="w-full flex items-center gap-2 rounded-lg px-3 py-2 text-xs text-slate-400 hover:bg-slate-800 hover:text-rose-300 transition"
            >
              <LogOut className="h-3.5 w-3.5" />
              로그아웃
            </button>
          )}
        </div>
      </aside>

      {/* 메인 콘텐츠 */}
      <main className="flex-1 min-w-0 flex flex-col">
        {/* 상단 필터 바 */}
        <header className="h-14 border-b border-slate-800 px-6 flex items-center justify-between gap-4 bg-slate-900/30">
          <div className="text-xs text-slate-400">
            CMS API:{" "}
            {authQ.isError ? (
              <span className="text-amber-400">
                오프라인 (서버 관리에서 :8090 DevOps Hub 서버를 켜세요)
              </span>
            ) : authQ.data?.db_connected ? (
              <span className="text-emerald-400">PostgreSQL 연결됨</span>
            ) : (
              <span className="text-slate-400">확인 중</span>
            )}
          </div>

          <div data-tour="header-filters" className="flex items-center gap-2">
            <select
              value={env}
              onChange={(e) => setEnv(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
            >
              <option value="prod">운영 (prod)</option>
              <option value="dev">개발 (dev)</option>
              <option value="all">전체 환경</option>
            </select>

            <select
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
              className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
            >
              <option value={1}>최근 24시간</option>
              <option value={7}>최근 7일</option>
              <option value={30}>최근 30일</option>
              <option value={90}>최근 90일</option>
            </select>

            <button
              onClick={() => qc.invalidateQueries()}
              className="rounded-lg border border-slate-700 bg-slate-900 hover:border-indigo-500 p-1.5 text-slate-300"
              title="새로고침"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          </div>
        </header>

        <div className="p-6 flex-1 overflow-y-auto">
          <PageOnboardingGuide
            key={`${activeGuideKey}-${guideRevision}`}
            pageKey={activeGuideKey}
            onDismissAll={() => setGuideRevision((v) => v + 1)}
          />

          {page.kind === "servers" && <ServerManagerView />}

          {needsAuthForCurrentPage && (
            <div className="max-w-md mx-auto pt-8">
              <LoginView
                onSuccess={() => {
                  qc.invalidateQueries({ queryKey: ["auth-me"] });
                }}
              />
            </div>
          )}

          {!needsAuthForCurrentPage && page.kind === "portfolio" && (
            <PortfolioView
              days={days}
              env={env}
              onSelectService={(id) => setPage({ kind: "service", id })}
            />
          )}
          {!needsAuthForCurrentPage && page.kind === "service" && (
            <ServiceDashboardView
              serviceId={page.id}
              serviceName={activeService?.name ?? page.id}
              writeKey={activeService?.write_key}
              days={days}
              env={env}
            />
          )}
          {!needsAuthForCurrentPage && page.kind === "registry" && (
            <RegistryView
              services={services}
              onCreated={(id) => setPage({ kind: "service", id })}
            />
          )}
        </div>
      </main>
    </div>
  );
}
