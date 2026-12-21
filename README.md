# NetCafe

[hijoe.net](https://hijoe.net) 的源码，基于 [Jekyll](https://jekyllrb.com) 和 [minima](https://github.com/jekyll/minima) 主题，推送到 `master` 后由 GitHub Pages 自动构建发布。

`_posts`、`assets`、`images` 下所有文件版权所有，未经授权请勿使用。

## 本地预览

```sh
bundle install
bundle exec jekyll serve      # http://127.0.0.1:4000
```

需要 Ruby 3.1+（GitHub Pages 目前用 3.3 构建）。GitHub Pages 部署时使用它自己的 Jekyll 和插件版本，
不读取本仓库的 `Gemfile`；`Gemfile.lock` 只影响本地预览。

## 目录

| 路径 | 作用 |
| --- | --- |
| `_posts/` | 文章。文件名 `YYYY-MM-DD-标题.md`，新文章建议带上 `description:`（分享摘要和搜索摘要都用它） |
| `_layouts/`、`_includes/` | 页面模板。`_includes/seo.html` 包装 `jekyll-seo-tag`，负责文章描述兜底和 `og:image` |
| `assets/`、`images/` | 图片。`assets/vendor/` 是站内托管的第三方脚本 |
| `search.html` + `search.json` | 站内搜索：构建时生成全文索引，浏览器本地检索，不依赖第三方服务 |
| `sal.html` | 薪资计算器（`/sal.html`），独立页面，样式由 `tools/sal/` 生成到 `assets/sal.css` |
| `tools/` | 本地工具，不会被发布 |

## 配置

- `_config.yml`：`plugins:` 列出启用的插件（必须都在 [GitHub Pages 白名单](https://docs.github.com/en/pages/configuring-a-pages-jekyll-site) 内），
  `defaults:` 给文章自动补 `layout: post`。
- 想统计访问量，把 `google_analytics: G-XXXXXXXXXX`（GA4 的衡量 ID）取消注释即可。
- `/notes/` 用 `jekyll-redirect-from` 跳转到 `https://memo.hijoe.net/`，改地址就改 `notes.html` 里的 `redirect_to`。

## 工具

新建文章（生成带 `description` 字段的模板并打开编辑器）：

```sh
./newpost.rb "文章标题"
```

优化图片（超大照片缩到 1600px、去掉 EXIF/GPS、修正伪装成 `.jpg` 的 PNG、压缩截图）：

```sh
pip install pillow numpy
python3 tools/optimize_images.py .            # 预览
python3 tools/optimize_images.py . --apply    # 执行
```

上传新照片后跑一遍即可，文件名不变，文章里的链接不用改。

修改 `sal.html` 里的样式类名后，重新生成 CSS：

```sh
tools/sal/build.sh
```
