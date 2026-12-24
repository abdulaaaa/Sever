<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import Icon from '../../lib/ui/Icon.svelte';
  import Logo from '../../lib/ui/Logo.svelte';
  import Ring from '../../lib/ui/Ring.svelte';
  import { loadState } from '../../lib/utils/state';
  import { schedActive, timeLabel } from '../../lib/utils/schedule';
  import { focusLeft } from '../../lib/utils/focus';
  import type { FocusState, FocusUnrated } from '../../lib/types';

  let notice = $state('');
  let showNotice = $state(false);
  let timeLeft = $state('-');
  let usedText = $state('');
  let phoneText = $state('');
  let leftPart = $state(0); // 0 to 1, how much of today's limit is left
  let tone: 'ok' | 'warn' | 'danger' = $state('ok');
  let activeBlocks: Array<{ text: string; until: string }> = $state([]);

  let tickInterval: ReturnType<typeof setInterval> | null = null;
  let syncInterval: ReturnType<typeof setInterval> | null = null;
  let localRemaining = 0; // website seconds left
  let phoneKept = 0; // phone allowance seconds not yet used, shown as part of the time left
  let limitSeconds = 0;
  let isTracking = false;

  function formatTimeRemaining(seconds: number): string {
    const s = Math.max(0, Math.floor(seconds));
    if (s === 0) return 'Used up';

    if (s >= 3600) {
      const h = Math.floor(s / 3600);
      const m = Math.floor((s % 3600) / 60);
      const sec = s % 60;
      return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
    }
    const m = Math.floor(s / 60);
    const sec = s % 60;
    return `${m}:${String(sec).padStart(2, '0')}`;
  }

  function updateTimeUI(): void {
    const left = localRemaining + phoneKept;
    timeLeft = formatTimeRemaining(left);
    leftPart = limitSeconds ? left / limitSeconds : 0;
    const minutesLeft = Math.ceil(localRemaining / 60);
    tone = localRemaining === 0 ? 'danger' : minutesLeft <= 10 ? 'warn' : 'ok';
  }

  async function syncTime(): Promise<void> {
    try {
      const response = (await chrome.runtime.sendMessage({ type: 'getTimeLeft' })) as {
        remaining: number;
        tracking?: boolean;
      };
      if (response && typeof response.remaining === 'number') {
        localRemaining = response.remaining;
        isTracking = response.tracking ?? false;
        updateTimeUI();
      }
    } catch {
      // Extension context invalidated
    }
  }

  function startTicking(): void {
    if (tickInterval) return;

    syncTime();

    tickInterval = setInterval(() => {
      if (isTracking) {
        localRemaining = Math.max(0, localRemaining - 1);
        updateTimeUI();
      }
    }, 1000);

    syncInterval = setInterval(syncTime, 2000);
  }

  function stopTicking(): void {
    if (tickInterval) {
      clearInterval(tickInterval);
      tickInterval = null;
    }
    if (syncInterval) {
      clearInterval(syncInterval);
      syncInterval = null;
    }
  }

  // ---------- lock-in mode ----------
  const END_SENTENCE = 'I am choosing to stop before the timer ends';
  const END_WAIT_MS = 30_000;
  const LENGTHS = [25, 50, 90]; // one-tap session lengths

  let focus: FocusState | null = $state(null);
  let unrated: FocusUnrated | null = $state(null); // last session, until you say how it went
  let focusTask = $state('');
  let focusMinutes = $state(60);
  let now = $state(Date.now());
  let ending = $state(false);
  let endText = $state('');
  let endReadyAt = $state(0); // when the wait is over, once the sentence has been typed
  let clockInterval: ReturnType<typeof setInterval> | null = null;

  const canEnd = $derived(endReadyAt > 0 && now >= endReadyAt);

  const send = (type: string, extra: Record<string, unknown> = {}): Promise<unknown> =>
    chrome.runtime.sendMessage({ type, ...extra });

  function clock(ms: number): string {
    const s = Math.ceil(ms / 1000);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
  }

  function onFocusChange(
    changes: Record<string, chrome.storage.StorageChange>,
    area: string
  ): void {
    if (area !== 'local') return;
    if (changes.focusUnrated)
      unrated = (changes.focusUnrated.newValue as FocusUnrated | null | undefined) || null;
    if (!changes.focus) return;
    focus = (changes.focus.newValue as FocusState | null | undefined) || null;
    ending = false;
    endText = '';
    endReadyAt = 0;
    render();
  }

  function startFocus(e: Event): void {
    e.preventDefault();
    if (focusTask.trim()) send('focusStart', { task: focusTask.trim(), minutes: focusMinutes });
  }

  // The wait starts once the sentence is typed, and resets if it's changed.
  function checkEnd(): void {
    const typed = endText.trim().toLowerCase() === END_SENTENCE.toLowerCase();
    if (typed && !endReadyAt) endReadyAt = Date.now() + END_WAIT_MS;
    if (!typed) endReadyAt = 0;
  }

  function openAnalytics(): void {
    chrome.tabs.create({ url: chrome.runtime.getURL('src/pages/analytics/index.html') });
  }

  function openSettings(): void {
    chrome.runtime.openOptionsPage();
  }

  async function render(): Promise<void> {
    const st = await loadState();

    if (st.lastError) {
      notice = "Couldn't reach the database. Your local blocks still apply.";
      showNotice = true;
    }

    localRemaining = Math.max(0, st.limit - st.used);
    phoneKept = Math.max(0, st.held - st.phone);
    limitSeconds = st.limit;
    usedText = `${Math.floor((st.web + st.phone) / 60)} of ${st.settings.daily_limit_minutes} min used`;
    const kept = Math.ceil((st.held - st.phone) / 60);
    phoneText =
      kept > 0
        ? (localRemaining === 0 ? 'Websites used up · ' : '') +
          `${kept} min of it kept for the phone` +
          (st.phone >= 60 ? ` (${Math.floor(st.phone / 60)} min used there)` : '')
        : '';
    updateTimeUI();

    startTicking();

    // Active blocks
    const active = st.blocks.filter(
      (b) => b.kind !== 'allow' && b.schedule && schedActive(b.schedule)
    );
    const groups: Record<string, string[]> = {};
    for (const b of active) {
      const end = b.schedule!.end;
      (groups[end] = groups[end] || []).push(b.target);
    }
    activeBlocks = Object.entries(groups).map(([end, targets]) => ({
      text: targets.join(', '),
      until: `until ${timeLabel(end)}`
    }));
    const yt = st.settings.yt_minimize_schedule;
    if (!st.focus && yt && schedActive(yt)) {
      activeBlocks.push({
        text: 'YouTube feeds, Shorts and recommendations',
        until: `until ${timeLabel(yt.end)}`
      });
    }
    if (st.out) {
      activeBlocks.push({ text: 'All social media, daily limit used up', until: 'until midnight' });
    }
  }

  onMount(async () => {
    render();
    const st = await loadState();
    focus = st.focus;
    focusMinutes = st.focusConfig.minutes;
    const saved = (await chrome.storage.local.get('focusUnrated')) as {
      focusUnrated?: FocusUnrated | null;
    };
    unrated = saved.focusUnrated || null;
    chrome.storage.onChanged.addListener(onFocusChange);
    clockInterval = setInterval(() => (now = Date.now()), 1000);
  });

  onDestroy(() => {
    stopTicking();
    chrome.storage.onChanged.removeListener(onFocusChange);
    if (clockInterval) clearInterval(clockInterval);
  });
