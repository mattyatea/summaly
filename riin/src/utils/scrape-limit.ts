/**
 * nanasphere: summaly() の中の要約（ページの取得・HTML の解析・プラグイン）を同時にいくつまで走らせるかの上限。
 *
 * 大きな HTML（GitHub の PR など、数 MB）は、解析すると 1 件で数十 MB を使う。
 * 2026-12-07 に全テナントを切り替えた直後、GitHub のページ約 30 件が同時に来て、メモリの上限（512Mi）で落ちた。
 * 上限を超えた分は順番を待つ（断らない）。キャッシュに当たった要求と、同じ URL を待っている要求（in-flight dedup）は待たない。
 *
 * 上限は環境変数 SUMMALY_MAX_CONCURRENT_SCRAPES（既定 6。0 なら抑えない）。
 */

export const DEFAULT_MAX_CONCURRENT_SCRAPES = 6;

export class Semaphore {
	private active = 0;
	private readonly waiters: Array<() => void> = [];

	constructor(private readonly max: number) {}

	async run<T>(fn: () => Promise<T>): Promise<T> {
		if (this.max <= 0) return await fn();
		if (this.active >= this.max) {
			await new Promise<void>(resolve => this.waiters.push(resolve));
		} else {
			this.active++;
		}
		try {
			return await fn();
		} finally {
			const next = this.waiters.shift();
			if (next != null) {
				// 枠をそのまま次に渡す（active は減らさない）
				next();
			} else {
				this.active--;
			}
		}
	}

	snapshot(): { active: number; waiting: number; max: number } {
		return { active: this.active, waiting: this.waiters.length, max: this.max };
	}
}

function maxFromEnv(): number {
	const raw = process.env.SUMMALY_MAX_CONCURRENT_SCRAPES;
	if (raw == null || raw === '') return DEFAULT_MAX_CONCURRENT_SCRAPES;
	const n = Number(raw);
	return Number.isInteger(n) && n >= 0 ? n : DEFAULT_MAX_CONCURRENT_SCRAPES;
}

let scrapeLimit: Semaphore | undefined;

export function getScrapeLimit(): Semaphore {
	scrapeLimit ??= new Semaphore(maxFromEnv());
	return scrapeLimit;
}
