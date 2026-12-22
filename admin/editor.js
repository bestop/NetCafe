'use strict';
/* NetCafe 编辑器 —— 零依赖，直接读写 GitHub API。 */

const REPO = 'bestop/NetCafe';
const SITE = 'https://hijoe.net';
const API = 'https://api.github.com';
const LS_TOKEN = 'netcafe_admin_token';
const LS_BRANCH = 'netcafe_admin_branch';
const LS_OAUTH_STATE = 'netcafe_oauth_state';

// OAuth「使用 GitHub 登录」配置——部署 tools/auth-gateway/ 后填写（详见其 README）。
// 两者都是公开信息（client_id 本来就随前端发布）；不填时登录页只显示 PAT 方式。
const OAUTH = {
  clientId: '',            // 例 'Iv1.xxxxxxxxxxxxxxxx'
  redirectUri: '',         // 例 'https://netcafe-auth.<子域>.workers.dev/callback'
};

const state = {
  token: null, user: null, branch: 'master', tab: 'posts',
  posts: [], searchIndex: undefined,   // undefined=未尝试, null=不可用
  current: null,                       // {kind:'post'|'page', ...}
  pageFile: null,                      // {name, path, sha}
  pages: [], assetNames: null,
  openSeq: 0,                          // 打开文件的序号：慢网络下只有最后一次点击生效
};

const $ = (id) => document.getElementById(id);

/* ================= API ================= */

class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function api(method, path, body, opts = {}) {
  const headers = { Authorization: 'token ' + state.token };
  headers.Accept = opts.raw ? 'application/vnd.github.raw' : 'application/vnd.github+json';
  if (method === 'GET') path += (path.includes('?') ? '&' : '?') + '_=' + Date.now(); // 绕过中间层缓存
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(API + path, {
    method, headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) {
    // 令牌已失效：清掉并回到登录页（不刷新页面，避免无效令牌导致无限重载循环）
    localStorage.removeItem(LS_TOKEN);
    state.token = null;
    showLogin();
    $('login-error').textContent = '令牌已失效（可能被撤销或过期），请重新登录。';
    throw new ApiError(401, '令牌已失效或无权限，请重新登录');
  }
  if (!res.ok) {
    let msg = res.status + ' ' + res.statusText;
    try { const j = await res.json(); if (j.message) msg = j.message; } catch (e) { /* ignore */ }
    throw new ApiError(res.status, msg);
  }
  if (opts.raw) return res.text();
  if (res.status === 204 || method === 'DELETE') return res.json().catch(() => ({}));
  return res.json();
}

const encPath = (p) => p.split('/').map(encodeURIComponent).join('/');
const b64 = (str) => {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};
const unb64 = (b64str) => decodeURIComponent(escape(atob(String(b64str).replace(/\s/g, ''))));

/* ================= 登录 ================= */

function initAuth() {
  if (handleOAuthCallback() === 'ok') { tryLogin(); return; }
  const saved = localStorage.getItem(LS_TOKEN);
  if (saved) { state.token = saved; tryLogin(); } else showLogin();
}

function showLogin() {
  $('app').classList.add('hidden');
  $('login').classList.remove('hidden');
  const ok = !!(OAUTH.clientId && OAUTH.redirectUri);
  $('oauth-section').open = ok; // 配好后自动展开为一键授权入口
  $('oauth-note').textContent = ok
    ? '点上面按钮将跳转到 github.com 授权一次，然后自动回到这里。令牌只保存在本浏览器。'
    : '尚未启用（需一次性配置，点按钮查看方法）。';
  $('oauth-setup').classList.add('hidden');
}

/* ================= OAuth 登录（授权网关见 tools/auth-gateway/） ================= */

function buildAuthorizeUrl(state) {
  return 'https://github.com/login/oauth/authorize?' + new URLSearchParams({
    client_id: OAUTH.clientId,
    redirect_uri: OAUTH.redirectUri,
    scope: 'public_repo',
    state,
  }).toString();
}

function startOAuth() {
  if (!(OAUTH.clientId && OAUTH.redirectUri)) {
    // 未配置：展开页内一次性配置指引
    const box = $('oauth-setup');
    box.classList.toggle('hidden');
    if (!box.classList.contains('hidden'))
      box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    return;
  }
  const rnd = crypto.randomUUID ? crypto.randomUUID() : String(Math.random()) + '-' + Date.now();
  sessionStorage.setItem(LS_OAUTH_STATE, rnd);
  location.href = buildAuthorizeUrl(rnd);
}

const OAUTH_ERRORS = {
  access_denied: '你在 GitHub 上拒绝了授权',
  missing_code: 'GitHub 没有返回授权码',
  exchange_failed: '授权网关换取令牌失败（请检查 Worker 的 CLIENT_SECRET / ADMIN_URL）',
};

// 处理授权网关带回来的 #token=…&state=… 或 #auth_error=…
function handleOAuthCallback() {
  const hash = location.hash;
  if (!hash || hash.length < 2) return false;
  const params = new URLSearchParams(hash.slice(1));
  const clean = () => history.replaceState(null, '', location.pathname + location.search);

  if (params.get('auth_error')) {
    const err = params.get('auth_error');
    clean();
    $('login-error').textContent = '授权登录失败：' + (OAUTH_ERRORS[err] || err);
    return true;
  }
  const token = params.get('token');
  if (!token) return false;
  clean();
  const expected = sessionStorage.getItem(LS_OAUTH_STATE);
  sessionStorage.removeItem(LS_OAUTH_STATE);
  if (!expected || params.get('state') !== expected) {
    $('login-error').textContent = '授权返回的 state 校验失败（回调可能过期或伪造），令牌已忽略，请重新登录。';
    return true;
  }
  state.token = token;
  localStorage.setItem(LS_TOKEN, token);
  return 'ok';
}

async function tryLogin() {
  try {
    state.user = await api('GET', '/user');
  } catch (e) {
    if (e.status === 401) { showLogin(); $('login-error').textContent = '令牌无效，请重新生成。'; }
    else toast('网络错误：' + e.message, true);
    return;
  }
  $('login').classList.add('hidden');
  $('app').classList.remove('hidden');
  $('avatar').src = state.user.avatar_url;
  $('avatar').title = state.user.login;
  $('repo-link').href = 'https://github.com/' + REPO;
  const b = localStorage.getItem(LS_BRANCH) || 'master';
  $('branch-input').value = b;
  state.branch = b;
  // 分支输入自动补全
  api('GET', `/repos/${REPO}/branches?per_page=100`)
    .then((bs) => {
      const dl = $('branch-list');
      dl.innerHTML = '';
      for (const br of bs) {
        const o = document.createElement('option');
        o.value = br.name;
        dl.appendChild(o);
      }
    }).catch(() => {});
  switchTab('posts');
  loadPosts();
}

function logout(clearToken = true) {
  if (clearToken) localStorage.removeItem(LS_TOKEN);
  localStorage.removeItem(LS_BRANCH);
  state.token = null; state.user = null;
  state.posts = []; state.current = null; state.pageFile = null; state.pages = [];
  location.reload();
}

/* ================= Tab 切换 ================= */

function switchTab(tab) {
  state.tab = tab;
  for (const btn of document.querySelectorAll('.tabs button'))
    btn.classList.toggle('active', btn.dataset.tab === tab);
  $('tab-posts').classList.toggle('hidden', tab !== 'posts');
  $('tab-pages').classList.toggle('hidden', tab !== 'pages');
  $('tab-images').classList.toggle('hidden', tab !== 'images');
  if (tab === 'pages' && !state.pages.length) loadPages();
  if (tab === 'images' && !state.assetNames) loadAssetNames();
}

/* ================= 文章列表 ================= */

async function fetchSearchIndex() {
  if (state.searchIndex !== undefined) return state.searchIndex;
  // 不让大索引拖住列表：6 秒拿不到就按文件名显示，后台继续尝试
  const timeout = new Promise((res) => setTimeout(() => res(null), 6000));
  const p = (async () => {
    try {
      const r = await fetch('/search.json');
      if (!r.ok) return null;
      const j = await r.json();
      state.searchIndex = Array.isArray(j) ? j : null;
      return state.searchIndex;
    } catch (e) { return null; }
  })();
  const fast = await Promise.race([p, timeout]);
  return fast !== null && fast !== undefined ? fast : null;
}

async function loadPosts() {
  const listEl = $('post-list');
  listEl.innerHTML = '<li class="list-status" style="cursor:default">加载中…</li>';
  try {
    const [listing, index] = await Promise.all([
      api('GET', `/repos/${REPO}/contents/_posts?ref=${encodeURIComponent(state.branch)}`),
      fetchSearchIndex(),
    ]);
    const byUrl = new Map();
    if (Array.isArray(index))
      for (const e of index) if (e.url) byUrl.set(e.url.replace(/\/$/, '') + '/', e);
    state.posts = listing
      .filter((f) => f.type === 'file' && /\.(md|html)$/i.test(f.name))
      .map((f) => {
        const m = f.name.match(/^(\d{4})-(\d{2})-(\d{2})-(.+?)\.(md|html)$/i);
        let meta = null;
        let url = null;
        if (m) {
          url = `/${m[1]}/${m[2]}/${m[3]}/${m[4]}/`;
          meta = byUrl.get(url) || null;
          if (meta && meta.url) url = meta.url; // 可能是自定义 permalink
        }
        return {
          name: f.name, path: f.path, sha: f.sha,
          date: m ? `${m[1]}-${m[2]}-${m[3]}` : '',
          slug: m ? m[4] : f.name,
          url,
          title: meta && meta.title ? meta.title : (m ? m[4].replace(/^-+$/, '（未命名）') : f.name),
          tags: meta && meta.tags ? meta.tags : [],
        };
      })
      .sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
    renderPostList($('post-filter').value);
  } catch (e) {
    listEl.innerHTML = '';
    $('post-count').textContent = '加载失败：' + e.message;
  }
}

function renderPostList(filter = '') {
  const listEl = $('post-list');
  const kw = filter.trim().toLowerCase();
  const items = state.posts.filter((p) =>
    !kw || p.title.toLowerCase().includes(kw) ||
    p.tags.some((t) => t.toLowerCase().includes(kw)) || p.name.toLowerCase().includes(kw));
  listEl.innerHTML = '';
  for (const p of items) {
    const li = document.createElement('li');
    if (state.current && state.current.path === p.path) li.classList.add('active');
    const t = document.createElement('span'); t.className = 't'; t.textContent = p.title;
    const d = document.createElement('span'); d.className = 'd';
    d.textContent = p.date + (p.tags.length ? ' · ' + p.tags.join('，') : '');
    li.append(t, d);
    li.onclick = () => openPost(p);
    listEl.appendChild(li);
  }
  $('post-count').textContent = `${items.length} 篇` +
    (state.searchIndex === null ? '（标题索引不可用，新文章暂以文件名显示）' : '');
  updateDirtyFlag();
}

/* ================= front matter ================= */

function splitFM(text) {
  const m = text.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!m) return { fm: '', body: text };
  return { fm: m[1], body: text.slice(m[0].length) };
}

