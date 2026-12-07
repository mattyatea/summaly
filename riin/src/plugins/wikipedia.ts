import { get } from '@/utils/got.js';
import summary from '@/summary.js';
import { clip } from '@/utils/clip.js';
import { general, type GeneralScrapingOptions } from '@/general.js';

export const name = 'wikipedia';

/**
 * nanasphere: 記事の URL（`https://<言語>.wikipedia.org/wiki/<記事名>`）から言語と記事名を取る。
 * 取れない URL（`https://www.wikipedia.org/` のポータル、`/w/index.php?...`、`/wiki/` だけ など）は null。
 * 前は記事名が取れないと `titles=undefined` で API を引き、「Undefined」という記事の要約を返していた（2026-12-07 に見つけた）。
 */
export function parseArticle(url: URL): { lang: string; title: string } | null {
	const host = url.hostname.toLowerCase();
	if (!host.endsWith('.wikipedia.org')) return null;
	const lang = host.split('.')[0];
	if (lang === '' || lang === 'www' || lang === 'm') return null;
	const m = /^\/wiki\/([^/]+)$/.exec(url.pathname);
	if (m == null) return null;
	let title: string;
	try {
		title = decodeURIComponent(m[1]);
	} catch {
		return null;
	}
	if (title.trim() === '') return null;
	return { lang, title };
}

export function test(url: URL): boolean {
	if (!url.hostname) return false;
	return parseArticle(url) != null;
}

export async function summarize(url: URL, opts?: GeneralScrapingOptions): Promise<summary | null> {
	const article = parseArticle(url);
	if (article == null) return await general(url, opts);
	const { lang, title } = article;
	const endpoint = `https://${lang}.wikipedia.org/w/api.php?format=json&action=query&prop=extracts&exintro=&explaintext=&titles=${encodeURIComponent(title)}`;

	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	let body = await get(endpoint) as any;
	body = JSON.parse(body);

	if (!('query' in body) || !('pages' in body.query)) {
		throw new Error('fetch failed');
	}

	const info = body.query.pages[Object.keys(body.query.pages)[0]];

	// nanasphere: 記事が無いとき（API が missing を返す）は、ページそのものを汎用の処理で読む
	if (info == null || 'missing' in info || 'invalid' in info) {
		return await general(url, opts);
	}

	return {
		title: info.title,
		icon: 'https://wikipedia.org/static/favicon/wikipedia.ico',
		description: clip(info.extract, 300),
		thumbnail: `https://wikipedia.org/static/images/project-logos/${lang}wiki.png`,
		thumbnailStyle: 'summary',
		player: {
			url: null,
			width: null,
			height: null,
			allow: [],
		},
		sitename: 'Wikipedia',
		activityPub: null,
		fediverseCreator: null,
	};
}
