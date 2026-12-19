import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';
import { inflateSync } from 'zlib';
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

// A logo file's pixels as RGBA (8-bit RGBA PNG, not interlaced, as both are)
function logoPixels(file: string): Uint8Array {
	const d = readFileSync(join(SRC, '..', 'static', 'logo', file));
	let i = 8;
	let w = 0;
	let h = 0;
	const idat: Uint8Array[] = [];
	while (i < d.length) {
		const n = d.readUInt32BE(i);
		const type = d.toString('latin1', i + 4, i + 8);
		const body = d.subarray(i + 8, i + 8 + n);
		if (type === 'IHDR') {
			[w, h] = [body.readUInt32BE(0), body.readUInt32BE(4)];
			expect([body[8], body[9], body[12]]).toEqual([8, 6, 0]);
		}
		if (type === 'IDAT') idat.push(Uint8Array.from(body));
		i += 12 + n;
	}
	const raw = inflateSync(Uint8Array.from(Buffer.concat(idat)));
	const stride = w * 4;
	const pixels = new Uint8Array(stride * h);
	let prev = new Uint8Array(stride);
	for (let y = 0; y < h; y++) {
		const filter = raw[y * (stride + 1)];
		const line = Uint8Array.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
		for (let x = 0; x < stride; x++) {
			const a = x >= 4 ? line[x - 4] : 0;
			const b = prev[x];
			const c = x >= 4 ? prev[x - 4] : 0;
			let p = 0;
			if (filter === 1) p = a;
			else if (filter === 2) p = b;
			else if (filter === 3) p = (a + b) >> 1;
			else if (filter === 4) {
				const e = a + b - c;
				const [pa, pb, pc] = [Math.abs(e - a), Math.abs(e - b), Math.abs(e - c)];
				p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
			}
			line[x] = (line[x] + p) & 255;
		}
		pixels.set(line, y * stride);
		prev = line;
	}
	return pixels;
}

// The frequent colours of opaque RGBA pixels: they are grouped in steps of 8 (anti-aliasing
// spreads one colour over close values), and each group with at least `minShare` of the opaque
// pixels gives the real colours of its pixels, which are measured, not the group's (F18.10)
function frequentColours(
	pixels: Uint8Array,
	minShare: number
): { group: string; colours: RGB[] }[] {
	const groups = new Map<string, { n: number; colours: Map<string, RGB> }>();
	let opaque = 0;
	for (let x = 0; x < pixels.length; x += 4) {
		if (pixels[x + 3] < 250) continue;
		opaque++;
		const colour = [pixels[x], pixels[x + 1], pixels[x + 2]] as RGB;
		const key = colour.map((v) => v & ~7).join(',');
		const group = groups.get(key) ?? { n: 0, colours: new Map<string, RGB>() };
		group.n++;
		group.colours.set(colour.join(','), colour);
		groups.set(key, group);
	}
	return [...groups]
		.filter(([, g]) => g.n / opaque >= minShare)
		.map(([group, g]) => ({ group, colours: [...g.colours.values()] }));
}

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

	it("the logo files' colours (also the tagline's) reach 4.5:1 in both modes", () => {
		const files = readdirSync(join(SRC, '..', 'static', 'logo')).filter((f) => f.endsWith('.png'));
		expect(files.length).toBeGreaterThan(0);
		for (const file of files) {
			// Every colour of at least 0.5 % of the opaque pixels: the shapes, the name, the tagline
			const main = frequentColours(logoPixels(file), 0.005);
			expect(main.length, file).toBeGreaterThan(1);
			for (const colour of main.flatMap((g) => g.colours)) {
				const at = `${file} rgb(${colour})`;
				for (const bg of [WHITE, SLATE_50])
					expect(contrast(colour, bg), `${at} light`).toBeGreaterThanOrEqual(4.5);
				expect(contrast(darkLogo(colour), SLATE_900), `${at} dark`).toBeGreaterThanOrEqual(4.5);
			}
		}
	});
});

describe('the measured logo colours (F18.10)', () => {
	// A grey just below 4.5:1 on white; its group (rgb(112,112,112)) would reach it
	const grey: RGB = [119, 119, 119];
	const image = (colours: RGB[]) => Uint8Array.from(colours.flatMap((c) => [...c, 255]));

	it("are the pixels' real values, not their group's", () => {
		expect(contrast(grey, WHITE)).toBeLessThan(4.5);
		expect(contrast([112, 112, 112], WHITE)).toBeGreaterThanOrEqual(4.5);
		const colours = frequentColours(image(Array(1000).fill(grey)), 0.005).flatMap((g) => g.colours);
		expect(colours).toEqual([grey]);
	});

	it('include every real value of a frequent group, also rare ones', () => {
		const pixels = image([...Array(995).fill([112, 112, 112]), ...Array(5).fill([119, 119, 119])]);
		const colours = frequentColours(pixels, 0.005).flatMap((g) => g.colours);
		expect(colours).toContainEqual(grey);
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
