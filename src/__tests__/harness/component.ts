import type { Component } from 'svelte';

// Any Svelte 5 component, whatever its props: what the harnesses render with <svelte:component>.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyComponent = Component<any>;
