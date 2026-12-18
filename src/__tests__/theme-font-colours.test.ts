import { describe, it, expect } from 'vitest';
import { TheTheme } from '../theme';

// The theme's text colours are the right way round (F17.8): Skeleton uses
// `--theme-font-color-base` for text in light mode and `--theme-font-color-dark` in dark mode.
// Text that has no colour of its own (the 404 page, confirmation dialogs) inherits them, so each
// must reach 4.5:1 (WCAG AA) on the backgrounds it is shown on in its mode.

const props = TheTheme.properties as Record<string, string>;
const rgb = (name: string) => props[name].split(' ').map(Number);

function luminance([r, g, b]: number[]) {
	const [lr, lg, lb] = [r, g, b].map((v) => {
		v /= 255;
		return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
}
function contrast(a: number[], b: number[]) {
	const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return (hi + 0.05) / (lo + 0.05);
}

const WHITE = [255, 255, 255]; // the layout's light background (bg-white)
const SLATE_900 = [15, 23, 42]; // the layout's dark background (dark:bg-slate-900)

describe('theme text colours', () => {
	it('are readable on the light backgrounds in light mode', () => {
		const text = rgb('--theme-font-color-base');
		for (const bg of [WHITE, rgb('--color-surface-50'), rgb('--color-surface-100')]) {
			expect(contrast(text, bg)).toBeGreaterThanOrEqual(4.5);
		}
	});

	it('are readable on the dark backgrounds in dark mode', () => {
		const text = rgb('--theme-font-color-dark');
		for (const bg of [SLATE_900, rgb('--color-surface-900'), rgb('--color-surface-800')]) {
			expect(contrast(text, bg)).toBeGreaterThanOrEqual(4.5);
		}
	});
});
