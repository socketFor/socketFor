# Socket Blog

基于 [Hugo](https://gohugo.io/) + [PaperMod](https://github.com/adityatelange/hugo-PaperMod) 构建的个人技术博客，部署于 GitHub Pages。

## 本地开发

```bash
# 克隆仓库
git clone https://github.com/socketFor/my-blog.git
cd my-blog

# 启动开发服务器（热更新）
hugo server -D

# 浏览器访问
# http://localhost:1313/my-blog/
```

## 写文章

```bash
# 创建新文章
hugo new posts/文章标题.md

# 编辑 content/posts/文章标题.md
# draft: true → 本地预览可见，部署后隐藏
# draft: false → 正式发布
```

### 文章中插入图片

将图片和文章放在同一目录下（页面束）：

```
content/posts/文章标题/
  ├── index.md       # 文章内容
  ├── image-1.png    # 图片直接放这里
  └── image-2.png
```

文章中引用：

```markdown
![图片描述](image-1.png)
```

全局共享图片放在 `static/images/` 目录，引用方式：`/images/xxx.png`

## 主题配置

| 文件 | 用途 |
|------|------|
| `hugo.toml` | 站点配置（标题、菜单、SEO 等） |
| `assets/css/extended/custom.css` | 自定义样式 |
| `layouts/` | 主题覆盖模板 |

## 部署

推送 `main` 分支自动触发 GitHub Actions 部署：

```bash
git add .
git commit -m "更新内容"
git push
```

部署状态查看：[Actions](https://github.com/socketFor/my-blog/actions)

## 技术栈

- **框架**：Hugo（Go 静态站点生成器）
- **主题**：PaperMod（轻量响应式主题）
- **部署**：GitHub Pages + GitHub Actions
- **字体**：PingFang SC / Microsoft YaHei（中文），JetBrains Mono（代码）

## 许可

MIT

## Setu 图库

从主菜单「图库」进入，页面路径为 `/setu/`，部署到项目子目录时自动带上站点前缀。内容和资源位于 `content/setu/`，独立页面模板位于 `layouts/setu.html`。图片搜索、预览和设置由浏览器端脚本处理。

默认从站内 `gallery.json`（全年龄）读取图片元数据，按标题、作者、标签和 PID 在浏览器本地搜索。刷新会随机重新排序，图片本身仍由外部镜像提供。**页面运行时不请求 lolicon API，也不需要 PHP、Node 服务、Worker 或任何 CORS 中转**，只需要普通静态托管。

lolicon API v2 不返回 CORS 响应头，并会以 403 拒绝带 `Origin` 的浏览器请求，因此浏览器无法直接实时调用。本项目改为在**构建前**获取数据：`scripts/update_setu.py` 只使用 Python 标准库，分别以 `r18=0` 和 `r18=1` 请求 API，把新作品并入已有 `gallery.json` 和 `gallery-r18.json`（各最多保留 1000 条）。全年龄索引会过滤 R18 标记及 `R-18` 标签；R18 索引只收录 API 明确标记为 R18 的作品，并排除 `R-18G` 及涉及未成年人的敏感标签。接口不可用时会保留已有索引。

推送到 main 或每天北京时间 03:17 定时构建时，GitHub Actions 会联网更新两个图库。手动运行时请选择 main，按需勾选「联网刷新图库索引」。每个图库按 PID 去重，最多新增 40 张到索引，超出 1000 张时淘汰最旧记录。每批请求 20 条，每个图库最多 6 批，遇到重复、过滤或接口故障时实际新增可能不足 40 张。部署成功后工作流尝试回写 main，发生冲突时不会强制覆盖。

联网构建会额外为每个图库生成最多 40 张备用图，仅随站点发布。「换一批」每次从当前图库的备用图中取最多 10 张，优先展示并记住当前浏览器已选的 PID。搜索时仍按关键词过滤。展示总数最多 1000 张。备用图耗尽后继续随机排序。重新部署更换备用图后，旧选择不再生效。访客操作不写入仓库，也不影响其他用户。自定义 API 仍按原设置请求。

本地运行 `python scripts/update_setu.py` 联网更新。使用 `python scripts/update_setu.py --offline` 可离线校验并清理索引，此操作会修改不合格的索引文件。缺失或没有合格记录的索引会写成空数组。无法解析的文件会先备份至系统临时目录，路径见日志。CI 的临时备份随运行环境销毁。本地预览需要备用图时运行 `python scripts/update_setu.py --reserve-dir static/setu`。运行 `python -B -m unittest discover -s tests` 可执行离线回归测试（Python 3.11+）。

在右上角设置中开启「R18 模式」并确认成年提示后，页面会改为读取独立的 `gallery-r18.json` 并只展示 R18 索引；关闭后回到全年龄索引。**R18 索引仍是公开的静态文件，前端开关不是访问控制**：请确认所在地区和托管平台允许此类内容，并避免未成年人直接访问。`gallery-r18.json` 与 `gallery.json` 一样会随仓库提交。

设置里仍可选填允许跨域的自定义 API，默认无需任何配置。
