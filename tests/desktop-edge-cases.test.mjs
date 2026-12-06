import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ops = require("../electron/server-ops.cjs");

const APP_PATH = "/Applications/DevOps Hub.app";
const BIN_PATH = path.join(APP_PATH, "Contents/MacOS/DevOps Hub");
const CMS_PORT = Number(process.env.CMS_PORT || 8090);
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "admin1234";

test("TC-01: /Applications/DevOps Hub.app 번들 존재 및 유효한 deep codesign 서명 확인", () => {
  assert.ok(fs.existsSync(APP_PATH), "앱 번들이 /Applications에 설치되어 있어야 합니다.");
  assert.ok(fs.existsSync(BIN_PATH), "실행 바이너리가 존재해야 합니다.");

  execFileSync("codesign", ["--verify", "--deep", "--strict", APP_PATH], {
    stdio: "pipe",
  });

  const attrs = execFileSync("xattr", [APP_PATH], { encoding: "utf8" });
  assert.ok(!attrs.includes("com.apple.quarantine"), "quarantine 속성이 제거되어 있어야 합니다.");
});

test("TC-02: 번들 내부에 dist/index.html 및 electron 모듈 정상 패키징 확인", () => {
  const appDir = path.join(APP_PATH, "Contents/Resources/app");
  assert.ok(fs.existsSync(path.join(appDir, "dist/index.html")));
  assert.ok(fs.existsSync(path.join(appDir, "electron/main.cjs")));
  assert.ok(fs.existsSync(path.join(appDir, "electron/preload.cjs")));
  assert.ok(fs.existsSync(path.join(appDir, "electron/server-ops.cjs")));
});

test("TC-03: GUI 환경 보강 PATH에 homebrew 및 cargo 경로 포함 및 실행 파일 탐색 가능", () => {
  const richPath = ops.buildRichPath();
  assert.ok(richPath.includes("/opt/homebrew/bin"));
  assert.ok(richPath.includes(".cargo/bin"));
  const nodePath = execFileSync("/usr/bin/which", ["node"], {
    env: { ...process.env, PATH: richPath },
    encoding: "utf8",
  }).trim();
  assert.ok(nodePath.length > 0);
});

test("TC-04: 존재하지 않는 작업 폴더(cwd) 시작 시 크래시 없이 명확한 에러 반환", () => {
  assert.throws(
    () =>
      ops.startServer({
        id: "broken-test",
        port: 59999,
        cwd: "/nonexistent/path/devops-hub-test",
        command: "node",
        args: ["-v"],
      }),
    /작업 폴더를 찾을 수 없습니다/
  );
});

test("TC-05: 잘못된 포트 번호 입력 시 getListeningPids 안전하게 빈 배열 반환", () => {
  assert.deepEqual(ops.getListeningPids(-1), []);
  assert.deepEqual(ops.getListeningPids(99999), []);
  assert.deepEqual(ops.getListeningPids(NaN), []);
});

test("TC-06: 범용 DEFAULT_SERVERS에 개인 경로 하드코딩 없이 devops-hub-server(:8090) 기본 포함", () => {
  const servers = ops.DEFAULT_SERVERS;
  assert.ok(servers.some((s) => s.id === "devops-hub-server" && s.port === 8090));
  for (const s of servers) {
    assert.ok(String(s.url).startsWith("http://localhost:"), "기본 서버 URL은 localhost여야 합니다.");
  }
});

test("TC-07: 이미 실행 중인 CMS 포트 중복 시작 방어 확인", async () => {
  const open = await ops.isPortOpenAsync(CMS_PORT);
  if (open) {
    const res = ops.startServer({
      id: "devops-hub-server",
      port: CMS_PORT,
      cwd: path.resolve("server"),
      command: "cargo",
      args: ["run"],
    });
    assert.equal(res.started, false);
    assert.equal(res.alreadyRunning, true);
  }
});

