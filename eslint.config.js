import js from '@eslint/js';
import ts from 'typescript-eslint';
import svelte from 'eslint-plugin-svelte';
import prettier from 'eslint-config-prettier';
import globals from 'globals';

/** @type {import('eslint').Linter.Config[]} */
export default [
	js.configs.recommended,
	...ts.configs.recommended,
	...svelte.configs['flat/recommended'],
	prettier,
	...svelte.configs['flat/prettier'],
	{
		languageOptions: {
			globals: {
				...globals.browser,
				...globals.node,
				// Set by `define` in vite.config.ts; declared in src/app.d.ts.
				__APP_VERSION__: 'readonly'
			}
		}
	},
	{
		files: ['**/*.svelte'],
		languageOptions: {
			parserOptions: {
				parser: ts.parser
			}
		}
	},
	{
		rules: {
			// A leading underscore marks a value left out on purpose (e.g. a field dropped by destructuring).
			'@typescript-eslint/no-unused-vars': [
				'error',
				{
					argsIgnorePattern: '^_',
					varsIgnorePattern: '^_',
					caughtErrorsIgnorePattern: '^_',
					destructuredArrayIgnorePattern: '^_'
				}
			],
			'no-restricted-syntax': [
				'error',
				{
					// d3 selection.html() parses its argument as HTML; graph data must never reach it.
					selector: "CallExpression[callee.property.name='html'][arguments.length>0]",
					message:
						'Do not set HTML from strings (d3 .html()); build DOM nodes or use .text() so data is shown as text.'
				}
			]
		}
	},
	{
		ignores: ['build/', '.svelte-kit/', 'dist/', 'coverage/']
	}
];
