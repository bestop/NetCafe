// NetCafe 编辑器授权网关（Cloudflare Worker）
//
// 作用：GitHub 的 OAuth 端点不允许浏览器 CORS，且换取令牌需要 client_secret（不能放进
// 公开的前端代码）。这个 Worker 只做一件事：接收 GitHub 的 OAuth 回调，用 secret 换取
// 令牌，然后把令牌通过 URL fragment（#token=…，只存在于用户浏览器，不进服务器日志）
// 交还给编辑器页面。
//
// 环境变量（wrangler secret / 仪表盘设置，secret 不要写进本文件）：
//   CLIENT_ID      GitHub OAuth App 的 client ID（公开信息）
//   CLIENT_SECRET  GitHub OAuth App 的 client secret（机密）
//   ADMIN_URL      编辑器地址，例如 https://hijoe.net/admin/（令牌只回跳到这里）

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const admin = new URL(env.ADMIN_URL);
    admin.search = '';
    admin.hash = '';

    if (url.pathname !== '/callback') {
      return new Response('Not Found', { status: 404 });
    }

    // 用户在 GitHub 上拒绝授权等错误：原样带回编辑器
    if (url.searchParams.has('error')) {
      const err = url.searchParams.get('error') || 'error';
      admin.hash = '#auth_error=' + encodeURIComponent(err);
      return Response.redirect(admin.href, 302);
    }

    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state') || '';
    if (!code) {
      admin.hash = '#auth_error=missing_code';
      return Response.redirect(admin.href, 302);
    }

    // 用 code 换令牌（服务端发起，不受浏览器 CORS 限制）
    let data;
    try {
      const resp = await fetch('https://github.com/login/oauth/access_token', {
        method: 'POST',
        headers: { 'Accept': 'application/json', 'User-Agent': 'netcafe-auth-gateway' },
        body: new URLSearchParams({
          client_id: env.CLIENT_ID,
          client_secret: env.CLIENT_SECRET,
          code,
        }),
      });
      data = await resp.json();
    } catch (e) {
      admin.hash = '#auth_error=exchange_failed';
      return Response.redirect(admin.href, 302);
    }
    if (data.error || !data.access_token) {
      admin.hash = '#auth_error=' + encodeURIComponent(data.error || 'exchange_failed');
      return Response.redirect(admin.href, 302);
    }

    // 令牌只放进 fragment，state 透传给编辑器做 CSRF 校验
    admin.hash = '#token=' + encodeURIComponent(data.access_token) +
                 '&state=' + encodeURIComponent(state);
    return Response.redirect(admin.href, 302);
  },
};
