// nanasphere: encoding.ts の UTF-8 の近道のテスト
import { describe, expect, test } from 'vitest';
import * as iconv from 'iconv-lite';
import { detectEncoding, isPlainUtf8, toUtf8 } from '@/utils/encoding.js';

const html = (s: string) => `<html><head><title>${s}</title></head><body>${s.repeat(50)}</body></html>`;

describe('UTF-8 fast path', () => {
	test('valid UTF-8 Japanese is utf-8', () => {
		const buf = Buffer.from(html('日本語のページです。'), 'utf8');
		expect(isPlainUtf8(buf)).toBe(true);
		expect(detectEncoding(buf)).toBe('utf-8');
	});

	test('Shift_JIS is not taken as UTF-8', () => {
		const buf = iconv.encode(html('日本語のページです。'), 'cp932');
		expect(isPlainUtf8(buf)).toBe(false);
		const enc = detectEncoding(buf);
		expect(toUtf8(buf, enc)).toContain('日本語のページです。');
	});

	test('EUC-JP is not taken as UTF-8', () => {
		const buf = iconv.encode(html('日本語のページです。'), 'euc-jp');
		expect(isPlainUtf8(buf)).toBe(false);
		const enc = detectEncoding(buf);
		expect(toUtf8(buf, enc)).toContain('日本語のページです。');
	});

	test('ISO-2022-JP (7 bit with ESC) is not taken as UTF-8', () => {
		// 「日本」を ISO-2022-JP で書いたもの
		const jis = Buffer.concat([
			Buffer.from('<html><head><meta charset="iso-2022-jp"><title>'),
			Buffer.from([0x1b, 0x24, 0x42, 0x46, 0x7c, 0x4b, 0x5c, 0x1b, 0x28, 0x42]),
			Buffer.from('</title></head></html>'),
		]);
		expect(isPlainUtf8(jis)).toBe(false);
		expect(toUtf8(jis, detectEncoding(jis))).toContain('日本');
	});

	test('ASCII only is utf-8', () => {
		expect(detectEncoding(Buffer.from(html('hello')))).toBe('utf-8');
	});
});
