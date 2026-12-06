const { app, BrowserWindow, ipcMain, shell } = require("electron");
const path = require("path");
const fs = require("fs");
const http = require("http");
const {
  LOG_DIR,
  ensureDirs,
  loadServers,
  saveServers,
  getBatchListeningPidsAsync,
  isPortOpenAsync,
  stopServerByPort,
  startServer,
  readLogs,
  sleep,
} = require("./server-ops.cjs");

const INTERNAL_PORT = 5174;
let mainWindow = null;
let staticServer = null;
let staticUrl = null;

function logApp(label, detail) {
  try {
    ensureDirs();
    const p = path.join(LOG_DIR, "_app-main.log");
    fs.appendFileSync(p, `[${new Date().toISOString()}] ${label}: ${detail}\n`);
  } catch {
    // ignore
  }
}

process.on("uncaughtException", (err) => logApp("uncaughtException", err?.stack || err));
process.on("unhandledRejection", (err) => logApp("unhandledRejection", err?.stack || err));

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function startStaticDistServer() {
  if (staticServer && staticUrl) {
    return Promise.resolve(staticUrl);
  }
  const distDir = path.join(__dirname, "..", "dist");
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      try {
        const reqPath = decodeURIComponent((req.url || "/").split("?")[0]);
        const safeRel = reqPath.replace(/^\/+/, "");
        let filePath = path.join(distDir, safeRel || "index.html");

        if (!filePath.startsWith(distDir)) {
          res.writeHead(403);
          res.end("Forbidden");
          return;
        }
        if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
          filePath = path.join(distDir, "index.html");
        }
        const ext = path.extname(filePath);
        const content = fs.readFileSync(filePath);
        res.writeHead(200, {
          "Content-Type": MIME[ext] || "application/octet-stream",
          "Content-Length": content.length,
        });
        res.end(content);
      } catch (err) {
        logApp("staticServer", err?.stack || err);
        res.writeHead(500);
        res.end("Internal Server Error");
      }
    });

    server.on("error", (err) => {
      if (err.code === "EADDRINUSE") {
        server.listen(0, "127.0.0.1", () => {
          const addr = server.address();
          staticUrl = `http://localhost:${addr.port}`;
          resolve(staticUrl);
        });
      } else {
        reject(err);
      }
    });

    server.listen(INTERNAL_PORT, "127.0.0.1", () => {
      staticUrl = `http://localhost:${INTERNAL_PORT}`;
      resolve(staticUrl);
    });
    staticServer = server;
  });
}

function registerIpc() {
  ipcMain.handle("ops:list", async () => {
    const list = loadServers();
    const [pidMap, openFlags] = await Promise.all([
      getBatchListeningPidsAsync(list.map((s) => s.port)),
      Promise.all(list.map((s) => isPortOpenAsync(s.port))),
    ]);
    return list.map((srv, idx) => {
      const pids = pidMap.get(srv.port) || [];
      const running = openFlags[idx] || pids.length > 0;
      return {
        ...srv,
        running,
        pids,
        exists: fs.existsSync(srv.cwd),
      };
    });
  });

  ipcMain.handle("ops:start", async (_e, id) => {
    const srv = loadServers().find((s) => s.id === id);
    if (!srv) throw new Error("등록되지 않은 서비스입니다.");
    return startServer(srv);
  });

  ipcMain.handle("ops:stop", async (_e, id) => {
    const srv = loadServers().find((s) => s.id === id);
    if (!srv) throw new Error("등록되지 않은 서비스입니다.");
    return stopServerByPort(srv.port, srv);
  });

  ipcMain.handle("ops:restart", async (_e, id) => {
    const srv = loadServers().find((s) => s.id === id);
    if (!srv) throw new Error("등록되지 않은 서비스입니다.");
    await stopServerByPort(srv.port, srv);
    await sleep(600);
    return startServer(srv);
  });

  ipcMain.handle("ops:logs", async (_e, id) => readLogs(id));

  ipcMain.handle("ops:openExternal", async (_e, url) => {
    if (typeof url === "string" && (url.startsWith("http://") || url.startsWith("https://"))) {
      await shell.openExternal(url);
    }
  });

  ipcMain.handle("ops:addServer", async (_e, payload) => {
    const list = loadServers();
    const id = String(payload.id || "")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-_]/g, "");
    if (!id) throw new Error("유효한 ID를 입력하세요.");
    const port = Number(payload.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error("유효한 포트 번호(1~65535)를 입력하세요.");
    }
    const next = {
      id,
      name: String(payload.name || id).trim(),
      port,
      cwd: String(payload.cwd || "").trim(),
      command: String(payload.command || "npm").trim(),
      args: Array.isArray(payload.args) ? payload.args.map(String) : [],
      url: String(payload.url || `http://localhost:${port}`).trim(),
      isProduction: Boolean(payload.isProduction),
      description: String(payload.description || "").trim(),
    };
    const idx = list.findIndex((s) => s.id === id);
    if (idx >= 0) list[idx] = next;
    else list.push(next);
    saveServers(list);
    return next;
  });
}

async function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 960,
    minHeight: 640,
    title: "DevOps Hub — 서버 & 트래킹 매니저",
    backgroundColor: "#020617",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWindow = win;

  win.webContents.on("did-fail-load", (_e, code, desc, url) => {
    logApp("did-fail-load", `code=${code} desc=${desc} url=${url}`);
  });
  win.webContents.on("render-process-gone", (_e, details) => {
    logApp("render-process-gone", JSON.stringify(details));
  });
  win.webContents.on("console-message", (_e, level, message, line, sourceId) => {
    if (level >= 2) {
      logApp("renderer-console", `[level=${level}] ${message} (${sourceId}:${line})`);
    }
  });
  win.webContents.on("did-finish-load", async () => {
    try {
      const diag = await win.webContents.executeJavaScript(`
        (async () => {
          await new Promise(r => setTimeout(r, 700));
          return {
            url: location.href,
            hasDesktopOps: Boolean(window.desktopOps),
            rootLen: document.getElementById("root")?.innerHTML?.length ?? 0,
            titleText: document.body.innerText.slice(0, 160).replace(/\\s+/g, " ")
          };
        })()
      `);
      logApp("did-finish-load-diag", JSON.stringify(diag));
    } catch (err) {
      logApp("did-finish-load-diag-err", err?.message || String(err));
    }
  });

  if (process.env.ELECTRON_DEV_URL) {
    await win.loadURL(process.env.ELECTRON_DEV_URL);
  } else {
    const url = await startStaticDistServer();
    await win.loadURL(url);
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    registerIpc();
    await createWindow();

    app.on("activate", async () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        await createWindow();
      }
    });
  });
}

app.on("before-quit", () => {
  if (staticServer) {
    staticServer.close();
    staticServer = null;
    staticUrl = null;
  }
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
