# Feishu Webhook Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver existing Cloud Mail Webhook notifications to a configured Feishu group robot.

**Architecture:** Select the payload using the configured Webhook's official HTTPS host and bot path in the shared Worker service. Keep the existing settings and deployment pipeline.

**Tech Stack:** Cloudflare Workers, JavaScript, Web Crypto, Node.js test runner.

**Spec:** `docs/superpowers/specs/2026-12-05-feishu-webhook-design.md`

## Global Constraints

Use fake addresses and messages for testing; never log the real endpoint, secrets or mail. Keep non-Feishu requests and existing settings compatible. No schema, runtime bindings, or dependency changes.

## Review Focus

Cover a lookalike host, Feishu error under HTTP 200, an optional signature, HTML-only mail, and a worst-case escaped long message.

### Task 1: Worker compatibility and deployment validation

**Files:** `mail-worker/src/service/webhook-service.js`, `mail-worker/test/webhook-service.test.mjs`, `.github/workflows/{deploy-cloudflare,sync-upstream}.yml`, `mail-vue/src/views/sys-setting/index.vue`, `mail-vue/src/i18n/{zh,en}.js`.

- [ ] Add tests calling `sendEmail` with a fake Fetch; verify shape, signing, retries, size, plain text and compatibility.
- [ ] Implement exact Feishu endpoint detection, text shaping and response checks in the existing sender.
- [ ] Explain Feishu signing in the existing format help and run the regression test in both workflows.
- [ ] Run Worker/automation tests and the production dry build. Review the diff against the deployed base.
- [ ] On publication, verify that the intended Git commit is serving with D1 and KV ready. Ask the user to send the end-to-end test email.
