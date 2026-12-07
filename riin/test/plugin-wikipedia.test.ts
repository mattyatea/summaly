// nanasphere: wikipedia プラグインが記事でない URL を扱わないことのテスト
import { describe, expect, test } from 'vitest';
import { parseArticle, test as wikipediaTest } from '@/plugins/wikipedia.js';

describe('wikipedia plugin', () => {
	test.each([
		['https://ja.wikipedia.org/wiki/Misskey', { lang: 'ja', title: 'Misskey' }],
		['https://en.wikipedia.org/wiki/Fediverse', { lang: 'en', title: 'Fediverse' }],
		['https://ja.wikipedia.org/wiki/%E6%97%A5%E6%9C%AC', { lang: 'ja', title: '日本' }],
		['https://en.wikipedia.org/wiki/AT%26T', { lang: 'en', title: 'AT&T' }],
		['https://ja.m.wikipedia.org/wiki/Misskey', { lang: 'ja', title: 'Misskey' }],
	])('article: %s', (url, expected) => {
		expect(parseArticle(new URL(url))).toEqual(expected);
		expect(wikipediaTest(new URL(url))).toBe(true);
	});

	test.each([
		'https://www.wikipedia.org/',
		'https://ja.wikipedia.org/',
		'https://ja.wikipedia.org/wiki/',
		'https://ja.wikipedia.org/w/index.php?title=Misskey',
		'https://ja.wikipedia.org/wiki/%E0%A4%A',
		'https://example.com/wiki/Misskey',
	])('not an article: %s', (url) => {
		expect(parseArticle(new URL(url))).toBeNull();
		expect(wikipediaTest(new URL(url))).toBe(false);
	});
});
