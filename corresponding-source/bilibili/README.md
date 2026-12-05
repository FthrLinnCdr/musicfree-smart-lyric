# B 站同步 0.3.4-sync：对应源码与重建

这里的材料对应仓库内的 `dist/bilibili-sync.js`。独立的智能歌词插件不属于 B 站组合插件。各文件的许可见[仓库 LICENSE](../../LICENSE)。

## 固定的上游发布文件

- 来源：[maotoumao/MusicFreePlugins](https://github.com/maotoumao/MusicFreePlugins)，B 站插件 `0.3.0`，原作者为 **猫头猫**（`maotoumao`）。保留上游版权和作者标识。
- 原安装地址是 [Gitee `v0.1` 的 `dist/bilibili/index.js`](https://gitee.com/maotoumao/MusicFreePlugins/raw/v0.1/dist/bilibili/index.js)。`v0.1` 是分支，不是 B 站插件版本或 Git 标签。核对时 [Gitee 的 `v0.1` 分支](https://gitee.com/api/v5/repos/maotoumao/MusicFreePlugins/branches/v0.1)与 [GitHub 镜像的分支引用](https://api.github.com/repos/maotoumao/MusicFreePlugins/git/ref/heads/v0.1)均指向 `da59d0316f20d7b3e42aba760ecb89012fcf2a6b`。
- [固定修订的发布 JS](https://github.com/maotoumao/MusicFreePlugins/blob/da59d0316f20d7b3e42aba760ecb89012fcf2a6b/dist/bilibili/index.js) 与 [最近一次写入该文件的修订 `a049b0fec53b41d249549e704e6119267c830782`](https://github.com/maotoumao/MusicFreePlugins/commit/a049b0fec53b41d249549e704e6119267c830782) 中的发布 JS 相同。两个修订的 B 站 TypeScript、构建配置、上游锁文件和许可证也相同。
- 发布文件 Git blob：`a91489ac2363dc73a2d5b689a78a2be6ba69648b`；SHA-256：`3e49093f80d553d96439745891812c848388a32ae7dca346c1c3282748783be1`。仓库中的 `vendor/bilibili-upstream.js` 字节未改动。
- 该修订的 [上游 LICENSE](https://github.com/maotoumao/MusicFreePlugins/blob/da59d0316f20d7b3e42aba760ecb89012fcf2a6b/LICENSE) 是 **GNU General Public License, Version 3, 29 June 2007**，与同修订的 Gitee 文件及[本仓库随附全文](../../LICENSES/GPL-3.0-only.txt)逐字节相同，SHA-256 为 `3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986`。上游 `package.json` 简写为 `GPL`，插件源码未声明“或任何后续版本”；本分发按 GPL-3.0-only 标注。上游 README 中的示例用途提示不作为本分发的附加许可条件。
- `upstream/` 保留该固定修订的 `plugins/bilibili/index.ts`、`types/*.d.ts` 和 `tsconfig.json` 原字节。`upstream/plugins/bilibili/index.ts` 的 SHA-256 为 `fe09338b3b476ac8a5ef50935636c510da78bfe26456dc20339d3f3aec509529`。

## 改动与对应源码的范围

修改版发布说明（2026-12-05）：本仓库把上游 B 站插件与歌词匹配、字幕同步及有限的宿主传输集成组合为 `0.3.4-sync`，由 FthrLinnCdr 修改。官方八个方法保留；新增逻辑在 [`src/bili-sync-addon.js`](../../src/bili-sync-addon.js) 和共享的 [`src/lyric-core.js`](../../src/lyric-core.js)。基线的唯一组装内改写由 [`0001-inject-scoped-axios.patch`](patches/0001-inject-scoped-axios.patch) 记录：对编译后的 `bilibili/index.js` 注入可选 axios；不传入时仍使用原宿主依赖。[`scripts/build.js`](../../scripts/build.js) 实现这一步以及包装、导出和许可公告。它和[验证脚本](../../scripts/verify-bilibili-source.js)、本目录的编译配置与锁文件均随仓库提供。宿主依赖由 MusicFree 提供，未进发布 JS。`src/lyric-core.js`、构建脚本和独立测试保留其原 MIT 许可；B 站组合产物整体为 GPL-3.0-only。

## 从源码重建和验证字节

在该发布版本的仓库根目录运行。需要 Node.js 20.18.1 或更新版本、npm 和 Git（用于在临时目录应用补丁）。两条 `npm ci` 获取锁定的公开 npm 依赖；后两条离线执行，不访问上游、不读取任何账号会话值：

```sh
npm ci --include=dev --ignore-scripts
npm --prefix corresponding-source/bilibili ci --include=dev --ignore-scripts
npm run build
npm run verify:bilibili-source
```

- 本目录 `tsconfig.json` 继承上游 CommonJS / ES2017 配置，只选 B 站入口和声明文件，明确使用 LF。构建锁文件从[固定修订的上游锁文件](https://github.com/maotoumao/MusicFreePlugins/blob/da59d0316f20d7b3e42aba760ecb89012fcf2a6b/package-lock.json)提取所需依赖，保持版本和包完整性校验值（下载地址使用 npm 公共 registry）。锁定的 TypeScript 为 `4.9.4`。
- `verify:bilibili-source` 从 TypeScript 在临时目录编译，验证输出与 vendor 逐字节一致；在临时输出应用补丁并核对包内上游段；使用新编译的未修改基线和仓库源码运行正常构建，确认两个插件与 `plugins.json` 都与 `dist/` 逐字节一致。验证步骤不写仓库或归档。常规构建产物可用 `npm test` 离线测试；`npm run test:live` 另做无账号会话的公开端点冒烟。
- 从网络安装或镜像分发 `bilibili-sync.js` 时，请保留其许可和源码入口，并使与所分发版本匹配的对应源码可取得；此仓库在同一修订提供产物和完整重建材料。
