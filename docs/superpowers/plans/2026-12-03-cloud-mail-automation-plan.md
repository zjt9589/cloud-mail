# cloud-mail Automation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 按已确认方案完成每日上游同步、配置保留、数据库升级和生产准确提交核验。

**Architecture:** GitHub 合并并检查候选提交，正常推送 main；现有 Cloudflare Git 集成发布生成的生产配置。独立入口包装上游，复用 MailHub 内部实例协调升级，健康接口提供提交和就绪状态；GitHub 显式调用可复用的核验工作流。

**Tech Stack:** Node.js 24、pnpm 11.29.0、Python 3.11+ 标准库、Git、GitHub Actions、Cloudflare Workers/D1/KV/Durable Objects；不新增生产密钥或依赖。

**Spec:** `docs/superpowers/specs/2026-12-03-cloud-mail-automation-design.md`。

## Global Constraints

- 每天北京时间 06:17 检查 `maillab/cloud-mail` 的 `main`，保留手动运行入口；无更新不发布。
- 保留本 fork 的工作流、automation、部署说明；上游应用、基础 Wrangler 配置正常更新。
- 保留生产 `cloud-mail` / `mysu7.us.ci`、原 D1/KV 与运行变量，不读取或搬运本地密钥。
- 构建、合并冲突或破坏性迁移检查失败，停止更新 main；不强推、不自动回退数据库。
- 生产通过须对应准确提交、数据库升级就绪、首页和公开业务接口成功；不发送真实邮件。
- 已获用户“按该方案实施”授权，当前会话原生执行并在完成后独立复核；新技能到达后保留已完成的工作。executing-plans 当前未安装，按本计划执行，不假称调用成功。

## Review Focus

- 上游删除或新增本 fork 受保护目录内文件：保留本 fork 版本，真正应用冲突仍须失败。
- 多个 Worker 隔离环境同时请求初始化：同一升级指纹只成功执行一次，失败可重试，不输出错误内的凭据。
- 初始化器吞掉 SQL 报错：必须核对目标字段及索引，不允许写入成功标记。
- GITHUB_TOKEN 推送不触发其他 Actions：同步工作流显式调用生产核验，并实际测试 Cloudflare 外部构建。
- 旧生产、静态页面代替接口、503 或错误业务 code：准确提交和业务/前端资源均通过才可成功。

## File Structure

- `automation/production.json`, `upstream.json`：生产身份与已同步的上游提交。
- `automation/prepare.py`：叠加上游 TOML，生成忽略目录内的部署 JSON 与构建元数据。
- `automation/runtime.mjs`, `worker-entry.mjs`：升级协调、表结构核验、健康接口和上游行为委托。
- `automation/sync.py`：准备合并，保留受保护文件，检查冲突和破坏性迁移。
- `automation/verify-production.mjs`：轮询准确提交、数据库就绪、前端与业务接口。
- `automation/tests/test_automation.py`, `runtime.test.mjs`, `verification.test.mjs`：以上逻辑的失败与通过样例。
- `.github/workflows/sync-upstream.yml`, `deploy-cloudflare.yml`：每日同步、候选构建、正常推送和可复用生产核验。
- `DEPLOYMENT.md`：运行方式和失败处理；上游 Wrangler、package.json 恢复上游版本，覆盖项移到 automation。

### Task 1: Production config and migration runtime

**Interfaces:** `schema_contract(root) -> (schema, sources)`；`build_config(original, production, root, build) -> dict`；`prepare(root) -> dict`；`createMigrator({storage, env, build, initialize}) -> async () => {migration}`；`createWorker(upstream, build) -> Worker`。

- [x] 创建配置、入口和运行时；生成指纹与目标表/索引信息。此部分在 writing-plans 安装前已开始，不虚构先写失败测试的记录。
- [ ] 写配置测试：生成结果仍保留上游 `ws`、新增绑定及 Cron，原 D1/KV/域名不变；上游更改关键绑定时抛错。
- [ ] 写运行时测试：并发只调用初始化一次；成功后的相同指纹不重复执行；初始化失败或缺列/索引不写标记；失败响应不含错误凭据；HTTP/邮件/定时处理委托上游。
- [ ] 执行 `python -m unittest discover -s automation/tests -p 'test_*.py'` 和 `node --test automation/tests/runtime.test.mjs`，修复至通过。
- [ ] 执行 `python automation/prepare.py` 及生成配置的 Wrangler dry run，确认生产配置和入口可打包。
- [ ] 提交配置、运行时及对应测试，先保留为本地提交。

### Task 2: Tested upstream merge and production polling

**Interfaces:** `prepare_merge(root, ref, verify_chain=False) -> {changed, commit, upstream, previous}`；`reject_destructive_migrations(diff)`；`verifyProduction({origin, commit, fetcher, timeoutMs, pollMs, sleep, now, log}) -> health result`。

- [ ] 先写 Git 临时仓库测试：无更新不新建提交，更新保留新增/删除/冲突的受保护文件，应用冲突中止，破坏性 SQL 被拦截；手动验证只生成明确标记的一次提交。
- [ ] 先写生产核验测试：旧提交后变为正确提交、503 超时、业务错误码、缺失前端资源均按要求判断。
- [ ] 执行两个测试文件，记录尚未实现接口时的预期失败。
- [ ] 实现 `sync.py` 与 `verify-production.mjs`，按测试补齐失败处理。
- [ ] 运行 `python -m unittest discover -s automation/tests -p 'test_*.py'` 及 `node --test automation/tests/*.test.mjs`，全部通过后提交。

### Task 3: Workflow integration and live verification

**Interfaces:** sync job 输出 `changed`, `commit`；可复用 deploy workflow 接收 `expected_commit: string`；公开 `/api/health` 返回 `commit`, `version`, `migration`, `database`, `cache`, `status`。

- [ ] 更新两个工作流：UTC `17 22 * * *`、候选测试/构建后推 main、显式调用 production workflow；无更新跳过发布和重复构建。
- [ ] 修改 Cloudflare 非敏感工具版本和部署命令，运行 `prepare.py` 后以生成配置发布；保留原触发器、Git 通道及运行变量。
- [ ] 更新 DEPLOYMENT.md，检查 workflow YAML 与 Git diff，提交后正常推送 main。
- [ ] 实际运行新生产工作流；确认 Cloudflare 构建目标提交与健康接口相符，数据库升级成功，原有数据数量与资源保持一致。
- [ ] 手动触发 verify_chain=true；确认 GitHub 内置令牌推送可触发 Cloudflare，且显式复用生产核验通过。再次普通运行须为无更新结束。
- [ ] 完成独立复核并解决可操作问题，在 outputs 保存报告和不含凭据的记录，明确未执行的真实邮件及未来定时触发验证。
