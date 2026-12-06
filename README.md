# 忍者手记（Naruto RPG Engine）

> 面向 **3,800+ 真实用户** 的全栈 **Multi-Agent 交互式叙事与状态结算引擎**（Web / PWA / Android 跨端）。  
> 当前承载火影忍者世界观跑团玩法，核心解决大模型长程游玩中的 **幻觉与设定漂移、不可信写入审批、600+ 回合零消耗记忆召回、超大本地存档防崩溃** 与 **实时双人联机一致性** 问题。

[![CI](https://github.com/qiwu622/naruto-rpg/actions/workflows/ci.yml/badge.svg)](https://github.com/qiwu622/naruto-rpg/actions/workflows/ci.yml)
[![Node.js](https://img.shields.io/badge/Node.js-22%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Frontend](https://img.shields.io/badge/Frontend-Web%20Components%20%2F%20ESM-1f6feb)](js/)
[![Storage](https://img.shields.io/badge/Storage-IndexedDB%20%2B%20SQLite-003B57)](js/core/state-manager.js)
[![Mobile](https://img.shields.io/badge/Android-Capacitor-3DDC84?logo=android&logoColor=white)](docs/android-app.md)
[![License](https://img.shields.io/badge/License-MIT-blue.svg)](#license)

[30 秒本地免登录运行](#快速开始) · [在线体验](https://www.qiwu.asia/) · [Android 下载](https://www.qiwu.asia/app/android/naruto-rpg.apk) · [版本发布](https://github.com/qiwu622/naruto-rpg/releases) · [更新日志](CHANGELOG.md)

---

## 界面预览

<table>
  <tr>
    <td width="72%"><img src="docs/assets/preview-desktop.png" alt="桌面端主界面：剧情状态锚点、角色卷宗面板、灵希助手与底部状态栏" /></td>
    <td width="28%"><img src="docs/assets/preview-mobile.png" alt="手机端适配：单栏叙事、图标短字顶栏与两行状态栏" /></td>
  </tr>
  <tr>
    <td align="center"><sub>桌面端：多面板叙事、状态锚点与灵希 Agent</sub></td>
    <td align="center"><sub>手机端：390px 响应式适配与 Android WebView 兼容</sub></td>
  </tr>
</table>

---

## 生产运行与工程指标

| 维度 | 实测 / 生产数据 | 说明 |
|---|---|---|
| **真实用户规模** | **3,839** 注册用户 / **706** 份云存档 | 生产环境（`www.qiwu.asia`）持续运行，覆盖 485 个活跃云存档账号 |
| **实时双人联机** | **49** 联机房间 / **1,044** 条事件流 | SQLite 持久化 + SSE 实时推送 + 28 份滚动快照防磁盘溢出 |
| **超大存档压力** | **652 MiB / 393+ 回合** 实测兼容 | 流式 JSON 解析与 SHA-256 校验、冷热节点压缩、IndexedDB 退避重试 |
| **长程记忆召回** | **600+ 回合** 零额外 API 费用精准召回 | L0–L4 分层归档 + 永不硬删归档池 + 中文 2-gram / 实体 / 回忆加权检索 |
| **结构化知识库** | **385** 剧情日 · **786** 场景 · **2,894** 事件 · **741** 忍术 | 构建期自动校验 schema 与描述规范，按角色与时代做证据投影 |
| **跨端交付形态** | Web / PWA / Android APK / 16 MB 单文件离线包 | 零前端框架（原生 ES Modules + Web Components），支持零依赖单 HTML 打包 |

---

## 系统架构

```mermaid
flowchart LR
  subgraph Client["客户端（Web Components / PWA / Capacitor Android）"]
    UI["AppShell & UI 面板<br/>叙事 / 角色卷宗 / 时间线 / 战斗"]
    LX["灵希 Agent<br/>独立上下文 · 只读检索 · 签名提案"]
    MP["Multi-Agent 叙事管线<br/>节拍 → 详纲 → 审校 → 定稿 → 结算"]
    MEM["L0–L4 分层记忆引擎<br/>动态查询包 · 归档池 · 2-gram 打分"]
    IDB["IndexedDB + Web Worker<br/>流式存档 v2 · 冷热压缩 · 退避重试"]
    UI --> MP --> MEM
    UI --> LX --> IDB
    MP --> IDB
  end

  subgraph Server["服务端（Node.js 22 / Express）"]
    AUTH["Discord OAuth & JWT<br/>本地支持 AUTH_BYPASS"]
    PROXY["AI 代理 /api/ai-proxy<br/>SSRF/DNS 防护 · 显式 Content-Length"]
    SAVES["云存档 & 图片资产服务"]
    ROOM["双人联机运行时<br/>SQLite · SSE 状态流 · 滚动备份"]
  end

  Client <-->|"HTTPS / SSE"| Server
  PROXY <-->|"OpenAI 兼容流式接口"| LLM["用户自带模型 / 中转节点（BYOK）"]
```

---

## 核心工程难点与解决方案

| 工程问题 | 设计与实现方案 | 核心代码 |
|---|---|---|
| **模型编造正史与存档事实** | 写开局、世界书或剧情前，必须通过 `research-gate` 校验本轮检索完整性；当前分支事实优先级高于预训练知识 | [`js/core/lingxi/research-gate.js`](js/core/lingxi/research-gate.js) |
| **模型输出不可直接落库** | 写工具仅生成带规范序列化、哈希与 TTL 的签名提案；执行层经适配器二次验签、核对版本与 diff 后才写入 | [`js/core/lingxi/action-proposal.js`](js/core/lingxi/action-proposal.js) |
| **聊天里的“同意”不是授权** | 基于风险分级策略：低风险可逆操作自动放行；高风险操作（删改/覆写/云同步）仅接受确认弹窗的可信 DOM 点击 | [`js/core/lingxi/approval-broker.js`](js/core/lingxi/approval-broker.js)、[`proposal-approval-policy.js`](js/core/lingxi/proposal-approval-policy.js) |
| **长对话泄露密钥与私密状态** | API 密钥、NPC 私密变量与内部 Agent 记忆在进入灵希上下文前强制剥离，会话按消息数（14 条）与字符数（2 万字）有界截断 | [`js/core/lingxi/lingxi-tools.js`](js/core/lingxi/lingxi-tools.js)、[`lingxi-controller.js`](js/core/lingxi/lingxi-controller.js) |
| **单次生成难以兼顾文笔与数值** | 拆分为“节拍规划 → 详纲与多方建议 → Final Writer 一次定稿 → 变量/记忆/连续性账本独立结算”，支持阶段缓存与断点续跑 | [`js/core/agent-pipeline.js`](js/core/agent-pipeline.js)、[`tool-result-budget.js`](js/core/tool-result-budget.js) |
| **数百回合后遗忘早期设定** | 设计 L0 置顶 / L1 近期 / L2 章节 / L3 卷摘要 / L4 事实与永不丢弃的 `archived` 池；每轮按代词消解、别名表、在场 NPC 与中文 2-gram 动态打分，触发“回忆词”时给旧章节 ×1.5 加权 | [`js/systems/memory-system.js`](js/systems/memory-system.js)、[`js/data/memory-config.js`](js/data/memory-config.js) |
| **超大存档（652 MiB）导入卡死与 DB 崩溃** | 放弃全量 `JSON.parse`，改用流式解析 + 增量 SHA-256 校验、冷节点压缩与 Worker 卸载；对 Chromium/WebView 的 `UnknownError / backing store` 瞬时锁冲突实现指数退避重试与中文恢复引导 | [`js/core/save-json-stream.js`](js/core/save-json-stream.js)、[`timeline-node-codec.js`](js/core/timeline-node-codec.js)、[`idb-transaction.js`](js/core/idb-transaction.js) |
| **双人联机一致性与运维爆盘** | 基于 SQLite 事务与事件表实现权威状态投影与 SSE 增量同步；定时快照支持 28 份滚动保留，部署器自动隔离运行态备份目录 | [`server/multiplayer/`](server/multiplayer/)、[`deploy/apply-release.py`](deploy/apply-release.py) |
| **BYOK 代理安全与大请求兼容** | 内置内网 IP / DNS 重绑定 SSRF 防护、鉴权与并发准入控制；针对上游网关不兼容 `Transfer-Encoding: chunked` 的长上下文请求，统一改写为显式 UTF-8 `Content-Length` | [`server/api/ai-proxy.js`](server/api/ai-proxy.js)、[`js/core/ai-client.js`](js/core/ai-client.js) |
| **跨端文件导出与零依赖打包** | 封装统一 `exportFile()` 桥接 Web 与 Android Capacitor 原生分享/落盘；自研拓扑排序打包器将 227 个 ESM 模块与图片内联为单文件 HTML | [`js/core/file-export.js`](js/core/file-export.js)、[`scripts/bundle.mjs`](scripts/bundle.mjs) |

---

## 快速开始

> 本地验证**无需配置 Discord OAuth**，开启 `AUTH_BYPASS=true` 即可 30 秒跑通完整前后端。

```bash
# 1. 安装依赖（需 Node.js 22+）
npm ci

# 2. 复制环境变量（默认本地开发已允许 AUTH_BYPASS=true）
cp .env.example .env

# 3. 启动服务，浏览器访问 http://localhost:3000
npm start
```

首次打开在设置面板填入任意 OpenAI 兼容接口与 Key（BYOK）即可体验。

---

## 测试与工程质量

项目内置全套无模型消耗的自动化回归测试与构建校验：

```bash
# 全量核心回归（时间线、忍术库、AI 调用策略、证据链、连续性、变量更新、战斗、灵希审批、存档防崩溃、服务端安全、public/ 同步等）
npm test

# Playwright 端到端 UI 回归
npm run test:lingxi-ui

# 生产构建（正史编译校验 + public/ 同步 + 227 模块拓扑单文件打包）
npm run build
```

---

## 代码结构

```text
js/
├── core/
│   ├── pipeline.js                # 证据链消息组装与原子回合提交管道
│   ├── agent-pipeline.js          # 多智能体叙事流水线与断点续跑
│   ├── ai-client.js               # OpenAI 兼容流式客户端与空消息清洗
│   ├── state-manager.js           # 状态管理 + IndexedDB 事务封装
│   ├── idb-transaction.js         # IndexedDB 事务自愈与 backing-store 退避重试
│   ├── save-library.js            # 个人存档库与联机房间快照管理
│   ├── save-json-stream.js        # 流式大存档解析与 SHA-256 校验
│   ├── timeline-node-codec.js     # 冷热节点压缩与内存窗口控制
│   ├── continuity-ledger.js       # 不可变连续性账本
│   ├── lingxi/                    # 灵希 Agent 工具、签名提案与审批中心
│   └── image-studio/              # OpenAI / A1111 / ComfyUI 多后端生图与资产同步
├── systems/                       # 记忆系统 / 时间线分支 / 战斗 / 任务 / 关系
├── data/                          # 正史年表、世界书、741 条规范忍术库、预设配置
├── ui/                            # 原生 Web Components（零 React/Vue 依赖）
└── multiplayer/                   # 双人联机客户端与 SSE 事件流

server/                            # Express 后端：OAuth/JWT、云存档、SSRF 防护 AI 代理、SQLite 联机运行时
scripts/                           # 回归测试、Playwright UI 验收、单文件打包器与版本工具
android/                           # Capacitor Android 壳工程与原生文件导出桥接
```

> 根目录 `js/`、`css/`、`img/`、`assets/` 为唯一源码目录；`public/` 中的同名文件由 `npm run sync-public` 自动同步并受 `public-sync-regression.mjs` 回归守卫保护。

---

## 技术栈

- **前端**：Vanilla JavaScript（ES Modules）、Web Components、IndexedDB、Web Worker、Service Worker（PWA）
- **后端**：Node.js 22+、Express、SQLite（联机持久化与滚动备份）、SSE、Discord OAuth + JWT
- **AI & Agent**：OpenAI 兼容流式协议、Multi-Agent 分阶段编排、结构化签名提案与人工审批、L0–L4 分层记忆与检索
- **测试与运维**：Node 自动化回归测试套件、Playwright 浏览器验收、Nginx + systemd、SHA-256 校验灰度/正式部署脚本、Capacitor Android

---

<details>
<summary>部署流水线与 Android 打包指南（点击展开）</summary>

### WSL / Linux 发布（支持测试站与正式站）

```bash
cp deploy.local.example.env deploy.local.env
chmod 600 deploy.local.env

# 离线打包与依赖校验（不连服务器）
bash deploy-wsl.sh production --dry-run

# 测试站发布（https://www.qiwu.asia:8080/）
bash deploy-wsl.sh staging

# 正式站发布（需显式确认，自动备份旧版 + SHA-256 校验 + ready 探针 + 失败回退）
bash deploy-wsl.sh production --confirm-production
```

### Windows 发布

```powershell
powershell -ExecutionPolicy Bypass -File .\deploy.ps1 -Mode production -DryRun
powershell -ExecutionPolicy Bypass -File .\deploy.ps1 -Mode production -ConfirmProduction
```

### Android 构建

详见 [docs/android-app.md](docs/android-app.md)。

</details>

## License

MIT