function unquote(v) {
  const s = v.trim();
  if (s.startsWith('"') && s.endsWith('"'))
    return s.slice(1, -1).replace(/\\"/g, '"').replace(/\\n/g, '\n').replace(/\\\\/g, '\\');
  return s;
}
const yq = (s) => JSON.stringify(String(s)); // YAML 双引号串

function parseFM(fm) {
  const lines = fm.split(/\r?\n/);
  const managed = { title: '', tags: [], description: '' };
  const other = [];
  let i = 0;
  while (i < lines.length) {
    const m = lines[i].match(/^([A-Za-z_][\w-]*)[ \t]*:(.*)$/);
    if (!m) { if (lines[i].trim()) other.push(lines[i]); i++; continue; }
    const key = m[1]; let val = m[2].trim();
    if (key === 'title') { managed.title = unquote(val); i++; continue; }
    if (key === 'description') { managed.description = unquote(val); i++; continue; }
    if (key === 'tags' || key === 'categories' || key === 'category') {
      const isTags = key === 'tags';
      let tags = [];
      if (val.startsWith('[')) {
        tags = val.replace(/^\[|\]$/g, '').split(',').map((s) => unquote(s)).filter(Boolean);
      } else if (!val && /^\s*-\s/.test(lines[i + 1] || '')) {
        let j = i + 1;
        while (j < lines.length && /^\s*-\s/.test(lines[j])) {
          tags.push(unquote(lines[j].replace(/^\s*-\s*/, ''))); j++;
        }
        i = j; if (isTags) { managed.tags = tags; } else { other.push(key + ': [' + tags.map(yq).join(', ') + ']'); }
        continue;
      } else if (val) { tags = [unquote(val)]; }
      if (isTags) managed.tags = tags;
      else other.push(key + ': [' + tags.map(yq).join(', ') + ']');
      i++; continue;
    }
    other.push(lines[i]); i++;
  }
  return { managed, other: other.join('\n').replace(/^\n+|\n+$/g, '') };
}

function buildFM(managed, other) {
  let out = '---\n';
  if (managed.title !== undefined) out += 'title: ' + yq(managed.title) + '\n';
  if (managed.tags && managed.tags.length) out += 'tags: [' + managed.tags.map(yq).join(', ') + ']\n';
  if (managed.description) out += 'description: ' + yq(managed.description) + '\n';
  const o = (other || '').trim();
  if (o) out += o + '\n';
  out += '---\n';
  return out;
}

/* ================= 文章编辑器 ================= */

let currentIsNew = false;

function confirmDiscard() {
  return !isDirty() || confirm('当前内容尚未保存，确定放弃修改？');
}

// 脏状态为事件驱动：任何输入都置脏；打开/保存成功复位。
// 不做文本比对——buildFM 的字段顺序可能与用户原文不同，比对会误报。
function isDirty() {
  return !!(state.current && state.current.dirty);
}

function markDirty() {
  if (state.current) state.current.dirty = true;
  updateDirtyFlag();
}

async function openPost(p) {
  if (!confirmDiscard()) return;
  const seq = ++state.openSeq;
  try {
    const j = await api('GET',
      `/repos/${REPO}/contents/${encPath(p.path)}?ref=${encodeURIComponent(state.branch)}`);
    if (seq !== state.openSeq) return; // 已被更新的点击取代
    const text = unb64(j.content);
    p.sha = j.sha; // 同步列表里的 sha
    if (/\.html$/i.test(p.name)) {
      // HTML 旧文：整篇源码编辑
      state.current = {
        kind: 'post', raw: true, isNew: false, path: p.path, sha: j.sha, name: p.name,
        url: p.url, title: p.title, origText: text, prevTitle: p.title, dirty: false,
      };
      renderRawPostEditor();
      const dr = checkDraft();
      if (dr) showDraftBar($('post-editor'), dr, (d) => {
        if ($('rawpost-input')) { $('rawpost-input').value = d.text || ''; markDirty(); }
      });
    } else {
      const { fm, body } = splitFM(text);
      const { managed, other } = parseFM(fm);
      state.current = {
        kind: 'post', isNew: false, path: p.path, sha: j.sha, name: p.name,
        title: managed.title, tags: managed.tags, description: managed.description,
        other, body, origText: text, prevTitle: managed.title || p.title, dirty: false,
      };
      renderPostEditor();
      const dr = checkDraft();
      if (dr) showDraftBar($('post-editor'), dr, (d) => {
        if (!$('f-title')) return;
        $('f-title').value = d.title || '';
        $('f-tags').value = d.tags || '';
        $('f-desc').value = d.desc || '';
        $('f-other').value = d.other || '';
        $('md-input').value = d.body || '';
        updatePreview(); updateStats(); markDirty();
      });
    }
    updateDirtyFlag();
    renderPostList($('post-filter').value);
  } catch (e) { toast('打开失败：' + e.message, true); }
}

function newPost() {
  if (!confirmDiscard()) return;
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  state.current = {
    kind: 'post', isNew: true, sha: null,
    filename: '', title: '', tags: [], description: '',
    other: 'layout: post', body: '', origText: null, prevTitle: null, dirty: true,
  };
  renderPostEditor(date);
  $('f-title').focus();
  renderPostList($('post-filter').value);
  const dr = checkDraft();
  if (dr) showDraftBar($('post-editor'), dr, (d) => {
    if (!$('f-title')) return;
    $('f-title').value = d.title || '';
    $('f-tags').value = d.tags || '';
    $('f-desc').value = d.desc || '';
    $('f-other').value = d.other || '';
    $('md-input').value = d.body || '';
    if (d.filename && $('post-filename')) {
      $('post-filename').value = d.filename;
      $('post-filename').dataset.touched = '1';
    }
    updatePreview(); updateStats(); markDirty();
  });
}

function postUrl(name) {
  const m = name.match(/^(\d{4})-(\d{2})-(\d{2})-(.+?)\.(md|html)$/i);
  if (!m) return null;
  return `/${m[1]}/${m[2]}/${m[3]}/${m[4]}/`;
}

/* HTML 旧文：整篇源码编辑（含 front matter） */
function renderRawPostEditor() {
  const c = state.current;
  const pane = $('post-editor');
  pane.innerHTML = `
    <div style="padding:14px 16px 0;font-size:13px;color:var(--muted);display:flex;align-items:center;gap:10px">
      <span style="font-family:var(--mono);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${c.path}</span>
      <button class="btn" id="btn-ins-img" type="button" style="font-size:12px;padding:3px 10px;flex:none">📷 插入图片</button>
    </div>
    <div class="raw-wrap" style="padding-top:10px">
      <textarea class="raw-textarea" id="rawpost-input" spellcheck="false"></textarea>
      <input type="file" id="inline-file-input" accept="image/*" multiple class="hidden">
    </div>
    <div class="editor-foot">
      <button class="btn primary" id="btn-save-post">保存并提交</button>
      <button class="btn danger" id="btn-del-post">删除</button>
      <button class="btn ghost" id="btn-view-post">查看线上 ↗</button>
      <span class="save-status" id="post-status"></span>
    </div>`;
  const ta = $('rawpost-input');
  ta.value = c.origText;
  ta.addEventListener('input', markDirty);
  wireImageInsert(ta);
  $('btn-save-post').onclick = savePost;
  $('btn-del-post').onclick = deletePost;
  $('btn-view-post').onclick = () => {
    window.open(SITE + (c.url || postUrl(c.name)), '_blank', 'noopener');
  };
  updateDirtyFlag();
}

function renderPostEditor(presetDate) {
  const c = state.current;
  const pane = $('post-editor');
  pane.innerHTML = `
    <div class="form-grid">
      <div class="field">
        <label>标题</label>
        <input type="text" id="f-title" placeholder="文章标题">
      </div>
      <div class="field">
        <label>标签（逗号分隔，可留空）</label>
        <input type="text" id="f-tags" placeholder="如：生活||Life，旅行||Travel">
      </div>
      <div class="field full">
        <label>描述（留空则自动取正文首段）</label>
        <input type="text" id="f-desc" placeholder="meta description">
      </div>
    </div>
    ${c.isNew ? `
    <div class="filename-row">
      <div class="field">
        <label>文件名（Jekyll 规范：<span style="font-family:var(--mono)">${presetDate || 'YYYY-MM-DD'}-英文标题.md</span>）</label>
        <input type="text" id="post-filename" placeholder="${presetDate}-my-post.md" spellcheck="false">
        <div class="hint">文件名决定文章网址 /年/月/日/标题/，发布后一般不再改动。</div>
      </div>
    </div>` : `
    <div class="filename-row" style="font-size:12px;color:var(--muted);margin-top:8px">
      <span style="font-family:var(--mono)">${c.path}</span>
    </div>`}
    <details class="advanced">
      <summary>高级：其他 front matter（layout、category 等）</summary>
      <textarea id="f-other" rows="4" spellcheck="false"></textarea>
    </details>
    <div class="view-toggle" id="view-toggle">
      <button type="button" data-vm="edit">✏️ 编辑</button>
      <button type="button" data-vm="dual">◫ 双栏</button>
      <button type="button" data-vm="preview">👁 预览</button>
    </div>
    <div class="edit-split" id="edit-split">
      <div class="pane-col edit-col">
        <div class="md-toolbar">
          <button type="button" data-md="bold" title="加粗（Ctrl+B）"><b>B</b></button>
          <button type="button" data-md="italic" title="斜体（Ctrl+I）"><i>I</i></button>
          <button type="button" data-md="h2" title="小节标题">H</button>
          <button type="button" data-md="link" title="链接">🔗</button>
          <button type="button" data-md="code" title="代码">{ }</button>
          <button type="button" data-md="list" title="列表">•—</button>
          <button type="button" data-md="quote" title="引用">❝</button>
          <span class="sep"></span>
          <button type="button" id="btn-ins-img" title="上传本地图片并插入光标处">📷 图片</button>
          <span class="md-stats" id="md-stats"></span>
        </div>
        <textarea id="md-input" spellcheck="false"></textarea>
        <input type="file" id="inline-file-input" accept="image/*" multiple class="hidden">
      </div>
      <div class="pane-col preview-col">
        <div class="preview"><div class="md-body" id="md-preview"></div></div>
      </div>
    </div>
    <div class="editor-foot">
      <button class="btn primary" id="btn-save-post">保存并提交</button>
      ${c.isNew ? '' : '<button class="btn danger" id="btn-del-post">删除</button><button class="btn ghost" id="btn-view-post">查看线上 ↗</button>'}
      <span class="save-status" id="post-status">${c.isNew ? '新文章' : ''}</span>
    </div>`;

  const titleEl = $('f-title'), tagsEl = $('f-tags'), descEl = $('f-desc'),
        otherEl = $('f-other'), inputEl = $('md-input');
  titleEl.value = c.title || '';
  tagsEl.value = c.tags.join('，');
  descEl.value = c.description || '';
  otherEl.value = c.other || '';
  inputEl.value = c.body || '';
  updatePreview(); updateStats();

  const markDirtyHandler = () => markDirty();
  for (const el of [titleEl, tagsEl, descEl, otherEl, inputEl])
    el.addEventListener('input', markDirtyHandler);
  let pv = null;
  inputEl.addEventListener('input', () => {
    updateStats();
    clearTimeout(pv);
    pv = setTimeout(updatePreview, 300);
  });
  if (c.isNew) {
    titleEl.addEventListener('input', () => autoSlug(titleEl.value));
  }
  $('btn-save-post').onclick = savePost;
  // 三态视图：仅编辑 / 双栏 / 仅预览（手机默认仅编辑，桌面默认双栏）
  const es = $('edit-split');
  const setView = (mode) => {
    es.classList.toggle('hide-preview', mode === 'edit');
    es.classList.toggle('hide-edit', mode === 'preview');
    for (const b of document.querySelectorAll('#view-toggle [data-vm]'))
      b.classList.toggle('active', b.dataset.vm === mode);
  };
  setView(matchMedia('(max-width: 860px)').matches ? 'edit' : 'dual');
  for (const b of document.querySelectorAll('#view-toggle [data-vm]'))
    b.onclick = () => setView(b.dataset.vm);
  // Markdown 工具栏
  for (const b of document.querySelectorAll('.md-toolbar [data-md]')) {
    b.onclick = () => {
      const k = b.dataset.md;
      if (k === 'bold') taWrap(inputEl, '**', '**');
      else if (k === 'italic') taWrap(inputEl, '*', '*');
      else if (k === 'h2') taPrefix(inputEl, '## ');
      else if (k === 'link') taWrap(inputEl, '[', '](https://)', '链接文字');
      else if (k === 'code') {
        const sel = inputEl.value.slice(inputEl.selectionStart, inputEl.selectionEnd);
        if (sel.includes('\n')) taWrap(inputEl, '\n```\n', '\n```\n');
        else taWrap(inputEl, '`', '`');
      }
      else if (k === 'list') taPrefix(inputEl, '- ');
      else if (k === 'quote') taPrefix(inputEl, '> ');
    };
  }
  inputEl.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    const k = e.key.toLowerCase();
    if (k === 'b') { e.preventDefault(); taWrap(inputEl, '**', '**'); }
    else if (k === 'i') { e.preventDefault(); taWrap(inputEl, '*', '*'); }
  });
  wireImageInsert(inputEl);
  const del = $('btn-del-post');
  if (del) del.onclick = deletePost;
  const view = $('btn-view-post');
  if (view) view.onclick = () => {
    const u = postUrl(c.name);
    window.open(SITE + u, '_blank', 'noopener');
  };
  if (c.statusMsg) $('post-status').innerHTML = c.statusMsg;
  updateDirtyFlag();
}