test("TC-08: 실제 설치된 /Applications/DevOps Hub.app 기동 후 내장 HTTP 서버 및 React DOM 렌더링 검증", async () => {
  try {
    execFileSync("pkill", ["-f", "DevOps Hub.app/Contents/MacOS/DevOps Hub"], { stdio: "ignore" });
    await ops.sleep(400);
  } catch {
    // no existing instance
  }

  const child = spawn(BIN_PATH, [], { stdio: "ignore", detached: true });
  try {
    let html = "";
    for (let i = 0; i < 30; i++) {
      await ops.sleep(250);
      try {
        const res = await fetch("http://localhost:5174/");
        if (res.ok) {
          html = await res.text();
          break;
        }
      } catch {
        // wait until ready
      }
    }
    assert.ok(html.includes('<div id="root">'));

    const match = html.match(/src="\.?\/(assets\/[^"]+\.js)"/);
    assert.ok(match);
    const jsRes = await fetch(`http://localhost:5174/${match[1]}`);
    assert.equal(jsRes.status, 200);

    const mainLogPath = path.join(ops.LOG_DIR, "_app-main.log");
    let diagLine = "";
    for (let i = 0; i < 20; i++) {
      await ops.sleep(200);
      if (fs.existsSync(mainLogPath)) {
        const lines = fs.readFileSync(mainLogPath, "utf8").trim().split("\n");
        const found = [...lines].reverse().find((l) => l.includes("did-finish-load-diag:"));
        if (found) {
          diagLine = found;
          break;
        }
      }
    }
    assert.ok(diagLine.length > 0);
    const diag = JSON.parse(diagLine.slice(diagLine.indexOf("{")));
    assert.equal(diag.hasDesktopOps, true);
    assert.ok(diag.rootLen > 500);
    assert.ok(
      diag.titleText.includes("로컬 & 상용 서버 관리") ||
        diag.titleText.includes("STEP 1") ||
        diag.titleText.includes("DevOps Hub"),
      `예상 UI 텍스트 누락: ${diag.titleText}`
    );
  } finally {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      try {
        child.kill("SIGKILL");
      } catch {
        // already exited
      }
    }
    await ops.sleep(300);
  }
});

test("TC-09 (화이트박스): 비동기 일괄 포트 조회가 이벤트 루프를 블로킹하지 않고 1초 이내 완료", async () => {
  let maxLag = 0;
  let last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    const lag = now - last - 20;
    if (lag > maxLag) maxLag = lag;
    last = now;
  }, 20);

  const t0 = performance.now();
  const map = await ops.getBatchListeningPidsAsync([CMS_PORT, 5173, 3000, 3001, 3030]);
  const elapsed = performance.now() - t0;
  clearInterval(timer);

  assert.equal(map.size, 5);
  assert.ok(elapsed < 1000, `소요시간 ${Math.round(elapsed)}ms`);
  assert.ok(maxLag < 100, `이벤트 루프 블로킹 ${Math.round(maxLag)}ms`);
});

test("TC-10 (블랙박스): TCP 소켓 프로브가 독립 CMS 서버(:8090)와 미사용 포트를 정확히 구분", async () => {
  const [cmsOpen, unusedOpen] = await Promise.all([
    ops.isPortOpenAsync(CMS_PORT),
    ops.isPortOpenAsync(59998),
  ]);
  assert.equal(cmsOpen, true, `CMS 서버(:${CMS_PORT})가 실행 중이어야 합니다.`);
  assert.equal(unusedOpen, false);
});

test("TC-11 (블랙박스): 독립 CMS 서버(:8090) 관리자 로그인 및 트래킹 현황 조회 성공", async () => {
  const loginRes = await fetch(`http://localhost:${CMS_PORT}/api/v1/admin/auth/login`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "http://localhost:5174",
    },
    body: JSON.stringify({ password: ADMIN_PASSWORD }),
  });
  assert.equal(loginRes.status, 200);
  const loginBody = await loginRes.json();
  assert.equal(loginBody.authenticated, true);

  const overviewRes = await fetch(
    `http://localhost:${CMS_PORT}/api/v1/admin/overview?days=7&env=all`,
    {
      headers: {
        Origin: "http://localhost:5174",
        "X-Admin-Key": ADMIN_PASSWORD,
      },
    }
  );
  assert.equal(overviewRes.status, 200);
});

test("TC-12 (보안): 프로세스 소유권 검증이 외부 cwd 프로세스 강제 종료를 차단", () => {
  const check = ops.verifyProcessOwnership(process.pid, {
    id: "other-project",
    port: 9999,
    cwd: "/definitely/different/project/path",
  });
  assert.equal(check.allowed, false, "cwd가 다른 외부 프로세스는 종료가 차단되어야 합니다.");
});
