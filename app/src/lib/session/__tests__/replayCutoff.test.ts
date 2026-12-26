import { describe, expect, it } from 'vitest';
import { replayCutoff } from '../replayCutoff';

const visual = [1_200, 1_500, 3_200].map((timestamp) => ({ type: 3, timestamp, data: {} }));

describe('replayCutoff', () => {
	it('conta o tempo do player a partir do primeiro evento visual', () => {
		expect(replayCutoff(visual, 0)).toBe(1_200);
		expect(replayCutoff(visual, 800)).toBe(2_000);
	});

	it('não corta nada quando a reprodução chega ao fim', () => {
		expect(replayCutoff(visual, 2_000)).toBe(Number.POSITIVE_INFINITY);
		expect(replayCutoff(visual, 2_016)).toBe(Number.POSITIVE_INFINITY);
	});

	it('não corta nada em sessão sem captura visual reproduzível', () => {
		expect(replayCutoff(undefined, 0)).toBe(Number.POSITIVE_INFINITY);
		expect(replayCutoff(visual.slice(0, 1), 0)).toBe(Number.POSITIVE_INFINITY);
	});
});
