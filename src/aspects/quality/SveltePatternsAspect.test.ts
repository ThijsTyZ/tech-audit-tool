import { describe, expect, it } from 'vitest';

import { SveltePatternsAspect } from './SveltePatternsAspect';
import { analyzeSvelteFile } from './svelteRules';
import { createFakeAuditContext } from '../../testUtils/fakeAuditContext';
import { type AspectResult } from '../../types';

const aspect = new SveltePatternsAspect();

const sveltePackageJson = JSON.stringify({ devDependencies: { svelte: '^4.2.0' } });

function run(fileContents: Readonly<Record<string, string>>): Promise<AspectResult> {
  return aspect.run(
    createFakeAuditContext({
      fileContents: { 'package.json': sveltePackageJson, ...fileContents },
    }),
  );
}

function findingsOf(content: string): ReadonlyArray<{ line: number; message: string }> {
  return analyzeSvelteFile('src/lib/Widget.svelte', content).map(({ line, message }) => ({
    line,
    message,
  }));
}

function messagesOf(content: string): ReadonlyArray<string> {
  return findingsOf(content).map((finding) => finding.message);
}

const leakyComponent = `<script>
  import { cart } from './stores';
  export let items = [];
  let total = 0;
  function sum() {
    return items.reduce((accumulator, item) => accumulator + item.price, 0);
  }
  $: total = sum();
  $: items = items.filter((item) => item.visible);
  cart.subscribe((value) => console.log(value));
</script>

<div on:click={() => total++}>{total}</div>
<a on:click={() => cart.set([])}>Clear</a>
<input autofocus />
`;

const cleanComponent = `<script>
  import { onDestroy } from 'svelte';
  import { cart, user } from './stores';
  export let items = [];
  let query = '';
  $: visible = items.filter((item) => item.name.includes(query));
  $: count = visible.length;
  $: if ($user) console.log($user.name);
  const unsubscribe = cart.subscribe((value) => console.log(value));
  onDestroy(unsubscribe);
  function select(item) {
    console.log(item);
  }
</script>

<!-- <div on:click={select}>commented out</div> -->
<input bind:value={query} />
<p>{count} of {$cart.length}</p>
<button on:click={() => select(items[0])}>Pick</button>
<div role="button" tabindex="0" on:click={select} on:keydown={select}>Row</div>
<a href="/items" on:click|preventDefault={() => select(items[0])}>Items</a>
<div on:click={select} aria-hidden="true">Backdrop</div>

<style>
  div { cursor: pointer; }
</style>
`;

describe('SveltePatternsAspect', () => {
  it('skips projects without svelte', async () => {
    const result = await aspect.run(
      createFakeAuditContext({
        fileContents: { 'package.json': '{}', 'src/App.svelte': leakyComponent },
      }),
    );
    expect(result.summary).toBe('Not a Svelte project; skipped.');
    expect(result.issues).toEqual([]);
  });

  it('reports reactive, subscription and accessibility pitfalls with their lines', async () => {
    const result = await run({ 'src/lib/Cart.svelte': leakyComponent });
    expect(
      result.issues.map(({ filePath, line, severity, message }) => ({
        filePath,
        line,
        severity,
        message,
      })),
    ).toEqual([
      {
        filePath: 'src/lib/Cart.svelte',
        line: 8,
        severity: 'medium',
        message:
          'Reactive statement ($:) has no reactive dependency, so it runs only once; values read inside called functions are not tracked',
      },
      {
        filePath: 'src/lib/Cart.svelte',
        line: 9,
        severity: 'medium',
        message:
          'Reactive statement ($:) reads items, which it also assigns, so a change to items never re-runs it',
      },
      {
        filePath: 'src/lib/Cart.svelte',
        line: 10,
        severity: 'medium',
        message:
          'cart.subscribe() in a component is never unsubscribed, so it outlives the component',
      },
      {
        filePath: 'src/lib/Cart.svelte',
        line: 13,
        severity: 'medium',
        message:
          '<div> has a click handler but no keyboard handler, so keyboard users cannot activate it',
      },
      {
        filePath: 'src/lib/Cart.svelte',
        line: 14,
        severity: 'medium',
        message:
          '<a> has a click handler but no href, so it is not focusable or announced as a link',
      },
      {
        filePath: 'src/lib/Cart.svelte',
        line: 15,
        severity: 'low',
        message:
          'autofocus on <input> moves focus unexpectedly for keyboard and screen reader users',
      },
    ]);
    expect(result.score).toBeLessThan(100);
    expect(result.summary).toBe('Found 6 Svelte pattern issue(s).');
  });

  it('accepts idiomatic components: derived values, $store, kept unsubscribers and accessible handlers', async () => {
    const result = await run({ 'src/lib/Cart.svelte': cleanComponent });
    expect(result.issues).toEqual([]);
    expect(result.score).toBe(100);
    expect(result.summary).toBe('No Svelte pattern issues found.');
  });

  it('only reviews changed components in PR mode', async () => {
    const result = await aspect.run(
      createFakeAuditContext({
        fileContents: {
          'package.json': sveltePackageJson,
          'src/lib/Cart.svelte': leakyComponent,
          'src/lib/Clean.svelte': cleanComponent,
        },
        overrides: {
          isPullRequestMode: true,
          getChangedFiles: () => Promise.resolve(['/test/src/lib/Clean.svelte']),
        },
      }),
    );
    expect(result.issues).toEqual([]);
    expect(result.summary).toBe('No Svelte pattern issues found.');
  });

  it('ignores test files and gitignored output', async () => {
    const result = await run({
      '.gitignore': 'build/\n',
      'src/lib/Cart.test.svelte': leakyComponent,
      'build/Cart.svelte': leakyComponent,
    });
    expect(result.issues).toEqual([]);
  });
});

