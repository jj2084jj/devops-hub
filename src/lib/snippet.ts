import { API_BASE } from "./api";

export function generateTrackingSnippet(serviceId: string): string {
  return `// 방법 1: npm 패키지 사용 (권장)
// npm install my-cms-tracker
import { initTracker, track } from "my-cms-tracker";

initTracker({
  endpoint: "${API_BASE}/api/v1/events",
  serviceId: "${serviceId}",
  // 추후 Amplitude 등 외부 분석 툴 병행 시:
  // onTrack: (name, props) => amplitude.track(name, props),
});

// 사용 예시
track("page_view", { path: window.location.pathname });
track("core_action", { plan: "free" });
`;
}