function autoSlug(title) {
  const el = $('post-filename');
  if (!el || el.dataset.touched === '1') return;
  const today = new Date().toISOString().slice(0, 10);
  const slug = title.toLowerCase().trim()
    .replace(/\s+/g, '-')
    .replace(/[/\\:?*<>"|#%&{}$!'()+,;=@`^~\[\]]/g, '')
    .replace(/-+/g, '-');
  el.value = slug ? today + '-' + slug + '.md' : '';
}

function collectPostText() {
  const title = $('f-title').value.trim();
  const tags = $('f-tags').value.split(/[,，、]/).map((s) => s.trim()).filter(Boolean);
  const desc = $('f-desc').value.trim();
  const other = $('f-other').value;
  const body = $('md-input').value;
  return { title, tags, desc, other, body,
    text: buildFM({ title, tags, description: desc }, other) + body };
}

function updateStats() {
  const v = $('md-input') ? $('md-input').value : '';
  const n = v.replace(/\s/g, '').length;
  const el = $('md-stats');
  if (el) el.textContent = v ? `${n} 字` : '';
}

/* ================= 草稿自动保存 ================= */

const draftKey = () => state.current
  ? 'netcafe_draft|' + state.branch + '|' + (state.current.isNew ? '__new__' : state.current.path)
  : null;

function collectDraft() {
  if (!state.current) return null;
  if (state.current.kind === 'page') return { text: $('raw-input') ? $('raw-input').value : '' };
  if (state.current.raw) return { text: $('rawpost-input') ? $('rawpost-input').value : '' };
  return {
    title: $('f-title') ? $('f-title').value : '',
    tags: $('f-tags') ? $('f-tags').value : '',
    desc: $('f-desc') ? $('f-desc').value : '',
    other: $('f-other') ? $('f-other').value : '',
    body: $('md-input') ? $('md-input').value : '',
    filename: state.current.isNew && $('post-filename') ? $('post-filename').value : undefined,
  };
}

let draftTimer = null;
function scheduleDraft() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => {
    if (!state.current || !isDirty()) return;
    const key = draftKey();
    const d = collectDraft();
    if (!key || !d) return;
    if (state.current.isNew && !d.title && !d.body) return; // 空白新建不存草稿
    if (d.text !== undefined && !d.text.trim()) return; // 空白源码不存草稿
    try { localStorage.setItem(key, JSON.stringify({ ts: Date.now(), data: d })); } catch (e) { /* 空间满等异常忽略 */ }
  }, 1200);
}

