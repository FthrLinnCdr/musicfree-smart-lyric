# MusicFree 智能歌词与 B 站同步

两个可直接安装的单文件 MusicFree 插件：

- `smart-lyric.js`（`0.2.1`，平台「智能歌词聚合」）：独立歌词搜索，不提供音源。查询未点名 DJ、加速、伴奏、Live 等版本时降低此类候选的排序；若酷狗领跑，最多复检两份 LRC 头部；若同一首歌的两份歌词都暴露错版，优先展示其他来源的同名同歌手候选。可用时长显示于候选来源标签。旧歌词候选 ID 保持无状态解析。
- `bilibili-sync.js`（`0.3.4-sync`，平台 `bilibili`）：原位替换官方插件，保留原平台、条目标识、搜索、播放、歌单与评论接口。按视频时长选滚动歌词，并复核酷狗歌词头部的隐藏错版；最终可降级到歌词网纯文本。统一通过宿主内置 `axios.get`（8 秒超时）读取已授权的人工 CC，或以 AI 字幕锚点校准原版歌词和翻译，直接改写逐行时间戳；变速或剪辑不适合固定平移时改用字幕。歌词第 1 行默认显示同步状态，便于直接确认是否走通。

## 从网络安装（MusicFree 双端）

| 安装方式 | 地址 |
|---|---|
| **一键订阅（推荐）** | `https://fastly.jsdelivr.net/gh/FthrLinnCdr/musicfree-smart-lyric@main/dist/plugins.json` |
| 智能歌词聚合 `smart-lyric.js` | 主：`https://fastly.jsdelivr.net/gh/FthrLinnCdr/musicfree-smart-lyric@main/dist/smart-lyric.js`<br>备：`https://raw.githubusercontent.com/FthrLinnCdr/musicfree-smart-lyric/main/dist/smart-lyric.js` |
| B 站同步 `bilibili-sync.js` | 主：`https://fastly.jsdelivr.net/gh/FthrLinnCdr/musicfree-smart-lyric@main/dist/bilibili-sync.js`<br>备：`https://raw.githubusercontent.com/FthrLinnCdr/musicfree-smart-lyric/main/dist/bilibili-sync.js` |

在 MusicFree 插件管理中选择「从网络安装」并填入订阅地址，即可一次导入两个插件；后续可用「更新插件」一键升级。也可按上方单插件地址分别安装。安装 `bilibili-sync.js` 时选择覆盖现有 `bilibili`，不要先删除旧歌单；将智能歌词聚合排在其他歌词插件前面并按需开启自动搜词。订阅和单装都只填脚本或 `plugins.json` 的公开 HTTPS 地址，不要填预览页或带凭据的地址。

网络地址在仓库建立并推送后生效；在此之前可先从源码自行构建，再以本地文件方式导入两个 `.js`（本地安装不需要 `plugins.json`）。

## B 站字幕与隐私边界

如需读取 B 站 CC/AI 字幕，由本人从 `https://www.bilibili.com/` 的浏览器 Cookie 列表仅复制 **`SESSDATA` 的值**，填入 MusicFree 中 `bilibili` 插件设置。不要复制整串 Cookie，也不要将会话值写入聊天、日志、仓库或共享备份。会话值仅发往 `https://api.bilibili.com` 的两个官方 player 元数据端点（携带浏览器 `User-Agent`/`Origin`/`Referer`）；签名、字幕文件和歌词源均不接收该值，字幕 JSON 匿名下载且仅限官方域名白名单。单轨下载失败会继续检查其余白名单轨道；明确拒绝（need_login / code / HTTP 3xx-4xx）按脱敏短标签降级且不重试。

不填 `SESSDATA` 也能按视频时长匹配歌词，只是不会读取 B 站 CC/AI 字幕。

## 歌词首行状态提示

默认开启，在歌词第 1 行插入 `[00:00.00]♪ …`，用于区分「CC 直出」「AI 校准成功」「凭据失效/被拒」「请求失败阶段与短码」「视频无字幕」等状态。生成提示只读取本机插件配置里的 `sessdata` 与 `showSyncStatus`（`env.getUserVariables()` 或 `env.userVariables`）；诊断只含固定白名单脱敏短标签，绝不含会话值或响应正文。

