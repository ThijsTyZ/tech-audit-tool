<script>
  import { onDestroy } from 'svelte';
  import { cart, user } from './stores';

  export let products = [];
  let query = '';

  $: visible = products.filter((product) => product.name.includes(query));
  $: count = visible.length;
  $: if ($user) console.log($user.name);

  const unsubscribe = cart.subscribe((value) => console.log(value));
  onDestroy(unsubscribe);

  function add(product) {
    cart.update((items) => [...items, product]);
  }
</script>

<input bind:value={query} aria-label="Search" />
<p>{count} products, {$cart.length} in cart</p>
{#each visible as product (product.id)}
  <button on:click={() => add(product)}>{product.name}</button>
{/each}
<a href="/cart" on:click={() => console.log('to cart')}>Cart</a>
