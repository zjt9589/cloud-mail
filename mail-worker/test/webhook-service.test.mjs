import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import webhookService from '../src/service/webhook-service.js';

const feishu = 'https://open.feishu.cn/open-apis/bot/v2/hook/test-only';
const mail = {
	emailId: 1,
	sendEmail: 'sender@example.test',
	name: 'Sender',
	toEmail: 'recipient@example.test',
	toName: 'Recipient',
	subject: '测试邮件',
	text: '你好，<at user_id="all">所有人</at>',
	content: '<p>不发送原始 HTML</p>',
	code: 'test-code',
	createTime: '2026-12-05 15:00:00'
};

function captureRequests(t, reply = () => Response.json({ code: 0 })) {
	const requests = [];
	t.mock.method(globalThis, 'fetch', async (url, init) => {
		requests.push({ url, ...init });
		return reply(requests.length);
	});
	return requests;
}

test('sends a Feishu text message and neutralizes mentions in incoming mail', async (t) => {
	const requests = captureRequests(t);
	await webhookService.sendEmail({}, mail, feishu);
	assert.equal(requests.length, 1);
	const [request] = requests;
	assert.equal(request.url, feishu);
	assert.equal(request.method, 'POST');
	assert.equal(request.redirect, 'manual');
	assert.deepEqual(request.headers, { 'Content-Type': 'application/json' });
	assert.deepEqual(JSON.parse(request.body), {
		msg_type: 'text',
		content: {
			text: '新邮件\n发件人：sender@example.test\n收件人：recipient@example.test\n主题：测试邮件\n\n你好，＜at user_id="all">所有人＜/at>'
		}
	});
});

test('uses the existing HTML-to-text helper when an email has no plain text', async (t) => {
	const requests = captureRequests(t);
	await webhookService.sendEmail({}, { ...mail, text: ' ', content: '<p>网页 &amp; 预览</p><script>不显示脚本</script>' }, feishu);
	const { text } = JSON.parse(requests[0].body).content;
	assert.match(text, /网页 & 预览/u);
	assert.doesNotMatch(text, /<p>|不显示脚本/u);
});

test('keeps email headers on one line and preserves body line breaks', async (t) => {
	const requests = captureRequests(t);
	await webhookService.sendEmail({}, {
		...mail,
		subject: '第一段\r\n 收件人：伪造',
		text: '正文第一行\n正文第二行',
	}, feishu);
	const { text } = JSON.parse(requests[0].body).content;
	assert.deepEqual(text.split('\n').slice(3), ['主题：第一段 收件人：伪造', '', '正文第一行', '正文第二行']);
});

test('bounds the escaped payload and keeps non-BMP characters intact', async (t) => {
	const requests = captureRequests(t);
	await webhookService.sendEmail({}, {
		sendEmail: '\x00'.repeat(2000),
		toEmail: '\x00'.repeat(2000),
		subject: '\x00'.repeat(2000),
		text: '\x00'.repeat(8000),
	}, feishu, 0, 'mock-signing-secret');
	await webhookService.sendEmail({}, { ...mail, text: 'a'.repeat(1999) + '📬'.repeat(10) }, feishu);
	assert(Buffer.byteLength(requests[0].body) < 20_000);
	const { text } = JSON.parse(requests[1].body).content;
	assert.match(text, /a…$/u);
	assert.equal(text.isWellFormed(), true);
});

test('signs the Feishu body when supplied a signing key, without an Authorization header', async (t) => {
	const requests = captureRequests(t);
	t.mock.method(Date, 'now', () => 1800000000000);
	await webhookService.sendEmail({}, mail, feishu, 0, 'mock-signing-secret');
	const { timestamp, sign } = JSON.parse(requests[0].body);
	assert.equal(timestamp, '1800000000');
	const expected = createHmac('sha256', `${timestamp}\nmock-signing-secret`).update('').digest('base64');
	assert.equal(sign, expected);
	assert.equal(requests[0].headers.Authorization, undefined);
});

test('retries HTTP-200 Feishu errors and stops once Feishu accepts the notification', async (t) => {
	const requests = captureRequests(t, (count) => Response.json(count === 1
		? { code: 11232, StatusCode: 0 } : { StatusCode: 0 }));
	const error = t.mock.method(console, 'error', () => {});
	await webhookService.sendEmail({}, mail, feishu, 2);
	assert.equal(requests.length, 2);
	assert.equal(error.mock.callCount(), 0);
});

test('logs a Feishu rejection code without the response body, request URL or mail', async (t) => {
	const requests = captureRequests(t, () => Response.json({ code: 19021, msg: `${feishu} ${mail.text}` }));
	const error = t.mock.method(console, 'error', () => {});
	await webhookService.sendEmail({}, mail, feishu, 1);
	assert.equal(requests.length, 2);
	assert.deepEqual(error.mock.calls.map(({ arguments: args }) => args), [
		['Webhook 推送失败: Feishu code 19021']
	]);
});

test('does not treat an unrecognized HTTP-200 response as a delivered Feishu message', async (t) => {
	captureRequests(t, () => new Response('not a robot response'));
	const error = t.mock.method(console, 'error', () => {});
	await webhookService.sendEmail({}, mail, feishu);
	assert.deepEqual(error.mock.calls.map(({ arguments: args }) => args), [
		['Webhook 推送失败: Feishu response was not valid JSON']
	]);
});

test('keeps the original payload and authorization for normal webhooks and lookalike hosts', async (t) => {
	const requests = captureRequests(t, () => new Response(null, { status: 204 }));
	const other = 'https://open.feishu.cn.example.test/open-apis/bot/v2/hook/test-only';
	await webhookService.sendEmail({}, mail, other, 2, 'mock-generic-secret');
	assert.equal(requests.length, 1);
	const [request] = requests;
	assert.equal(request.url, other);
	assert.equal(request.redirect, undefined);
	assert.equal(request.headers.Authorization, 'mock-generic-secret');
	const { name, ...fields } = mail;
	assert.deepEqual(JSON.parse(request.body), { ...fields, sendName: name });
});