describe('analyzeSvelteFile', () => {
  it('ignores the module script and subscriptions whose unsubscriber is returned or used', () => {
    const content = `<script context="module">
  import { config } from './stores';
  config.subscribe(() => {});
</script>
<script lang="ts">
  import { onMount } from 'svelte';
  import { config } from './stores';
  onMount(() => config.subscribe(() => {}));
  onMount(() => {
    const stop = config.subscribe(() => {});
    return stop;
  });
</script>
`;
    expect(messagesOf(content)).toEqual([]);
  });

  it('reports an unsubscriber that is kept but never called', () => {
    const content = `<script>
  import { config } from './stores';
  const unsubscribe = config.subscribe(() => {});
</script>
`;
    expect(findingsOf(content)).toEqual([
      {
        line: 3,
        message:
          'config.subscribe() in a component is never unsubscribed, so it outlives the component',
      },
    ]);
  });

  it('counts props, reactive declarations, stores and $$props as dependencies', () => {
    const content = `<script>
  import { format } from './format';
  import { page } from '$app/stores';
  export let price;
  let { label } = $$props;
  $: formatted = format(price);
  $: shown = formatted.trim();
  $: path = $page.url.pathname;
  $: summary = $$props.title;
  $: console.log(label);
</script>
`;
    expect(messagesOf(content)).toEqual([]);
  });

  it('does not count functions, imports or property names as dependencies', () => {
    const content = `<script>
  import { settings } from './settings';
  let items = [];
  const compute = () => items.length;
  $: size = compute();
  $: mode = settings.items;
  $: console.log('mounted');
</script>
`;
    expect(findingsOf(content).map((finding) => finding.line)).toEqual([5, 6, 7]);
  });

  it('reports a self-assigning statement through compound assignment and increment', () => {
    const content = `<script>
  let count = 0;
  $: count += 1;
  $: { count++; }
</script>
`;
    expect(messagesOf(content)).toEqual([
      'Reactive statement ($:) reads count, which it also assigns, so a change to count never re-runs it',
      'Reactive statement ($:) reads count, which it also assigns, so a change to count never re-runs it',
    ]);
  });

  it('flags $effect blocks that only assign state, not effects with side effects', () => {
    const content = `<script>
  let count = $state(0);
  let doubled = $state(0);
  $effect(() => {
    doubled = count * 2;
  });
  $effect(() => console.log(count));
  let tripled = $derived(count * 3);
</script>
`;
    expect(findingsOf(content)).toEqual([
      {
        line: 4,
        message:
          '$effect only assigns state, so the value lags one update behind and re-renders twice',
      },
    ]);
  });

  it('handles Svelte 5 onclick attributes, expressions containing > and spread attributes', () => {
    const content = `<script>
  let count = $state(0);
</script>

<span onclick={() => count > 1 && count--}>{count}</span>
<li onclick={() => count++} onkeydown={() => count++}>Item</li>
<div {...$$restProps} on:click>Forwarded</div>
<button onclick={() => count++}>Add</button>
`;
    expect(findingsOf(content)).toEqual([
      {
        line: 5,
        message:
          '<span> has a click handler but no keyboard handler, so keyboard users cannot activate it',
      },
    ]);
  });

  it('ignores markup in HTML comments and handler-like text in scripts and styles', () => {
    const content = `<script>
  const html = '<div on:click={go}>';
</script>
<!--
<div on:click={go}>old</div>
-->
<style>
  /* <div on:click> */
</style>
<p>Plain</p>
`;
    expect(messagesOf(content)).toEqual([]);
  });
  describe('review follow-ups', () => {
    const noDependency =
      'Reactive statement ($:) has no reactive dependency, so it runs only once; values read inside called functions are not tracked';
    const leak =
      'cart.subscribe() in a component is never unsubscribed, so it outlives the component';
    const keyboard =
      '<div> has a click handler but no keyboard handler, so keyboard users cannot activate it';

    it('skips script blocks inside HTML comments', () => {
      const content = `<!--
<script>
  let old = 0;
  $: console.log('old');
</script>
-->
<script>
  import { cart } from './stores';
  cart.subscribe(() => {});
</script>
`;
      expect(findingsOf(content)).toEqual([{ line: 9, message: leak }]);
    });

    it('treats only ++ and -- as writes among unary operators', () => {
      const content = `<script>
  export let enabled = true;
  export let count = 0;
  $: disabled = !enabled;
  $: negative = -count;
</script>
`;
      expect(messagesOf(content)).toEqual([]);
    });

    it('counts function-valued let variables and props, but not constant functions', () => {
      const content = `<script>
  export let format = () => 'default';
  const fixed = () => 'fixed';
  $: label = format();
  $: other = fixed();
</script>
`;
      expect(findingsOf(content)).toEqual([{ line: 5, message: noDependency }]);
    });

    it('does not count a callback parameter that shadows a top-level variable', () => {
      const content = `<script>
  let item = null;
  function readItems() {
    return [];
  }
  $: total = readItems().map((item) => item.price);
  $: { const item = 1; console.log(item); }
  $: picked = [item].length;
</script>
`;
      expect(findingsOf(content).map((finding) => finding.line)).toEqual([6, 7]);
    });

    it('does not flag $effect assignments that call functions, such as DOM measurements', () => {
      const content = `<script>
  let element;
  let rect = $state(null);
  let count = $state(0);
  let label = $state('');
  $effect(() => {
    rect = element.getBoundingClientRect();
  });
  $effect(() => {
    label = count > 1 ? 'many' : 'one';
  });
</script>
`;
      expect(findingsOf(content).map((finding) => finding.line)).toEqual([9]);
    });

    it('does not take a property of the same name as using the unsubscriber', () => {
      const content = `<script>
  import { cart } from './stores';
  const unsubscribe = cart.subscribe(() => {});
  const metadata = { unsubscribe: true };
  function cleanup(unsubscribe) {
    unsubscribe();
  }
</script>
`;
      expect(findingsOf(content)).toEqual([{ line: 3, message: leak }]);
    });

    it('does not read tags inside quoted attribute values', () => {
      const content = '<button title="<div on:click={go}>">Button</button>\n';
      expect(messagesOf(content)).toEqual([]);
    });

    it('reads a script tag whose quoted attribute contains >', () => {
      const content = `<script lang="ts" generics="T extends Array<string>">
  import { cart } from './stores';
  cart.subscribe(() => {});
</script>
`;
      expect(findingsOf(content)).toEqual([{ line: 3, message: leak }]);
    });

    it('ignores type-only references in a TypeScript script', () => {
      const content = `<script lang="ts">
  let count = 0;
  function compute(): number {
    return count * 2;
  }
  $: doubled = compute() as typeof count;
  $: tripled = (count * 3) as number;
</script>
`;
      expect(findingsOf(content)).toEqual([{ line: 6, message: noDependency }]);
    });

    it('does not count writes to a shadowing callback parameter as assigning the outer name', () => {
      const content = `<script>
  let count = 0;
  $: result = [count].map((count) => count++);
</script>
`;
      expect(messagesOf(content)).toEqual([]);
    });

    it('checks an unsubscriber stored by assignment, ignoring write-only references', () => {
      const leaking = `<script>
  import { cart } from './stores';
  let stop;
  stop = cart.subscribe(() => {});
  stop = undefined;
</script>
`;
      const cleaned = `<script>
  import { onDestroy } from 'svelte';
  import { cart } from './stores';
  let stop;
  stop = cart.subscribe(() => {});
  onDestroy(() => stop());
</script>
`;
      expect(findingsOf(leaking)).toEqual([{ line: 4, message: leak }]);
      expect(messagesOf(cleaned)).toEqual([]);
    });

    it('skips regular expressions and comments when balancing handler braces', () => {
      const content = String.raw`<div onclick={() => /\{/.test(value)} onkeydown={go}>Regex</div>
<div onclick={() => go() /* { */} onkeydown={go}>Comment</div>
<div onclick={() => total / 2}>Division</div>
`;
      expect(findingsOf(content)).toEqual([{ line: 3, message: keyboard }]);
    });

    it('does not read tags inside markup expressions and block tags', () => {
      const content = `{#if visible}
  <p>{'<div onclick={go}>'}</p>
{/if}
{@html '<div on:click={go}>'}
<div on:click={go}>Real</div>
`;
      expect(findingsOf(content)).toEqual([{ line: 5, message: keyboard }]);
    });

    it('reads attribute names, not attribute values or handler bodies', () => {
      const content = `<div title="documentation on:click">Text</div>
<div onclick={go} title="documentation onkeydown">Row</div>
<div onclick={() => save({ ...data })}>Save</div>
<div {onclick}>Shorthand</div>
<div on:click|stopPropagation={go} aria-hidden={true}>Hidden</div>
`;
      expect(findingsOf(content)).toEqual([
        { line: 2, message: keyboard },
        { line: 3, message: keyboard },
        { line: 4, message: keyboard },
      ]);
    });

    it('finds the instance script by exact, top-level tag names outside expressions', () => {
      const content = `<p title="<script>" class={'<script>'}>Intro</p>
<script-widget>
  <div on:click={go}>Widget</div>
</script-widget>
<svelte:head>
  <script type="application/ld+json">{"name": "shop"}</script>
</svelte:head>
<script>
  import { cart } from './stores';
  cart.subscribe(() => {});
</script>
`;
      expect(findingsOf(content)).toEqual([
        { line: 3, message: keyboard },
        { line: 10, message: leak },
      ]);
    });

    it('reads destructuring defaults as dependencies, not as assigned names', () => {
      const content = `<script>
  export let fallback = '';
  export let values = [];
  let value;
  let label;
  $: ({ value = fallback } = read());
  $: [label = fallback] = values;
  $: [first = 'none'] = [];
</script>
`;
      expect(findingsOf(content)).toEqual([{ line: 8, message: noDependency }]);
    });

    it('reports a reassigned input even when the statement has other dependencies', () => {
      const content = `<script>
  export let items = [];
  export let query = '';
  let total = 0;
  $: items = items.filter((item) => item.name.includes(query));
  $: {
    total = 0;
    for (const item of items) total += item.price;
  }
</script>
`;
      expect(findingsOf(content)).toEqual([
        {
          line: 5,
          message:
            'Reactive statement ($:) reads items, which it also assigns, so a change to items never re-runs it',
        },
      ]);
    });

    it('reports subscriptions discarded through void or parentheses', () => {
      const content = `<script>
  import { cart } from './stores';
  void cart.subscribe(() => {});
  (cart.subscribe(() => {}));
  const stop = (cart.subscribe(() => {}));
</script>
`;
      expect(findingsOf(content)).toEqual([
        { line: 3, message: leak },
        { line: 4, message: leak },
        { line: 5, message: leak },
      ]);
    });

    it('does not report autofocus that is statically disabled', () => {
      const content = `<input autofocus={false} />
<input autofocus={ null } />
<input autofocus={shouldFocus} />
`;
      expect(findingsOf(content)).toEqual([
        {
          line: 3,
          message:
            'autofocus on <input> moves focus unexpectedly for keyboard and screen reader users',
        },
      ]);
    });

    it('keeps markup offsets after emoji in a blanked script', () => {
      const content = `<script context="module">
  export const icons = '${'🛒'.repeat(16)}';
</script>
<script>//<a onclick>
  import { cart } from './stores';
  cart.subscribe(() => {});
</script>
<div on:click={go}>Row</div>
`;
      expect(findingsOf(content)).toEqual([
        { line: 6, message: leak },
        { line: 8, message: keyboard },
      ]);
    });

    it('does not read comment delimiters inside attribute values or expressions', () => {
      const content = `<button title="<!--">Info</button>
<div onclick={go}>Save</div>
<p>{'<!--'}</p>
<div onclick={go}>Send</div>
<!-- footer -->
`;
      expect(findingsOf(content)).toEqual([
        { line: 2, message: keyboard },
        { line: 4, message: keyboard },
      ]);
    });

    it('treats a read after a conditional write as reading the input', () => {
      const content = `<script>
  export let reset = false;
  export let step = 1;
  let total = 0;
  $: {
    if (reset) total = 0;
    total += step;
  }
</script>
`;
      expect(findingsOf(content)).toEqual([
        {
          line: 5,
          message:
            'Reactive statement ($:) reads total, which it also assigns, so a change to total never re-runs it',
        },
      ]);
    });

    it('reports conditional subscriptions whose result is discarded, not returned ones', () => {
      const content = `<script>
  import { onMount } from 'svelte';
  import { cart } from './stores';
  export let enabled = true;
  enabled && cart.subscribe(() => {});
  onMount(() => enabled && cart.subscribe(() => {}));
</script>
`;
      expect(findingsOf(content)).toEqual([{ line: 5, message: leak }]);
    });
  });
});
