const path = require("path");
const fs = require("fs");
const os = require("os");
const net = require("net");
const { spawn, execFile, execFileSync } = require("child_process");

const DATA_DIR = path.join(os.homedir(), ".devops-hub");
const LOG_DIR = path.join(DATA_DIR, "logs");
const SERVERS_FILE = path.join(DATA_DIR, "servers.json");
const RUNTIME_STATE_FILE = path.join(DATA_DIR, "runtime-state.json");

const DEFAULT_SERVERS = [
  {
    id: "devops-hub-server",
    name: "DevOps Hub 서버 (트래킹 & API)",
    port: 8090,
    cwd: path.join(__dirname, "..", "server"),
    command: "cargo",
    args: ["run"],
    url: "http://localhost:8090/api/v1/health",
    isProduction: false,
    description: "멀티 서비스 이벤트 수집 및 CMS 백엔드 (Rust/Axum)",
  },
];

function ensureDirs() {
  fs.mkdirSync(LOG_DIR, { recursive: true });
  if (!fs.existsSync(SERVERS_FILE)) {
    fs.writeFileSync(SERVERS_FILE, JSON.stringify(DEFAULT_SERVERS, null, 2), "utf8");
  }
}

function loadServers() {
  ensureDirs();
  try {
    const parsed = JSON.parse(fs.readFileSync(SERVERS_FILE, "utf8"));
    return Array.isArray(parsed) ? parsed : DEFAULT_SERVERS;
  } catch {
    return DEFAULT_SERVERS;
  }
}

function saveServers(list) {
  ensureDirs();
  fs.writeFileSync(SERVERS_FILE, JSON.stringify(list, null, 2), "utf8");
}

function buildRichPath() {
  const home = os.homedir();
  const extras = [
    "/opt/homebrew/bin",
    "/opt/homebrew/sbin",
    "/usr/local/bin",
    path.join(home, ".cargo/bin"),
    path.join(home, ".nvm/versions/node/current/bin"),
  ];
  return [...extras, process.env.PATH || ""].filter(Boolean).join(":");
}

/**
 * 단일 포트 동기 조회 (-n -P로 DNS 역조회 차단)
 */
function getListeningPids(port) {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return [];
  try {
    const out = execFileSync(
      "/usr/sbin/lsof",
      ["-n", "-P", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3000 }
    );
    return out
      .split(/\s+/)
      .map((s) => parseInt(s, 10))
      .filter((n) => Number.isFinite(n) && n > 0);
  } catch {
    return [];
  }
}

/**
 * 여러 포트를 단 1회 비동기 lsof(-n -P -F pn)로 일괄 조회 (메인 이벤트 루프 블로킹 0ms)
 */
function getBatchListeningPidsAsync(ports) {
  const validPorts = [...new Set(ports.filter((p) => Number.isInteger(p) && p > 0 && p <= 65535))];
  const map = new Map();
  for (const p of validPorts) map.set(p, []);
  if (validPorts.length === 0) return Promise.resolve(map);

  return new Promise((resolve) => {
    execFile(
      "/usr/sbin/lsof",
      ["-n", "-P", `-iTCP:${validPorts.join(",")}`, "-sTCP:LISTEN", "-F", "pn"],
      { encoding: "utf8", timeout: 4000 },
      (err, stdout) => {
        if (!stdout) {
          resolve(map);
          return;
        }
        let currentPid = null;
        for (const line of stdout.split("\n")) {
          if (line.startsWith("p")) {
            const parsed = parseInt(line.slice(1), 10);
            currentPid = Number.isFinite(parsed) ? parsed : null;
          } else if (line.startsWith("n") && currentPid !== null) {
            const match = line.match(/:(\d+)$/);
            if (match) {
              const port = parseInt(match[1], 10);
              if (map.has(port)) {
                const arr = map.get(port);
                if (!arr.includes(currentPid)) arr.push(currentPid);
              }
            }
          }
        }
        resolve(map);
      }
    );
  });
}

/**
 * TCP 연결 프로브 (127.0.0.1 & ::1) — macOS GUI 권한(TCC/lsof 제한)과 무관하게 5ms 내 100% 정확 감지
 */
function probeHostPort(host, port, timeoutMs = 350) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
    socket.connect(port, host);
  });
}

