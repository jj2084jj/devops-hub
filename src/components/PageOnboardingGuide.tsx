import { useCallback, useEffect, useState } from "react";
import { ArrowLeft, ArrowRight, Check, Gamepad2, X } from "lucide-react";

const STORAGE_KEY = "cms_game_tour_seen_v1";

export type OnboardingPageKey =
  | "servers"
  | "portfolio"
  | "registry"
  | "service"
  | "login";

interface TourStep {
  selector: string;
  badge: string;
  title: string;
  description: string;
}

const PAGE_TOURS: Record<OnboardingPageKey, TourStep[]> = {
  servers: [
    {
      selector: '[data-tour="sidebar-nav"]',
      badge: "STEP 1 · 메인 메뉴",
      title: "모든 기능을 여기서 오갑니다",
      description:
        "서버 ON·OFF 제어, 전체 서비스 트래킹 현황, 새 서비스 등록까지 좌측 사이드바에서 한 번에 이동할 수 있어요.",
    },
    {
      selector: '[data-tour="server-add-btn"]',
      badge: "STEP 2 · 서버 등록",
      title: "내 프로젝트를 1분 만에 추가하세요",
      description:
        "포트와 프로젝트 폴더만 입력하면 어떤 로컬/상용 서버든 목록에 추가해 원클릭으로 제어할 수 있습니다.",
    },
    {
      selector: '[data-tour="server-list"]',
      badge: "STEP 3 · 원클릭 제어",
      title: "초록불은 실행 중, 시작 버튼은 꺼짐!",
      description:
        "시작·중지·재시작·실시간 로그를 바로 조작하세요. [상용 연결됨] 배지가 있는 서버는 실수 방지를 위해 2중 확인창이 뜹니다.",
    },
  ],
  login: [
    {
      selector: '[data-tour="login-card"]',
      badge: "QUEST · 관리자 인증",
      title: "관리자 비밀번호로 대시보드를 잠금 해제하세요",
      description:
        ".env 파일의 ADMIN_PASSWORD(로컬 기본값: admin1234)를 입력하면 트래킹 현황이 열립니다. 연결이 안 되면 좌측 [서버 관리]에서 :8090 서버를 먼저 켜주세요!",
    },
  ],
  portfolio: [
    {
      selector: '[data-tour="header-filters"]',
      badge: "STEP 1 · 환경 & 기간 필터",
      title: "운영(prod)과 개발(dev) 트래픽을 분리해요",
      description:
        "테스트 트래픽이 섞이지 않도록 운영/개발 환경과 조회 기간(24시간~90일)을 실시간으로 전환할 수 있습니다.",
    },
    {
      selector: '[data-tour="opt-out-btn"]',
      badge: "STEP 2 · 내 브라우저 제외",
      title: "내 테스트 클릭은 통계에서 제외하세요",
      description:
        "이 토글을 켜두면 지금 사용 중인 브라우저의 방문·클릭이 서비스 통계에 집계되지 않아 데이터가 깔끔하게 유지됩니다.",
    },
    {
      selector: '[data-tour="portfolio-cards"]',
      badge: "STEP 3 · 서비스 드릴다운",
      title: "서비스 카드를 눌러 상세 분석으로 들어가세요",
      description:
        "각 서비스의 오늘 방문자(UV)와 전일 대비 증감률을 비교하고, 클릭하면 퍼널·UTM·실시간 로그까지 확인할 수 있어요.",
    },
  ],
  registry: [
    {
      selector: '[data-tour="registry-form"]',
      badge: "STEP 1 · 노코드 서비스 등록",
      title: "코드 수정 없이 새 대시보드를 만드세요",
      description:
        "서비스 ID와 퍼널 단계 이벤트명을 입력하고 저장하면, 전용 대시보드와 트래킹 스니펫이 자동으로 생성됩니다.",
    },
    {
      selector: '[data-tour="registry-list"]',
      badge: "STEP 2 · 퍼널 & 키 관리",
      title: "등록된 서비스를 언제든 편집할 수 있어요",
      description:
        "편집 버튼을 눌러 퍼널 단계나 허용 Origin을 수정하면 즉시 대시보드에 반영됩니다.",
    },
  ],
  service: [
    {
      selector: '[data-tour="service-tabs"]',
      badge: "STEP 1 · 4가지 핵심 분석 탭",
      title: "개요 · Strict 퍼널 · 실시간 로그 · 스니펫",
      description:
        "Strict 퍼널로 단계 역전 없는 정확한 전환율을 보고, 실시간 로그에서 visitor_id를 클릭해 개별 유저의 클릭 여정을 추적해 보세요.",
    },
    {
      selector: '[data-tour="service-content"]',
      badge: "STEP 2 · 실시간 데이터 뷰",
      title: "선택한 탭의 차트와 스니펫이 여기 표시됩니다",
      description:
        "[연동 스니펫] 탭에서 npm install devops-hub-tracker 코드를 복사해 서비스에 붙이면 바로 데이터가 들어옵니다!",
    },
  ],
};

