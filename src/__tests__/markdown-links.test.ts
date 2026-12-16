// @vitest-environment node
// Link check of the repository's Markdown files (F14.3): every relative link points at a file
// that exists, and every anchor (#...) at a heading of the target file. Links with a scheme
// (https:, mailto:) are not checked here.
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const ROOT = process.cwd();
const SKIP_DIRS = new Set(['node_modules', '.git', '.svelte-kit', 'build', 'coverage', '.claude']);

/** The repository's tracked Markdown files; without git, a walk that follows no symlink. */
function markdownFiles(dir: string): string[] {
	try {
		return execFileSync('git', ['ls-files', '-z', '--', '*.md'], { cwd: dir, encoding: 'utf8' })
			.split('\0')
			.filter((name) => name && existsSync(join(dir, name)))
			.map((name) => join(dir, name));
	} catch {
		return walk(dir);
	}
}

function walk(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) return SKIP_DIRS.has(entry.name) ? [] : walk(path);
		return entry.isFile() && entry.name.endsWith('.md') ? [path] : [];
	});
}

/** The text outside fenced code blocks, line by line (code spans are blanked too). */
function proseLines(markdown: string): string[] {
	let fenced = false;
	return markdown.split('\n').map((line) => {
		if (/^\s*(```|~~~)/.test(line)) {
			fenced = !fenced;
			return '';
		}
		return fenced ? '' : line.replace(/`[^`]*`/g, '');
	});
}

/**
 * GitLab's heading ids: lower case, punctuation (not `_`) removed, spaces to hyphens, hyphens
 * collapsed.
 */
function slug(heading: string): string {
	return heading
		.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
		.replace(/[`*]/g, '')
		.trim()
		.toLowerCase()
		.replace(/[^\p{L}\p{N}_\s-]/gu, '')
		.replace(/\s/g, '-')
		.replace(/-+/g, '-');
}

function anchors(markdown: string): Set<string> {
	const seen = new Map<string, number>();
	const ids = new Set<string>();
	let fenced = false;
	for (const line of markdown.split('\n')) {
		if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
		const match = !fenced && /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
		if (!match) continue;
		const base = slug(match[1]);
		const n = seen.get(base) ?? 0;
		seen.set(base, n + 1);
		ids.add(n === 0 ? base : `${base}-${n}`);
	}
	return ids;
}

function links(markdown: string): string[] {
	const found: string[] = [];
	for (const line of proseLines(markdown)) {
		for (const m of line.matchAll(/\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) found.push(m[1]);
		const ref = /^\s*\[[^\]]+\]:\s*<?(\S+?)>?(\s|$)/.exec(line);
		if (ref) found.push(ref[1]);
	}
	return found;
}

/** Reference links (`[text][label]`, `[label][]`) whose label has no definition. */
function undefinedReferences(markdown: string): string[] {
	const lines = proseLines(markdown);
	const label = (l: string) => l.trim().replace(/\s+/g, ' ').toLowerCase();
	const defined = new Set(
		lines.flatMap((line) => {
			const m = /^\s*\[([^\]]+)\]:/.exec(line);
			return m ? [label(m[1])] : [];
		})
	);
	const missing: string[] = [];
	for (const line of lines)
		for (const m of line.matchAll(/\[([^\]]*)\]\[([^\]]*)\]/g)) {
			const name = m[2] || m[1];
			if (!defined.has(label(name))) missing.push(`[${name}]: no definition`);
		}
	return missing;
}

/** Broken relative links and anchors of one file, as "<link>: <why>". */
function brokenLinks(
	file: string,
	markdown: string,
	read = (p: string) => readFileSync(p, 'utf8')
) {
	const broken: string[] = undefinedReferences(markdown);
	for (const link of links(markdown)) {
		if (/^[a-z][a-z0-9+.-]*:/i.test(link)) continue;
		const [path, anchor] = link.split('#', 2);
		const target = path ? resolve(dirname(file), decodeURIComponent(path)) : file;
		if (path && !existsSync(target)) {
			broken.push(`${link}: no such file`);
			continue;
		}
		if (anchor === undefined) continue;
		if (!target.endsWith('.md')) {
			broken.push(`${link}: anchor into a file that is not Markdown`);
			continue;
		}
		const source = target === file ? markdown : read(target);
		if (!anchors(source).has(decodeURIComponent(anchor)))
			broken.push(`${link}: no heading #${anchor}`);
	}
	return broken;
}

describe('Markdown links', () => {
	it('computes heading ids as GitLab does', () => {
		expect(slug('Run frontend in docker')).toBe('run-frontend-in-docker');
		expect(slug("The backend's URL")).toBe('the-backends-url');
		expect(slug('With the backend’s setup (D1 to D3)')).toBe('with-the-backends-setup-d1-to-d3');
		expect(slug('Run `npm` – the *dev* server')).toBe('run-npm-the-dev-server');
		expect(slug('The `sindit_auth_user` entry')).toBe('the-sindit_auth_user-entry');
		expect([...anchors('# A\n## A\n```\n# B\n```\n')]).toEqual(['a', 'a-1']);
	});

	it('reports a missing file, a missing anchor and an undefined reference; skips code and absolute URLs', () => {
		const file = join(ROOT, 'README.md');
		const md = [
			'# Top',
			'[ok](#top) [bad](#nowhere) [gone](docs/missing.md) [web](https://example.org/#x)',
			'`[code](#not-a-link)`',
			'```',
			'[fenced](#not-a-link-either)',
			'```',
			'[docs](docs/usage.md#no-such-heading)',
			'[defined][ok-ref] [Ok-Ref][] [undefined][gone-ref]',
			'[ok-ref]: #top'
		].join('\n');
		expect(brokenLinks(file, md)).toEqual([
			'[gone-ref]: no definition',
			'#nowhere: no heading #nowhere',
			'docs/missing.md: no such file',
			'docs/usage.md#no-such-heading: no heading #no-such-heading'
		]);
	});

	const files = markdownFiles(ROOT);

	it('finds the README and docs/', () => {
		const names = files.map((f) => relative(ROOT, f));
		expect(names).toContain('README.md');
		expect(names).toContain(join('docs', 'usage.md'));
		expect(names).toContain(join('docs', 'configuration.md'));
	});

	it.each(files.map((f) => [relative(ROOT, f), f]))(
		'%s has no broken relative link or anchor',
		(_name, file) => {
			expect(brokenLinks(file, readFileSync(file, 'utf8'))).toEqual([]);
		}
	);
});
