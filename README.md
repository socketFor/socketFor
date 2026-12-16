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

默认从站内 `gallery.json` 读取图片元数据，按标题、作者、标签和 PID 在浏览器本地搜索。刷新会随机重新排序，图片本身仍由外部镜像提供。无需独立服务器。自定义接口需允许浏览器跨域请求。

部署前 GitHub Actions 使用 Python 标准库运行 `scripts/update_setu.py`，从 lolicon API v2 请求全年龄作品并与仓库中的索引合并，最多保留 240 条。接口不可用时会保留已有索引。构建结果不会自动提交回仓库。本地需要更新时运行 `python scripts/update_setu.py`。
