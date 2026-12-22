# NetCafe 编辑器授权网关

让 https://hijoe.net/admin/ 支持「使用 GitHub 登录」（OAuth）：点登录 → 跳到
github.com 输入账号密码 → 点授权 → 自动回到编辑器。令牌通过 URL fragment
只落在你自己的浏览器里，不经过任何日志。

为什么需要它：GitHub 的 OAuth 端点不支持浏览器 CORS，且换令牌需要
client_secret（不能放进公开的前端页面）。所以 Stastic 才要架自己的服务器；
这个 Worker 就是它的 40 行等价物，跑在 Cloudflare 免费额度上（每天 10 万次
请求，个人使用绰绰有余）。

## 一次性部署步骤（约 5 分钟）

### 1. 创建 GitHub OAuth App

GitHub → Settings → Developer settings → **OAuth Apps** → New OAuth App：

| 字段 | 填什么 |
| --- | --- |
| Application name | `NetCafe 编辑器`（随意） |
| Homepage URL | `https://hijoe.net/` |
| Authorization callback URL | 先空着（第 3 步部署完 Worker 才知道地址，回头改） |

创建后记下 **Client ID**，点 "Generate a new client secret" 生成 **Client
secret**。

### 2. 部署 Worker

```sh
npm install -g wrangler
wrangler login                       # 浏览器里授权 Cloudflare
cd tools/auth-gateway                # wrangler.toml 和 worker.js 必须在当前目录
wrangler deploy                      # 先部署，拿到 Worker 网址
wrangler secret put CLIENT_ID        # 出现提示后粘贴 Client ID，回车
wrangler secret put CLIENT_SECRET    # 粘贴 Client secret，回车
```

`wrangler deploy` 成功会输出
`Published netcafe-auth ... https://netcafe-auth.<你的子域>.workers.dev`——
这就是你的网关地址，后面要用它两次（OAuth App 回调 + 编辑器常量）。

提示：`wrangler secret put` 输入时终端不显示任何字符（不回显），直接粘贴后回车即可；
填错了重新执行同一条命令覆盖即可。

> 不想装 wrangler 也可以：Cloudflare 仪表盘 → Workers & Pages → Create →
> 粘贴 worker.js 内容，在 Settings → Variables 里添加 CLIENT_ID、
> CLIENT_SECRET（勾 Encrypt）和 ADMIN_URL。

### 3. 回填两处

1. **OAuth App 的 callback URL** 改成
   `https://netcafe-auth.<你的子域>.workers.dev/callback`
2. **`admin/editor.js`** 顶部的 `OAUTH` 常量：
   ```js
   const OAUTH = {
     clientId: 'Iv1.xxxxxxxxxxxxxxxx',                            // 你的 Client ID
     redirectUri: 'https://netcafe-auth.xxx.workers.dev/callback',
   };
   ```
   这两个都是公开信息（client_id 本来就随前端发布），改完提交即生效。

   不想动命令行的话：用 PAT 登录 https://hijoe.net/admin/ → 「页面」标签 →
   打开 `admin/editor.js` → 填好两个值 → 保存，1–3 分钟后生效。

### 4. 测试

打开 https://hijoe.net/admin/ → 点「使用 GitHub 登录」→ GitHub 输入账号密码
→ 授权页应显示你的 OAuth App 名字和 public_repo 权限 → Authorize → 回到编辑
器并自动登录。

## 常见问题

| 现象 | 原因 / 处理 |
| --- | --- |
| GitHub 授权时报 `redirect_uri mismatch` | OAuth App 的 Authorization callback URL 没改成 Worker 地址（结尾必须是 `/callback`），改完立即生效，不用重新部署 |
| 授权回来提示「换取令牌失败」 | `CLIENT_SECRET` 填错——重跑 `wrangler secret put CLIENT_SECRET` 覆盖 |
| `wrangler secret put` 粘贴时屏幕没反应 | 正常（不回显），直接回车即可 |
| `wrangler login` 卡住没反应 | 手动复制终端里打印的长网址，在浏览器打开 |
| `wrangler deploy` 报 Node 版本错误 | 到 [nodejs.org](https://nodejs.org/) 装 LTS 版（18+）后重开终端 |
| `workers.dev` 打不开或很慢 | 部分网络环境限制。可在 Cloudflare 给 Worker 绑定自定义域（需把 hijoe.net 的 DNS 接入 Cloudflare 管理） |
| 编辑器登录页没出现一键授权按钮 | `admin/editor.js` 顶部 `OAUTH` 常量没填或没填全；保存后等 Pages 构建完（1–3 分钟）强刷页面 |

## 安全说明

- client_secret 只存在于 Worker 的加密环境变量里，前端和仓库都不含它
- Worker 把令牌放进 `#fragment` 回跳，**固定跳回** `ADMIN_URL`（防开放重定向：
  即使有人伪造回调，令牌也只会落到你自己的编辑器页）
- 编辑器会校验 `state`（CSRF 防护）：发起登录时生成、回跳时核对
- 令牌是 OAuth classic token（`gho_`），范围 `public_repo`（你全部公开仓库
  的读写）。比 PAT 的「仅本仓库 Contents」宽，介意的话编辑器仍保留 PAT 登录
- 任何时候可在 OAuth App 页面 Revoke user tokens 使令牌失效
