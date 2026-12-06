# DevOps Hub

> **멀티 서비스 사용자 행동 트래킹(퍼널 · UTM · 실시간 여정) + 로컬/상용 서버 원클릭 관리를 하나로 통합한 오픈소스 macOS 데스크탑 앱 & Rust 백엔드**

[![Rust](https://img.shields.io/badge/Backend-Rust%20%2F%20Axum-orange)](server/Cargo.toml)
[![Electron](https://img.shields.io/badge/Desktop-Electron%20%2B%20React-47848F)](electron/main.cjs)
[![PostgreSQL](https://img.shields.io/badge/Database-PostgreSQL%2016-336791)](docker-compose.yml)
[![Tracker SDK](https://img.shields.io/badge/SDK-my--cms--tracker%20(3.5KB)-6366f1)](packages/tracker)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](#license)



<img width="1277" height="801" alt="image" src="https://github.com/user-attachments/assets/28b02bc0-dbca-4f13-aa2c-27460b3369a6" />


개인 로컬 프로젝트를 위해 구성한 devops-hub 입니다. 


여러 사이드 프로젝트와 웹 서비스를 운영할 때마다 분석 툴을 따로 세팅하고 터미널을 여러 개 띄워 관리하는 번거로움을 없애기 위해 만들었습니다.  
**코드 수정 없이 UI에서 새 서비스를 등록**하면 즉시 대시보드와 트래킹 스니펫이 생성되며, 처음 설치하는 사용자를 위한 **게임식 풀스크린 스포트라이트 온보딩**을 기본 제공합니다.

---

## 주요 화면 미리보기

### 1. 게임식 스포트라이트 튜토리얼 (최초 진입 자동 안내)
각 페이지에 처음 들어오면 화면 전체를 어둡게 덮고 실제 버튼·영역만 네온 링으로 하이라이트하며 단계별로 기능을 안내합니다. (`Enter`/`→`/`←`/`ESC` 키보드 조작 및 좌측 하단 `튜토리얼 다시 보기` 지원)

![게임식 스포트라이트 온보딩](docs/screenshots/01-onboarding-spotlight.png)

### 2. 로컬 & 상용 서버 원클릭 관리
TCP 소켓 프로브(`127.0.0.1` + `::1`)로 실행 상태를 5ms 내 정확하게 감지하며, `시작 / 중지 / 재시작 / 실시간 로그`를 버튼 하나로 제어합니다. Cloudflare Tunnel 등 외부 상용 도메인에 연결된 서버에는 **`상용 연결됨` 보호 배지 + 2중 확인**이 적용됩니다.

![서버 관리 화면](docs/screenshots/02-server-manager.png)

### 3. 멀티 서비스 전체 트래킹 현황
등록된 모든 서비스의 오늘 방문자(UV), 전일 대비 증감률, 기간 총 이벤트, 메모리 큐 드롭 여부를 한 화면에서 비교합니다.

![전체 트래킹 현황](docs/screenshots/03-tracking-portfolio.png)

### 4. 서비스 상세 분석 (일별 추이 · 이벤트 · UTM · Referrer)
KST(Asia/Seoul) 기준 일별 추이 차트와 이벤트 TOP 15, UTM Source / Referrer 유입 기여도를 실시간으로 확인합니다.

![서비스 상세 분석](docs/screenshots/04-service-analytics.png)

### 5. Strict(순서 보장) 전환 퍼널
단순 단계별 UV 합산 시 발생하는 "2단계 > 1단계 (전환율 100% 초과)" 왜곡을 막기 위해, **이전 단계를 통과한 방문자만 다음 단계로 집계하는 Strict 퍼널**을 기본 제공합니다.

![Strict 퍼널 분석](docs/screenshots/05-strict-funnel.png)

---

## 아키텍처 구조 & 동작 방식

### 전체 시스템 아키텍처

```mermaid
flowchart LR
    subgraph Services["연동된 웹 서비스들 (Multi-Service)"]
        S1["SaaS Web App"]
        S2["AI Studio"]
        S3["Landing & Docs"]
        SDK["devops-hub-tracker SDK\n(5초/10건 배치 · sendBeacon · 3.5KB)"]
        S1 --> SDK
        S2 --> SDK
        S3 --> SDK
    end

    subgraph DesktopApp["DevOps Hub.app (Electron + React + Vite)"]
        UI["대시보드 UI\n(TanStack Query + Recharts)"]
        Ops["Desktop Ops IPC\n(TCP Probe + Process Control)"]
        LocalHTTP["내장 정적 서버\n(localhost:5174)"]
        LocalHTTP --> UI
    end

    subgraph RustServer["devops_hub_server (Rust / Axum :8090)"]
        direction TB
        subgraph Ingest["Public Ingest Plane"]
            EvAPI["POST /api/v1/events\n(32KB 제한 · text/plain 지원)"]
            Queue["bounded(10,000) mpsc 큐\n(논블로킹 try_send)"]
            Worker["배치 Flush 워커\n(1초 or 100건 Bulk INSERT)"]
            EvAPI --> Queue --> Worker
        end

        subgraph Admin["Admin Control Plane (인증 필수)"]
            Auth["SameSite 쿠키 + X-Admin-Key"]
            AdminAPI["GET/POST /api/v1/admin/*"]
            Auth --> AdminAPI
        end
    end

    subgraph DB["PostgreSQL 16 (devops_hub_db)"]
        T1["services (레지스트리 · 퍼널 설정)"]
        T2["analytics_events (원본 이벤트)"]
        T3["analytics_daily_rollups (일별 집계)"]
    end

    SDK -->|"POST text/plain (No Preflight)"| EvAPI
    UI -->|"HTTPS/HTTP + Cookie/Key"| Auth
    Worker --> T2
    AdminAPI --> T1
    AdminAPI --> T2
    AdminAPI --> T3
```

### 핵심 동작 방식 (설계 포인트)

| 영역 | 동작 방식 및 엣지케이스 방어 |
|---|---|
| **비동기 진짜 Bulk INSERT & 멱등성** | `POST /api/v1/events`는 이벤트를 `bounded(10,000)` 메모리 큐에 `try_send()`로 즉시 넣고 `202 Accepted`를 반환합니다. 백그라운드 워커가 `sqlx::QueryBuilder::push_values` **단일 SQL Bulk INSERT** (`ON CONFLICT (service_id, client_event_id) DO NOTHING`)로 1초/100건 단위 저장하며, 실패 시 1회 백오프 재시도 및 `failed_batches` 메트릭을 추적합니다. |
| **무프리플라이트 전송 & 실패 복구** | `devops-hub-tracker` SDK는 활성 세션 중 `fetch(keepalive)` 실패(`5xx`/`429`/네트워크 오류)나 `202` 응답의 `dropped > 0` 감지 시 최대 2회 큐 재적재로 복구하며, 페이지 이탈 시 `navigator.sendBeacon(..., text/plain)`으로 유실을 최소화합니다. |
| **서비스 경계 강제 & Rate Limit** | 배치 요청의 인증을 통과한 대표 `service_id`를 모든 개별 이벤트에 강제 적용해 교차 서비스 스푸핑을 차단합니다. 최대 1,000건 상한 TTL 캐시(미등록 5초 음수 캐시), IP당 10초 120 req Rate Limit(`429`), 표준 `HMAC-SHA256` + Constant-Time 세션 검증을 적용했습니다. |
| **프로세스 소유권 재검증** | 서버 중지 전은 물론 `SIGKILL` 단계에서도 최초 검증 PID 교집합과 실제 `cwd` 일치 여부를 재검증해 PID 재사용·외부 프로그램 오종료 사고를 차단합니다. |
| **Strict 퍼널 (`occurred_at` 기반)** | SDK가 전송하는 `occurred_at`·`client_event_id`·세션 순번(`seq`) 기준으로 시간순 통과 여부를 검증해 네트워크 지연이나 배치 도착 순서 변경에도 단계 역전을 방지합니다. |
| **Readiness & Fail-Fast** | `GET /api/v1/ready`가 실제 DB `SELECT 1` 및 `dropped_events`/`failed_batches`를 반환(장애 시 `503`)하며, `CMS_ENV=production`에서는 기본 시크릿·DB 연결·스키마 오류 시 즉시 기동을 중단합니다. |
| **논블로킹 서버 제어** | 데스크탑 앱은 `127.0.0.1` + `::1` 병렬 TCP 소켓 프로브와 비동기 일괄 `lsof -n -P`를 사용해 메인 스레드 블로킹(0ms) 없이 실행 상태를 5ms 내 감지합니다. |

---

## 빠른 시작 (Quick Start)

### 사전 요구사항
- **Node.js** 18+
- **Rust** (`cargo`) 1.75+
- **Docker** (또는 로컬 PostgreSQL 16)

### 3단계 설치 및 실행

```bash
# 1. 저장소 클론 및 환경변수 준비
git clone https://github.com/jj2084jj/devops-hub.git
cd devops-hub
cp .env.example .env

# 2. PostgreSQL 실행 (Docker)
docker compose up -d

# 3. 의존성 설치 및 macOS 데스크탑 앱 설치 (/Applications/DevOps Hub.app)
npm install
npm run app:install
```

설치가 완료되면 **Spotlight에서 `DevOps Hub`를 실행**하거나 응용 프로그램 폴더에서 `/Applications/DevOps Hub.app`을 여세요!

1. 앱이 열리면 **게임식 스포트라이트 튜토리얼**이 자동으로 시작됩니다.
2. **서버 관리** 탭에서 **`DevOps Hub 서버 (:8090)`** 의 **`시작`** 버튼을 누르면 Rust 백엔드가 켜집니다. *(또는 터미널에서 `cd server && cargo run`)*
3. **전체 트래킹 현황** 탭에서 `.env`의 `ADMIN_PASSWORD` (로컬 기본값: **`admin1234`**)로 로그인합니다.

> **웹 개발 모드로만 실행하고 싶을 때**: `npm run dev` (`http://localhost:5174`)

---

## 내 웹 서비스에 트래커 붙이기 (`packages/tracker`)

`packages/tracker`는 의존성 0개, 번들 크기 3.5KB의 경량 브라우저 트래커입니다.

### 1. CMS에서 서비스 등록
`DevOps Hub` → **`서비스 관리`** 탭에서 `service_id` (예: `my-saas`)와 핵심 퍼널 단계를 저장합니다.

### 2. 프론트엔드 연동

```ts
import { initTracker, track } from "devops-hub-tracker";

// 앱 최초 진입 시 1회 초기화
initTracker({
  endpoint: "http://localhost:8090/api/v1/events",
  serviceId: "my-saas",
  writeKey: "wk_my_saas_xxxxxxxxxxxx",
  // 선택: Amplitude / PostHog 등 외부 분석 툴 병행 시
  // onTrack: (eventName, props) => amplitude.track(eventName, props),
});

// 원하는 위치에서 이벤트 전송 (5초/10건 자동 배치 + 페이지 이탈 시 sendBeacon Flush)
track("page_view");
track("signup_completed", { method: "google" });
```

---

## 환경변수 설정 (`.env`)

| 변수명 | 기본값 | 설명 |
|---|---|---|
| `CMS_PORT` | `8090` | Rust 백엔드 API 포트 |
| `DATABASE_URL` | `postgres://devopshub:localdevpassword@localhost:5432/devops_hub_db` | PostgreSQL 연결 URL |
| `ADMIN_PASSWORD` | `admin1234` | CMS 관리자 로그인 비밀번호 (운영 시 반드시 변경) |
| `ADMIN_SESSION_SECRET` | `change-me-session-secret` | HttpOnly 세션 쿠키 서명 키 |
| `ANALYTICS_IP_SALT` | `change-me-in-production-salt` | 방문자 IP SHA-256 해싱용 솔트 (원본 IP 미저장) |
| `ADMIN_ORIGINS` | `http://localhost:5174,...` | 관리자 API CORS 허용 Origin 목록 |
| `VITE_API_BASE_URL` | `http://localhost:8090` | 프론트엔드/앱에서 호출할 백엔드 주소 |

---

## 프로젝트 구조

```text
devops-hub/
 ├─ server/                 # 순수 Rust(Axum + SQLx) 백엔드 (:8090)
 │   ├─ migrations/         # 001_init_cms.sql (자동 초기화)
 │   └─ src/                # analytics_store, analytics_controller, admin_controller
 ├─ packages/
 │   └─ tracker/            # 경량 브라우저 SDK (devops-hub-tracker, 3.5KB)
 ├─ src/                    # React + Vite + Tailwind + Recharts 대시보드 UI
 ├─ electron/               # macOS 데스크탑 앱 (main.cjs, preload.cjs, server-ops.cjs)
 ├─ tests/                  # 화이트/블랙박스 11개 자동화 TC (desktop-edge-cases.test.mjs)
 ├─ docs/screenshots/       # README 스크린샷
 ├─ docker-compose.yml      # PostgreSQL 16 원클릭 구성
 └─ .env.example            # 환경변수 템플릿
```

---

## 로컬 실측 부하 테스트 (Apple Silicon · PostgreSQL 16)

`50 concurrent batches × 20 events = 1,000 unique events` + `10 duplicate client_event_id` 동시 전송 실측 결과:

| 지표 | 실측 결과 |
|---|---|
| 총 수집 처리량 (Ingest Throughput) | **~26,590 events/sec** (1,000건 `37.6ms`) |
| 동시 50배치 응답 지연 (p50 / p95) | **32.7ms / 35.4ms** |
| DB 최종 저장 행 수 (중복 10건 포함 전송) | **정확히 1,000건** (중복 0건 · 유실 0건) |
| `dropped_events` / `failed_batches` | **0 / 0** |

## 테스트 실행

```bash
# 1. Rust 백엔드 단위 테스트 7종 (인증 경계, Rate Limit, HMAC-SHA256, Strict 퍼널, 봇 감지)
cd server && cargo test

# 2. 데스크탑 앱 화이트/블랙박스 12개 엣지케이스 테스트
npm run test:desktop
```

## License

MIT
