// nanasphere: utils/proxy-budget.ts のテスト
import { describe, expect, test } from 'vitest';
import { ProxyBudget } from '@/utils/proxy-budget.js';

describe('ProxyBudget', () => {
	test('stops at the daily limit and resets on the next UTC day', () => {
		let now = new Date('2026-12-07T23:59:58Z');
		const budget = new ProxyBudget(2, () => now);
		expect(budget.take()).toBe(true);
		expect(budget.take()).toBe(true);
		expect(budget.take()).toBe(false);
		expect(budget.snapshot()).toEqual({ day: '2026-12-07', used: 2, limit: 2 });

		now = new Date('2026-12-08T00:00:01Z');
		expect(budget.take()).toBe(true);
		expect(budget.snapshot()).toEqual({ day: '2026-12-08', used: 1, limit: 2 });
	});

	test('0 means no limit', () => {
		const budget = new ProxyBudget(0);
		for (let i = 0; i < 100; i++) expect(budget.take()).toBe(true);
	});
});
