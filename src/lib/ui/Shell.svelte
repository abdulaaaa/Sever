<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from './Icon.svelte';
  import Logo from './Logo.svelte';
  import { GROUPS, type Section } from './nav';

  const {
    current,
    pending = 0,
    children
  }: { current: Section | 'analytics'; pending?: number; children: Snippet } = $props();

  // On the settings page itself only the hash changes, so nothing reloads.
  const base = $derived(current === 'analytics' ? '../options/index.html' : '');
</script>

<div class="shell">
  <aside>
    <div class="brand"><Logo /></div>
    <nav aria-label="Main">
      {#each GROUPS as g (g.title)}
        {#if g.title}<span class="group">{g.title}</span>{/if}
        {#each g.items as i (i.id)}
          <a href="{base}#{i.id}" aria-current={current === i.id ? 'page' : undefined}>
            <Icon name={i.icon} />{i.label}
            {#if i.id === 'overview' && pending}
              <span class="count" title="Changes waiting">{pending}</span>
            {/if}
          </a>
        {/each}
        {#if !g.title}
          <a
            href="../analytics/index.html"
            aria-current={current === 'analytics' ? 'page' : undefined}
          >
            <Icon name="chart" />Analytics
          </a>
        {/if}
      {/each}
    </nav>
  </aside>
  <main class:wide={current === 'analytics'}>{@render children()}</main>
</div>

<style>
  .shell {
    display: grid;
    grid-template-columns: 232px minmax(0, 1fr);
    min-height: 100vh;
  }
  aside {
    position: sticky;
    top: 8px;
    height: calc(100vh - 16px);
    margin: 8px 0 8px 8px;
    padding: 8px;
    overflow-y: auto;
    background: var(--side);
    border: 1px solid var(--line);
    border-radius: 16px;
  }
  .brand {
    padding: 10px 8px 16px;
  }
  nav {
    display: grid;
    gap: 1px;
  }
  .group {
    padding: 20px 8px 6px;
    font-size: 12px;
    font-weight: 500;
    color: var(--muted);
  }
  nav a {
    display: flex;
    align-items: center;
    gap: 9px;
    height: 34px;
    padding: 0 8px;
    border-radius: 9px;
    font-size: 14px;
    color: var(--fg-2);
    text-decoration: none;
    transition: background 0.12s ease;
  }
  nav a:hover {
    background: var(--soft);
  }
  nav a[aria-current] {
    background: var(--active);
    color: var(--fg);
    font-weight: 500;
  }
  .count {
    margin-left: auto;
    min-width: 20px;
    padding: 0 6px;
    border-radius: 999px;
    background: var(--accent);
    color: var(--on-accent);
    font-size: 11px;
    font-weight: 600;
    line-height: 20px;
    text-align: center;
  }
  main {
    width: 100%;
    max-width: 768px;
    margin: 0 auto;
    padding: 48px 32px 96px;
  }
  main.wide {
    max-width: 1080px;
  }
  @media (max-width: 760px) {
    .shell {
      display: block;
    }
    aside {
      position: static;
      height: auto;
      margin: 8px;
    }
    .brand {
      padding-bottom: 10px;
    }
    nav {
      display: flex;
      overflow-x: auto;
    }
    nav a {
      flex: none;
    }
    .group {
      display: none;
    }
    main {
      padding: 24px 16px 64px;
    }
  }
</style>
