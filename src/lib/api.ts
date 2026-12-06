export const API_BASE =
  import.meta.env.VITE_API_BASE_URL ?? "http://localhost:8090";

export interface AuthStatus {
  authenticated: boolean;
  db_connected: boolean;
}

export interface ServiceRecord {
  id: string;
  name: string;
  write_key: string;
  allowed_origins: string[];
  funnel_steps: string[];
  config: Record<string, unknown>;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface ServicePortfolioCard {
  id: string;
  name: string;
  is_active: boolean;
  today_uv: number;
  yesterday_uv: number;
  period_uv: number;
  period_events: number;
  last_event_at: string | null;
}

export interface PortfolioOverview {
  days: number;
  env: string;
  total_services: number;
  total_uv: number;
  total_events: number;
  dropped_events: number;
  services: ServicePortfolioCard[];
}

export interface DailySeriesPoint {
  event_date_kst: string;
  total_events: number;
  unique_visitors: number;
  unique_sessions: number;
}

export interface NamedCount {
  label: string;
  total_events: number;
  unique_visitors: number;
}

export interface ServiceOverview {
  service_id: string;
  days: number;
  env: string;
  total_events: number;
  unique_visitors: number;
  unique_sessions: number;
  daily_series: DailySeriesPoint[];
  top_events: NamedCount[];
  top_utm_sources: NamedCount[];
  top_referrers: NamedCount[];
}

export interface FunnelStepResult {
  step: string;
  visitors: number;
  conversion_from_first: number;
  conversion_from_prev: number;
}

export interface FunnelResponse {
  service_id: string;
  days: number;
  env: string;
  mode: "strict" | "loose";
  steps: FunnelStepResult[];
}

export interface EventLogRow {
  id: number;
  service_id: string;
  env: string;
  is_bot: boolean;
  visitor_id: string;
  session_id: string | null;
  guest_token: string | null;
  event_name: string;
  page_path: string | null;
  referrer: string | null;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  properties: Record<string, unknown>;
  user_agent: string | null;
  created_at: string;
}

const ADMIN_KEY_STORAGE = "cms_admin_key_session";

function getStoredAdminKey(): string | null {
  try {
    return sessionStorage.getItem(ADMIN_KEY_STORAGE);
  } catch {
    return null;
  }
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const adminKey = getStoredAdminKey();
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(adminKey ? { "X-Admin-Key": adminKey } : {}),
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error ?? `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

export const cmsApi = {
  me: () => apiFetch<AuthStatus>("/api/v1/admin/auth/me"),
  login: async (password: string) => {
    const res = await apiFetch<AuthStatus>("/api/v1/admin/auth/login", {
      method: "POST",
      body: JSON.stringify({ password }),
    });
    if (res.authenticated) {
      try {
        sessionStorage.setItem(ADMIN_KEY_STORAGE, password);
      } catch {
        // ignore
      }
    }
    return res;
  },
  logout: async () => {
    try {
      sessionStorage.removeItem(ADMIN_KEY_STORAGE);
    } catch {
      // ignore
    }
    return apiFetch<{ authenticated: boolean }>("/api/v1/admin/auth/logout", {
      method: "POST",
    });
  },
  portfolio: (days: number, env: string) =>
    apiFetch<PortfolioOverview>(
      `/api/v1/admin/overview?days=${days}&env=${encodeURIComponent(env)}`
    ),
  listServices: () => apiFetch<ServiceRecord[]>("/api/v1/admin/services"),
  upsertService: (payload: {
    id: string;
    name: string;
    write_key?: string;
    allowed_origins: string[];
    funnel_steps: string[];
    is_active: boolean;
  }) =>
    apiFetch<ServiceRecord>("/api/v1/admin/services", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  serviceOverview: (serviceId: string, days: number, env: string) =>
    apiFetch<ServiceOverview>(
      `/api/v1/admin/services/${encodeURIComponent(serviceId)}/overview?days=${days}&env=${encodeURIComponent(env)}`
    ),
  serviceFunnel: (
    serviceId: string,
    days: number,
    env: string,
    mode: "strict" | "loose"
  ) =>
    apiFetch<FunnelResponse>(
      `/api/v1/admin/services/${encodeURIComponent(serviceId)}/funnel?days=${days}&env=${encodeURIComponent(env)}&mode=${mode}`
    ),
  serviceEvents: (
    serviceId: string,
    params: {
      event_name?: string;
      visitor_id?: string;
      env: string;
      include_bots: boolean;
      limit?: number;
    }
  ) => {
    const q = new URLSearchParams({
      env: params.env,
      include_bots: String(params.include_bots),
      limit: String(params.limit ?? 100),
    });
    if (params.event_name) q.set("event_name", params.event_name);
    if (params.visitor_id) q.set("visitor_id", params.visitor_id);
    return apiFetch<EventLogRow[]>(
      `/api/v1/admin/services/${encodeURIComponent(serviceId)}/events?${q.toString()}`
    );
  },
};
