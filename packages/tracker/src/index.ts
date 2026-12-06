export interface TrackerConfig {
  /** Events ingest endpoint (e.g. "http://localhost:8090/api/v1/events") */
  endpoint: string;
  /** Registered service_id in DevOps Hub */
  serviceId: string;
  /** Service write_key issued by DevOps Hub */
  writeKey?: string;
  /** Override environment ("prod" | "dev" | "staging"). Defaults to hostname auto-detection. */
  env?: "prod" | "dev" | "staging";
  /** Flush interval in milliseconds (default: 5000) */
  flushIntervalMs?: number;
  /** Max events per batch before immediate flush (default: 10) */
  batchSize?: number;
  /** Max queued events kept in memory on retry failure (default: 200) */
  maxQueueSize?: number;
  /** Dedup window for identical event+path in ms (default: 1000) */
  dedupWindowMs?: number;
  /** Optional hook to mirror events to external analytics (e.g. Amplitude, PostHog) */
  onTrack?: (eventName: string, properties: Record<string, unknown>) => void;
}

interface QueuedEvent {
  visitor_id: string;
  session_id: string;
  guest_token?: string;
  client_event_id: string;
  seq: number;
  occurred_at: string;
  event_name: string;
  page_path: string;
  referrer?: string;
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  properties: Record<string, unknown>;
  _retries?: number;
}

let activeConfig: TrackerConfig | null = null;
let queue: QueuedEvent[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let listenersBound = false;
let lastKey = "";
let lastTs = 0;
let sessionSeq = 0;

function randomId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  }
}

function getOrCreateId(storage: Storage, key: string, prefix: string): string {
  try {
    let id = storage.getItem(key);
    if (!id) {
      id = `${prefix}_${randomId()}`;
      storage.setItem(key, id);
    }
    return id;
  } catch {
    return `${prefix}_${randomId()}`;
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

function requeueFailed(events: QueuedEvent[]) {
  if (!activeConfig) return;
  const maxQueue = activeConfig.maxQueueSize ?? 200;
  const retryable = events
    .filter((e) => (e._retries ?? 0) < 2)
    .map((e) => ({ ...e, _retries: (e._retries ?? 0) + 1 }));
  if (retryable.length === 0) return;
  queue = [...retryable, ...queue].slice(0, maxQueue);
  if (!flushTimer) {
    flushTimer = setTimeout(
      () => flush(false),
      (activeConfig.flushIntervalMs ?? 5_000) * 2
    );
  }
}

function bindLifecycle() {
  if (listenersBound || typeof window === "undefined") return;
  listenersBound = true;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flush(true);
  });
  window.addEventListener("pagehide", () => flush(true));
}

/**
 * Initialize the DevOps Hub tracker once at app startup.
 */
export function initTracker(config: TrackerConfig): void {
  activeConfig = config;
  bindLifecycle();
}

/**
 * Flush queued events. Uses sendBeacon on page unload, or fetch with retry recovery during active sessions.
 */
export function flush(preferBeacon = false): void {
  if (typeof window === "undefined" || !activeConfig || queue.length === 0) return;
  const batch = queue.splice(0, queue.length);
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }

  const wireEvents = batch.map(({ _retries: _, ...rest }) => rest);
  const body = JSON.stringify({
    service_id: activeConfig.serviceId,
    write_key: activeConfig.writeKey,
    env: resolveEnv(activeConfig),
    events: wireEvents,
  });

  if (preferBeacon && navigator.sendBeacon) {
    const blob = new Blob([body], { type: "text/plain" });
    if (navigator.sendBeacon(activeConfig.endpoint, blob)) {
      return;
    }
  }

  fetch(activeConfig.endpoint, {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body,
    keepalive: true,
  })
    .then(async (res) => {
      if (res.status === 429 || res.status >= 500) {
        requeueFailed(batch);
        return;
      }
      if (res.ok) {
        const data = await res.json().catch(() => null);
        if (data && typeof data.dropped === "number" && data.dropped > 0) {
          requeueFailed(batch.slice(-data.dropped));
        }
      }
    })
    .catch(() => {
      requeueFailed(batch);
    });
}

/**
 * Track a user event with client-side occurred_at timestamp, client_event_id, and session sequence number.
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

  sessionSeq += 1;
  const params = new URLSearchParams(window.location.search);
  const maxQueue = activeConfig.maxQueueSize ?? 200;

  if (queue.length >= maxQueue) {
    queue.shift();
  }

  queue.push({
    visitor_id: getOrCreateId(window.localStorage, "cms_visitor_id", "v"),
    session_id: getOrCreateId(window.sessionStorage, "cms_session_id", "s"),
    guest_token: userId,
    client_event_id: randomId(),
    seq: sessionSeq,
    occurred_at: new Date(now).toISOString(),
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
    flush(false);
  } else if (!flushTimer) {
    flushTimer = setTimeout(() => flush(false), interval);
  }
}
