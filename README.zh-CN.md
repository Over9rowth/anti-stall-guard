# Anti-Stall Guard（Antigravity 防卡死守护插件）

[English](./README.md)

一个**零第三方依赖、极低上下文占用**的 Antigravity 全局生命周期 Hook 插件，用来解决 Agent 执行过程中「后台命令挂死不汇报」「工具返回后瞬时报错静默停住」「跑完长任务不知情干等」等常见卡死问题。

## 核心能力

1. **后台命令自动加 90 秒超时闹钟（`PreToolUse`）**
   - 拦截所有非守护进程（`IsDaemon !== true`）且未设置超时的 `run_command` 调用，自动通过 `overwrite` 注入 `NotificationTimeoutSeconds: 90`。
   - 一旦脚本在后台挂死，90 秒后反重力会自动唤醒猫猫去查日志/强杀/换方案，不再无限干等。
   - 自动跳过 `IsDaemon: true` 常驻服务、保留模型已手填的超时值，且绝不对高危破坏性命令自动放行。

2. **瞬时报错与步数上限自动续命（`Stop`）**
   - 遇到 `ERROR`（如网络/代理抖动、流中断、单次输出超时）或 `MAX_INVOCATIONS` 意外退出循环时，退避 3 秒后自动拉回继续执行。
   - **严格熔断**：单个用户回合最多自动续命 **2 次**；遇到 `USER_CANCELED` 或配额/限流/429/鉴权/上下文超限等不可恢复错误**绝不重试**，避免白烧额度。
   - 正常等待后台任务/子智能体（`NO_TOOL_CALL` 且 `fullyIdle: false`）时完全放行，绝不瞎轮询。

3. **右下角原生桌面弹窗提醒（`Stop`）**
   - 非阻塞后台弹出系统通知（Windows 10/11 原生右下角 Toast + 托盘气泡兜底；macOS `osascript`；Linux `notify-send`），仅在真正需要你关注时提醒：
     - 遇到不可自动重试的错误（配额/429/权限/Token 上限）；
     - 自动续命达到 2 次上限仍失败；
     - 耗时较长（默认 ≥ 45 秒）的任务顺利结束，正在等你下一步指令（普通短问答不打扰）。

## 会不会加重额度消耗或上下文负担？

- **几乎零上下文负担**：没有 MCP Server（0 工具定义开销），`rules/AGENTS.md` 只有 3 行（约 **100 tokens**）。
- **正常回合 0 额外额度**：Hook 是本地 Node.js 脚本，耗时 < 50ms，正常结束绝不触发额外模型调用。
- **异常续命有硬熔断**：每轮最多自动续命 2 次，且配额/429 类错误直接跳过重试并弹窗提醒。

## 一键安装

需要 **Node.js 18+**（纯内置模块，无需 `npm install`）：

```bash
git clone https://github.com/Over9rowth/anti-stall-guard.git
cd anti-stall-guard
node scripts/install.mjs
```

安装完成后会自动部署到 `~/.gemini/config/plugins/anti-stall-guard`，新开对话即自动生效。

## 自定义配置

直接修改插件目录下的 `config.json`（或在 `$PLUGIN_DATA/config.json` 中写局部覆盖）：

```json
{
  "defaultCommandTimeoutSeconds": 90,
  "preToolDecision": "allow",
  "maxAutoRetriesPerTurn": 2,
  "retryBackoffMs": 3000,
  "enableDesktopNotification": true,
  "notifyOn": {
    "unrecoverableError": true,
    "retryExhausted": true,
    "longTurnIdle": true,
    "longTurnThresholdSeconds": 45
  }
}
```

## 运行测试

```bash
node --test test/hook.test.mjs
```

## 开源协议

MIT
