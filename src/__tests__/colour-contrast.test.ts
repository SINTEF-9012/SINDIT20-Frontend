import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';
import colors from 'tailwindcss/colors';
import { TheTheme } from '../theme';

// Coloured buttons, badges and small labels reach WCAG AA contrast in light and dark mode (F18.1):
// 4.5:1 for normal text, 3:1 for large text. The colours are read from the components' Tailwind
// classes and CSS, so a class that falls below the threshold again fails here.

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
const source = (rel: string) => readFileSync(join(SRC, rel), 'utf8');
const rel = (p: string) => p.slice(SRC.length + 1);

function rgbOf(hex: string) {
	const h = hex.replace('#', '');
	return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
}
function luminance([r, g, b]: number[]) {
	const [lr, lg, lb] = [r, g, b].map((v) => {
		v /= 255;
		return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
}
function contrast(a: string, b: string) {
	const [hi, lo] = [luminance(rgbOf(a)), luminance(rgbOf(b))].sort((x, y) => y - x);
	return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
}

const palette = colors as unknown as Record<string, Record<string, string> | string>;
// `amber-700` -> '#b45309'; `white` -> '#ffffff'; undefined for anything else (alpha, arbitrary values)
function tw(name: string): string | undefined {
	if (name === 'white') return '#ffffff';
	if (name === 'black') return '#000000';
	const m = name.match(/^([a-z]+)-(\d{2,3})$/);
	const shades = m && palette[m[1]];
	return shades && typeof shades === 'object' ? shades[m[2]] : undefined;
}

type Token = { variants: string[]; utility: string };
const tokens = (cls: string): Token[] =>
	cls
		.split(/\s+/)
		.filter(Boolean)
		.map((t) => {
			const parts = t.split(':');
			return { variants: parts.slice(0, -1), utility: parts[parts.length - 1] };
		});

// Every static class attribute in the components
const classAttrs = files.flatMap((f) =>
	[...readFileSync(f, 'utf8').matchAll(/class="([^"{}]*)"/g)].map((m) => ({
		file: rel(f),
		cls: m[1]
	}))
);

const WHITE = '#ffffff';
const SLATE_50 = colors.slate[50]; // light page background
const SLATE_800 = colors.slate[800]; // dark cards, dialogs and panels
const SLATE_900 = colors.slate[900]; // dark page background

