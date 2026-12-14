# dsh-task-progress

简体中文 | [English](README.en.md)

DeepSeek Harness (DSH) 的任务进度浮窗插件：以**独立桌面窗口**实时显示正在运行的 Agent 会话、并行后台任务，以及下载任务进度。

![任务进度浮窗设计预览](docs/preview.png)

> 上图为设计预览（示意），实际界面以插件运行效果为准。

- 独立浮窗（自己的 Electron 进程与系统窗口，可拖出 DSH 主窗口、置顶、记住位置与大小）
- 实时（零轮询）：宿主聚合 `agent/status` 与 `ctx.jobs` 事件，经本机 `127.0.0.1` HTTP + SSE 推送到浮窗
- 下载进度：读取后台作业输出，解析 curl（`-#` 与默认进度表）、wget、aria2c 的进度行，显示百分比进度条、已下载/总大小、速度、预计剩余时间与实时总速度曲线
- 并行任务：运行中的会话/子代理（含待办步骤进度）与其他后台作业
- 已完成：可折叠列表；单个/全部停止（两段式确认）
- 霓虹风格界面：进度条头部光点、完成态、呼吸光晕等动效；增量 DOM 更新避免动画卡顿
- 窗口缩放时整块界面等比缩放

## 安装

可通过 DSH 的插件管理安装本地目录（Plugins → Add plugin 指向本目录），或手动在 profile 的 `cordis.patch.yml` 中加入：

```yaml
- insert:
    - id: task-progress
      name: '@local/task-progress'
      config: {}
```

安装后需要重启 DeepSeek Harness 加载宿主模块并弹出独立窗口。

### 环境要求

需要一个可用的 Electron 运行时（不能复用打包的 DSH 可执行文件）。解析顺序：

1. 环境变量 `DSH_TASKPROGRESS_ELECTRON_PATH`
2. `$DSH_HOME/electron/electron.exe`（Windows；macOS 为 `Electron.app/Contents/MacOS/Electron`；Linux 为 `electron`）

已安装 [dsh-pet](https://github.com/PC2005-cloud/dsh-pet) 并下载过 Electron 的机器会直接复用 `$DSH_HOME/electron`。

## 已知限制

- 后台作业**不支持暂停/继续**，界面按钮实际执行停止（kill）。
- 下载字节进度来自后台作业输出，仅 `run_in_background` 启动或前台超时转入后台的命令才有进度条。
- 子任务步骤进度来自会话的待办列表；仅对可读取投影的会话可用，其余显示“运行中”。

## 目录结构

```
index.js            宿主插件：聚合进度、本地 HTTP/SSE 服务、拉起独立窗口
helper/main.cjs     Electron 主进程（无边框置顶窗口、位置记忆）
helper/preload.cjs  窗口控制桥（最小化/关闭/置顶）
window/             浮窗页面（原生 JS + CSS，无构建步骤）
locale/             插件管理展示文案（en/zh）
docs/DETAIL.md      插件详情页
```