function clearDraft() {
  const key = draftKey();
  if (key) localStorage.removeItem(key);
}

function checkDraft() {
  const key = draftKey();
  if (!key) return null;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const j = JSON.parse(raw);
    return j && j.ts && j.data ? j : null;
  } catch (e) { return null; }
}

function showDraftBar(pane, draft, onRestore) {
  const bar = document.createElement('div');
  bar.className = 'draft-bar';
  const when = document.createElement('span');
  when.className = 'when';
  const mins = Math.max(1, Math.round((Date.now() - draft.ts) / 60000));
  when.textContent = '⏳ 发现 ' + mins + ' 分钟前的未保存草稿';
  const restore = document.createElement('button');
  restore.className = 'btn primary'; restore.style.padding = '4px 12px';
  restore.textContent = '恢复草稿';
  const discard = document.createElement('button');
  discard.className = 'btn ghost';
  discard.textContent = '丢弃';
  bar.append(when, restore, discard);
  restore.onclick = () => { onRestore(draft.data); bar.remove(); toast('草稿已恢复'); };
  discard.onclick = () => { clearDraft(); bar.remove(); };
  pane.prepend(bar);
}

function updateDirtyFlag() {
  const dirty = isDirty();
  document.title = (dirty ? '● ' : '') + 'NetCafe 编辑器';
  const sb = $('btn-save-post');
  if (sb) sb.disabled = !dirty;
  const pb = $('btn-save-page');
  if (pb) pb.disabled = !dirty;
  const li = document.querySelector('#post-list li.active');
  if (li) li.classList.toggle('unsaved', dirty);
  scheduleDraft();
}