function loadSeenMap(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveSeenMap(map: Record<string, boolean>) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore
  }
}

export function resetAllOnboardingGuides() {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}

function dismissAll() {
  saveSeenMap({
    servers: true,
    portfolio: true,
    registry: true,
    service: true,
    login: true,
  });
}

interface Rect {
  top: number;
  left: number;
  width: number;
  height: number;
}

interface Props {
  pageKey: OnboardingPageKey;
  onDismissAll?: () => void;
}

export function PageOnboardingGuide({ pageKey, onDismissAll }: Props) {
  const steps = PAGE_TOURS[pageKey] ?? [];
  const [open, setOpen] = useState<boolean>(() => !loadSeenMap()[pageKey]);
  const [stepIdx, setStepIdx] = useState(0);
  const [rect, setRect] = useState<Rect | null>(null);

  const currentStep = steps[stepIdx];

  const measureTarget = useCallback(() => {
    if (!open || !currentStep) return;
    const el = document.querySelector(currentStep.selector);
    if (!el) {
      setRect(null);
      return;
    }
    el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) {
      setRect(null);
      return;
    }
    const pad = 8;
    setRect({
      top: Math.max(8, r.top - pad),
      left: Math.max(8, r.left - pad),
      width: Math.min(window.innerWidth - 16, r.width + pad * 2),
      height: Math.min(window.innerHeight - 16, r.height + pad * 2),
    });
  }, [open, currentStep]);

  useEffect(() => {
    if (!open) return;
    const t = setTimeout(measureTarget, 180);
    window.addEventListener("resize", measureTarget);
    window.addEventListener("scroll", measureTarget, true);
    return () => {
      clearTimeout(t);
      window.removeEventListener("resize", measureTarget);
      window.removeEventListener("scroll", measureTarget, true);
    };
  }, [open, stepIdx, measureTarget]);

  const finishPage = useCallback(() => {
    const next = { ...loadSeenMap(), [pageKey]: true };
    saveSeenMap(next);
    setOpen(false);
  }, [pageKey]);

  const skipEverything = useCallback(() => {
    dismissAll();
    setOpen(false);
    onDismissAll?.();
  }, [onDismissAll]);

  const goNext = useCallback(() => {
    if (stepIdx < steps.length - 1) {
      setStepIdx((i) => i + 1);
    } else {
      finishPage();
    }
  }, [stepIdx, steps.length, finishPage]);

  const goPrev = useCallback(() => {
    if (stepIdx > 0) setStepIdx((i) => i - 1);
  }, [stepIdx]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") finishPage();
      if (e.key === "ArrowRight" || e.key === "Enter") goNext();
      if (e.key === "ArrowLeft") goPrev();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, finishPage, goNext, goPrev]);

  if (!open || !currentStep) return null;

  // 말풍선 카드 위치 계산 (스포트라이트 아래 -> 공간 부족 시 위 -> 없으면 중앙)
  const CARD_W = 380;
  const CARD_H = 220;
  let cardStyle: React.CSSProperties;

  if (rect) {
    const spaceBelow = window.innerHeight - (rect.top + rect.height);
    const top =
      spaceBelow >= CARD_H + 20
        ? rect.top + rect.height + 16
        : Math.max(16, rect.top - CARD_H - 16);
    const left = Math.min(
      Math.max(16, rect.left),
      window.innerWidth - CARD_W - 16
    );
    cardStyle = { top, left, width: CARD_W };
  } else {
    cardStyle = {
      top: "50%",
      left: "50%",
      width: CARD_W,
      transform: "translate(-50%, -50%)",
    };
  }

  const isLast = stepIdx === steps.length - 1;

  return (
    <div
      className="fixed inset-0 z-50 select-none"
      aria-modal="true"
      role="dialog"
    >
      {/* 클릭 차단 백드롭 (스포트라이트 없을 때 전체 어둡게) */}
      {!rect && (
        <div
          className="fixed inset-0 bg-slate-950/80 backdrop-blur-[2px]"
          onClick={finishPage}
        />
      )}

      {/* 스포트라이트 컷아웃 + 네온 펄스 링 */}
      {rect && (
        <>
          <div className="fixed inset-0" onClick={finishPage} />
          <div
            className="fixed rounded-xl pointer-events-none transition-all duration-300 ease-out ring-2 ring-indigo-400 shadow-[0_0_0_9999px_rgba(2,6,23,0.78),0_0_28px_rgba(99,102,241,0.75)]"
            style={{
              top: rect.top,
              left: rect.left,
              width: rect.width,
              height: rect.height,
            }}
          >
            <div className="absolute -inset-1 rounded-xl border border-indigo-300/60 animate-pulse" />
          </div>
        </>
      )}

      {/* 게임 가이드 툴팁 카드 */}
      <div
        className="fixed z-10 rounded-2xl border border-indigo-400/50 bg-slate-900/95 p-5 shadow-[0_20px_60px_rgba(0,0,0,0.75)] backdrop-blur-md transition-all duration-300"
        style={cardStyle}
      >
        <div className="flex items-start justify-between gap-2 mb-2.5">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-indigo-500/20 border border-indigo-400/30 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-300">
            <Gamepad2 className="h-3.5 w-3.5" />
            {currentStep.badge}
          </span>
          <button
            onClick={finishPage}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
            title="닫기 (ESC)"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <h3 className="text-base font-bold text-white leading-snug">
          {currentStep.title}
        </h3>
        <p className="mt-2 text-xs text-slate-300 leading-relaxed">
          {currentStep.description}
        </p>

        {/* 진행 도트 */}
        <div className="mt-4 flex items-center gap-1.5">
          {steps.map((_, i) => (
            <span
              key={i}
              className={`h-1.5 rounded-full transition-all ${
                i === stepIdx
                  ? "w-6 bg-indigo-400"
                  : i < stepIdx
                    ? "w-2 bg-indigo-500/50"
                    : "w-2 bg-slate-700"
              }`}
            />
          ))}
          <span className="ml-auto text-[11px] font-mono text-slate-500">
            {stepIdx + 1} / {steps.length}
          </span>
        </div>

        <div className="mt-4 pt-3 border-t border-slate-800 flex items-center justify-between gap-2">
          <button
            onClick={skipEverything}
            className="text-[11px] text-slate-500 hover:text-slate-300 underline underline-offset-2"
          >
            전체 건너뛰기
          </button>

          <div className="flex items-center gap-2">
            {stepIdx > 0 && (
              <button
                onClick={goPrev}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                이전
              </button>
            )}
            <button
              onClick={goNext}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 px-3.5 py-1.5 text-xs font-semibold text-white shadow-lg shadow-indigo-500/25 transition"
            >
              {isLast ? (
                <>
                  <Check className="h-3.5 w-3.5" />
                  완료!
                </>
              ) : (
                <>
                  다음
                  <ArrowRight className="h-3.5 w-3.5" />
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
