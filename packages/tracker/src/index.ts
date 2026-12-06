export interface TrackerConfig {
  /** Events ingest endpoint (e.g. "http://localhost:8090/api/v1/events" or "https://analytics.example.com/api/v1/events") */
  endpoint: string;
  /** Registered service_id in My CMS */
  serviceId: string;
  /** Override environment ("prod" | "dev" | "staging"). Defaults to auto-detection via hostname. */
  env?: "prod" | "dev" | "staging";
  /** Flush interval in milliseconds (default: 5000) */
  flushIntervalMs?: number;
  /** Max events per batch before immediate flush (default: 10) */
  batchSize?: number;
  /** Dedup window for identical event+path in ms (default: 1000) */
  dedupWindowMs?: number;
  /** Optional hook to mirror events to external analytics (e.g. Amplitude, PostHog) */
  onTrack?: (eventName: string, properties: Record<string, unknown>) => void;
}

interface QueuedEvent {
  visitor_id: string;
  session_id: string;
  guest_token?: string;
  event_name: string;
  page_path: string;
  referrer?: string;
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  properties: Record<string, unknown>;
}

let activeConfig: TrackerConfig | null = null;
let queue: QueuedEvent[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let listenersBound = false;
let lastKey = "";
let lastTs = 0;

function getOrCreateId(storage: Storage, key: string, prefix: string): string {
  try {
    let id = storage.getItem(key);
    if (!id) {
      id = `${prefix}_${crypto.randomUUID()}`;
      storage.setItem(key, id);
    }
    return id;
  } catch {
    return `${prefix}_${Math.random().toString(36).slice(2)}`;
  }
}

function resolveEnv(cfg: TrackerConfig): string {
  if (cfg.env) return cfg.env;
  if (typeof window === "undefined") return "prod";
  return window.location.hostname === "localhost" ||
    window.location.hostname === "127.0.0.1"
    ? "dev"
    : "prod";
}

function bindLifecycle() {
  if (listenersBound || typeof window === "undefined") return;
  listenersBound = true;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flush();
  });
  window.addEventListener("pagehide", flush);
}

/**
 * Initialize the My CMS tracker once at app startup.
 */
export function initTracker(config: TrackerConfig): void {
  activeConfig = config;
  bindLifecycle();
}

/**
 * Immediately flush queued events using navigator.sendBeacon (text/plain, no CORS preflight).
 */
export function flush(): void {
  if (typeof window === "undefined" || !activeConfig || queue.length === 0) return;
  const events = queue.splice(0, queue.length);
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }

  const body = JSON.stringify({
    service_id: activeConfig.serviceId,
    env: resolveEnv(activeConfig),
    events,
  });

  const blob = new Blob([body], { type: "text/plain" });
  if (!navigator.sendBeacon?.(activeConfig.endpoint, blob)) {
    fetch(activeConfig.endpoint, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body,
      keepalive: true,
    }).catch(() => {});
  }
}

/**
 * Track a user event. Events are automatically batched and flushed on interval or page hide.
 */
export function track(
  eventName: string,
  properties: Record<string, unknown> = {},
  userId?: string
): void {
  if (typeof window === "undefined" || !activeConfig) return;
  try {
    if (window.localStorage.getItem("cms_opt_out") === "1") return;
  } catch {
    // ignore
  }

  const now = Date.now();
  const dedupWindow = activeConfig.dedupWindowMs ?? 1_000;
  const dedupKey = `${eventName}:${window.location.pathname}`;
  if (dedupKey === lastKey && now - lastTs < dedupWindow) return;
  lastKey = dedupKey;
  lastTs = now;

  const params = new URLSearchParams(window.location.search);
  queue.push({
    visitor_id: getOrCreateId(window.localStorage, "cms_visitor_id", "v"),
    session_id: getOrCreateId(window.sessionStorage, "cms_session_id", "s"),
    guest_token: userId,
    event_name: eventName,
    page_path: window.location.pathname,
    referrer: document.referrer || undefined,
    utm_source: params.get("utm_source") ?? undefined,
    utm_medium: params.get("utm_medium") ?? undefined,
    utm_campaign: params.get("utm_campaign") ?? undefined,
    properties,
  });

  activeConfig.onTrack?.(eventName, properties);

  const limit = activeConfig.batchSize ?? 10;
  const interval = activeConfig.flushIntervalMs ?? 5_000;
  if (queue.length >= limit) {
    flush();
  } else if (!flushTimer) {
    flushTimer = setTimeout(flush, interval);
  }
}
