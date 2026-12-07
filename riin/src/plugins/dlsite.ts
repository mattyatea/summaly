import type Summary from '@/summary.js';
import type { EmbedRenderResult } from '@/iplugin.js';
import { parseGeneral, type GeneralScrapingOptions } from '@/general.js';
import { scpaping } from '@/utils/got.js';
import { StatusError } from '@/utils/status-error.js';
import { applyNsfwCardSuppression } from '@/utils/nsfw-card-suppress.js';
import { composeNsfwEmbedHtml } from '@/utils/nsfw-embed-html.js';

export const name = 'dlsite';

const SAFE_PATH_PATTERN = /^\/(home|comic|soft|app|ai)\//;

export function test(url: URL): boolean {
	return url.hostname === 'www.dlsite.com';
}

/**
 * dlsite は `/announce/` (販売前ページ) と `/work/` (販売中ページ) で同じ作品を扱う。
 * 一方で 404 が返ったら他方を試すと取得できることがある。
 *
 * 無限ループ防止のため、すでに alternate を試した場合は再試行しない。
 *
 * **NSFW 二層構造** (phase15.6): `/announce/` / `/work/` / `/maniax/` 等のパスは sensitive=true となり、
 * `applyNsfwCardSuppression` が card preview を抑制 + embed iframe (`renderEmbed`) でフル表示する経路に
 * 切り替わる。`/comic/` 等のセーフパス (商業向け一般作品) は sensitive=false のまま素通しで、
 * 通常の OGP プレビューが出る (既存挙動と同じ)。
 */
export async function summarize(url: URL, opts?: GeneralScrapingOptions): Promise<Summary | null> {
	const summary = await summarizeRaw(url, opts);
	if (summary == null) return null;
	return applyNsfwCardSuppression(summary, url, opts?._embedBaseUrl);
}

/**
 * 抑制前の生 summary を取得する pure な内部ヘルパー (phase15.6)。
 * `summarize` (card 抑制版) と `renderEmbed` (フル表示版) から共有される。
 */
async function summarizeRaw(url: URL, opts?: GeneralScrapingOptions): Promise<Summary | null> {
	const result = await tryFetch(url, opts, false);
	if (result == null) return null;

	// 結果 URL のパスが「セーフカテゴリ (home/comic/soft/app/ai)」のどれにも該当しないなら sensitive
	if (!SAFE_PATH_PATTERN.test(result.usedUrl.pathname)) {
		result.summary.sensitive = true;
	}
	return result.summary;
}

export async function renderEmbed(url: URL, opts?: GeneralScrapingOptions): Promise<EmbedRenderResult> {
	const summary = await summarizeRaw(url, opts);
	if (!summary) {
		throw new Error('dlsite renderEmbed: general() returned null');
	}
	const html = composeNsfwEmbedHtml({
		title: summary.title ?? '',
		description: summary.description ?? '',
		thumbnail: summary.thumbnail,
		sitename: summary.sitename ?? 'DLsite',
	});
	return { body: html, width: 3, height: 2 };
}

async function tryFetch(
	url: URL,
	opts: GeneralScrapingOptions | undefined,
	alreadySwapped: boolean,
): Promise<{ summary: Summary; usedUrl: URL } | null> {
	try {
		// nanasphere: リダイレクトした後の URL で判定する。
		// `/home/work/...`（全年齢）で開いても、成人向けの作品は `/maniax/work/...` へ 301 で飛ぶ。
		// 前は最初の URL のパスで判定していて、成人向けの作品が sensitive にならず画像も出ていた（2026-12-07 に見つけた）。
		const lang = opts?.lang != null && /^[\w-]+(\s*,\s*[\w-]+)*$/.test(opts.lang) ? opts.lang : undefined;
		const res = await scpaping(url.href, { ...opts, lang, followRedirects: undefined });
		const summary = await parseGeneral(url, res);
		if (summary == null) return null;
		let usedUrl = url;
		try {
			if (res.response.url) usedUrl = new URL(res.response.url);
		} catch { /* 最初の URL のまま */ }
		return { summary, usedUrl };
	} catch (e) {
		if (alreadySwapped) throw e;
		if (!(e instanceof StatusError) || e.statusCode !== 404) throw e;

		const swapped = swapAnnounceWork(url);
		if (swapped == null) throw e;

		return tryFetch(swapped, opts, true);
	}
}

/** テスト用 */
export const _tryFetchForTest = tryFetch;

function swapAnnounceWork(url: URL): URL | null {
	if (url.pathname.includes('/announce/')) {
		const next = new URL(url.href);
		next.pathname = url.pathname.replace('/announce/', '/work/');
		return next;
	}
	if (url.pathname.includes('/work/')) {
		const next = new URL(url.href);
		next.pathname = url.pathname.replace('/work/', '/announce/');
		return next;
	}
	return null;
}
