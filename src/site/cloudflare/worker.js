import { publicWindow } from '../../shared/editorial/public-window.js';
import { handleArchiveRequest, renderArchiveUnavailableResponse } from './archive-routes.js';

const CANONICAL_ORIGIN = 'https://bainian.today';

function isPublicCatalogApi(pathname) {
  return pathname.startsWith('/api/catalog/');
}

function isStaticSitemapPath(pathname) {
  return pathname === '/sitemap.xml' || pathname === '/sitemap-pages.xml' || /^\/sitemap-articles-\d+\.xml$/.test(pathname);
}

/**
 * Cloudflare Worker 边缘入口（搭配 Workers Static Assets + D1 结构化档案库）。
 * - 静态资源、日页与构建期导出的 Sitemap / search-meta.json 由 Static Assets 边缘分发（零 D1 行读取）；
 * - /article/<id>/、/day/<date>/<paper>/<ed>/、/search 由 D1 SSR + 边缘缓存响应，异常时优雅降级 503。
 */
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // 1. 统一规范域名：www.bainian.today 301 跳转至 bainian.today
    const hostHeader = (request.headers.get('host') || '').split(':')[0].toLowerCase();
    if (url.hostname.toLowerCase() === 'www.bainian.today' || hostHeader === 'www.bainian.today') {
      const target = `${CANONICAL_ORIGIN}${url.pathname}${url.search}`;
      return Response.redirect(target, 301);
    }

    // 2. 纵深防御：仅放行公开只读 /api/catalog/*，禁止外部访问其他内部接口路径
    if ((url.pathname === '/api' || url.pathname.startsWith('/api/')) && !isPublicCatalogApi(url.pathname)) {
      return new Response('Not Found', {
        status: 404,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }

    // 2.5 Sitemap 优先走构建期静态文件（避免爬虫高频抓取消耗 D1 每日读取额度）
    if (env?.ASSETS && isStaticSitemapPath(url.pathname) && (request.method === 'GET' || request.method === 'HEAD')) {
      const staticSitemap = await env.ASSETS.fetch(request);
      const ct = (staticSitemap.headers.get('content-type') || '').toLowerCase();
      if (staticSitemap.ok && ct.includes('xml')) {
        return staticSitemap;
      }
    }

    // 3. 动态档案库 SSR 与回退 Sitemap（带 Cloudflare Edge Cache + 异常 503 降级）
    if (env?.ARCHIVE_DB) {
      const cache = typeof caches !== 'undefined' ? caches.default : null;
      const dateWindow = publicWindow(env);
      const cacheUrl = new URL(url);
      cacheUrl.searchParams.set('__window', `${dateWindow.since}..${dateWindow.until}`);
      const cacheKey = new Request(cacheUrl, { method: 'GET' });
      if (cache && request.method === 'GET') {
        const cached = await cache.match(cacheKey);
        if (cached) return cached;
      }

      let archiveResp = null;
      try {
        archiveResp = await handleArchiveRequest(request, env, dateWindow);
      } catch (err) {
        console.error('[archive-worker] D1 request failed:', url.pathname, err?.message || err);
        return renderArchiveUnavailableResponse(request, err);
      }

      if (archiveResp) {
        if (cache && request.method === 'GET' && archiveResp.status === 200) {
          const putPromise = cache.put(cacheKey, archiveResp.clone());
          if (ctx && typeof ctx.waitUntil === 'function') {
            ctx.waitUntil(putPromise);
          } else {
            await putPromise;
          }
        }
        return archiveResp;
      }
    }

    // 4. 转交 Static Assets 并补充安全头（保留 _headers 中的 Cache-Control）
    const assetResponse = await env.ASSETS.fetch(request);
    const headers = new Headers(assetResponse.headers);
    if (!headers.has('X-Content-Type-Options')) {
      headers.set('X-Content-Type-Options', 'nosniff');
    }
    if (!headers.has('Referrer-Policy')) {
      headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    }

    return new Response(assetResponse.body, {
      status: assetResponse.status,
      statusText: assetResponse.statusText,
      headers,
    });
  },
};
