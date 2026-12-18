import { handleArchiveRequest } from './archive-routes.js';

const CANONICAL_ORIGIN = 'https://bainian.today';

function isPublicCatalogApi(pathname) {
  return pathname.startsWith('/api/catalog/');
}

/**
 * Cloudflare Worker 边缘入口（搭配 Workers Static Assets + D1 结构化档案库）。
 * - 静态资源与日页由 Static Assets 边缘分发；
 * - /article/<id>/、/day/<date>/<paper>/<ed>/、/search、动态 /sitemap*.xml 由 D1 SSR + 边缘缓存响应。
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

    // 3. 动态档案库 SSR 与动态 Sitemap（带 Cloudflare Edge Cache）
    if (env?.ARCHIVE_DB) {
      const cache = typeof caches !== 'undefined' ? caches.default : null;
      const cacheKey = new Request(url.toString(), { method: 'GET' });
      if (cache && request.method === 'GET') {
        const cached = await cache.match(cacheKey);
        if (cached) return cached;
      }

      const archiveResp = await handleArchiveRequest(request, env);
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
