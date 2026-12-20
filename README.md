# 金融数据（Muse 空间源码快照）

一个在 [Muse](https://muse.ai) 里运行的金融数据空间：一栋 3D 动画「金融指挥大楼」，
楼下是盯盘看板（BTC/ETH、美股自选、BTC 财库公司）、美联储、风险雷达、数据日历和预定任务列表。

- BTC/ETH 价格来自币安现货公开接口（`data-api.binance.vision`），页面标注「币安现货」
- 美股行情、ETF 资金流、恐惧贪婪指数、财库公司持仓、财报/经济数据日历、风险雷达
  由 Muse 空间的后台工具（行情、网页搜索、模型抽取）刷新并缓存
- 绿涨红跌；所有时间显示为北京时间；只汇总事实，不提供投资建议
- 白天 / 晚上 / 自动三档主题（自动按设备本地时间 06–18 点切白天），楼顶招牌随班次显示
  「晨间 / 白班 / 夜班盯盘中」

## 这是什么 / 不是什么

这是源码快照，用于备份和分享。**它不能在 GitHub 上直接运行**：
后台数据刷新、每日定时任务、行情与搜索接口都依赖 Muse 空间运行时，
仓库里没有包含任何已抓取的数据（数据库不在仓库里），也没有任何密钥或令牌。

## 在 Muse 里重建

1. 在 Muse 里新建一个 TypeScript 空间，把本仓库的 `client/`、`server/`、`drizzle/`、
   `package.json`、`space.json` 等文件交给 Muse 作为起点（或直接把仓库链接发给它，
   让它照着重建）。
2. 让 Muse 重新接上数据刷新：`server/src/actions.ts` 里的 `refreshDashboard`
   需要行情、网页搜索和模型抽取能力；每日定时刷新（原版每天北京时间 08:32 左右）
   需要在新空间里重新建定时任务。
3. 首次打开时数据为空，点页面上的「刷新」或等定时任务跑一次即可填充。

## 自定义

原版是个人自用配置，fork 后请改成自己的：

- 自选股列表在 `server/src/actions.ts`（`WATCHLIST` / `TREASURY`）和
  `client/src/App.tsx`（`MAG7` / `PICKS` / `TREASURY`）
- 预定任务、人物气泡、老板层名字等个人化内容在 `client/src/App.tsx` 和
  `client/src/Building3D.tsx`
- 数据日历里有一小段带日期的精选事件（`CURATED_CAL`），过期会自动隐藏，
  长期使用请删掉或换成自己的

## 目录

```
client/src/   React 前端（App.tsx 页面、Building3D.tsx 三维大楼、Widget.tsx 小组件）
server/src/   服务端 actions（行情与情报刷新）和数据库 schema
drizzle/      数据库迁移
space.json    Muse 空间元数据
```
