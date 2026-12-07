/**
 * nanasphere: Workers の proxy の経路を、1 日（UTC の日付）あたりの回数で抑える。
 *
 * Workers の Free プランの上限（1 日 10 万リクエスト）はアカウント全体で共有していて、ほかの Worker も使う。
 * 公開している summaly が大量に呼ばれても、proxy の経路だけを止め、ほかの Worker の分を食べないようにする。
 * 上限に達したら proxy の経路は「使えない経路」（gate failed）として扱い、ほかの経路は続ける。
 * Cloudflare の日ごとの上限は 00:00 UTC に戻るので、こちらも UTC の日付で数え直す。
 *
 * 上限は環境変数 SUMMALY_PROXY_DAILY_LIMIT（既定 5000。0 なら止めない）。
 */

export const DEFAULT_PROXY_DAILY_LIMIT = 5000;

export class ProxyBudget {
	private day = '';
	private used = 0;

	constructor(
		private readonly limit: number,
		private readonly now: () => Date = () => new Date(),
	) {}

	/** 1 回分を使えたら true。上限に達していたら false。 */
	take(): boolean {
		if (this.limit <= 0) return true;
		const today = this.now().toISOString().slice(0, 10);
		if (today !== this.day) {
			this.day = today;
			this.used = 0;
		}
		if (this.used >= this.limit) return false;
		this.used++;
		return true;
	}

	snapshot(): { day: string; used: number; limit: number } {
		return { day: this.day, used: this.used, limit: this.limit };
	}
}

function limitFromEnv(): number {
	const raw = process.env.SUMMALY_PROXY_DAILY_LIMIT;
	if (raw == null || raw === '') return DEFAULT_PROXY_DAILY_LIMIT;
	const n = Number(raw);
	return Number.isInteger(n) && n >= 0 ? n : DEFAULT_PROXY_DAILY_LIMIT;
}

let budget: ProxyBudget | undefined;

export function getProxyBudget(): ProxyBudget {
	budget ??= new ProxyBudget(limitFromEnv());
	return budget;
}

/** テスト用 */
export function setProxyBudget(b: ProxyBudget | undefined): void {
	budget = b;
}