async function savePost() {
  const c = state.current;
  if (!c) return;
  if (!c.isNew && !isDirty()) { toast('内容没有变化'); return; }
  if (c.raw) {
    // HTML 旧文：整篇原样提交
    const text = $('rawpost-input').value;
    const btn = $('btn-save-post'); btn.disabled = true; btn.textContent = '提交中…';
    try {
      const res = await api('PUT', `/repos/${REPO}/contents/${encPath(c.path)}`, {
        message: `编辑器：更新《${c.prevTitle || c.name}》`,
        content: b64(text), branch: state.branch, sha: c.sha,
      });
      c.sha = res.content.sha;
      const item = state.posts.find((p) => p.path === c.path);
      if (item) item.sha = c.sha;
      c.origText = text;
      c.dirty = false;
      clearDraft();
      $('post-status').innerHTML = '✓ 已提交 · <a href="' + res.commit.html_url +
        '" target="_blank" rel="noopener">查看 commit</a> · Pages 约 1–3 分钟后更新';
      toast('已保存 ✓');
    } catch (e) { toast('保存失败：' + e.message, true); }
    btn.textContent = '保存并提交';
    updateDirtyFlag();
    return;
  }
  const data = collectPostText();
  if (!data.title) { toast('请填写标题', true); $('f-title').focus(); return; }
  let path;
  if (c.isNew) {
    let fname = $('post-filename').value.trim();
    if (!fname) { autoSlug(data.title); fname = $('post-filename').value.trim(); }
    if (!fname) { toast('请填写文件名', true); $('post-filename').focus(); return; }
    if (!/\.md$/i.test(fname)) fname += '.md';
    if (!/^\d{4}-\d{2}-\d{2}-.+\.md$/.test(fname)) {
      toast('文件名需形如 2026-12-21-my-post.md', true); return;
    }
    if (/[^\x00-\x7F]/.test(fname) &&
        !confirm('文件名包含非英文字符，生成的网址可能全是下划线。建议用英文文件名。仍要继续吗？')) return;
    path = '_posts/' + fname;
    if (state.posts.some((p) => p.name === fname)) { toast('同名文章已存在', true); return; }
  } else path = c.path;

  const msg = c.isNew
    ? `编辑器：发布《${data.title}》`
    : `编辑器：更新《${data.title}》`;
  const btn = $('btn-save-post'); btn.disabled = true; btn.textContent = '提交中…';
  try {
    const res = await api('PUT', `/repos/${REPO}/contents/${encPath(path)}`, {
      message: msg, content: b64(data.text), branch: state.branch, sha: c.sha || undefined,
    });
    c.sha = res.content.sha;
    c.title = data.title; c.tags = data.tags; c.description = data.desc;
    c.other = data.other; c.body = data.body;
    c.origText = data.text;
    c.dirty = false;
    c.prevTitle = data.title;
    const commitUrl = res.commit ? res.commit.html_url : '';
    const viewUrl = postUrl(path.split('/').pop());
    c.statusMsg = '✓ 已提交 · <a href="' + commitUrl + '" target="_blank" rel="noopener">查看 commit</a>'
      + (viewUrl ? ' · <a href="' + SITE + viewUrl + '" target="_blank" rel="noopener">查看文章</a>' : '')
      + ' · Pages 约 1–3 分钟后更新';
    if (c.isNew) {
      c.isNew = false; c.path = path; c.name = path.split('/').pop();
      // 本地立刻补上列表项（不等 Pages 构建）
      state.posts.unshift({
        name: c.name, path, sha: c.sha,
        date: c.name.slice(0, 10), slug: c.name.replace(/^\d{4}-\d{2}-\d{2}-/, '').replace(/\.md$/, ''),
        title: data.title, tags: data.tags,
      });
      renderPostEditor();
      renderPostList($('post-filter').value);
    } else {
      const item = state.posts.find((p) => p.path === path);
      if (item) { item.title = data.title; item.tags = data.tags; item.sha = c.sha; }
      $('post-status').innerHTML = c.statusMsg;
      updateDirtyFlag();
    }
    clearDraft();
    toast('已保存 ✓');
  } catch (e) {
    if (e.status === 409)
      $('post-status').textContent = '⚠ 内容冲突：GitHub 上的文件比加载时新（可能刚在别处编辑过）。请复制本地修改，刷新页面后重试。';
    toast('保存失败：' + e.message, true);
  }
  btn.textContent = '保存并提交';
  updateDirtyFlag();
}

async function deletePost() {
  const c = state.current;
  if (!c || c.isNew) return;
  if (!confirm(`确定删除《${c.prevTitle || c.name}》？\n${c.path}\n（提交删除记录，文件可从 git 历史找回）`)) return;
  try {
    const res = await api('DELETE', `/repos/${REPO}/contents/${encPath(c.path)}`, {
      message: `编辑器：删除《${c.prevTitle || c.name}》`,
      sha: c.sha, branch: state.branch,
    });
    state.posts = state.posts.filter((p) => p.path !== c.path);
    state.current = null;
    $('post-editor').innerHTML = '<div class="empty-state">已删除。<br>提交记录见右上角「仓库」。</div>';
    renderPostList($('post-filter').value);
    toast('已删除 ✓');
  } catch (e) { toast('删除失败：' + e.message, true); }
}

/* ================= Markdown 预览 ================= */

function escapeHtml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function inlineText(t) {
  let s = escapeHtml(t);
  const codes = [];
  s = s.replace(/`([^`]+)`/g, (m, c) => { codes.push(c); return `\u0000${codes.length - 1}\u0000`; });
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g,
    (m, alt, url) => `<img src="${url}" alt="${alt}" loading="lazy">`);
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g,
    (m, txt, url) => `<a href="${url}">${txt}</a>`);
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*\w])\*([^*\s][^*]*?)\*/g, '$1<em>$2</em>');
  s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  s = s.replace(/\u0000(\d+)\u0000/g, (m, i) => '<code>' + codes[+i] + '</code>');
  return s;
}

function inlineMd(line) {
  return line.split(/(<[^>]*>)/).map((seg) =>
    seg.startsWith('<') ? seg : inlineText(seg)).join('');
}

function mdToHtml(src) {
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  let html = '', i = 0;
  while (i < lines.length) {
    const L = lines[i];
    if (/^```/.test(L)) {
      const lang = L.slice(3).trim().split(/\s/)[0];
      const buf = []; i++;
      while (i < lines.length && !/^```/.test(lines[i])) { buf.push(lines[i]); i++; }
      i++;
      html += `<pre><code${lang ? ` class="language-${escapeHtml(lang)}"` : ''}>` +
        escapeHtml(buf.join('\n')) + '</code></pre>';
      continue;
    }
    const h = L.match(/^(#{1,6})\s+(.*)$/);
    if (h) { const n = h[1].length; html += `<h${n}>${inlineMd(h[2])}</h${n}>`; i++; continue; }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(L)) { html += '<hr>'; i++; continue; }
    if (/^>/.test(L)) {
      const buf = [];
      while (i < lines.length && /^>/.test(lines[i])) { buf.push(lines[i].replace(/^>\s?/, '')); i++; }
      html += '<blockquote>' + mdToHtml(buf.join('\n')) + '</blockquote>';
      continue;
    }
    const li = L.match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/);
    if (li) {
      const ordered = /\d/.test(li[2]);
      const base = li[1].length;
      const items = [];
      let cur = null;
      while (i < lines.length) {
        const m = lines[i].match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/);
        if (!m) break;
        if (m[1].length === base && (/\d/.test(m[2]) === ordered)) {
          cur = { text: m[3], sub: [] }; items.push(cur); i++;
        } else if (m[1].length > base && cur) { cur.sub.push(m[3]); i++; }
        else break;
      }
      const tag = ordered ? 'ol' : 'ul';
      html += `<${tag}>` + items.map((it) =>
        '<li>' + inlineMd(it.text) +
        (it.sub.length ? '<ul>' + it.sub.map((s) => '<li>' + inlineMd(s) + '</li>').join('') + '</ul>' : '') +
        '</li>').join('') + `</${tag}>`;
      continue;
    }
    if (/^\s*$/.test(L)) { i++; continue; }
    const buf = [L]; i++;
    while (i < lines.length && !/^\s*$/.test(lines[i]) &&
           !/^(```|#{1,6}\s|>|\s*([-*+]|\d+\.)\s)/.test(lines[i])) { buf.push(lines[i]); i++; }
    html += '<p>' + buf.map(inlineMd).join('\n') + '</p>';
  }
  return html;
}

