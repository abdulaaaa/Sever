<script lang="ts">
  import { onMount } from 'svelte';
  import { sessionStore } from '../lib/services/store';
  import { signIn } from '../lib/services/auth';
  import Analytics from '../pages/analytics/Analytics.svelte';
  import Login from './Login.svelte';
  import { restore, login, logout, type AuthState } from './flow';

  let auth = $state<AuthState | null>(null);
  let busy = $state(false);

  onMount(async () => {
    auth = await restore(sessionStore());
  });

  async function onLogin(email: string, password: string) {
    busy = true;
    auth = await login(sessionStore(), email, password, signIn);
    busy = false;
  }

  async function onLogout() {
    auth = await logout(sessionStore());
  }
</script>

{#if auth === null}
  <p class="note">Loading...</p>
{:else if auth.status === 'signed-in'}
  <header class="bar">
    <strong>Sever analytics — demo</strong>
    <span class="who">{auth.email}</span>
    <button type="button" onclick={onLogout}>Sign out</button>
  </header>
  <Analytics />
{:else}
  <Login {busy} error={auth.error} onsubmit={onLogin} />
{/if}

<style>
  .bar {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 10px 16px;
  }
  .who {
    margin-left: auto;
    opacity: 0.7;
  }
  .note {
    padding: 16px;
  }
</style>
