// nanasphere: utils/scrape-limit.ts のテスト
import { describe, expect, test } from 'vitest';
import { Semaphore } from '@/utils/scrape-limit.js';

describe('Semaphore', () => {
	test('runs at most max tasks at once and runs all of them', async () => {
		const sem = new Semaphore(2);
		let running = 0;
		let peak = 0;
		const task = async (i: number) => {
			running++;
			peak = Math.max(peak, running);
			await new Promise(r => setTimeout(r, 10));
			running--;
			return i;
		};
		const results = await Promise.all([1, 2, 3, 4, 5].map(i => sem.run(() => task(i))));
		expect(results).toEqual([1, 2, 3, 4, 5]);
		expect(peak).toBe(2);
		expect(sem.snapshot()).toEqual({ active: 0, waiting: 0, max: 2 });
	});

	test('releases the slot when the task throws', async () => {
		const sem = new Semaphore(1);
		await expect(sem.run(async () => { throw new Error('x'); })).rejects.toThrow('x');
		expect(await sem.run(async () => 'ok')).toBe('ok');
		expect(sem.snapshot().active).toBe(0);
	});

	test('0 means no limit', async () => {
		const sem = new Semaphore(0);
		let running = 0;
		let peak = 0;
		await Promise.all([1, 2, 3].map(() => sem.run(async () => {
			running++;
			peak = Math.max(peak, running);
			await new Promise(r => setTimeout(r, 5));
			running--;
		})));
		expect(peak).toBe(3);
	});
});
