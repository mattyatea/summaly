/**
 * nanasphere: got の代わりの HTTP クライアント（undici の fetch）。
 *
 * got から移った理由と、got の機能との対応は NANASPHERE.md の「HTTP クライアント」に書いた。
 * 呼び出し側の型の書き方（`Got.Response<string>` など）を変えずに済むよう、
 * `import * as Got from '@/utils/http-client.js'` で読む前提の名前（Response・Agents）にしている。
 *
 * - リダイレクトは自分で追う（`redirect: 'manual'`）。回数の上限と、各ホップの URL を扱うため。
 * - タイムアウトは got の分け方に寄せる。全体（request）、応答のヘッダーまで（response）、本文の受信が止まった間（socket）。
 * - ヘッダーを受けた時点で `onHeaders` を呼ぶ。content-type や content-length で断るときは、本文を読まずに捨てる。
 * - 本文は読みながら量を数え、`maxBodySize` を超えたら止める（展開後のバイト数で数える）。
 * - プライベート IP の拒否は、接続の前（DNS の解決後・IP リテラルの判定）に dispatcher で行う（`agent.ts`）。
 */

import { fetch, type Dispatcher } from 'undici';
import { StatusError } from '@/utils/status-error.js';

/**
 * got の `Response` のうち、summaly が使う項目だけを持つ形。
 * `body` は `rawBody` を UTF-8 として読んだ文字列。fetch の経路では読むたびに作る（常には持たない）。
 */
export interface Response<T = string> {
	url: string;
	statusCode: number;
	statusMessage: string;
	/** 小文字の名前。同じ名前が複数あれば `, ` でつなぐ */
	headers: Record<string, string | undefined>;
	rawBody: Buffer;
	body: T;
	redirectUrls: string[];
	/** got にあった接続先の IP。fetch では分からないので常に undefined（判定は接続の前に済ませている） */
	ip?: string;
}

/**
 * `summaly({ agent })` で外から渡す接続の設定。
 * got の時代は `{ http, https }`（node:http の Agent）だったが、fetch では使えないので `dispatcher`（undici）を渡す。
 */
export interface Agents {
	dispatcher?: Dispatcher;
	/** @deprecated got の時代の node:http の Agent。渡すと setAgent が例外を投げる */
	http?: unknown;
	/** @deprecated got の時代の node:https の Agent。渡すと setAgent が例外を投げる */
	https?: unknown;
}

/** got の TimeoutError と同じ名前と文言（`categorizeError` が timeout に分ける） */
export class RequestTimeoutError extends Error {
	readonly code = 'ETIMEDOUT';
	constructor(public readonly event: 'request' | 'response' | 'socket', timeoutMs: number) {
		super(`Timeout awaiting '${event}' for ${timeoutMs}ms`);
		this.name = 'TimeoutError';
	}
}

export type ResponseHead = {
	url: string;
	statusCode: number;
	statusMessage: string;
	headers: Record<string, string | undefined>;
};

export type RequestOptions = {
	url: string;
	method: 'GET' | 'POST' | 'HEAD';
	headers: Record<string, string | undefined>;
	body?: string;
	/** 既定は true */
	followRedirect?: boolean;
	/** 既定は 10（got と同じ）。超えたら `Redirected N times. Aborting.` */
	maxRedirects?: number;
	/** 各ホップで、要求を出してから応答のヘッダーが来るまでと、本文の受信が止まっている間の上限 */
	responseTimeout: number;
	/** すべてのホップと本文の受信を合わせた上限 */
	operationTimeout: number;
	/** 本文（展開後）の上限。超えたら `maxSize exceeded (...) on response` */
	maxBodySize?: number;
	/** true なら本文を読まずに捨てる（rawBody は空）。リダイレクトの解決に使う */
	discardBody?: boolean;
	/** 既定は true。false なら 4xx・5xx も応答として返す */
	throwHttpErrors?: boolean;
	/** 最後の応答のヘッダーを受けたときに呼ぶ。throw すると本文を読まずに捨てて、その例外を投げる */
	onHeaders?: (head: ResponseHead) => void;
	/** 外からの中断（hedged race の勝者が決まったときなど） */
	signal?: AbortSignal;
	/** `signal` で中断したときに投げる例外。省略時は signal.reason */
	abortError?: () => Error;
	dispatcher: Dispatcher;
};

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

class HttpResponse implements Response<string> {
	readonly ip = undefined;
	constructor(
		readonly url: string,
		readonly statusCode: number,
		readonly statusMessage: string,
		readonly headers: Record<string, string | undefined>,
		readonly rawBody: Buffer,
		readonly redirectUrls: string[],
	) {}

	get body(): string {
		return this.rawBody.toString('utf8');
	}
}

function toHeaderObject(headers: Headers): Record<string, string | undefined> {
	const out: Record<string, string | undefined> = {};
	headers.forEach((value, key) => {
		out[key] = value;
	});
	return out;
}

function dropUndefined(headers: Record<string, string | undefined>): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [k, v] of Object.entries(headers)) {
		if (v != null) out[k] = v;
	}
	return out;
}

/**
 * fetch の例外を、got の時代と同じ文言に近づける（`categorizeError` の分類を保つため）。
 * - 中断したとき（タイムアウト・上限・外からの中断）は、中断の理由の Error をそのまま投げる。
 * - `fetch failed` / `terminated` は中の原因（getaddrinfo ENOTFOUND・ECONNRESET・証明書など）を投げる。
 * - undici の `other side closed`（UND_ERR_SOCKET）は got の `socket hang up` に当たる。
 */