describe('colour contrast (F18.1)', () => {
	it('white text on coloured buttons reaches 4.5:1 on every gradient stop, hovered or not', () => {
		const low: string[] = [];
		for (const { file, cls } of classAttrs) {
			const t = tokens(cls);
			if (!t.some((x) => x.variants.length === 0 && x.utility === 'text-white')) continue;
			for (const x of t) {
				if (!x.variants.every((v) => v === 'hover')) continue;
				const m = x.utility.match(/^(?:bg|from|via|to)-([a-z]+-\d{2,3})$/);
				const bg = m && tw(m[1]);
				if (!bg) continue;
				const r = contrast(WHITE, bg);
				if (r < 4.5) low.push(`${file}: white on ${[...x.variants, x.utility].join(':')} = ${r}:1`);
			}
		}
		expect(low).toEqual([]);
	});

	it("Skeleton's filled buttons reach 4.5:1 with the theme's colours", () => {
		const props = TheTheme.properties as Record<string, string>;
		const hex = (name: string) =>
			'#' +
			props[name]
				.split(' ')
				.map((v) => Number(v).toString(16).padStart(2, '0'))
				.join('');
		const low: string[] = [];
		for (const { file, cls } of classAttrs) {
			for (const m of cls.matchAll(
				/(?:^|\s)variant-filled-(primary|secondary|tertiary|success|warning|error)\b/g
			)) {
				const r = contrast(hex(`--on-${m[1]}`), hex(`--color-${m[1]}-500`));
				if (r < 4.5) low.push(`${file}: variant-filled-${m[1]} = ${r}:1`);
			}
		}
		expect(low).toEqual([]);
	});

	it('badges (a text and a background colour together) reach 4.5:1 in light and dark mode', () => {
		const low: string[] = [];
		for (const { file, cls } of classAttrs) {
			const t = tokens(cls);
			for (const mode of [[], ['dark']]) {
				const pick = (prefix: string) => {
					const x = t.find(
						(y) => y.variants.join(':') === mode.join(':') && y.utility.startsWith(prefix)
					);
					return x ? tw(x.utility.slice(prefix.length)) : undefined;
				};
				const fg = pick('text-');
				const bg = pick('bg-');
				if (!fg || !bg) continue;
				const r = contrast(fg, bg);
				if (r < 4.5) low.push(`${file}: ${mode.length ? 'dark ' : ''}${fg} on ${bg} = ${r}:1`);
			}
		}
		expect(low).toEqual([]);
	});

	it('gradient page headings reach 3:1 (large text) at every stop in light and dark mode', () => {
		const low: string[] = [];
		for (const { file, cls } of classAttrs) {
			// The home page's hero heading is F18.2
			if (file === join('routes', '+page.svelte')) continue;
			const t = tokens(cls);
			if (!t.some((x) => x.utility === 'bg-clip-text')) continue;
			for (const x of t) {
				const m = x.variants.length === 0 && x.utility.match(/^(?:from|via|to)-([a-z]+-\d{2,3})$/);
				const stop = m && tw(m[1]);
				if (!stop) continue;
				for (const bg of [SLATE_50, SLATE_900]) {
					const r = contrast(stop, bg);
					if (r < 3) low.push(`${file}: ${x.utility} on ${bg} = ${r}:1`);
				}
			}
		}
		expect(low).toEqual([]);
	});

	it('required-field markers and the hints next to form labels reach 4.5:1', () => {
		const low: string[] = [];
		for (const f of files) {
			const text = readFileSync(f, 'utf8');
			const marks = [
				...text.matchAll(/<span class="([^"]*)">\*<\/span>/g),
				...text.matchAll(/<span\s+class="([^"]*)"\s*>\((?:optional|vault secret key)[^)]*\)/g),
				...text.matchAll(/<p(?: id="[^"]*")? class="(mt-1 text-xs [^"]*)"/g)
			];
			for (const m of marks) {
				const t = tokens(m[1]);
				const colour = (dark: boolean) => {
					const x =
						(dark &&
							t.find((y) => y.variants.join(':') === 'dark' && y.utility.startsWith('text-'))) ||
						t.find((y) => y.variants.length === 0 && /^text-[a-z]+-\d/.test(y.utility));
					return x ? tw(x.utility.slice(5)) : undefined;
				};
				for (const [dark, bg] of [
					[false, WHITE],
					[true, SLATE_800]
				] as const) {
					const fg = colour(dark);
					if (!fg) continue;
					const r = contrast(fg, bg);
					if (r < 4.5)
						low.push(`${rel(f)}: "${m[0].slice(0, 60)}" ${dark ? 'dark' : 'light'} ${r}:1`);
				}
			}
		}
		expect(low).toEqual([]);
	});

	it("the About page's backend status reaches 4.5:1 on its card", () => {
		const m = source(join('routes', 'about', '+page.svelte')).match(/class="([^"]*)">Online</);
		expect(m).not.toBeNull();
		const t = tokens(m![1]);
		const light = t.find((x) => x.variants.length === 0 && x.utility.startsWith('text-'))!;
		const dark = t.find((x) => x.variants.join(':') === 'dark' && x.utility.startsWith('text-'))!;
		expect(contrast(tw(light.utility.slice(5))!, WHITE)).toBeGreaterThanOrEqual(4.5);
		expect(contrast(tw(dark.utility.slice(5))!, SLATE_800)).toBeGreaterThanOrEqual(4.5);
	});

	// A rule's own colour and background in a component's <style>
	const rule = (css: string, selector: string) => {
		const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
		const body = css.match(new RegExp(`\\n\\t${esc} \\{([^}]*)\\}`))?.[1] ?? '';
		return {
			color: body.match(/\bcolor: (#[0-9a-f]{6})/i)?.[1],
			background: body.match(/\bbackground: (#[0-9a-f]{6})/i)?.[1]
		};
	};

	it("the canvas toolbar's zoom level and Layout label reach 4.5:1", () => {
		const css = source(join('routes', 'canvas', '+page.svelte'));
		const zoom = rule(css, '.zoom-display');
		const zoomDark = rule(css, ':global(.dark) .zoom-display');
		expect(contrast(zoom.color!, zoom.background!)).toBeGreaterThanOrEqual(4.5);
		expect(contrast(zoomDark.color!, zoomDark.background!)).toBeGreaterThanOrEqual(4.5);
		// The Layout label sits on the dark toolbar (slate-700) in dark mode, on white in light mode
		expect(contrast(rule(css, '.layout-label').color!, WHITE)).toBeGreaterThanOrEqual(4.5);
		expect(
			contrast(rule(css, ':global(.dark) .layout-label').color!, colors.slate[700])
		).toBeGreaterThanOrEqual(4.5);
	});

	it("the canvas side panel's required-field markers reach 4.5:1 on the panel", () => {
		const css = source(join('routes', 'canvas', 'RightPanel.svelte'));
		expect(contrast(rule(css, '.required').color!, WHITE)).toBeGreaterThanOrEqual(4.5);
		expect(
			contrast(rule(css, ':global(.dark) .required').color!, SLATE_800)
		).toBeGreaterThanOrEqual(4.5);
	});

	it("the JSON editor's menu, brackets, tags, gutter and table headers reach 4.5:1", () => {
		const css = source(join('routes', 'canvas', '+page.svelte'));
		const vars = (selector: string) => {
			const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
			const body = css.match(new RegExp(`\\n\\t${esc} \\{([^}]*)\\}`))?.[1] ?? '';
			return Object.fromEntries(
				[...body.matchAll(/(--jse-[a-z-]+): (#[0-9a-f]{6})/gi)].map((m) => [m[1], m[2]])
			) as Record<string, string>;
		};
		const light = vars('.json-editor-container');
		const dark = vars('.json-editor.jse-theme-dark');
		// Backgrounds from svelte-jsoneditor's light and dark themes
		const pairs: [string, string | undefined, string][] = [
			['menu', light['--jse-theme-color'], WHITE],
			['brackets', light['--jse-delimiter-color'], WHITE],
			['tags', light['--jse-tag-color'], light['--jse-tag-background']],
			['gutter', light['--jse-panel-color-readonly'], '#dddddd'],
			['table headers', light['--jse-text-readonly'], '#f5f5f5'],
			['dark tags', dark['--jse-tag-color'], '#444444'],
			['dark gutter', dark['--jse-panel-color-readonly'], '#3f3f3f'],
			['dark table headers', dark['--jse-text-readonly'], '#333333']
		];
		for (const [name, fg, bg] of pairs) {
			expect(fg, name).toBeDefined();
			expect(contrast(fg!, bg), name).toBeGreaterThanOrEqual(4.5);
		}
	});
});
