# `dsh-pilot-browser` npm 官方源发布指南

本项目已完成 `v0.1.0` 的打包、自包含构建 (`prepack`) 与 CI/CD 配置。由于发布到 npm 官方源需要账号授权，请按以下任一方式完成发版：

---

## 方式一：本地命令行直接发布（最快）

1. 在本地终端登录你的 npm 账号：
   ```bash
   npm login
   ```
2. 在仓库根目录执行发布（`prepack` 会自动构建 `lib/index.js` 与 `lib/client.js`）：
   ```bash
   npm publish --access public
   ```

---

## 方式二：GitHub Actions 自动发布（推荐，带 Provenance 溯源签名）

1. 在 npm 官网创建一个具有 **Automation / Publish** 权限的 Access Token。
2. 打开 GitHub 仓库 **Settings → Secrets and variables → Actions**，新增 Repository Secret：
   - Name: `NPM_TOKEN`
   - Value: 你的 npm Access Token
3. 推送 `v0.1.0` 标签即可自动触发 `.github/workflows/release.yml` 完成测试、构建、npm 发布与 GitHub Release 创建：
   ```bash
   git tag v0.1.0
   git push origin v0.1.0
   ```

---

## 普通用户安装验证

发布成功后，任何 DeepSeek Harness (`@deepseek-ai/dsh`) 用户均可直接通过官方 npm 源安装：

```bash
# Web 模式
dsh plugin --profile web add dsh-pilot-browser

# Desktop 桌面端模式
dsh plugin --profile desktop add dsh-pilot-browser
```

如需在 DSH 插件市场的「发现」标签页中图形化浏览安装，可开启 GitHub Pages 并将 `market/index.json` 的 HTTPS 地址添加到 DSH 插件索引源中。
