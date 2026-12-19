import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';
import colors from 'tailwindcss/colors';

// The SINDIT logo and the home heading stay visible in dark mode (F18.2). The logo is dark navy
// on a transparent background; in dark mode `dark:invert dark:hue-rotate-180` turns it light blue
// and teal. The home heading is gradient text (large), so each part of it needs 3:1.

const SRC = join(__dirname, '..');
const files: string[] = [];
(function walk(dir: string) {
	for (const name of readdirSync(dir)) {
		const p = join(dir, name);
		if (statSync(p).isDirectory()) {
			if (name !== '__tests__') walk(p);
		} else if (name.endsWith('.svelte')) files.push(p);
	}
})(SRC);

type RGB = [number, number, number];
const rgbOf = (hex: string): RGB =>
	[0, 2, 4].map((i) => parseInt(hex.replace('#', '').slice(i, i + 2), 16)) as RGB;
function luminance(c: RGB) {
	const [r, g, b] = c.map((v) => {
		v /= 255;
		return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: RGB, b: RGB) {
	const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return (hi + 0.05) / (lo + 0.05);
}
const clamp = (v: number) => Math.min(255, Math.max(0, Math.round(v)));
// CSS `invert(1)`, then `hue-rotate(180deg)` (Filter Effects' matrix with cos = -1, sin = 0)
function darkLogo([r, g, b]: RGB): RGB {
	const [ir, ig, ib] = [255 - r, 255 - g, 255 - b];
	return [
		clamp(-0.574 * ir + 1.43 * ig + 0.144 * ib),
		clamp(0.426 * ir + 0.43 * ig + 0.144 * ib),
		clamp(0.426 * ir + 1.43 * ig - 0.856 * ib)
	];
}

const SLATE_50 = rgbOf(colors.slate[50]); // light page background
const SLATE_900 = rgbOf(colors.slate[900]); // dark page and header background
const WHITE: RGB = [255, 255, 255]; // light header background
// The logo's two colours, the most frequent opaque pixels of static/logo/*.png
const LOGO = { navy: rgbOf('#0c3a64'), teal: rgbOf('#126a84') };

const logoImgs = files.flatMap((f) =>
	[...readFileSync(f, 'utf8').matchAll(/<img\b[^>]*src="\/logo\/[^"]*"[^>]*>/g)].map((m) => ({
		file: f.slice(SRC.length + 1),
		tag: m[0]
	}))
);

describe('the logo in dark mode (F18.2)', () => {
	it('every logo image is inverted and hue-rotated in dark mode', () => {
		// The header, the home hero and the About page
		expect(logoImgs.map((i) => i.file).sort()).toEqual(
			['+layout.svelte', '+page.svelte', 'about/+page.svelte'].map((f) => join('routes', f)).sort()
		);
		for (const { file, tag } of logoImgs) {
			const cls = tag.match(/class="([^"]*)"/)?.[1].split(/\s+/) ?? [];
			expect(cls, file).toContain('dark:invert');
			expect(cls, file).toContain('dark:hue-rotate-180');
		}
	});

	it('its colours (and the tagline) reach 4.5:1 in both modes', () => {
		for (const [name, c] of Object.entries(LOGO)) {
			for (const bg of [WHITE, SLATE_50])
				expect(contrast(c, bg), `${name} light`).toBeGreaterThanOrEqual(4.5);
			expect(contrast(darkLogo(c), SLATE_900), `${name} dark`).toBeGreaterThanOrEqual(4.5);
		}
	});
});

describe('the home heading gradient (F18.2)', () => {
	const home = readFileSync(join(SRC, 'routes', '+page.svelte'), 'utf8');
	const cls = home.match(/<h1\s+class="([^"]*)"/)?.[1].split(/\s+/) ?? [];
	const stops = (variant: string) =>
		['from', 'via', 'to'].map((s) => {
			const t = cls.find((c) => c.startsWith(`${variant}${s}-`))!;
			const [hue, shade] = t.slice(`${variant}${s}-`.length).split('-');
			return rgbOf((colors as unknown as Record<string, Record<string, string>>)[hue][shade]);
		});
	// Every stop and 20 points between neighbouring stops (browsers interpolate in sRGB)
	function worst(points: RGB[], bg: RGB) {
		let min = Infinity;
		for (let i = 0; i < points.length - 1; i++)
			for (let k = 0; k <= 20; k++) {
				const t = k / 20;
				const c = points[i].map((v, j) => v + (points[i + 1][j] - v) * t) as RGB;
				min = Math.min(min, contrast(c, bg));
			}
		return min;
	}

	it('is gradient text with its own stops in dark mode', () => {
		expect(cls).toContain('bg-clip-text');
		expect(cls).toContain('text-transparent');
		for (const s of ['from', 'via', 'to'])
			expect(cls.some((c) => c.startsWith(`dark:${s}-`))).toBe(true);
	});

	it('reaches 3:1 (large text) everywhere in light and dark mode', () => {
		expect(worst(stops(''), SLATE_50)).toBeGreaterThanOrEqual(3);
		expect(worst(stops('dark:'), SLATE_900)).toBeGreaterThanOrEqual(3);
	});
});