const ALLOWED_TAGS = new Set(['p', 'br', 'a', 'img', 'strong', 'em', 'b', 'i', 'del', 's', 'u',
  'code', 'pre', 'blockquote', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr',
  'div', 'span', 'figure', 'figcaption', 'table', 'thead', 'tbody', 'tr', 'td', 'th',
  'iframe', 'small', 'sub', 'sup']);
const ALLOWED_ATTRS = new Set(['src', 'href', 'alt', 'title', 'width', 'height', 'align',
  'class', 'frameborder', 'allow', 'allowfullscreen', 'scrolling', 'sandbox']);
const IFRAME_HOSTS = /^(www\.)?(youtube\.com|youtube-nocookie\.com|player\.bilibili\.com|bilibili\.com|player\.vimeo\.com)$/i;

function safeUrl(u) {
  return /^(https?:|\/|mailto:|#)/i.test(u) && !/^javascript:/i.test(u);
}

function sanitizeTree(node) {
  for (const child of [...node.children]) {
    const tag = child.tagName ? child.tagName.toLowerCase() : '';
    if (!ALLOWED_TAGS.has(tag)) { child.remove(); continue; }
    if (tag === 'iframe') {
      let host = '';
      try { host = new URL(child.getAttribute('src') || '', 'https://x.invalid').hostname; } catch (e) {}
      if (!IFRAME_HOSTS.test(host)) { child.remove(); continue; }
      child.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-presentation');
      child.setAttribute('referrerpolicy', 'no-referrer');
    }
    for (const attr of [...child.attributes]) {
      const n = attr.name.toLowerCase();
      if (!ALLOWED_ATTRS.has(n) || n.startsWith('on')) { child.removeAttribute(attr.name); continue; }
      if ((n === 'src' || n === 'href') && !safeUrl(attr.value)) { child.remove(); break; }
    }
    if (child.isConnected) sanitizeTree(child);
  }
}

function updatePreview() {
  const src = $('md-input') ? $('md-input').value : '';
  const box = $('md-preview');
  if (!box) return;
  box.innerHTML = '';
  if (!src.trim()) return;
  const parsed = new DOMParser().parseFromString('<div>' + mdToHtml(src) + '</div>', 'text/html');
  const root = parsed.body.firstChild;
  sanitizeTree(root);
  while (root.firstChild) box.appendChild(root.firstChild); // appendChild 会移动节点，root 逐渐清空
}

/* ================= 页面 tab ================= */

async function loadPages() {
  try {
    const [root, adminDir] = await Promise.all([
      api('GET', `/repos/${REPO}/contents/?ref=${encodeURIComponent(state.branch)}`),
      api('GET', `/repos/${REPO}/contents/admin?ref=${encodeURIComponent(state.branch)}`)
        .catch(() => []),
    ]);
    state.pages = [
      ...root.filter((f) => f.type === 'file' && (/\.md$/i.test(f.name) || f.name === '_config.yml')),
      ...adminDir.filter((f) => f.type === 'file' && /^(editor\.js|index\.html)$/i.test(f.name)),
    ];
    const listEl = $('page-list');
    listEl.innerHTML = '';
    const label = (f) => f.name === '_config.yml' ? '⚙ _config.yml（站点配置）'
      : f.name === 'editor.js' ? '🛠 admin/editor.js（编辑器自身·OAUTH 常量）'
      : f.name === 'index.html' ? '🛠 admin/index.html（编辑器页面）' : f.name;
    const sub = (f) => f.path.startsWith('admin/') ? '编辑器文件' : '根目录文件';
    for (const f of [...state.pages].sort((a, b) => (a.name === '_config.yml' ? -1 : 0) - (b.name === '_config.yml' ? -1 : 0))) {
      const li = document.createElement('li');
      const t = document.createElement('span'); t.className = 't';
      t.textContent = label(f);
      const d = document.createElement('span'); d.className = 'd'; d.textContent = sub(f);
      li.append(t, d);
      li.onclick = () => openPage(f);
      listEl.appendChild(li);
    }
  } catch (e) { toast('页面列表加载失败：' + e.message, true); }
}

async function openPage(f) {
  if (state.current && state.current.kind === 'page' && isDirty()) {
    if (!confirmDiscard()) return;
  } else if (state.current && state.current.kind === 'post' && !confirmDiscard()) return;
  const seq = ++state.openSeq;
  try {
    const j = await api('GET',
      `/repos/${REPO}/contents/${encPath(f.path)}?ref=${encodeURIComponent(state.branch)}`);
    if (seq !== state.openSeq) return;
    const text = unb64(j.content);
    state.pageFile = { name: f.name, path: f.path, sha: j.sha };
    state.current = { kind: 'page', origText: text, dirty: false };
    $('page-empty').classList.add('hidden');
    $('page-editor-wrap').classList.remove('hidden');
    $('page-foot').classList.remove('hidden');
    $('page-name-label').textContent = f.path;
    $('raw-input').value = text;
    $('page-status').textContent = '';
    updateDirtyFlag();
    const dr = checkDraft();
    if (dr) showDraftBar($('page-editor-wrap'), dr, (d) => {
      $('raw-input').value = d.text || '';
      markDirty();
    });
  } catch (e) { toast('打开失败：' + e.message, true); }
}

async function savePage() {
  const f = state.pageFile;
  if (!f) return;
  if (!isDirty()) { toast('内容没有变化'); return; }
  const text = $('raw-input').value;
  const btn = $('btn-save-page'); btn.disabled = true; btn.textContent = '提交中…';
  try {
    const res = await api('PUT', `/repos/${REPO}/contents/${encPath(f.path)}`, {
      message: `编辑器：更新 ${f.name}`, content: b64(text),
      branch: state.branch, sha: f.sha,
    });
    f.sha = res.content.sha;
    state.current.origText = text;
    state.current.dirty = false;
    clearDraft();
    $('page-status').innerHTML = '✓ 已提交 · <a href="' + res.commit.html_url +
      '" target="_blank" rel="noopener">查看 commit</a> · Pages 约 1–3 分钟后更新';
    toast('已保存 ✓');
  } catch (e) {
    if (e.status === 409) $('page-status').textContent = '⚠ 内容冲突，请刷新后重试。';
    toast('保存失败：' + e.message, true);
  }
  btn.textContent = '保存页面';
  updateDirtyFlag();
}

/* ================= 编辑器内插入图片 ================= */

// 用前后缀包裹选中文本（无选中时插入占位文字）
function taWrap(ta, before, after, placeholder) {
  const s = ta.selectionStart, e = ta.selectionEnd;
  const sel = ta.value.slice(s, e) || placeholder || '';
  ta.value = ta.value.slice(0, s) + before + sel + after + ta.value.slice(e);
  ta.selectionStart = s + before.length;
  ta.selectionEnd = s + before.length + sel.length;
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  ta.focus();
}

// 给选区涉及的每一行加/去前缀
function taPrefix(ta, prefix) {
  const s = ta.selectionStart, e = ta.selectionEnd;
  const ls = ta.value.lastIndexOf('\n', s - 1) + 1;
  let le = ta.value.indexOf('\n', e);
  if (le === -1) le = ta.value.length;
  const lines = ta.value.slice(ls, le).split('\n');
  const all = lines.every((l) => l.startsWith(prefix));
  const out = lines.map((l) => (all ? l.slice(prefix.length) : prefix + l)).join('\n');
  ta.value = ta.value.slice(0, ls) + out + ta.value.slice(le);
  ta.selectionStart = ls;
  ta.selectionEnd = ls + out.length;
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  ta.focus();
}

// 在光标处插入文本（前后自动补空行），并把光标移到插入内容之后
function insertTextAtCursor(ta, text) {
  const pad = ta.value && !ta.value.slice(0, ta.selectionStart).endsWith('\n') ? '\n\n' : '';
  const after = ta.value.slice(ta.selectionStart);
  const pad2 = after.startsWith('\n') || !after ? '' : '\n\n';
  const pos = ta.selectionStart;
  ta.value = ta.value.slice(0, pos) + pad + text + pad2 + after;
  ta.selectionStart = ta.selectionEnd = pos + pad.length + text.length + pad2.length;
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  ta.focus();
}

// 选择/拖拽的本地图片：处理 → 上传 GitHub → 插入光标处
async function uploadAndInsertImages(files) {
  const imgs = files.filter((f) => /^image\//i.test(f.type));
  if (!imgs.length) { toast('只支持图片文件', true); return; }
  if (!state.current || (state.current.kind !== 'post')) { toast('先打开一篇文章再插入图片', true); return; }
  if (!state.assetNames) await loadAssetNames();
  const ta = state.current.raw ? $('rawpost-input') : $('md-input');
  if (!ta) return;
  const btn = $('btn-ins-img');
  const label = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = '上传中…'; }
  try {
    for (const f of imgs) {
      const r = await processImage(f);
      const ext = (r.file.name.match(/\.[^.]+$/) || ['.img'])[0].toLowerCase();
      const name = autoAssetName(ext);
      const buf = await r.file.arrayBuffer();
      let bin = '';
      const bytes = new Uint8Array(buf);
      for (let i = 0; i < bytes.length; i += 0x8000)
        bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      await api('PUT', `/repos/${REPO}/contents/${encPath('assets/' + name)}`, {
        message: `编辑器：上传图片 ${name}`,
        content: btoa(bin), branch: state.branch,
      });
      state.assetNames.add(name);
      const snippet = state.current.raw
        ? `<img src="${SITE}/assets/${name}" loading="lazy" alt="">`
        : mdSnippet(name);
      insertTextAtCursor(ta, snippet);
      toast(`已上传并插入 ${name}` + (r.note ? '（' + r.note + '）' : ''));
    }
  } catch (e) { toast('上传失败：' + e.message, true); }
  if (btn) { btn.disabled = false; btn.textContent = label; }
}

// 给编辑器 textarea 挂「插入图片」按钮与拖放
function wireImageInsert(ta) {
  const btn = $('btn-ins-img'), fi = $('inline-file-input');
  if (!ta || !btn || !fi) return;
  btn.onclick = () => fi.click();
  fi.onchange = () => { uploadAndInsertImages([...fi.files]); fi.value = ''; };
  for (const ev of ['dragenter', 'dragover'])
    ta.addEventListener(ev, (e) => { e.preventDefault(); ta.classList.add('drop-hint'); });
  for (const ev of ['dragleave', 'drop'])
    ta.addEventListener(ev, (e) => { e.preventDefault(); ta.classList.remove('drop-hint'); });
  ta.addEventListener('drop', (e) =>
    uploadAndInsertImages([...e.dataTransfer.files].filter((f) => /^image\//i.test(f.type))));
}

/* ================= 图片 tab ================= */

async function loadAssetNames() {
  try {
    const listing = await api('GET', `/repos/${REPO}/contents/assets?ref=${encodeURIComponent(state.branch)}`);
    state.assetNames = new Set(listing.map((f) => f.name));
  } catch (e) { state.assetNames = new Set(); }
}

function autoAssetName(ext) {
  const today = new Date().toISOString().slice(0, 10);
  let name;
  do {
    name = `${today}-${String(Math.floor(Math.random() * 1000000)).padStart(6, '0')}${ext}`;
  } while (state.assetNames && state.assetNames.has(name));
  return name;
}

function renameExt(name, ext) {
  return name.replace(/\.[^.]+$/, '') + ext;
}

async function processImage(file) {
  const isJpeg = /^image\/(jpeg|png)$/i.test(file.type) && /jpe?g$/i.test(file.name);
  const isPng = /^image\/png$/i.test(file.type) && /\.png$/i.test(file.name);
  if (!isJpeg && !isPng) return { file, changed: false, note: '非 JPEG/PNG，原样上传' };
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const long = Math.max(bmp.width, bmp.height);
    const needResize = long > 1600;
    if (!needResize && isPng) return { file, changed: false };
    const scale = needResize ? 1600 / long : 1;
    const w = Math.round(bmp.width * scale), h = Math.round(bmp.height * scale);
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    cv.getContext('2d').drawImage(bmp, 0, 0, w, h);
    const type = isPng ? 'image/png' : 'image/jpeg';
    const blob = await new Promise((r) => cv.toBlob(r, type, 0.85));
    const out = new File([blob], renameExt(file.name, isPng ? '.png' : '.jpg'), { type });
    return {
      file: out, changed: true,
      note: needResize
        ? `${bmp.width}×${bmp.height} → ${w}×${h}，已去除 EXIF/GPS`
        : '重编码以去除 EXIF/GPS（像素不变）',
    };
  } catch (e) { return { file, changed: false, note: '浏览器处理失败，按原文件上传' }; }
}

const queue = [];

async function addFiles(files) {
  for (const f of files) {
    if (!/^image\//i.test(f.type)) { toast(`跳过非图片文件：${f.name}`, true); continue; }
    const row = { file: f, origSize: f.size, done: null, url: null, name: null };
    queue.push(row);
    renderQueue();
    const r = await processImage(f);
    row.file = r.file; row.note = r.note; row.changed = r.changed;
    const ext = (r.file.name.match(/\.[^.]+$/) || ['.img'])[0].toLowerCase();
    row.name = autoAssetName(ext);
    renderQueue();
  }
}

function renderQueue() {
  const q = $('queue');
  q.innerHTML = '';
  queue.forEach((row, idx) => {
    const div = document.createElement('div');
    div.className = 'q-row';
    if (row.done) {
      div.innerHTML = `
        <img class="q-thumb" src="${row.url}" alt="">
        <div class="q-info">
          <div class="q-done">✓ 已上传：<a href="${row.url}" target="_blank" rel="noopener">${row.name}</a>
          （${row.done}）</div>
        </div>
        <div class="q-actions">
          <button class="btn" data-copy="${idx}">复制 Markdown</button>
          <button class="btn primary" data-insert="${idx}">插入到正文</button>
          <button class="btn ghost" data-rm="${idx}">移除</button>
        </div>`;
    } else if (row.file) {
      const kb = (n) => (n / 1024).toFixed(0) + ' KB';
      const origKb = kb(row.origSize || row.file.size);
      div.innerHTML = `
        <img class="q-thumb" src="${URL.createObjectURL(row.file)}" alt="">
        <div class="q-info">
          <div><b>${escapeHtml(row.file.name)}</b></div>
          <div class="sizes">${origKb}${row.changed ? ' → <b>' + kb(row.file.size) + '</b>' : ''}${row.note ? ' · ' + row.note : ''}</div>
          <input type="text" data-name="${idx}" value="${row.name || ''}" spellcheck="false" style="font-family:var(--mono);font-size:13px">
        </div>
        <div class="q-actions">
          <button class="btn primary" data-up="${idx}">上传</button>
          <button class="btn ghost" data-rm="${idx}">移除</button>
        </div>`;
    }
    q.appendChild(div);
  });
  for (const b of q.querySelectorAll('[data-up]'))
    b.onclick = () => uploadAsset(+b.dataset.up);
  for (const b of q.querySelectorAll('[data-rm]'))
    b.onclick = () => { queue.splice(+b.dataset.rm, 1); renderQueue(); };
  for (const b of q.querySelectorAll('[data-copy]'))
    b.onclick = () => copyMd(queue[+b.dataset.copy]);
  for (const b of q.querySelectorAll('[data-insert]'))
    b.onclick = () => insertMd(queue[+b.dataset.insert]);
  for (const inp of q.querySelectorAll('[data-name]'))
    inp.oninput = () => { queue[+inp.dataset.name].name = inp.value.trim(); };
}

async function uploadAsset(idx) {
  const row = queue[idx];
  if (!row || row.done) return;
  let name = (row.name || '').trim();
  if (!name) { toast('请填写文件名', true); return; }
  if (!state.assetNames) await loadAssetNames();
  if (state.assetNames.has(name)) { toast('assets/ 已有同名文件：' + name, true); return; }
  const buf = await row.file.arrayBuffer();
  let bin = '';
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.length; i += 0x8000)
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  try {
    const res = await api('PUT', `/repos/${REPO}/contents/${encPath('assets/' + name)}`, {
      message: `编辑器：上传图片 ${name}`,
      content: btoa(bin), branch: state.branch,
    });
    row.done = res.commit ? `<a href="${res.commit.html_url}" target="_blank" rel="noopener">commit</a>` : '';
    row.url = `${SITE}/assets/${name}`;
    row.name = name;
    state.assetNames.add(name);
    renderQueue();
    toast('图片已上传 ✓');
  } catch (e) { toast('上传失败：' + e.message, true); }
}

function mdSnippet(name) { return `![${name}](${SITE}/assets/${name})`; }

function copyMd(row) {
  const s = mdSnippet(row.name);
  navigator.clipboard.writeText(s).then(() => toast('已复制：' + s));
}

function insertMd(row) {
  if (!state.current || state.current.kind !== 'post' || !$('md-input')) {
    toast('先在「文章」里打开一篇文章，再插入图片', true); return;
  }
  insertTextAtCursor($('md-input'), mdSnippet(row.name));
  switchTab('posts');
}

/* ================= 主题（深浅色） ================= */

function applyThemeIcon() {
  const dark = document.documentElement.dataset.theme === 'dark';
  for (const id of ['btn-theme', 'btn-theme-login'])
    if ($(id)) $(id).textContent = dark ? '☀️' : '🌙';
}

function initTheme() {
  applyThemeIcon();
  for (const id of ['btn-theme', 'btn-theme-login'])
    if ($(id)) $(id).onclick = () => {
      const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      document.documentElement.dataset.theme = next;
      localStorage.setItem('netcafe_admin_theme', next);
      applyThemeIcon();
    };
}

/* ================= 杂项 ================= */

let toastTimer = null;
function toast(msg, isErr = false) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.toggle('error', isErr);
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), isErr ? 5000 : 2500);
}

