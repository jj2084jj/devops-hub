import { API_BASE } from "./api";

export function generateTrackingSnippet(
  serviceId: string,
  writeKey = "YOUR_WRITE_KEY"
): string {
  return `// npm install devops-hub-tracker
import { initTracker, track } from "devops-hub-tracker";

initTracker({
  endpoint: "${API_BASE}/api/v1/events",
  serviceId: "${serviceId}",
  writeKey: "${writeKey}",
  // 선택: 외부 분석 툴 병행 시
  // onTrack: (name, props) => amplitude.track(name, props),
});

// 사용 예시 (occurred_at · client_event_id · seq 자동 포함)
track("page_view", { path: window.location.pathname });
track("core_action", { plan: "free" });
`;
}
