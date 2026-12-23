# 蔚蓝档案导航页

整合蔚蓝档案常用链接，并自带四个工具的纯静态站点：

- **日服日历**：卡池、活动与作战排期（月历视图、搜索、详情）
- **好感规划**：按学生优先级规划礼物分配，支持截图识别库存
- **出场率查询**：总力战 / 大决战四分段使用率、「只借不用 / 不带该学生」最高排名，并可生成 Excel
- **插件下载**：收录剪暂停视频工具、标准化轴本及悬浮窗、MuMu 点位工具等 Windows 绿色小工具（安装包托管于 GitHub Releases）

设计说明见 [设计文档.md](设计文档.md)，协作约定见 [AGENTS.md](AGENTS.md)。

## 目录结构

```
.
├─ index.html            # 导航首页
├─ sw.js                 # 分层 Service Worker 持久化缓存（突破 Pages 10 分钟缓存上限）
├─ calendar/             # 日服日历
├─ gift/                 # 好感规划
├─ usage/                # 出场率查询
├─ usage/excel/          # 就业统计生成器（模板工作簿 + 填充逻辑）
├─ plugins/              # 插件下载页（安装包托管于 GitHub Releases，清单位于 data/plugins.json）
├─ assets/               # 共享样式、脚本（含 data/ 快照读取）、第三方库
├─ data/                 # 数据快照（由流水线生成）与站点配置（links.json、plugins.json）
├─ scripts/              # 数据流水线（pipeline_common.py 共用；含 Excel 模板生成）
├─ tests/                # 测试
└─ .github/workflows/    # 测试、数据同步、Pages 发布
```

## 本地运行

站点是纯静态文件，但使用了 ES Modules，需要通过 HTTP 服务访问：

```sh
python -m http.server 8000
```

然后打开 <http://localhost:8000/>。

## 测试

```sh
python -m pip install -r requirements.txt
python -m pytest -q          # Python：流水线与数据校验
node --test "tests/**/*.test.mjs"           # 前端：链接清单与页面资源引用
```

## 数据同步

数据由 `scripts/` 下的流水线从上游抓取并写入 `data/`，GitHub Actions 每 3 天运行一次（cron `0 5 */3 * *`），也可在 Actions 页面手动触发。

本地手动同步：

```sh
python scripts/sync_all.py                    # 三条流水线依次运行
python scripts/sync_all.py --only usage.py    # 只跑一条（调试用）
```

流水线先在临时目录生成并校验，通过后才覆盖 `data/`；失败时保留上一份快照，只更新对应的 `data/*-status.json`。

### Excel 模板

`usage/excel/template.xlsx` 是生成的产物，不要手改。版式改动走两步：

```sh
python scripts/extract_excel_layout.py <参考工作簿.xlsx>   # 抽取块级样式到 usage_excel_layout.json
python scripts/usage_excel_template.py                      # 重新生成模板
```

模板只带样式与固定标签（正表 1 个有数据区块 + 1 个无数据区块，各 25 行；排名表两行表头 + 1 行样板），学生数据由浏览器端 `usage/excel/workbook.mjs` 回填。改布局时 `LAYOUT` 常量需与脚本里的常量保持一致。数据条与百分比数据验证也在填充阶段按实际行数生成：数据条同时写老式 `cfRule` 与 Excel 2010 的 `x14` 扩展（GUID 成对，实心无渐变），比率格统一挂 `decimal 0–100` 验证。

## 部署

1. 将仓库推送到 GitHub（默认分支 `main`）。
2. 打开 **Settings → Pages**，把 **Source** 设为 **GitHub Actions**。
3. 推送到 `main` 或 `同步数据` 工作流成功完成后，`发布 GitHub Pages` 会先跑测试，通过后自动发布。

## 与参考站的差异

功能与界面照搬参考站，以下几点有意不同：

- **学生名单更全**：好感规划收录全部 283 名已实装学生，参考站排除了「星野（武装）」与「瞬（泳装）」。
- **羁绊经验表**：取参考站发布的 101 级累计经验快照（`https://ba-guihua.github.io/gift/levels.json`）。
- **礼物模板为合成特征**：流水线把 SchaleDB 礼物图标按稀有度卡面合成并校准后采样成 16×12×3 特征，不依赖游戏截图；实测两张示例截图里的 23 件礼物全部命中。
- **截图识别离线可用**：Tesseract.js 脚本、核心与英文语言包随站点内置（`gift/vendor/tesseract/`），识别时不访问外网。

## 数据来源

- [SchaleDB](https://schaledb.com/)：学生、礼物、首领等游戏资料与图标
- [Yuzu Trends](https://yuzutrends.app/)：日服排期、赛季目录、学生名单
- [Plana Stats](https://www.plana-stats.com/)：总力战 / 大决战出场数据

游戏内容与角色权利归游戏权利方所有；第三方库的许可证随库分发。