function initEvents() {
  initTheme();
  $('btn-oauth').onclick = startOAuth;
  const cpBtn = $('btn-copy-cmd');
  if (cpBtn) cpBtn.onclick = () => navigator.clipboard
    .writeText($('wrangler-cmd').textContent)
    .then(() => { cpBtn.textContent = '已复制 ✓'; setTimeout(() => (cpBtn.textContent = '复制'), 1500); });
  const ti = $('token-input'), bl = $('btn-login');
  const syncLoginBtn = () => { bl.disabled = !ti.value.trim(); };
  ti.addEventListener('input', syncLoginBtn);
  syncLoginBtn();
  $('btn-eye').onclick = () => {
    const show = ti.type === 'password';
    ti.type = show ? 'text' : 'password';
    $('btn-eye').textContent = show ? '🙈' : '👁';
  };
  bl.onclick = () => {
    const t = ti.value.trim();
    if (!t) return;
    state.token = t;
    localStorage.setItem(LS_TOKEN, t);
    $('login-error').textContent = '';
    bl.disabled = true; bl.textContent = '登录中…';
    tryLogin().finally(() => { bl.textContent = '登录'; syncLoginBtn(); });
  };
  ti.addEventListener('keydown', (e) => { if (e.key === 'Enter') $('btn-login').click(); });
  $('btn-logout').onclick = () => { if (confirm('退出并清除浏览器里保存的令牌？')) logout(); };
  for (const btn of document.querySelectorAll('.tabs button'))
    btn.onclick = () => switchTab(btn.dataset.tab);
  $('branch-input').addEventListener('change', () => {
    const b = $('branch-input').value.trim() || 'master';
    state.branch = b;
    localStorage.setItem(LS_BRANCH, b);
    state.searchIndex = undefined;
    state.assetNames = null; state.pages = [];
    state.current = null; state.pageFile = null;
    $('post-editor').innerHTML = '<div class="empty-state">从左侧选择一篇文章，<br>或点击「＋ 新建文章」。</div>';
    $('page-editor-wrap') && $('page-editor-wrap').classList.add('hidden');
    $('page-foot') && $('page-foot').classList.add('hidden');
    $('page-empty') && $('page-empty').classList.remove('hidden');
    loadPosts();
    toast('已切换到分支 ' + b);
  });
  $('post-filter').addEventListener('input', (e) => renderPostList(e.target.value));
  $('btn-new-post').onclick = newPost;
  $('btn-save-page').onclick = savePage;
  $('raw-input').addEventListener('input', markDirty);

  // 菜单（移动端）
  $('btn-menu').onclick = () => $('posts-pane').classList.toggle('open');
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#posts-pane') && !e.target.closest('#btn-menu'))
      $('posts-pane').classList.remove('open');
  });

  // 图片选择 / 拖放
  $('dropzone').onclick = () => $('file-input').click();
  $('file-input').addEventListener('change', (e) => { addFiles([...e.target.files]); e.target.value = ''; });
  const dz = $('dropzone');
  for (const ev of ['dragenter', 'dragover'])
    dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('dragover'); });
  for (const ev of ['dragleave', 'drop'])
    dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('dragover'); });
  dz.addEventListener('drop', (e) => addFiles([...e.dataTransfer.files]));

  // Ctrl/Cmd+S
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      if (state.tab === 'posts' && state.current && state.current.kind === 'post') savePost();
      else if (state.tab === 'pages' && state.pageFile) savePage();
    }
  });

  window.addEventListener('beforeunload', (e) => {
    if (isDirty()) { e.preventDefault(); e.returnValue = ''; }
  });
}

initEvents();
initAuth();
