export interface RuntimeApiConfig {
  /** Full API root. Leave empty so the app uses this PC's address automatically. */
  apiUrl?: string | null;
  /** IIS API site port. Used only when apiUrl is empty. */
  apiPort?: number | null;
  /** true = Angular and API are the same site (use /api). */
  sameOrigin?: boolean;
}

export interface AppEnvironment {
  production: boolean;
  /** Installed desktop / single-site: always call /api on the same origin. */
  useRelativeApi: boolean;
  defaultApiPort: number;
  /** ng serve on this PC talks to local Kestrel. */
  localDevApiUrl?: string;
}

export function resolveApiUrl(
  env: AppEnvironment,
  runtime: RuntimeApiConfig,
  location: { protocol: string; hostname: string; port: string }
): string {
  if (env.useRelativeApi) return '/api';

  const explicit = (runtime.apiUrl ?? '').trim();
  if (explicit) return explicit.replace(/\/$/, '');

  if (runtime.sameOrigin) return '/api';

  const host = (location.hostname || 'localhost').toLowerCase();
  const isLoopback = host === 'localhost' || host === '127.0.0.1';
  if (!env.production && isLoopback && env.localDevApiUrl) {
    return env.localDevApiUrl.replace(/\/$/, '');
  }

  const port = Number(runtime.apiPort) > 0 ? Number(runtime.apiPort) : env.defaultApiPort;
  const pagePort = location.port || (location.protocol === 'https:' ? '443' : '80');
  if (String(port) === String(pagePort)) return '/api';

  const protocol = location.protocol === 'https:' ? 'https:' : 'http:';
  return `${protocol}//${location.hostname}:${port}/api`;
}