| 首行提示 | 含义 |
|---|---|
| `B站CC字幕 (zh-CN)` | 人工 CC 字幕直出 |
| `B站AI校准 +X.Xs (网易云)` | AI 字幕锚点校准原版歌词成功，括号为歌词来源 |
| `B站AI字幕直出 (变速/漂移)` / `(无原版词)` | AI 字幕直接作为逐行歌词 |
| `时长匹配 (AI校准锚点不足，保留原版)` | 锚点不足，按时长保留原版歌词 |
| `时长匹配 (未填SESSDATA)` / `(SESSDATA格式异常)` | 未填或格式不合规，未发起认证请求 |
| `时长匹配 (SESSDATA失效/被拒 need_login / code=-101 / HTTP 429)` | 明确拒绝（3xx/4xx 含重定向），按脱敏短标签降级且不重试 |
| `时长匹配 (该视频无B站字幕)` | 官方响应成功（`code=0`）且无可用轨、也没有下载失败（各轨均下载成功但内容为空体/行数不足） |
| `时长匹配 (B站字幕失败 player:ECONNABORTED)` / `(B站字幕失败 player:ETIMEDOUT)` | player 端点超时或传输异常，只取已知 Axios/网络固定短码与标准错误名，未知为 `ERR`；不读消息/请求头/响应正文，不重试、不跟随重定向 |
| `时长匹配 (B站字幕失败 player:HTTP 500)` / `(B站字幕失败 player:code=-400)` | player 端点非拒绝的 HTTP 或业务失败；越界或无法归类为 `bad_resp` |
| `时长匹配 (B站字幕失败 sub:HTTP 403)` / `(B站字幕失败 sub:ETIMEDOUT)` | 字幕 JSON 下载失败；多轨逐一下载后才判定，空轨/行数不足且无下载失败仍为「该视频无B站字幕」 |
| `纯文本兜底 (lyrics.net.cn)` | 滚动源全空，回退歌词网纯文本 |

确认生效后，在 `bilibili` 插件设置把 `showSyncStatus` 填 `0`（也接受 `false`/`off`/`no`/`关闭`）即可关闭；留空或填 `1` 保持开启。覆盖安装后请用**没播过的新歌**或**取消旧歌词关联**再测，以避开客户端旧歌词缓存。

## 自行构建与验证

```powershell
npm ci
npm run build
npm test
npm run test:live
```

需要 Node.js 20.18.1 或更新版本。若终端设置了 `NODE_ENV=production` 或 npm 默认省略测试依赖，安装改用 `npm ci --include=dev`。构建与测试都不依赖本机目录：不设置 `MUSICFREE_ARCHIVE_DIR` 时只生成并校验仓库内的 `dist/`；如需额外同步到自有归档，设置该环境变量后才会同时复制并逐字节回读校验。

构建离线读取固定的 [官方 B 站 v0.3.0 基线](https://github.com/maotoumao/MusicFreePlugins/blob/da59d0316f20d7b3e42aba760ecb89012fcf2a6b/dist/bilibili/index.js) `vendor/bilibili-upstream.js`（SHA-256：`3e49093f80d553d96439745891812c848388a32ae7dca346c1c3282748783be1`）。构建审计两个单文件在无 `Buffer`/`atob`/`TextDecoder`/`process` 的 VM 中可加载、只使用宿主内置依赖，核对官方导出并防宿主传输门禁回退，生成两个 `.js` 和 `plugins.json` 并逐字节回读校验。离线测试加载最终产物，字幕认证仅用合成值；联网冒烟只读公开接口，不使用账号会话值。自动化不等同于客户端人工验收。

## 回退

停用「智能歌词聚合」或改导入旧版即可；B 站增强版有问题时，从上游项目重装原插件。操作前先保护现存歌单，不清空客户端数据。

## 致谢与许可

- 独立智能歌词插件（源码与 `dist/smart-lyric.js`）、项目测试和共用构建工具采用 [MIT](LICENSES/MIT.txt)。
- B 站同步改动、固定的官方基线和组合插件 `dist/bilibili-sync.js` 采用 [GNU GPL 第 3 版（GPL-3.0-only）](LICENSES/GPL-3.0-only.txt)。保留 [maotoumao/MusicFreePlugins](https://github.com/maotoumao/MusicFreePlugins) 的原作者署名（猫头猫）与全部官方方法。共享歌词核心独立提供时仍为 MIT；组合产物整体适用 GPL-3.0-only。
- 具体文件归属见 [LICENSE](LICENSE)；B 站的固定上游修订、TypeScript 源码、补丁和逐字节重建步骤见 [B 站对应源码](corresponding-source/bilibili/README.md)。
