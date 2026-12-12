<script lang="ts">
  const {
    busy,
    error,
    onsubmit
  }: {
    busy: boolean;
    error?: string;
    onsubmit: (email: string, password: string) => void;
  } = $props();

  let email = $state('');
  let password = $state('');

  function submit(e: SubmitEvent) {
    e.preventDefault();
    onsubmit(email, password);
  }
</script>

<form class="login" onsubmit={submit}>
  <h1>Sever analytics — demo</h1>
  <label>
    Email
    <input type="email" bind:value={email} autocomplete="username" required />
  </label>
  <label>
    Password
    <input type="password" bind:value={password} autocomplete="current-password" required />
  </label>
  {#if error}<p class="error" role="alert">{error}</p>{/if}
  <button type="submit" disabled={busy}>{busy ? 'Signing in...' : 'Sign in'}</button>
</form>

<style>
  .login {
    display: flex;
    flex-direction: column;
    gap: 12px;
    max-width: 320px;
    margin: 15vh auto 0;
    padding: 16px;
  }
  label {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .error {
    color: #d33;
    margin: 0;
  }
</style>
