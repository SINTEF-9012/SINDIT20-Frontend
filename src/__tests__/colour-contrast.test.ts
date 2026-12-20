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
// Unrounded, so 4.499:1 fails; `fmt` rounds for messages only
function contrast(a: string, b: string) {
	const [hi, lo] = [luminance(rgbOf(a)), luminance(rgbOf(b))].sort((x, y) => y - x);
	return (hi + 0.05) / (lo + 0.05);
}
const fmt = (r: number) => r.toFixed(2);
// Skeleton's `.btn:hover` brightens the button by 15 %
function brighten(hex: string, k = 1.15) {
	return (
		'#' +
		rgbOf(hex)
			.map((v) =>
				Math.min(255, Math.round(v * k))
					.toString(16)
					.padStart(2, '0')
			)
			.join('')
	);
}

const palette = colors as unknown as Record<string, Record<string, string> | string>;
const themeProps = TheTheme.properties as Record<string, string>;
const themeHex = (name: string) =>
	'#' +
	themeProps[name]
		.split(' ')
		.map((v) => Number(v).toString(16).padStart(2, '0'))
		.join('');
// `amber-700` -> '#b45309'; `primary-700` -> the theme's colour; `white` -> '#ffffff';
// undefined for anything else (sizes, alpha, arbitrary values)
function tw(name: string): string | undefined {
	if (name === 'white') return '#ffffff';
	if (name === 'black') return '#000000';
	const m = name.match(/^([a-z]+)-(\d{2,3})$/);
	if (!m) return undefined;
	if (themeProps[`--color-${m[1]}-${m[2]}`]) return themeHex(`--color-${m[1]}-${m[2]}`);
	const shades = palette[m[1]];
	return shades && typeof shades === 'object' ? shades[m[2]] : undefined;
}
// The colour of the first utility with this prefix and exactly these variants that names a colour
function colourOf(t: Token[], prefix: string, variants: string[]) {
	for (const y of t) {
		if (y.variants.join(':') !== variants.join(':') || !y.utility.startsWith(prefix)) continue;
		const c = tw(y.utility.slice(prefix.length));
		if (c) return c;
	}
	return undefined;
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
		const checked = new Set<string>();
		for (const { file, cls } of classAttrs) {
			const t = tokens(cls);
			if (!t.some((x) => x.variants.length === 0 && x.utility === 'text-white')) continue;
			const skeletonBtn = t.some((x) => x.variants.length === 0 && x.utility === 'btn');
			for (const x of t) {
				if (!x.variants.every((v) => v === 'hover')) continue;
				const m = x.utility.match(/^(?:bg|from|via|to)-([a-z]+-\d{2,3})$/);
				const bg = m && tw(m[1]);
				if (!bg) continue;
				checked.add(file);
				const shown = skeletonBtn && x.variants.length === 0 ? [bg, brighten(bg)] : [bg];
				for (const c of shown) {
					const r = contrast(WHITE, c);
					if (r < 4.5)
						low.push(
							`${file}: white on ${[...x.variants, x.utility].join(':')} (${c}) = ${fmt(r)}:1`
						);
				}
			}
		}
		expect(low).toEqual([]);
		// The buttons F18.1 found are among those checked
		for (const f of ['+layout.svelte', 'vault', 'connections', 'dataspaces', 'workspaces'].map(
			(n) => (n.endsWith('.svelte') ? join('routes', n) : join('routes', n, '+page.svelte'))
		))
			expect([...checked]).toContain(f);
		for (const f of [
			'create-new-connection',
			'create-new-dataspace',
			'update-connection',
			'update-dataspace',
			'publish-to-dataspace'
		])
			expect([...checked]).toContain(join('lib', 'modals', `${f}.svelte`));
	});

	it('Sign In and Log Out reach 4.5:1 at rest and hovered', () => {
		const layout = source(join('routes', '+layout.svelte'));
		const signIn = layout.match(/<button\s+class="([^"]*)"\s+type="submit"/)?.[1];
		const logOut = layout.match(/<button class="([^"]*)" on:click=\{handleLogout\}>Log Out/)?.[1];
		for (const cls of [signIn, logOut]) {
			expect(cls).toBeDefined();
			const t = tokens(cls!);
			const bg = colourOf(t, 'bg-', []);
			expect(bg, cls).toBeDefined();
			expect(colourOf(t, 'text-', [])).toBe(WHITE);
			expect(contrast(WHITE, bg!)).toBeGreaterThanOrEqual(4.5);
			expect(contrast(WHITE, brighten(bg!))).toBeGreaterThanOrEqual(4.5);
		}
	});

	it("Skeleton's filled buttons reach 4.5:1 with the theme's colours", () => {
		const hex = themeHex;
		const low: string[] = [];
		for (const { file, cls } of classAttrs) {
			for (const m of cls.matchAll(
				/(?:^|\s)variant-filled-(primary|secondary|tertiary|success|warning|error)\b/g
			)) {
				const r = contrast(hex(`--on-${m[1]}`), hex(`--color-${m[1]}-500`));
				if (r < 4.5) low.push(`${file}: variant-filled-${m[1]} = ${fmt(r)}:1`);
			}
		}
		expect(low).toEqual([]);
	});

	it('badges (a text and a background colour together) reach 4.5:1 in light and dark mode', () => {
		const low: string[] = [];
		for (const { file, cls } of classAttrs) {
			const t = tokens(cls);
			for (const mode of [[], ['dark']]) {
				const fg = colourOf(t, 'text-', mode);
				const bg = colourOf(t, 'bg-', mode);
				if (!fg || !bg) continue;
				const r = contrast(fg, bg);
				if (r < 4.5) low.push(`${file}: ${mode.length ? 'dark ' : ''}${fg} on ${bg} = ${fmt(r)}:1`);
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
					if (r < 3) low.push(`${file}: ${x.utility} on ${bg} = ${fmt(r)}:1`);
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
						low.push(`${rel(f)}: "${m[0].slice(0, 60)}" ${dark ? 'dark' : 'light'} ${fmt(r)}:1`);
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
		// Hovered and focused menu buttons: white on the highlight colour
		expect(contrast(WHITE, light['--jse-theme-color-highlight'])).toBeGreaterThanOrEqual(4.5);
		expect(contrast(WHITE, dark['--jse-theme-color-highlight'])).toBeGreaterThanOrEqual(4.5);
		// Backgrounds from svelte-jsoneditor's light and dark themes
		const pairs: [string, string | undefined, string][] = [
			['menu', light['--jse-theme-color'], WHITE],
			['brackets', light['--jse-delimiter-color'], WHITE],
			['tags', light['--jse-tag-color'], light['--jse-tag-background']],
			['gutter', light['--jse-panel-color-readonly'], '#dddddd'],
			['table headers', light['--jse-text-readonly'], '#f5f5f5'],
			// Values on the selected node's highlight
			['strings', light['--jse-value-color-string'], '#e8e8e8'],
			['numbers', light['--jse-value-color-number'], '#e8e8e8'],
			['booleans', light['--jse-value-color-boolean'], '#e8e8e8'],
			['dark brackets', dark['--jse-delimiter-color'], '#333333'],
			['dark booleans', dark['--jse-value-color-boolean'], '#333333'],
			['dark null', dark['--jse-value-color-null'], '#333333'],
			['dark tags', dark['--jse-tag-color'], '#444444'],
			['dark gutter', dark['--jse-panel-color-readonly'], '#3f3f3f'],
			['dark table headers', dark['--jse-text-readonly'], '#333333']
		];
		for (const [name, fg, bg] of pairs) {
			expect(fg, name).toBeDefined();
			expect(contrast(fg!, bg), name).toBeGreaterThanOrEqual(4.5);
		}
	});

	it('hovered text keeps 4.5:1 on its hovered background in light and dark mode', () => {
		const low: string[] = [];
		// Buttons and links with text of their own (icon-only buttons need 3:1, not checked here)
		// Svelte expressions are dropped first, so an `=>` in a handler doesn't end the tag
		const withoutExpressions = (text: string) => {
			for (let i = 0; i < 3; i++) text = text.replace(/\{[^{}]*\}/g, '');
			return text;
		};
		const withText = files.flatMap((f) =>
			[
				...withoutExpressions(readFileSync(f, 'utf8')).matchAll(
					/<(button|a)\b([^>]*)>([\s\S]*?)<\/\1>/g
				)
			]
				.filter((m) => /\sclass="/.test(m[2]) && /[A-Za-z]{2}/.test(m[3].replace(/<[^>]*>/g, '')))
				.map((m) => ({ file: rel(f), cls: m[2].match(/\sclass="([^"]*)"/)![1] }))
		);
		expect(withText.length).toBeGreaterThan(20);
		for (const { file, cls } of withText) {
			const t = tokens(cls);
			for (const [hover, rest] of [
				[['hover'], []],
				[['dark', 'hover'], ['dark']]
			]) {
				const bg = colourOf(t, 'bg-', hover);
				if (!bg) continue;
				// While hovered: the hover text colour, else the one at rest (dark falls back to light)
				const fg =
					colourOf(t, 'text-', hover) ??
					(hover.length > 1 ? colourOf(t, 'text-', ['hover']) : undefined) ??
					colourOf(t, 'text-', rest) ??
					(rest.length ? colourOf(t, 'text-', []) : undefined);
				if (!fg) continue;
				const r = contrast(fg, bg);
				if (r < 4.5)
					low.push(
						`${file}: ${hover.join(':')} ${fg} on ${bg} = ${fmt(r)}:1 "${cls.slice(0, 50)}"`
					);
			}
		}
		expect(low).toEqual([]);
	});

	it('placeholders reach 4.5:1 on their input in light and dark mode', () => {
		const low: string[] = [];
		let checked = 0;
		const attrs = files.flatMap((f) =>
			[...readFileSync(f, 'utf8').matchAll(/class="([^"]*placeholder-[^"]*)"/g)].map((m) => ({
				file: rel(f),
				cls: m[1]
			}))
		);
		for (const { file, cls } of attrs) {
			const t = tokens(cls);
			for (const mode of [[], ['dark']]) {
				const fg = colourOf(t, 'placeholder-', mode) ?? colourOf(t, 'placeholder-', []);
				const bg = colourOf(t, 'bg-', mode);
				if (!fg || !bg) continue;
				checked++;
				const r = contrast(fg, bg);
				if (r < 4.5) low.push(`${file}: ${mode.length ? 'dark ' : ''}${fg} on ${bg} = ${fmt(r)}:1`);
			}
		}
		expect(low).toEqual([]);
		expect(checked).toBeGreaterThan(40);

		// The sign-in dialog's inputs (Skeleton's .input, brightened by 5 % when focused)
		const layout = source(join('routes', '+layout.svelte'));
		const ph = layout.match(/\t\.input::placeholder \{\s*color: (#[0-9a-f]{6})/i)?.[1];
		const phDark = layout.match(/\.dark \.input::placeholder \{\s*color: (#[0-9a-f]{6})/i)?.[1];
		expect(contrast(brighten(ph!, 1.05), WHITE)).toBeGreaterThanOrEqual(4.5);
		expect(contrast(brighten(phDark!, 1.05), brighten(SLATE_800, 1.05))).toBeGreaterThanOrEqual(
			4.5
		);
		// The canvas side panel's inputs and its search boxes in dark mode
		for (const f of [
			join('routes', 'canvas', 'RightPanel.svelte'),
			join('lib', 'components', 'uri-combobox.svelte')
		])
			expect(
				contrast(rule(source(f), ':global(.dark) .field-input::placeholder').color!, '#334155'),
				f
			).toBeGreaterThanOrEqual(4.5);
	});

	it("the canvas side panel's buttons, hints and errors reach 4.5:1", () => {
		const css = source(join('routes', 'canvas', 'RightPanel.svelte'));
		const pairs: [string, string | undefined, string | undefined][] = [
			['Create/Save', '#ffffff', rule(css, '.btn-primary').background],
			['Create/Save hovered', '#ffffff', rule(css, '.btn-primary:hover:not(:disabled)').background],
			[
				'secondary dark',
				rule(css, ':global(.dark) .btn-secondary').color,
				rule(css, ':global(.dark) .btn-secondary').background
			],
			['error', rule(css, '.error-hint').color, WHITE],
			['error dark', rule(css, ':global(.dark) .error-hint').color, SLATE_800],
			['hint', rule(css, '.hint-text').color, WHITE],
			['hint dark', rule(css, ':global(.dark) .hint-text').color, SLATE_800],
			['property type', rule(css, '.prop-list-type').color, WHITE],
			['property type dark', rule(css, ':global(.dark) .prop-list-type').color, SLATE_800],
			['Delete', rule(css, '.btn-danger').color, rule(css, '.btn-danger').background],
			[
				'Delete hovered',
				rule(css, '.btn-danger:hover:not(:disabled)').color,
				rule(css, '.btn-danger:hover:not(:disabled)').background
			],
			[
				'Delete dark hovered',
				rule(css, ':global(.dark) .btn-danger:hover:not(:disabled)').color,
				rule(css, ':global(.dark) .btn-danger:hover:not(:disabled)').background
			],
			['placeholder dark', rule(css, ':global(.dark) .field-input::placeholder').color, '#334155']
		];
		for (const [name, fg, bg] of pairs) {
			expect(fg && bg, name).toBeTruthy();
			expect(contrast(fg!, bg!), name).toBeGreaterThanOrEqual(4.5);
		}
	});

	it('"no nodes found" and loading messages reach 4.5:1', () => {
		const toolbox = source(join('routes', 'canvas', 'ToolboxSidebar.svelte'));
		expect(contrast(rule(toolbox, '.no-results').color!, WHITE)).toBeGreaterThanOrEqual(4.5);
		expect(
			contrast(rule(toolbox, ':global(.dark) .no-results').color!, SLATE_800)
		).toBeGreaterThanOrEqual(4.5);
		const publish = source(join('lib', 'modals', 'publish-to-dataspace.svelte'));
		const status = [...publish.matchAll(/class="([^"]*\bpy-12\b[^"]*)"/g)].map((m) => tokens(m[1]));
		expect(status.length).toBe(2);
		for (const t of status) {
			expect(contrast(colourOf(t, 'text-', [])!, WHITE)).toBeGreaterThanOrEqual(4.5);
			expect(contrast(colourOf(t, 'text-', ['dark'])!, SLATE_800)).toBeGreaterThanOrEqual(4.5);
		}
	});
});
