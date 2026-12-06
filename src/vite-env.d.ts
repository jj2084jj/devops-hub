/// <reference types="vite/client" />

export interface ManagedServer {
  id: string;
  name: string;
  port: number;
  cwd: string;
  command: string;
  args: string[];
  url: string;
  isProduction: boolean;
  description: string;
  running: boolean;
  pids: number[];
  exists: boolean;
}

export interface DesktopOpsBridge {
  isDesktop: boolean;
  listServers: () => Promise<ManagedServer[]>;
  startServer: (id: string) => Promise<{ started?: boolean; alreadyRunning?: boolean; pid?: number }>;
  stopServer: (id: string) => Promise<{ stopped: boolean; pids: number[] }>;
  restartServer: (id: string) => Promise<{ started?: boolean; pid?: number }>;
  readLogs: (id: string) => Promise<string>;
  openExternal: (url: string) => Promise<void>;
  addServer: (payload: {
    id: string;
    name: string;
    port: number;
    cwd: string;
    command: string;
    args: string[];
    url: string;
    isProduction: boolean;
    description: string;
  }) => Promise<ManagedServer>;
}

declare global {
  interface Window {
    desktopOps?: DesktopOpsBridge;
  }
}