async function isPortOpenAsync(port) {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return false;
  const [v4, v6] = await Promise.all([
    probeHostPort("127.0.0.1", port),
    probeHostPort("::1", port),
  ]);
  return v4 || v6;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function loadRuntimeState() {
  try {
    if (!fs.existsSync(RUNTIME_STATE_FILE)) return {};
    return JSON.parse(fs.readFileSync(RUNTIME_STATE_FILE, "utf8")) || {};
  } catch {
    return {};
  }
}

function recordManagedPid(id, pid, cwd) {
  ensureDirs();
  const state = loadRuntimeState();
  state[id] = { pid, cwd, startedAt: new Date().toISOString() };
  fs.writeFileSync(RUNTIME_STATE_FILE, JSON.stringify(state, null, 2), "utf8");
}

function getProcessCwd(pid) {
  try {
    const out = execFileSync(
      "/usr/sbin/lsof",
      ["-a", "-p", String(pid), "-d", "cwd", "-Fn"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 2000 }
    );
    const line = out.split("\n").find((l) => l.startsWith("n"));
    return line ? line.slice(1).trim() : null;
  } catch {
    return null;
  }
}

/**
 * 종료 전 프로세스 소유권 검증:
 * - 실제 프로세스 cwd가 등록된 srv.cwd와 일치(또는 하위 경로)해야 함 (PID 재사용 공격 방어)
 * - managed PID 기록이 있더라도 cwd가 다른 외부 프로세스로 바뀌었으면 차단
 */
function verifyProcessOwnership(pid, srv) {
  if (!srv) return { allowed: false, reason: "서비스 메타데이터가 없습니다." };
  const state = loadRuntimeState();
  const isRecordedPid = Boolean(state[srv.id] && state[srv.id].pid === pid);
  const actualCwd = getProcessCwd(pid);

  if (actualCwd && srv.cwd) {
    const normActual = path.resolve(actualCwd);
    const normExpected = path.resolve(srv.cwd);
    if (normActual === normExpected || normActual.startsWith(normExpected + path.sep)) {
      return {
        allowed: true,
        reason: isRecordedPid ? "managed_pid_and_cwd" : "matched_cwd",
      };
    }
    return {
      allowed: false,
      reason: `외부 프로세스(PID ${pid}, cwd=${normActual})가 :${srv.port} 포트를 점유 중이라 안전을 위해 중지하지 않았습니다.`,
    };
  }
  return {
    allowed: false,
    reason: `PID ${pid}의 소유권(cwd)을 확인할 수 없어 안전을 위해 중지하지 않았습니다.`,
  };
}

async function stopServerByPort(port, srv = null) {
  const pids = getListeningPids(port);
  if (pids.length === 0) return { stopped: false, pids: [] };

  const verifiedPids = new Set();
  if (srv) {
    for (const pid of pids) {
      const check = verifyProcessOwnership(pid, srv);
      if (!check.allowed) {
        throw new Error(check.reason);
      }
      verifiedPids.add(pid);
    }
  } else {
    for (const pid of pids) verifiedPids.add(pid);
  }

  for (const pid of verifiedPids) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // already exited
    }
  }

  for (let i = 0; i < 10; i++) {
    await sleep(200);
    const remaining = getListeningPids(port).filter((p) => verifiedPids.has(p));
    if (remaining.length === 0) {
      return { stopped: true, pids: [...verifiedPids] };
    }
  }

  // SIGKILL 단계: 최초 소유권 검증을 통과한 PID 교집합 + cwd 재검증 통과 시에만 강제 종료
  const stillListening = getListeningPids(port).filter((p) => verifiedPids.has(p));
  for (const pid of stillListening) {
    if (srv && !verifyProcessOwnership(pid, srv).allowed) {
      continue;
    }
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // ignore
    }
  }
  await sleep(200);
  return { stopped: true, pids: [...verifiedPids] };
}

function startServer(srv) {
  if (!srv || !srv.cwd || !fs.existsSync(srv.cwd)) {
    throw new Error(`작업 폴더를 찾을 수 없습니다: ${srv?.cwd ?? "(없음)"}`);
  }
  const existing = getListeningPids(srv.port);
  if (existing.length > 0) {
    return { started: false, alreadyRunning: true, pids: existing };
  }

  ensureDirs();
  const logPath = path.join(LOG_DIR, `${srv.id}.log`);
  const outFd = fs.openSync(logPath, "a");
  const header = `\n===== [${new Date().toISOString()}] START ${srv.command} ${(srv.args || []).join(" ")} =====\n`;
  fs.writeSync(outFd, header);

  const child = spawn(srv.command, srv.args || [], {
    cwd: srv.cwd,
    detached: true,
    stdio: ["ignore", outFd, outFd],
    env: {
      ...process.env,
      PATH: buildRichPath(),
    },
  });
  child.unref();
  fs.closeSync(outFd);
  if (child.pid) {
    recordManagedPid(srv.id, child.pid, srv.cwd);
  }
  return { started: true, pid: child.pid };
}

function readLogs(id, maxLines = 120) {
  const safeId = String(id || "").replace(/[^a-z0-9-_]/gi, "");
  const logPath = path.join(LOG_DIR, `${safeId}.log`);
  if (!fs.existsSync(logPath)) {
    return "(아직 앱에서 기록된 로그가 없습니다. 앱에서 서버를 시작하면 로그가 여기에 쌓입니다.)";
  }
  const raw = fs.readFileSync(logPath, "utf8");
  const lines = raw.split("\n");
  return lines.slice(-maxLines).join("\n");
}

module.exports = {
  DATA_DIR,
  LOG_DIR,
  SERVERS_FILE,
  DEFAULT_SERVERS,
  ensureDirs,
  loadServers,
  saveServers,
  buildRichPath,
  getListeningPids,
  getBatchListeningPidsAsync,
  isPortOpenAsync,
  verifyProcessOwnership,
  stopServerByPort,
  startServer,
  readLogs,
  sleep,
};
