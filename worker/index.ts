/**
 * YakScope Cloudflare Worker entrypoint.
 *
 * Handles:
 *  - GET /downloads/* : logs anonymous download metrics to Workers Analytics
 *                       Engine (`yakscope_events`) and streams the static asset
 *                       from `env.ASSETS` untouched.
 *  - POST /api/event  : accepts allowlisted UI CTA click beacons (no PII,
 *                       strictly bounded payload) and returns 204 No Content.
 *  - Everything else  : delegates straight to `env.ASSETS.fetch(request)`.
 */

export interface AnalyticsEngineDataPoint {
  indexes?: string[];
  blobs?: (string | ArrayBuffer | null)[];
  doubles?: number[];
}

export interface AnalyticsEngineDataset {
  writeDataPoint(event?: AnalyticsEngineDataPoint): void;
}

export interface AssetsFetcher {
  fetch(input: Request | URL | string, init?: RequestInit): Promise<Response>;
}

export interface WorkerRequest extends Request {
  cf?: {
    country?: string;
  };
}

export interface WorkerEnv {
  ASSETS: AssetsFetcher;
  ANALYTICS?: AnalyticsEngineDataset;
}

export type DownloadEventName = 'download_zip' | 'download_sha256' | 'download_other';

export type ClientEventName =
  | 'explore_sample'
  | 'copy_install_unix'
  | 'copy_install_win'
  | 'copy_install_manual'
  | 'copy_install_codex'
  | 'click_kofi';

const ALLOWED_CLIENT_EVENTS: ReadonlySet<string> = new Set<ClientEventName>([
  'explore_sample',
  'copy_install_unix',
  'copy_install_win',
  'copy_install_manual',
  'copy_install_codex',
  'click_kofi',
]);

const MAX_EVENT_BODY_BYTES = 512;
const MAX_LABEL_LENGTH = 64;

export function extractRefererHost(refererHeader: string | null): string {
  if (!refererHeader) return 'direct';
  try {
    const parsed = new URL(refererHeader);
    return parsed.hostname.toLowerCase() || 'direct';
  } catch {
    return 'direct';
  }
}

export function detectOsBucket(userAgent: string | null): string {
  if (!userAgent) return 'other';
  const ua = userAgent.toLowerCase();
  if (
    ua.includes('curl/') ||
    ua.includes('wget/') ||
    ua.includes('powershell') ||
    ua.includes('windowspowershell') ||
    ua.includes('node') ||
    ua.includes('undici')
  ) {
    return 'cli';
  }
  if (ua.includes('iphone') || ua.includes('ipad') || ua.includes('ipod') || ua.includes('android')) {
    return 'mobile';
  }
  if (ua.includes('mac os x') || ua.includes('macintosh')) {
    return 'macos';
  }
  if (ua.includes('windows')) {
    return 'windows';
  }
  if (ua.includes('linux')) {
    return 'linux';
  }
  return 'other';
}

export function classifyDownload(pathname: string): {
  event: DownloadEventName;
  filename: string;
  version: string;
} {
  let decoded = pathname;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    decoded = pathname;
  }
  const slashIdx = decoded.lastIndexOf('/');
  const filename = slashIdx >= 0 ? decoded.slice(slashIdx + 1) : decoded;

  if (/\.zip$/i.test(filename)) {
    const match = filename.match(/-v(\d[0-9A-Za-z._-]*)\.zip$/i);
    return {
      event: 'download_zip',
      filename,
      version: match ? match[1] : '',
    };
  }
  if (/\.zip\.sha256$/i.test(filename)) {
    const match = filename.match(/-v(\d[0-9A-Za-z._-]*)\.zip\.sha256$/i);
    return {
      event: 'download_sha256',
      filename,
      version: match ? match[1] : '',
    };
  }
  return {
    event: 'download_other',
    filename,
    version: '',
  };
}

export function parseEventPayload(rawBody: string): { event: ClientEventName; label: string } | null {
  if (!rawBody || rawBody.length > MAX_EVENT_BODY_BYTES) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (typeof record.event !== 'string' || !ALLOWED_CLIENT_EVENTS.has(record.event)) {
    return null;
  }
  const label =
    typeof record.label === 'string'
      ? record.label.trim().slice(0, MAX_LABEL_LENGTH)
      : '';
  return {
    event: record.event as ClientEventName,
    label,
  };
}

function recordDataPoint(
  env: WorkerEnv,
  event: string,
  detail: string,
  version: string,
  request: WorkerRequest,
): void {
  if (!env.ANALYTICS) return;
  const refererHost = extractRefererHost(request.headers.get('referer'));
  const country = request.cf?.country?.trim().toUpperCase() || 'XX';
  const osBucket = detectOsBucket(request.headers.get('user-agent'));
  try {
    env.ANALYTICS.writeDataPoint({
      indexes: [event],
      blobs: [event, detail, version, refererHost, country, osBucket],
      doubles: [1],
    });
  } catch {
    // Fail open: analytics must never disrupt downloads or site responses.
  }
}

export default {
  async fetch(request: WorkerRequest, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname.startsWith('/downloads/')) {
      const response = await env.ASSETS.fetch(request);
      if (request.method === 'GET' && (response.status === 200 || response.status === 206)) {
        const info = classifyDownload(url.pathname);
        recordDataPoint(env, info.event, info.filename, info.version, request);
      }
      return response;
    }

    if (url.pathname === '/api/event') {
      if (request.method !== 'POST') {
        return new Response(null, {
          status: 405,
          headers: {
            Allow: 'POST',
            'Cache-Control': 'no-store',
          },
        });
      }

      const contentLengthHeader = request.headers.get('content-length');
      if (contentLengthHeader) {
        const contentLength = Number(contentLengthHeader);
        if (Number.isFinite(contentLength) && contentLength > MAX_EVENT_BODY_BYTES) {
          return new Response(null, {
            status: 400,
            headers: { 'Cache-Control': 'no-store' },
          });
        }
      }

      let rawBody = '';
      try {
        rawBody = await request.text();
      } catch {
        return new Response(null, {
          status: 400,
          headers: { 'Cache-Control': 'no-store' },
        });
      }

      const payload = parseEventPayload(rawBody);
      if (!payload) {
        return new Response(null, {
          status: 400,
          headers: { 'Cache-Control': 'no-store' },
        });
      }

      recordDataPoint(env, payload.event, payload.label, '', request);
      return new Response(null, {
        status: 204,
        headers: { 'Cache-Control': 'no-store' },
      });
    }

    return env.ASSETS.fetch(request);
  },
};