function normalizeError(e: unknown, signal: AbortSignal): unknown {
	if (signal.aborted && signal.reason instanceof Error) return signal.reason;
	if (e instanceof TypeError && (e.message === 'fetch failed' || e.message === 'terminated') && e.cause instanceof Error) {
		const cause = e.cause as Error & { code?: string };
		if (cause.code === 'UND_ERR_SOCKET') {
			return Object.assign(new Error(`socket hang up (${cause.message})`), { code: 'ECONNRESET', cause });
		}
		if (cause.message === '') return e;
		return cause;
	}
	return e;
}

async function discard(res: globalThis.Response | Awaited<ReturnType<typeof fetch>>): Promise<void> {
	await res.body?.cancel().catch(() => { /* noop */ });
}

export async function request(opts: RequestOptions): Promise<Response<string>> {
	const controller = new AbortController();
	const signal = controller.signal;

	const external = opts.signal;
	const onExternalAbort = () => {
		const reason = opts.abortError?.() ?? (external?.reason instanceof Error ? external.reason : new Error(String(external?.reason ?? 'aborted')));
		controller.abort(reason);
	};
	if (external != null) {
		if (external.aborted) onExternalAbort();
		else external.addEventListener('abort', onExternalAbort, { once: true });
	}

	const operationTimer = setTimeout(() => {
		controller.abort(new RequestTimeoutError('request', opts.operationTimeout));
	}, opts.operationTimeout);
	let phaseTimer: ReturnType<typeof setTimeout> | undefined;
	const armPhaseTimer = (event: 'response' | 'socket') => {
		clearTimeout(phaseTimer);
		phaseTimer = setTimeout(() => {
			controller.abort(new RequestTimeoutError(event, opts.responseTimeout));
		}, opts.responseTimeout);
	};

	const followRedirect = opts.followRedirect ?? true;
	const maxRedirects = opts.maxRedirects ?? 10;
	const headers = dropUndefined(opts.headers);
	// fetch は Range があると accept-encoding に identity を足し、圧縮を断ってしまう（Fetch の仕様）。
	// summaly は Range を既定で送るので、got と同じ値を明示して圧縮を受ける（fetch が展開する）
	if (!Object.keys(headers).some(k => k.toLowerCase() === 'accept-encoding')) {
		headers['accept-encoding'] = 'gzip, deflate, br';
	}
	let method: RequestOptions['method'] = opts.method;
	let body = opts.body;
	let url = new URL(opts.url);
	const redirectUrls: string[] = [];

	try {
		for (;;) {
			armPhaseTimer('response');
			let res: Awaited<ReturnType<typeof fetch>>;
			try {
				res = await fetch(url, {
					method,
					headers,
					body,
					redirect: 'manual',
					signal,
					dispatcher: opts.dispatcher,
				});
			} catch (e) {
				throw normalizeError(e, signal);
			}
			clearTimeout(phaseTimer);

			const location = res.headers.get('location');
			if (followRedirect && REDIRECT_STATUSES.has(res.status) && location != null) {
				await discard(res);
				if (redirectUrls.length >= maxRedirects) {
					throw new Error(`Redirected ${maxRedirects} times. Aborting.`);
				}
				const next = new URL(location, url);
				if (next.protocol !== 'http:' && next.protocol !== 'https:') {
					throw new Error(`Unsupported protocol in redirect: ${next.protocol}`);
				}
				if (res.status === 303 && method !== 'GET' && method !== 'HEAD') {
					method = 'GET';
					body = undefined;
				}
				url = next;
				redirectUrls.push(next.href);
				continue;
			}

			const head: ResponseHead = {
				url: url.href,
				statusCode: res.status,
				statusMessage: res.statusText,
				headers: toHeaderObject(res.headers),
			};

			// got の isResponseOk と同じ（リダイレクトを追うときは 3xx も失敗）
			const ok = (res.status >= 200 && res.status <= (followRedirect ? 299 : 399)) || res.status === 304;
			if (!ok && (opts.throwHttpErrors ?? true)) {
				await discard(res);
				throw new StatusError(`${res.status} ${res.statusText}`, res.status, res.statusText);
			}

			try {
				opts.onHeaders?.(head);
			} catch (e) {
				await discard(res);
				throw e;
			}

			if (method === 'HEAD' || opts.discardBody === true || res.body == null) {
				await discard(res);
				return new HttpResponse(head.url, head.statusCode, head.statusMessage, head.headers, Buffer.alloc(0), redirectUrls);
			}

			const reader = res.body.getReader();
			const chunks: Uint8Array[] = [];
			let total = 0;
			try {
				for (;;) {
					armPhaseTimer('socket');
					const { done, value } = await reader.read();
					if (done) break;
					total += value.byteLength;
					if (opts.maxBodySize != null && total > opts.maxBodySize) {
						await reader.cancel().catch(() => { /* noop */ });
						throw new Error(`maxSize exceeded (${total} > ${opts.maxBodySize}) on response`);
					}
					chunks.push(value);
				}
			} catch (e) {
				if (e instanceof Error && e.message.startsWith('maxSize exceeded')) throw e;
				throw normalizeError(e, signal);
			} finally {
				clearTimeout(phaseTimer);
			}

			const rawBody = Buffer.concat(chunks, total);
			return new HttpResponse(head.url, head.statusCode, head.statusMessage, head.headers, rawBody, redirectUrls);
		}
	} finally {
		clearTimeout(operationTimer);
		clearTimeout(phaseTimer);
		external?.removeEventListener('abort', onExternalAbort);
	}
}
