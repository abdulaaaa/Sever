<script lang="ts">
  import type { Snippet } from 'svelte';

  const {
    value,
    size = 84,
    width = 7,
    tone = 'accent',
    children
  }: {
    value: number; // 0 to 1, how much of the ring is filled
    size?: number;
    width?: number;
    tone?: 'accent' | 'ok' | 'warn' | 'danger' | 'muted';
    children?: Snippet;
  } = $props();

  const r = $derived((size - width) / 2);
  const round = $derived(2 * Math.PI * r);
  const part = $derived(Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0);
</script>

<div class="ring" style:width="{size}px" style:height="{size}px">
  <svg width={size} height={size} aria-hidden="true">
    <circle cx={size / 2} cy={size / 2} {r} stroke-width={width} class="track" />
    {#if part > 0}
      <circle
        cx={size / 2}
        cy={size / 2}
        {r}
        stroke-width={width}
        stroke-dasharray={round}
        stroke-dashoffset={round * (1 - part)}
        style:stroke="var(--{tone})"
      />
    {/if}
  </svg>
  <div class="in">{@render children?.()}</div>
</div>

<style>
  .ring {
    position: relative;
    flex: none;
  }
  svg {
    display: block;
    transform: rotate(-90deg);
  }
  circle {
    fill: none;
    stroke-linecap: round;
    transition: stroke-dashoffset 0.4s ease;
  }
  .track {
    stroke: var(--soft);
  }
  .in {
    position: absolute;
    inset: 0;
    display: grid;
    place-content: center;
    text-align: center;
  }
</style>
