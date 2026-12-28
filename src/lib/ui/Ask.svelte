<script lang="ts">
  import { tick } from 'svelte';

  // An in-page replacement for confirm() and prompt().
  interface Question {
    title: string;
    body?: string;
    ok: string;
    danger?: boolean;
    input?: string; // the starting text; leave out for a yes/no question
  }

  let box: HTMLDialogElement;
  let q: Question | null = $state(null);
  let text = $state('');
  let answer: ((v: string | null) => void) | null = null;

  // Resolves to the text typed ("" for a yes/no question), or null if cancelled.
  export async function ask(question: Question): Promise<string | null> {
    finish(null);
    q = question;
    text = question.input ?? '';
    await tick(); // draw the fields first, so focus lands on one of them
    box.showModal();
    return new Promise((resolve) => (answer = resolve));
  }

  function finish(v: string | null): void {
    const done = answer;
    answer = null;
    if (box.open) box.close();
    done?.(v);
  }

  function submit(e: Event): void {
    e.preventDefault();
    finish(text.trim());
  }
</script>

<!-- "close" also covers Escape. -->
<dialog bind:this={box} onclose={() => finish(null)} aria-labelledby="ask-title">
  {#if q}
    <form onsubmit={submit}>
      <h2 id="ask-title">{q.title}</h2>
      {#if q.body}<p>{q.body}</p>{/if}
      {#if q.input !== undefined}
        <!-- svelte-ignore a11y_autofocus (the dialog was opened to type in this field) -->
        <input type="text" bind:value={text} aria-labelledby="ask-title" autofocus required />
      {/if}
      <div class="buttons">
        <button type="button" onclick={() => finish(null)}>Cancel</button>
        <button class={q.danger ? 'danger' : 'primary'}>{q.ok}</button>
      </div>
    </form>
  {/if}
</dialog>

<style>
  dialog {
    width: min(420px, calc(100vw - 32px));
    padding: 22px;
    background: var(--card);
    color: var(--fg);
    border: 1px solid var(--line);
    border-radius: 16px;
    box-shadow: var(--shadow);
  }
  dialog[open] {
    animation: rise 0.2s cubic-bezier(0.23, 1, 0.32, 1);
  }
  dialog::backdrop {
    background: rgba(0, 0, 0, 0.5);
  }
  @keyframes rise {
    from {
      opacity: 0;
      transform: translateY(12px) scale(0.96);
    }
  }
  h2 {
    margin: 0;
    font-size: 16px;
    font-weight: 600;
    word-break: break-word;
  }
  p {
    margin: 6px 0 0;
    font-size: 14px;
    color: var(--muted);
  }
  input {
    width: 100%;
    margin-top: 14px;
  }
  .buttons {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 20px;
  }
</style>