</script>

<header>
  <Logo />
  <div>
    <button class="icon quiet" aria-label="Analytics" title="Analytics" onclick={openAnalytics}>
      <Icon name="chart" />
    </button>
    <button class="icon quiet" aria-label="Settings" title="Settings" onclick={openSettings}>
      <Icon name="settings" />
    </button>
  </div>
</header>

<main>
  {#if showNotice}
    <div class="warn-line">{notice}</div>
  {/if}

  {#if unrated}
    <section>
      <span class="wrap-text">How did <b>{unrated.task}</b> go?</span>
      <div class="line">
        <button onclick={() => send('focusOutcome', { outcome: 'done' })}>Done</button>
        <button onclick={() => send('focusOutcome', { outcome: 'partly' })}>Partly</button>
        <button onclick={() => send('focusOutcome', { outcome: 'pulled' })}>Got pulled away</button>
      </div>
    </section>
  {/if}

  {#if focus}
    <section class="session">
      <Ring
        value={focus.phase === 'break' ? 1 : focusLeft(focus, now) / focus.totalMs}
        size={136}
        width={9}
        tone={focus.phase === 'break' ? 'ok' : focus.phase === 'paused' ? 'muted' : 'accent'}
      >
        <strong class="num">{clock(focusLeft(focus, now))}</strong>
        <span class="muted small">
          {focus.phase === 'break' ? 'Break' : focus.phase === 'paused' ? 'Paused' : 'Locked in'}
        </span>
      </Ring>
      <b class="wrap-text">{focus.task}</b>
      <div class="line">
        {#if focus.phase === 'break'}
          <button onclick={() => send('focusSkipBreak')}>End break</button>
        {:else}
          {#if focus.phase === 'paused'}
            <button class="primary" onclick={() => send('focusResume')}>Resume</button>
          {:else}
            <button onclick={() => send('focusPause')}>Pause</button>
          {/if}
          <button class="quiet" aria-expanded={ending} onclick={() => (ending = !ending)}
            >End early</button
          >
        {/if}
      </div>
      {#if ending && focus.phase !== 'break'}
        <div class="end">
          <label for="end-text">To end early, type: <i>{END_SENTENCE}</i></label>
          <input
            id="end-text"
            type="text"
            bind:value={endText}
            oninput={checkEnd}
            onpaste={(e) => e.preventDefault()}
            ondrop={(e) => e.preventDefault()}
            autocomplete="off"
          />
          <button disabled={!canEnd} onclick={() => send('focusEnd')}>
            {endReadyAt && !canEnd
              ? `Wait ${Math.ceil((endReadyAt - now) / 1000)}s`
              : 'End session'}
          </button>
        </div>
      {/if}
    </section>
  {/if}

  <section class="today">
    <Ring value={leftPart} size={64} width={7} {tone}>
      <span class="num small">{Math.round(leftPart * 100)}%</span>
    </Ring>
    <div>
      <span class="muted">Social media left today</span>
      <strong class="num">{timeLeft}</strong>
      <span class="muted small">{usedText}</span>
      {#if phoneText}<span class="muted small">{phoneText}</span>{/if}
    </div>
  </section>

  {#if !focus}
    <form onsubmit={startFocus}>
      <label for="task">What are you working on?</label>
      <input
        id="task"
        type="text"
        bind:value={focusTask}
        placeholder="e.g. Chapter 3 notes"
        maxlength="80"
        autocomplete="off"
        required
      />
      <div class="line">
        <span class="seg">
          {#each LENGTHS as m (m)}
            <button
              type="button"
              aria-label="{m} minutes"
              aria-pressed={focusMinutes === m}
              onclick={() => (focusMinutes = m)}>{m}</button
            >
          {/each}
        </span>
        <input
          type="number"
          bind:value={focusMinutes}
          min="1"
          max="480"
          aria-label="Session length in minutes"
          required
        />
        <span class="muted">min</span>
      </div>
      <button class="primary big">Lock in</button>
    </form>
  {/if}

  <section>
    <span class="muted">Blocked right now</span>
    <ul>
      <!-- eslint-disable-next-line svelte/require-each-key -- entries may repeat -->
      {#each activeBlocks as item}
        <li><span>{item.text}</span><span class="muted small">{item.until}</span></li>
      {:else}
        <li>Only your always-on blocks</li>
      {/each}
    </ul>
  </section>
</main>

<style>
  :global(body) {
    width: 360px;
    font-size: 13px;
  }
  header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 12px 10px 10px 16px;
  }
  header div {
    display: flex;
  }
  main {
    display: grid;
    gap: 10px;
    padding: 0 12px 12px;
  }
  section,
  form {
    padding: 14px;
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: var(--radius);
  }
  .today {
    display: flex;
    align-items: center;
    gap: 16px;
  }
  .today div > span {
    display: block;
  }
  .today strong {
    display: block;
    font-size: 26px;
    font-weight: 600;
    line-height: 1.25;
    letter-spacing: -0.02em;
  }
  form {
    display: grid;
    gap: 10px;
  }
  form label {
    font-weight: 500;
  }
  .line {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .line input[type='number'] {
    width: 64px;
    margin-left: auto;
  }
  .big {
    min-height: 40px;
    font-weight: 600;
  }
  section > .line {
    margin-top: 10px;
  }
  .session {
    display: grid;
    justify-items: center;
    padding: 20px 14px 16px;
    text-align: center;
  }
  .session strong {
    font-size: 32px;
    font-weight: 600;
    line-height: 1.2;
    letter-spacing: -0.03em;
  }
  .session > b {
    margin-top: 14px;
    font-size: 15px;
    font-weight: 600;
  }
  .wrap-text {
    overflow-wrap: anywhere;
  }
  .end {
    display: grid;
    gap: 8px;
    width: 100%;
    margin-top: 14px;
    padding-top: 14px;
    border-top: 1px solid var(--line);
    text-align: left;
  }
  .end label {
    color: var(--muted);
  }
  .end i {
    color: var(--fg);
    user-select: none;
  }
  ul {
    list-style: none;
    margin: 6px 0 0;
    padding: 0;
  }
  li {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 14px;
    padding: 7px 0;
    border-top: 1px solid var(--line);
    overflow-wrap: anywhere;
  }
  li:first-child {
    border-top: 0;
  }
  li:last-child {
    padding-bottom: 0;
  }
  li .small {
    flex: none;
  }
  .warn-line {
    padding: 9px 12px;
    border-radius: 10px;
    background: var(--accent-soft);
    color: var(--accent);
    font-size: 12px;
  }
</style>
