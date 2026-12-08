const CANONICAL_ORIGIN = 'https://bainian.today';

/**
 * Cloudflare Worker 边缘入口（搭配 Workers Static Assets）。
 * 仅处理 HTML/路径请求；/media/* 图片由 Static Assets 免费边缘直接分发。
 */
export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // 1. 统一规范域名：www.bainian.today 301 跳转至 bainian.today
    const hostHeader = (request.headers.get('host') || '').split(':')[0].toLowerCase();
    if (url.hostname.toLowerCase() === 'www.bainian.today' || hostHeader === 'www.bainian.today') {
      const target = `${CANONICAL_ORIGIN}${url.pathname}${url.search}`;
      return Response.redirect(target, 301);
    }

    // 2. 纵深防御：禁止外部访问任何内部接口路径
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      return new Response('Not Found', {
        status: 404,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }

    // 3. 转交 Static Assets 并补充安全头（保留 _headers 中的 Cache-Control）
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
