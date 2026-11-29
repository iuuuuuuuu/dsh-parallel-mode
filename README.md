# dsh-parallel-preset

DeepSeek Harness 的 **并行编排模式**：先判断值不值得拆，值得才把工作派给多个子代理并行推进；默认开启 Agent Teams，禁止主代理用 `wait_agent` 空等。

## 安装（推荐：直接装目录）

1. 把本目录拷到目标机器的任意位置。
2. DeepSeek Harness → **Plugins → Add plugin**，选择该目录；或：

   ```
   plugin_manager install_bundle target=<目录绝对路径>
   ```

3. 重启 DSH，新建会话时在模式菜单选择 **并行编排**。

## 安装（GitHub）

本仓库：https://github.com/iuuuuuuuu/dsh-parallel-mode（私有）。目标机器需有 GitHub 凭据，然后：

```
plugin_manager install_bundle target=github:iuuuuuuuu/dsh-parallel-mode
```

（`package.json` 已在根目录；仓库里不要嵌套该目录。）

## 安装（离线包）

```
cd dsh-parallel-preset && pnpm pack
```

把生成的 `*.tgz` 拷到目标机器，解压后按"直接装目录"安装。

## 包含内容

| 文件 | 作用 |
|---|---|
| `cordis.patch.yml` | 模式声明（人设、工具、Agent Teams 默认值、调度护栏行） |
| `index.js` | 调度插件：单干提醒、子代理返回提醒、`wait_agent` 拒绝 |
| `locale/en.json`、`locale/zh.json` | 插件页标题、描述、详情文档路径 |
| `docs/DETAIL.md` | 插件详情页文档（用法与限制） |
| `icon.svg` | 插件图标 |

## 配置

- 提醒阈值：`index.js` 的 `DEFAULT_THRESHOLDS`（默认 `[8, 16]`）。
- 关闭 `wait_agent` 拒绝：`denyWaitAgent: false`。
- 并行容量/递归深度：设置 → 插件 → Subagent（容量 8，深度 1）。
- 关闭 Agent Teams 默认：删掉 `cordis.patch.yml` 顶部的 `agent-team` 覆盖块。

## 限制

提示词 + 轻度护栏，不是运行时硬拦截；Agent Teams 默认值是服务级配置，对所有模式的新会话生效；依赖 `standard` 预设与标准 profile 自带插件。在 DSH 0.2.2-rc.5 上验证。
