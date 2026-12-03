/**
 * Email: the links that confirm an address and reset a password (src/auth.ts), sent through
 * Resend's HTTP API. RESEND_API_KEY and EMAIL_FROM are Worker secrets (the sender's domain stays
 * out of this public repository). Addresses, links and message text are never logged.
 */

declare global {
	interface Env {
		/** Resend API key (a Worker secret). */
		RESEND_API_KEY?: string;
		/** The sender, e.g. "HxSnap <no-reply@your-domain>", on a domain verified with Resend (a secret). */
		EMAIL_FROM?: string;
	}
}

const RESEND_URL = 'https://api.resend.com/emails';

export interface Mail {
	to: string;
	subject: string;
	text: string;
}

/** The email could not be sent: not set up, or refused. */
export class MailError extends Error {
	constructor(readonly reason: 'not_configured' | 'refused' | 'unreachable') {
		super(`email not sent: ${reason}`);
		this.name = 'MailError';
	}
}

export async function sendMail(env: Env, m: Mail): Promise<void> {
	if (!env.RESEND_API_KEY || !env.EMAIL_FROM) throw new MailError('not_configured');
	let r: Response;
	try {
		r = await fetch(RESEND_URL, {
			method: 'POST',
			headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
			body: JSON.stringify({ from: env.EMAIL_FROM, to: [m.to], subject: m.subject, text: m.text }),
		});
	} catch {
		throw new MailError('unreachable');
	}
	if (!r.ok) {
		console.error(`Resend refused an email (HTTP ${r.status})`);
		throw new MailError('refused');
	}
}
