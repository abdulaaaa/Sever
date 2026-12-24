<script lang="ts">
  import Icon from '../../lib/ui/Icon.svelte';
</script>

<main>
  <span class="mark"><Icon name="ban" size={28} /></span>
  <h1>This page is blocked</h1>
  <p>Close this tab and carry on.</p>
</main>

<style>
  :global(body) {
    min-height: 100vh;
    display: grid;
    place-items: center;
    padding: 24px;
    background: radial-gradient(circle at 50% 38%, var(--accent-soft), transparent 420px) var(--bg);
  }
  main {
    text-align: center;
  }
  .mark {
    display: inline-grid;
    place-items: center;
    width: 64px;
    height: 64px;
    border-radius: 20px;
    background: var(--accent);
    color: var(--on-accent);
  }
  h1 {
    margin: 24px 0 8px;
    font-size: 30px;
    font-weight: 600;
    letter-spacing: -0.03em;
  }
  p {
    margin: 0;
    font-size: 16px;
    color: var(--muted);
  }
</style>
