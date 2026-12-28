<script>
  let count = $state(0);
  let doubled = $state(0);

  $effect(() => {
    doubled = count * 2;
  });

  let tripled = $derived(count * 3);
</script>

<input autofocus placeholder="Name" />
<button onclick={() => count++}>{count} / {doubled} / {tripled}</button>
