<main class="card">
  <p class="label">Blocked</p>
  <h1>This page is blocked</h1>
  <p class="note">Close this tab and carry on.</p>
</main>

<style>
  :global(body) {
    min-height: 100vh;
    display: grid;
    place-items: center;
    padding: 16px;
  }
  main {
    max-width: 540px;
    width: 100%;
    margin: 0;
    padding: 32px 28px;
    text-align: center;
  }
  .label {
    font-size: 0.78rem;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--muted);
    margin: 0 0 0.6rem;
  }
  h1 {
    font-size: 1.5rem;
    margin: 0 0 0.5rem;
  }
  .note {
    margin-top: 1.4rem;
    color: var(--muted);
  }
</style>
