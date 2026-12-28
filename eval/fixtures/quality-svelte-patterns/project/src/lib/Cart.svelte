<script>
  import { cart } from './stores';

  export let items = [];
  let total = 0;

  function sum() {
    return items.reduce((accumulator, item) => accumulator + item.price, 0);
  }

  $: total = sum();
  cart.subscribe((value) => console.log(value));
</script>

<h2>Cart</h2>
<div class="row" on:click={() => cart.set([])}>Clear cart</div>
<p>Total: {total}</p>
