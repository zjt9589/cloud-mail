import domainUtils from '../utils/domain-uitls.js';
import emailUtils from '../utils/email-utils.js';

function isFeishuBot(webhookUrl) {
	try {
		const url = new URL(webhookUrl);
		return url.origin === 'https://open.feishu.cn' && !url.username && !url.password &&
			/^\/open-apis\/bot\/v2\/hook\/[^/]+\/?$/.test(url.pathname);
	} catch {
		return false;
	}
}

function feishuText(value, limit) {
	const text = String(value ?? '').trim();
	const preview = text.length > limit ? text.slice(0, limit).replace(/[\uD800-\uDBFF]$/, '') + '…' : text;
	// Incoming email must not be able to mention people via Feishu's <at> markup.
	return preview.replaceAll('<', '＜');
}

function feishuField(value, fallback = '—') {
	return feishuText(String(value ?? '').replace(/\s+/gu, ' '), 300) || fallback;
}

async function feishuSignature(secret) {
	const timestamp = String(Math.floor(Date.now() / 1000));
	const bytes = new TextEncoder().encode(`${timestamp}\n${secret}`);
	const key = await crypto.subtle.importKey('raw', bytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
	const signature = await crypto.subtle.sign('HMAC', key, new Uint8Array());
	return { timestamp, sign: btoa(String.fromCharCode(...new Uint8Array(signature))) };
}

const webhookService = {

	async sendEmail(c, emailRow, webhookUrl, retry = 0, webhookSecret) {

		webhookUrl = domainUtils.toOssDomain(webhookUrl);

		if (!webhookUrl) {
			return;
		}

		retry = Number(retry);
		if (isNaN(retry) || retry < 0) {
			retry = 0;
		}

		const headers = {
			'Content-Type': 'application/json'
		};

		const feishu = isFeishuBot(webhookUrl);
		if (webhookSecret && !feishu) {
			headers['Authorization'] = webhookSecret;
		}

		const payload = feishu ? {
			msg_type: 'text',
			content: {
				// These limits keep even JSON-escaped text below Feishu's 20 KB request limit.
				text: [
					'新邮件',
					`发件人：${feishuField(emailRow.sendEmail)}`,
					`收件人：${feishuField(emailRow.toEmail)}`,
					`主题：${feishuField(emailRow.subject, '（无主题）')}`,
					'',
					feishuText(emailRow.text?.trim() || emailUtils.htmlToListText(emailRow.content), 2000) || '（无正文）'
				].join('\n')
			}
		} : {
			emailId: emailRow.emailId,
			sendEmail: emailRow.sendEmail,
			sendName: emailRow.name,
			toEmail: emailRow.toEmail,
			toName: emailRow.toName,
			subject: emailRow.subject,
			text: emailRow.text,
			content: emailRow.content,
			code: emailRow.code,
			createTime: emailRow.createTime
		};
		if (feishu && webhookSecret) {
			try {
				Object.assign(payload, await feishuSignature(webhookSecret));
			} catch {
				console.error('Webhook 推送失败: Feishu signature could not be generated');
				return;
			}
		}
		const body = JSON.stringify(payload);

		let lastError = '';

		for (let i = 0; i <= retry; i++) {
			try {
				const res = await fetch(webhookUrl, {
					method: 'POST',
					headers,
					body,
					...(feishu ? { redirect: 'manual' } : {})
				});

				if (!res.ok) {
					lastError = `HTTP ${res.status}`;
					continue;
				}
				if (!feishu) return;
				// Feishu can reject a message even when the HTTP request succeeds.
				const result = await res.json().catch(() => undefined);
				const code = result?.code ?? result?.StatusCode;
				if (code === 0) return;
				lastError = Number.isInteger(code) ? `Feishu code ${code}` :
					result === undefined ? 'Feishu response was not valid JSON' : 'Feishu response did not include a status code';
			} catch {
				lastError = 'request failed';
			}
		}

		console.error(`Webhook 推送失败: ${lastError}`);
	}

};

export default webhookService;
