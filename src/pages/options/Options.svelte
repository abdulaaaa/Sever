<script lang="ts">
  import { onMount } from 'svelte';
  import Ask from '../../lib/ui/Ask.svelte';
  import Icon from '../../lib/ui/Icon.svelte';
  import Ring from '../../lib/ui/Ring.svelte';
  import Shell from '../../lib/ui/Shell.svelte';
  import { sectionFrom } from '../../lib/ui/nav';
  import { loadState } from '../../lib/utils/state';
  import { cleanTarget, normHost } from '../../lib/utils/match';
  import {
    scheduleLabel,
    schedActive,
    isSettingsLocked,
    nextUnlockTime,
    lockClock
  } from '../../lib/utils/schedule';
  import { videoId } from '../../lib/utils/focus';
  import {
    updateSettings,
    insertBlock,
    deleteBlock,
    updateBlock,
    queueChange,
    fetchPending,
    cancelPending,
    LockedError
  } from '../../lib/services/supa';
  import { opsFor, planSave, splitPatch, changeLabel, timeLeft } from '../../lib/utils/queue';
  import { watchSquash } from '../../lib/utils/watch';
  import { openDelay, MAX_OPEN_DELAY } from '../../lib/utils/gate';
  import { windowMinutes, MAX_ACCESS_WINDOW } from '../../lib/utils/window';
  import type {
    ExtensionState,
    Block,
    ChangeOp,
    PendingChange,
    Schedule,
    Settings
  } from '../../lib/types';

  let section = $state(sectionFrom(location.hash));
  let asker: Ask;

  let st = $state<ExtensionState | null>(null);
  let toastText = $state('');
  let toastVisible = $state(false);
  let toastTimer: ReturnType<typeof setTimeout> | null = null;
  let pending: PendingChange[] = $state([]);
  let pendingError = $state('');
  let queuedLabels: string[] = []; // changes queued by the save in progress

  // Form inputs
  let limitValue = $state(80);
  let delayValue = $state(30);
  let windowValue = $state(5);
  let budgetInput = $state('');
  let personName = $state('');
  let personLink = $state('');
  let alwaysLink = $state('');
  let alwaysKind = $state<'page' | 'site'>('page');
  let schedLink = $state('');
  let schedKind = $state<'site' | 'page'>('site');
  let schedStart = $state('21:00');
  let schedEnd = $state('12:00');
  let schedDays = $state<number[]>([0, 1, 2, 3, 4, 5, 6]);
  let schedAllDay = $state(false);
  let allowLink = $state('');

  // Settings lock
  let isLocked = $state(false);
  let lockNextUnlock = $state('');
  let lockEnabled = $state(false);
  let lockStart = $state('09:00');
  let lockEnd = $state('10:00');
  let lockDays = $state<number[]>([0, 1, 2, 3, 4, 5, 6]);

  // Minimize YouTube
  let ytEnabled = $state(false);
  let ytActive = $state(false);
  let ytStart = $state('21:00');
  let ytEnd = $state('12:00');
  let ytDays = $state<number[]>([0, 1, 2, 3, 4, 5, 6]);

  // Lock-in mode
  let focusOn = $state(false); // a session is running: sites can be added but not removed
  let focusMinutes = $state(60);
  let focusBreak = $state(10);
  let focusVideo = $state('');
  let focusSites: string[] = $state([]);
  let focusSiteInput = $state('');
  let focusDirty = false; // unsaved edits in the lock-in fields: don't overwrite them when a sync lands

  // Fields with unsaved edits, so a background sync doesn't overwrite what is being typed.
  type Field = 'limit' | 'delay' | 'window' | 'yt' | 'lock';
  let edited: Partial<Record<Field, boolean>> = $state({});

  // Data arrays
  let budgetSites: string[] = $state([]);
  let personGroups: Array<{ name: string; blocks: Block[] }> = $state([]);
  let personNames: string[] = $state([]);
  let alwaysBlocks: Block[] = $state([]);
  let scheduledBlocks: Array<{ block: Block; label: string; isActive: boolean }> = $state([]);
  let allowedBlocks: Block[] = $state([]);

  const saved = $derived(st?.settings);
  const timeRemaining = $derived(
    st ? Math.max(0, st.limit - st.used + Math.max(0, st.held - st.phone)) : 0
  );
  const usedPart = $derived(st?.limit ? 1 - timeRemaining / st.limit : 0);

  // Summary tiles
  function activeCount(s: ExtensionState): number {
    return s.blocks.filter((b) => b.kind !== 'allow' && (!b.schedule || schedActive(b.schedule)))
      .length;
  }

  function fmtMin(secs: number): string {
    const m = Math.max(0, Math.round(secs / 60));
    return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`;
  }

  const DAYS: [number, string][] = [
    [1, 'Mon'],
    [2, 'Tue'],
    [3, 'Wed'],
    [4, 'Thu'],
    [5, 'Fri'],
    [6, 'Sat'],
    [0, 'Sun']
  ];

  function toast(text: string): void {
    toastText = text;
    toastVisible = true;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastVisible = false;
    }, 2600);
  }

  async function syncNow(): Promise<void> {
    await chrome.runtime.sendMessage({ type: 'sync' });
  }

  async function loadPending(): Promise<void> {
    try {
      pending = await fetchPending();
      pendingError = '';
    } catch (e) {
      const msg = (e as Error).message;
      // Before queue.sql is run there is no table, so nothing can be pending.
      if (/pending_changes|PGRST205|does not exist/.test(msg)) {
        pending = [];
        pendingError = '';
      } else {
        pendingError = msg === 'signed-out' ? 'Sign in to see them.' : msg;
      }
    }
  }

  // Every save goes through here. Changes that loosen Sever while the settings lock is on are
  // queued for 24 hours (a refusal from the database also queues them); the rest apply now.
  // `patch` is a settings change, `blockOps` are changes to blocks.
  async function apply(patch: Partial<Settings> | null, blockOps: ChangeOp[] = []): Promise<void> {
    const s = st!;
    const patchOps = patch ? opsFor(patch, s.settings) : [];
    const plan = planSave([...patchOps, ...blockOps], s.settings, s.blocks, isLocked);
    const queue = [...plan.queue];
    const label = (op: ChangeOp) => changeLabel(op, s.blocks);
    const labels = new Map(plan.now.concat(plan.queue).map((op) => [op, label(op)]));

    if (patch) {
      const save = splitPatch(patch, plan.queue, s.settings);
      if (Object.keys(save).length) {
        try {
          await saveSettings(save);
        } catch (e) {
          // The database says it's locked though this page thought not (its clock or the
          // schedule disagree). Queue the parts that loosen, and still save the rest.
          if (!(e instanceof LockedError)) throw e;
          const mine = plan.now.filter((op) => patchOps.includes(op));
          const late = planSave(mine, s.settings, s.blocks, true).queue;
          if (!late.length) throw e;
          queue.push(...late);
          const rest = splitPatch(patch, [...plan.queue, ...late], s.settings);
          if (Object.keys(rest).length) await saveSettings(rest);
        }
      }
    }
    for (const op of plan.now) {
      if (patchOps.includes(op)) continue;
      try {
        if (op.op === 'blocks_delete') for (const id of op.ids) await deleteBlock(id);
        else if (op.op === 'block_update') await updateBlock(op.id, op.updates);
        else if (op.op === 'allow_add')
          await insertBlock({ person: null, schedule: null, kind: 'allow', target: op.target });
      } catch (e) {
        if (!(e instanceof LockedError)) throw e;
        queue.push(op);
      }
    }
    for (const op of queue) {
      await queueChange(op, labels.get(op) ?? label(op));
      queuedLabels.push(labels.get(op) ?? label(op));
    }
  }

  async function run(action: () => Promise<unknown>, done?: string): Promise<void> {
    queuedLabels = [];
    try {
      await action();
      await syncNow();
      edited = {}; // show what was saved, or the old value if the change was queued
      await render();
      await loadPending();
      if (queuedLabels.length)
        toast(`Queued: ${queuedLabels.join('; ')}. It applies in 24 hours unless you cancel it.`);
      else if (done) toast(done);
    } catch (e) {
      const err = e as Error;
      toast(err.message === 'signed-out' ? 'Sign in first.' : "Couldn't save: " + err.message);
    }
  }

  function addBlock(row: Partial<Block>): Promise<unknown> {
    return insertBlock({ person: null, schedule: null, ...row });
  }

  // Said before anything that loosens Sever, so the wait isn't a surprise.
  const waitNote = (): string | undefined =>
    isLocked
      ? 'Settings are locked, so this waits 24 hours. You can cancel it until then.'
      : undefined;

  async function confirmed(title: string, ok: string): Promise<boolean> {
    return (await asker.ask({ title, body: waitNote(), ok, danger: true })) !== null;
  }

  async function removeBlock(b: Block): Promise<void> {
    if (!(await confirmed(`Remove ${b.target}?`, 'Remove'))) return;
    run(() => apply(null, [{ op: 'blocks_delete', ids: [b.id] }]), 'Removed.');
  }

  async function handleCancel(id: string): Promise<void> {
    try {
      await cancelPending(id);
      await loadPending();
      toast('Cancelled.');
    } catch (e) {
      toast("Couldn't cancel: " + (e as Error).message);
    }
  }

  async function editPersonName(oldName: string): Promise<void> {
    const newName = await asker.ask({ title: `Rename ${oldName}`, ok: 'Rename', input: oldName });
    if (!newName || newName.trim() === '' || newName.trim() === oldName) return;
    const trimmed = newName.trim();
    const blocksToUpdate = st!.blocks.filter((b) => b.person === oldName);
    const { [oldName]: moved, ...terms } = st!.settings.person_terms || {};
    run(
      () =>
        apply(moved ? { person_terms: { ...terms, [trimmed]: moved } } : null, [
          ...blocksToUpdate.map((b): ChangeOp => ({
            op: 'block_update',
            id: b.id,
            updates: { person: trimmed }
          }))
        ]),
      `Renamed to "${trimmed}".`
    );
  }

  function saveFocus(patch: Record<string, unknown>, done: string): void {
    run(() => apply({ focus_config: { ...st!.focusConfig, ...patch } }), done);
  }

  function handleFocusSave(e: Event): void {
    e.preventDefault();
    const video = focusVideo.trim();
    if (video && !videoId(video)) {
      toast("That doesn't look like a YouTube video link.");
      return;
    }
    const whole = (n: unknown, min: number, max: number): boolean =>
      typeof n === 'number' && Number.isInteger(n) && n >= min && n <= max;
    if (!whole(focusMinutes, 1, 480)) {
      toast('Sessions can be 1 to 480 minutes.');
      return;
    }
    if (!whole(focusBreak, 0, 60)) {
      toast('Breaks can be 0 to 60 minutes.');
      return;
    }
    focusDirty = false;
    saveFocus({ minutes: focusMinutes, breakMinutes: focusBreak, video }, 'Saved.');
  }

  function handleAddFocusSite(e: Event): void {
    e.preventDefault();
    const site = cleanTarget(focusSiteInput, 'site');
    if (!site) {
      toast('Enter a website, e.g. bbc.co.uk');
      return;
    }
    if (site === 'youtube.com') {
      toast('YouTube is already cut down to search and watching during a session.');
      return;
    }
    focusSiteInput = '';
    saveFocus({ sites: [...new Set([...focusSites, site])] }, 'Added.');
  }

  function handleRemoveFocusSite(site: string): void {
    if (focusOn) {
      toast("Sites can't be removed during a session.");
      return;
    }
    saveFocus({ sites: focusSites.filter((s) => s !== site) }, 'Removed.');
  }

  // Extra names and usernames that count as looking a person up.
  function personTerms(name: string): string[] {
    return st?.settings.person_terms?.[name] || [];
  }

  async function addTerm(name: string): Promise<void> {
    const term = await asker.ask({
      title: `Another name for ${name}`,
      body: 'Searches for this name or username will be blocked too.',
      ok: 'Add',
      input: ''
    });
    if (!term) return;
    if (watchSquash(term).length < 3) {
      toast('Too short to match safely.');
      return;
    }
    const all = st!.settings.person_terms || {};
    run(
      () =>
        apply({
          person_terms: { ...all, [name]: [...new Set([...(all[name] || []), term])] }
        }),
      'Added.'
    );
  }

  function removeTerm(name: string, term: string): void {
    const all = st!.settings.person_terms || {};
    run(
      () =>
        apply({
          person_terms: { ...all, [name]: (all[name] || []).filter((t) => t !== term) }
        }),
      'Removed.'
    );
  }

  function saveSettings(patch: Partial<Settings>): Promise<unknown> {
    return updateSettings(st!.session!.user.id, patch);
  }

  function exists(
    kind: string,
    target: string,
    extra: (b: Block) => boolean = () => true
  ): boolean {
    return st!.blocks.some((b) => b.kind === kind && b.target === target && extra(b));
  }

  async function render(): Promise<void> {
    st = await loadState();

    // Daily limit
    if (!edited.limit) limitValue = st.settings.daily_limit_minutes;
    if (!edited.delay) delayValue = openDelay(st.settings);
    if (!edited.window) windowValue = windowMinutes(st.settings);
    budgetSites = [...st.settings.budget_sites];

    // People
    const names = [...new Set(st.blocks.filter((b) => b.person).map((b) => b.person))] as string[];
    personNames = names;
    personGroups = names.map((name) => ({
      name,
      blocks: st!.blocks.filter((b) => b.person === name)
    }));

    // Always blocked
    alwaysBlocks = st.blocks.filter((b) => b.kind !== 'allow' && !b.person && !b.schedule);

    // Scheduled
    scheduledBlocks = st.blocks
      .filter((b) => b.kind !== 'allow' && b.schedule)
      .map((b) => ({
        block: b,
        label: scheduleLabel(b.schedule!),
        isActive: schedActive(b.schedule!)
      }));

    // Allowed
    allowedBlocks = st.blocks.filter((b) => b.kind === 'allow');

    // Lock-in mode
    focusOn = !!st.focus;
    if (!focusDirty) {
      focusMinutes = st.focusConfig.minutes;
      focusBreak = st.focusConfig.breakMinutes;
      focusVideo = st.focusConfig.video;
    }
    focusSites = [...st.focusConfig.sites];

    // Minimize YouTube
    const ytSched = st.settings.yt_minimize_schedule;
    ytEnabled = !!ytSched;
    ytActive = !!ytSched && schedActive(ytSched);
    if (ytSched && !edited.yt) {
      ytStart = ytSched.start;
      ytEnd = ytSched.end;
      ytDays = [...ytSched.days];
    }

    // Settings lock
    const lockSched = st.settings.settings_unlock_schedule;
    lockEnabled = !!lockSched;
    if (lockSched) {
      if (!edited.lock) {
        lockStart = lockSched.start;
        lockEnd = lockSched.end;
        lockDays = [...lockSched.days];
      }
      isLocked = isSettingsLocked(st.settings);
      lockNextUnlock = isLocked ? nextUnlockTime(lockSched, lockClock(st.settings)) : '';
    } else {
      isLocked = false;
      lockNextUnlock = '';
    }
  }

  // Form handlers

  function handleLimitSubmit(e: Event): void {
    e.preventDefault();
    const v = Math.round(Number(limitValue));
    if (!(v >= 1 && v <= 1440)) {
      toast('Enter a number of minutes.');
      return;
    }
    run(() => apply({ daily_limit_minutes: v }), 'Limit saved.');
  }

  function handleDelaySubmit(e: Event): void {
    e.preventDefault();
    const v = Math.round(Number(delayValue));
    if (!(v >= 0 && v <= MAX_OPEN_DELAY)) {
      toast(`Enter 0 to ${MAX_OPEN_DELAY} seconds.`);
      return;
    }
    run(() => apply({ open_delay_seconds: v }), v ? 'Wait saved.' : 'Wait turned off.');
  }

  function handleWindowSubmit(e: Event): void {
    e.preventDefault();
    const v = Math.round(Number(windowValue));
    if (!(v >= 1 && v <= MAX_ACCESS_WINDOW)) {
      toast(`Enter 1 to ${MAX_ACCESS_WINDOW} minutes.`);
      return;
    }
    run(() => apply({ access_window_minutes: v }), 'Access window saved.');
  }

  async function handleRemoveBudgetSite(site: string): Promise<void> {
    if (focusOn) {
      toast("Sites can't be removed during a session.");
      return;
    }
    if (!(await confirmed(`Stop counting ${site} toward the daily limit?`, 'Stop counting')))
      return;
    run(
      () => apply({ budget_sites: st!.settings.budget_sites.filter((s) => s !== site) }),
      'Removed.'
    );
  }

  function handleAddBudget(e: Event): void {
    e.preventDefault();
    const t = cleanTarget(budgetInput, 'site');
    if (!t) {
      toast("That doesn't look like a website.");
      return;
    }
    if (st!.settings.budget_sites.map(normHost).includes(t)) {
      toast('Already counted.');
      return;
    }
    run(() => apply({ budget_sites: [...st!.settings.budget_sites, t] }), `Added ${t}.`).then(
      () => {
        budgetInput = '';
      }
    );
  }

  function handleAddPerson(e: Event): void {
    e.preventDefault();
    const name = personName.trim();
    const t = cleanTarget(personLink, 'page');
    if (!name) {
      toast('Add a name.');
      return;
    }
    if (!t) {
      toast("That doesn't look like a link.");
      return;
    }
    if (exists('page', t, (b) => !!b.person)) {
      toast('Already blocked.');
      return;
    }
    run(
      () => addBlock({ kind: t.includes('/') ? 'page' : 'site', target: t, person: name }),
      `Blocked ${t}.`
    ).then(() => {
      personLink = '';
    });
  }

  function handleAddAlways(e: Event): void {
    e.preventDefault();
    const t = cleanTarget(alwaysLink, alwaysKind);
    if (!t) {
      toast("That doesn't look like a link.");
      return;
    }
    const k = t.includes('/') ? 'page' : 'site';
    if (exists(k, t, (b) => !b.schedule && !b.person)) {
      toast('Already blocked.');
      return;
    }
    run(() => addBlock({ kind: k, target: t }), `Blocked ${t}.`).then(() => {
      alwaysLink = '';
    });
  }

  function handleAddScheduled(e: Event): void {
    e.preventDefault();
    const t = cleanTarget(schedLink, schedKind);
    if (!t) {
      toast("That doesn't look like a link.");
      return;
    }
    if (schedDays.length === 0) {
      toast('Pick at least one day.');
      return;
    }
    const start = schedAllDay ? '00:00' : schedStart;
    const end = schedAllDay ? '00:00' : schedEnd;
    const schedule: Schedule = { start, end, days: [...schedDays].sort() };
    run(
      () => addBlock({ kind: t.includes('/') ? 'page' : 'site', target: t, schedule }),
      `Scheduled ${t}.`
    ).then(() => {
      schedLink = '';
    });
  }

  function handleAddAllow(e: Event): void {
    e.preventDefault();
    const t = cleanTarget(allowLink, 'page');
    if (!t) {
      toast("That doesn't look like a link.");
      return;
    }
    if (focusOn) {
      toast("Pages can't be allowed during a session.");
      return;
    }
    if (exists('allow', t)) {
      toast('Already allowed.');
      return;
    }
    run(() => apply(null, [{ op: 'allow_add', target: t }]), `Allowed ${t}.`).then(() => {
      allowLink = '';
    });
  }

  function toggleSchedDay(day: number): void {
    if (schedDays.includes(day)) {
      schedDays = schedDays.filter((d) => d !== day);
    } else {
      schedDays = [...schedDays, day];
    }
  }

  function toggleLockDay(day: number): void {
    if (lockDays.includes(day)) {
      lockDays = lockDays.filter((d) => d !== day);
    } else {
      lockDays = [...lockDays, day];
    }
  }

  function toggleYtDay(day: number): void {
    ytDays = ytDays.includes(day) ? ytDays.filter((d) => d !== day) : [...ytDays, day];
  }

  // Turning it on is always allowed. Once on, turning it off or changing the hours while locked
  // is queued for 24 hours.
  async function handleYtToggle(e: Event): Promise<void> {
    const box = e.target as HTMLInputElement;
    await toggleYt();
    box.checked = ytEnabled; // a queued change leaves it as it was
  }

  function toggleYt(): Promise<void> {
    if (ytEnabled) {
      return run(() => apply({ yt_minimize_schedule: null }), 'YouTube back to normal.');
    }
    if (ytDays.length === 0) {
      toast('Pick at least one day.');
      return Promise.resolve();
    }
    const schedule: Schedule = { start: ytStart, end: ytEnd, days: [...ytDays].sort() };
    return run(() => apply({ yt_minimize_schedule: schedule }), 'YouTube will be minimized.');
  }

  function handleYtScheduleSave(e: Event): void {
    e.preventDefault();
    if (ytDays.length === 0) {
      toast('Pick at least one day.');
      return;
    }
    const schedule: Schedule = { start: ytStart, end: ytEnd, days: [...ytDays].sort() };
    run(() => apply({ yt_minimize_schedule: schedule }), 'Schedule saved.');
  }

  async function handleLockToggle(e: Event): Promise<void> {
    const box = e.target as HTMLInputElement;
    await toggleLock();
    box.checked = lockEnabled; // a queued change leaves it as it was
  }

  async function toggleLock(): Promise<void> {
    if (lockEnabled) {
      // Turning off
      await run(() => apply({ settings_unlock_schedule: null }), 'Lock disabled.');
    } else {
      // Turning on
      if (lockDays.length === 0) {
        toast('Pick at least one day.');
        return;
      }
      const schedule: Schedule = { start: lockStart, end: lockEnd, days: [...lockDays].sort() };
      await run(() => apply({ settings_unlock_schedule: schedule }), 'Lock enabled.');
    }
  }

  async function handleLockScheduleSave(e: Event): Promise<void> {
    e.preventDefault();
    if (lockDays.length === 0) {
      toast('Pick at least one day.');
      return;
    }
    const schedule: Schedule = { start: lockStart, end: lockEnd, days: [...lockDays].sort() };
    run(() => apply({ settings_unlock_schedule: schedule }), 'Schedule saved.');
  }

  onMount(() => {
    render();
    loadPending();

    const handleHash = () => {
      section = sectionFrom(location.hash);
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', handleHash);

    const handleStorageChange = (changes: Record<string, chrome.storage.StorageChange>) => {
      if (
        changes.cache ||
        changes.session ||
        changes.syncedAt ||
        changes.lastError ||
        changes.focus
      ) {
        render();
      }
    };

    chrome.storage.onChanged.addListener(handleStorageChange);

    return () => {
      window.removeEventListener('hashchange', handleHash);
      chrome.storage.onChanged.removeListener(handleStorageChange);
    };
  });
</script>

{#snippet head(title: string, text: string)}
  <header class="page-head">
    <h1>{title}</h1>
    <p>{text}</p>
  </header>
{/snippet}

{#snippet dayPicker(picked: number[], toggle: (day: number) => void)}
  <span class="days">
    {#each DAYS as [day, label] (day)}
      <label>
        <input type="checkbox" checked={picked.includes(day)} onchange={() => toggle(day)} />
        {label}
      </label>
    {/each}
  </span>
{/snippet}

{#snippet chip(text: string, remove: () => void, disabled = false)}
  <span class="chip">
    {text}
    <button type="button" aria-label="Remove {text}" onclick={remove} {disabled}>
      <Icon name="x" size={13} />
    </button>
  </span>
{/snippet}

{#snippet blockRow(block: Block, tag: string, on = false, note = '')}
  <li>
    <span class="text">
      <b>{block.target}</b>
      {#if note}<small>{note}</small>{/if}
    </span>
    {#if tag}<span class="tag" class:on>{tag}</span>{/if}
    <button type="button" class="quiet" onclick={() => removeBlock(block)}>Remove</button>
  </li>
{/snippet}

<Shell current={section} pending={pending.length}>
  {#if isLocked}
    <div class="notice">
      <Icon name="lock" />
      <div>
        <strong>Settings are locked until {lockNextUnlock}</strong><br />
        <span class="muted"
          >Stricter changes apply now. Changes that loosen Sever wait 24 hours, and you can cancel
          them.</span
        >
      </div>
    </div>
  {/if}

  {#if section === 'overview'}
    {@render head('Overview', 'Changes reach all your Chrome profiles within about a minute.')}

    {#if st}
      <div class="panel today">
        <Ring value={usedPart} size={104} width={9} tone={st.out ? 'danger' : 'accent'}>
          <b class="num">{Math.round(usedPart * 100)}%</b>
          <span class="muted small">used</span>
        </Ring>
        <div>
          <span class="muted">Social media time left today</span>
          <strong class="num">{fmtMin(timeRemaining)}</strong>
          <span class="muted"
            >of {fmtMin(st.limit)} · <a href="../analytics/index.html">See analytics</a></span
          >
        </div>
      </div>
      <div class="tiles">
        <div class="tile">
          <span class="muted">Blocks active now</span>
          <b>{activeCount(st)}</b>
        </div>
        <div class="tile">
          <span class="muted">Settings lock</span>
          <b>{!lockEnabled ? 'Off' : isLocked ? 'Locked' : 'Unlocked'}</b>
        </div>
        <div class="tile">
          <span class="muted">Lock-in session</span>
          <b>{focusOn ? 'Running' : 'Off'}</b>
        </div>
      </div>
    {/if}

    <h2>Pending changes</h2>
    <div class="panel">
      <ul>
        {#if pendingError}
          <li>
            <span class="text">Couldn't load pending changes ({pendingError}).</span>
            <button type="button" class="quiet" onclick={loadPending}>Retry</button>
          </li>
        {/if}
        {#each pending as change (change.id)}
          <li>
            <span class="text">
              <b>{change.label}</b>
              <small>{timeLeft(change.apply_after)}</small>
            </span>
            <button type="button" class="quiet" onclick={() => handleCancel(change.id)}
              >Cancel</button
            >
          </li>
        {:else}
          {#if !pendingError}
            <li class="empty">
              Nothing waiting. Changes that loosen Sever while it's locked show up here for 24
              hours.
            </li>
          {/if}
        {/each}
      </ul>
    </div>
  {:else if section === 'limit'}
    {@render head(
      'Daily limit',
      "Time on these sites is added together across your profiles. When it runs out, they're blocked until midnight."
    )}
    <div class="panel">
      <form class="row" onsubmit={handleLimitSubmit} oninput={() => (edited.limit = true)}>
        <label class="text" for="limit-minutes"
          ><b>Time per day</b><small>Shared by every site below</small></label
        >
        <input
          id="limit-minutes"
          type="number"
          bind:value={limitValue}
          min="1"
          max="1440"
          step="1"
        />
        <span class="unit">minutes</span>
        <button disabled={limitValue === saved?.daily_limit_minutes}>Save</button>
      </form>
      <form class="row" onsubmit={handleDelaySubmit} oninput={() => (edited.delay = true)}>
        <label class="text" for="delay"
          ><b>Wait before opening</b><small
            >Switching tabs starts the wait over. 0 means no wait.</small
          ></label
        >
        <input
          id="delay"
          type="number"
          bind:value={delayValue}
          min="0"
          max={MAX_OPEN_DELAY}
          step="1"
        />
        <span class="unit">seconds</span>
        <button disabled={!!saved && delayValue === openDelay(saved)}>Save</button>
      </form>
      <form class="row" onsubmit={handleWindowSubmit} oninput={() => (edited.window = true)}>
        <label class="text" for="window"
          ><b>Access window</b><small>How long a site stays open before it locks again</small
          ></label
        >
        <input
          id="window"
          type="number"
          bind:value={windowValue}
          min="1"
          max={MAX_ACCESS_WINDOW}
          step="1"
        />
        <span class="unit">minutes</span>
        <button disabled={!!saved && windowValue === windowMinutes(saved)}>Save</button>
      </form>
      <details>
        <summary>How opening a site works</summary>
        <p>
          Click Open, then stay on the tab until the wait ends. Once the site opens, the whole
          access window comes off your daily limit straight away, and the site locks again when it
          ends. You can switch tabs and come back while it runs. Only the time you actually spend on
          the site shows in Analytics. A new length applies to the next window you open.
        </p>
      </details>
    </div>

    <h2>Counted sites</h2>
    <div class="panel pad">
      <div class="chips">
        <!-- eslint-disable-next-line svelte/require-each-key -- entries may repeat -->
        {#each budgetSites as site}
          {@render chip(site, () => handleRemoveBudgetSite(site))}
        {:else}
          <span class="muted">No sites yet.</span>
        {/each}
      </div>
      <form class="add" onsubmit={handleAddBudget}>
        <input
          type="text"
          bind:value={budgetInput}
          placeholder="Add a site, e.g. tiktok.com"
          aria-label="Site to count"
        />
        <button class="primary" disabled={!budgetInput.trim()}>Add site</button>
      </form>
    </div>
  {:else if section === 'lockin'}
    {@render head(
      'Lock-in mode',
      'Start a session from the popup. Until it ends, your daily-limit sites and the sites below are blocked, and YouTube is cut down to search and watching.'
    )}
    <form class="panel" onsubmit={handleFocusSave} oninput={() => (focusDirty = true)}>
      <div class="row">
        <label class="text" for="session"
          ><b>Session length</b><small
            >The popup starts with this, and you can change it there</small
          ></label
        >
        <input
          id="session"
          type="number"
          bind:value={focusMinutes}
          min="1"
          max="480"
          step="1"
          required
        />
        <span class="unit">minutes</span>
      </div>
      <div class="row">
        <label class="text" for="break"><b>Break length</b><small>0 means no break</small></label>
        <input
          id="break"
          type="number"
          bind:value={focusBreak}
          min="0"
          max="60"
          step="1"
          required
        />
        <span class="unit">minutes</span>
      </div>
      <div class="row wrap">
        <label class="text" for="video"
          ><b>Background video</b><small>A YouTube link to play during a session (optional)</small
          ></label
        >
        <input
          id="video"
          class="long"
          type="text"
          bind:value={focusVideo}
          placeholder="youtube.com/watch?v=…"
        />
      </div>
      <div class="row end"><button class="primary">Save</button></div>
    </form>

    <h2>Also blocked during sessions</h2>
    <div class="panel pad">
      <div class="chips">
        <!-- eslint-disable-next-line svelte/require-each-key -- entries may repeat -->
        {#each focusSites as site}
          {@render chip(site, () => handleRemoveFocusSite(site), focusOn)}
        {:else}
          <span class="muted"
            >No extra sites yet. Add news, shopping or anything else that pulls you away.</span
          >
        {/each}
      </div>
      <form class="add" onsubmit={handleAddFocusSite}>
        <input
          type="text"
          bind:value={focusSiteInput}
          placeholder="Add a site, e.g. bbc.co.uk"
          aria-label="Site to block during sessions"
        />
        <button class="primary" disabled={!focusSiteInput.trim()}>Add site</button>
      </form>
    </div>
  {:else if section === 'youtube'}
    {@render head(
      'Minimize YouTube',
      'Hides the home feed, Shorts, recommendations, comments and autoplay during set hours. Search and watching still work.'
    )}
    <form class="panel" onsubmit={handleYtScheduleSave} oninput={() => (edited.yt = true)}>
      <div class="row">
        <label class="text" for="yt-enabled"
          ><b>Minimize on a schedule</b><small
            >{!ytEnabled ? 'Off' : ytActive ? 'On, active now' : 'On, outside its hours now'}</small
          ></label
        >
        <input
          type="checkbox"
          role="switch"
          class="switch"
          id="yt-enabled"
          checked={ytEnabled}
          oninput={(e) => e.stopPropagation()}
          onchange={handleYtToggle}
        />
      </div>
      <div class="row wrap">
        <span class="text"
          ><b>Hours</b><small>9 pm to 12 pm runs overnight into the next day</small></span
        >
        <span class="hours">
          <input type="time" bind:value={ytStart} required aria-label="From" /> to
          <input type="time" bind:value={ytEnd} required aria-label="To" />
        </span>
      </div>
      <div class="row wrap">
        <span class="text"><b>Days</b></span>
        {@render dayPicker(ytDays, toggleYtDay)}
      </div>
      {#if ytEnabled}
        <div class="row end">
          <button class="primary" disabled={!edited.yt}>Save schedule</button>
        </div>
      {/if}
    </form>
  {:else if section === 'always'}
    {@render head(
      'Always blocked',
      'Pages and whole sites that never open. Sever also blocks web proxies, archived copies, X and Reddit mirrors and their direct media links, and forces SafeSearch.'
    )}
    <form class="panel pad add" onsubmit={handleAddAlways}>
      <input
        type="text"
        bind:value={alwaysLink}
        placeholder="Paste a link or website"
        aria-label="Link or website to block"
      />
      <span class="seg">
        <label><input type="radio" bind:group={alwaysKind} value="page" />This page</label>
        <label><input type="radio" bind:group={alwaysKind} value="site" />Whole site</label>
      </span>
      <button class="primary" disabled={!alwaysLink.trim()}>Block</button>
    </form>
    <div class="panel">
      <ul>
        {#each alwaysBlocks as block (block.id)}
          {@render blockRow(block, block.kind === 'site' ? 'Whole site' : 'Page')}
        {:else}
          <li class="empty">Nothing here yet. Paste a link above to block it for good.</li>
        {/each}
      </ul>
    </div>
  {:else if section === 'scheduled'}
    {@render head(
      'Scheduled blocks',
      'Blocked only during set hours. 9 pm to 12 pm runs overnight into the next day.'
    )}
    <form class="panel" onsubmit={handleAddScheduled}>
      <div class="pad add">
        <input
          type="text"
          bind:value={schedLink}
          placeholder="Paste a link or website"
          aria-label="Link or website to block"
        />
        <span class="seg">
          <label><input type="radio" bind:group={schedKind} value="site" />Whole site</label>
          <label><input type="radio" bind:group={schedKind} value="page" />This page</label>
        </span>
      </div>
      <div class="row">
        <label class="text" for="all-day"><b>All day</b></label>
        <input
          type="checkbox"
          role="switch"
          class="switch"
          id="all-day"
          bind:checked={schedAllDay}
        />
      </div>
      {#if !schedAllDay}
        <div class="row wrap">
          <span class="text"><b>Hours</b></span>
          <span class="hours">
            <input type="time" bind:value={schedStart} required aria-label="From" /> to
            <input type="time" bind:value={schedEnd} required aria-label="To" />
          </span>
        </div>
      {/if}
      <div class="row wrap">
        <span class="text"><b>Days</b></span>
        {@render dayPicker(schedDays, toggleSchedDay)}
      </div>
      <div class="row end">
        <button class="primary" disabled={!schedLink.trim()}>Add block</button>
      </div>
    </form>
    <div class="panel">
      <ul>
        {#each scheduledBlocks as item (item.block.id)}
          {@render blockRow(
            item.block,
            item.isActive ? 'Active now' : 'Off now',
            item.isActive,
            (item.block.kind === 'site' ? '' : 'Page · ') + item.label
          )}
        {:else}
          <li class="empty">Nothing scheduled.</li>
        {/each}
      </ul>
    </div>
  {:else if section === 'people'}
    {@render head(
      'People',
      'Always blocked. Searching for their full name or usernames is blocked too, as are profiles that resemble them. A first name on its own is never matched.'
    )}
    <form class="panel pad add" onsubmit={handleAddPerson}>
      <input
        type="text"
        class="name"
        bind:value={personName}
        placeholder="Name"
        aria-label="Name"
        list="names"
      />
      <datalist id="names">
        {#each personNames as name (name)}
          <option value={name}></option>
        {/each}
      </datalist>
      <input
        type="text"
        bind:value={personLink}
        placeholder="Paste a profile link"
        aria-label="Profile link"
      />
      <button class="primary" disabled={!personName.trim() || !personLink.trim()}>Block</button>
    </form>
    {#each personGroups as group (group.name)}
      <div class="panel">
        <div class="row">
          <span class="avatar" aria-hidden="true">{group.name.slice(0, 1).toUpperCase()}</span>
          <span class="text"><b>{group.name}</b></span>
          <button type="button" class="quiet" onclick={() => editPersonName(group.name)}
            >Rename</button
          >
        </div>
        <ul class="after">
          {#each group.blocks as block (block.id)}
            {@render blockRow(block, '')}
          {/each}
        </ul>
        <div class="row">
          <div class="chips">
            <span class="muted small">Also blocked in searches</span>
            <!-- eslint-disable-next-line svelte/require-each-key -- entries may repeat -->
            {#each personTerms(group.name) as term}
              {@render chip(term, () => removeTerm(group.name, term))}
            {/each}
            <button type="button" class="quiet" onclick={() => addTerm(group.name)}
              >+ Add a name or username</button
            >
          </div>
        </div>
      </div>
    {:else}
      <div class="panel"><ul><li class="empty">No people yet.</li></ul></div>
    {/each}
  {:else if section === 'allowed'}
    {@render head(
      'Always allowed',
      "These always open, even during scheduled blocks or after the daily limit, and don't use up your time."
    )}
    <form class="panel pad add" onsubmit={handleAddAllow}>
      <input
        type="text"
        bind:value={allowLink}
        placeholder="Paste a link, e.g. linkedin.com/jobs"
        aria-label="Link to allow"
      />
      <button class="primary" disabled={!allowLink.trim()}>Allow</button>
    </form>
    <div class="panel">
      <ul>
        {#each allowedBlocks as block (block.id)}
          {@render blockRow(block, '')}
        {:else}
          <li class="empty">Nothing here yet.</li>
        {/each}
      </ul>
    </div>
  {:else}
    {@render head(
      'Settings lock',
      'Outside the unlock hours, changes that loosen Sever wait 24 hours. Stricter changes always apply right away.'
    )}
    <form class="panel" onsubmit={handleLockScheduleSave} oninput={() => (edited.lock = true)}>
      <div class="row">
        <label class="text" for="lock-enabled"
          ><b>Lock settings</b><small
            >{!lockEnabled ? 'Off' : isLocked ? 'On, locked now' : 'On, unlocked now'}</small
          ></label
        >
        <input
          type="checkbox"
          role="switch"
          class="switch"
          id="lock-enabled"
          checked={lockEnabled}
          oninput={(e) => e.stopPropagation()}
          onchange={handleLockToggle}
        />
      </div>
      <div class="row wrap">
        <span class="text"
          ><b>Unlock hours</b><small>When settings can be loosened without a wait</small></span
        >
        <span class="hours">
          <input type="time" bind:value={lockStart} required aria-label="From" /> to
          <input type="time" bind:value={lockEnd} required aria-label="To" />
        </span>
      </div>
      <div class="row wrap">
        <span class="text"><b>Days</b></span>
        {@render dayPicker(lockDays, toggleLockDay)}
      </div>
      {#if lockEnabled}
        <div class="row end">
          <button class="primary" disabled={!edited.lock}>Save schedule</button>
        </div>
      {/if}
    </form>
  {/if}
</Shell>

<Ask bind:this={asker} />

<div class="toast" class:show={toastVisible} role="status">{toastText}</div>

<style>
  h2 {
    margin: 32px 0 10px;
    font-size: 14px;
    font-weight: 500;
  }
  .pad {
    padding: 16px;
  }
  .row,
  li {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 56px;
    padding: 11px 16px;
  }
  .row + .row,
  .add + .row,
  li + li,
  ul.after {
    border-top: 1px solid var(--line);
  }
  ul.after + .row {
    border-top: 1px solid var(--line);
  }
  .row.wrap {
    flex-wrap: wrap;
  }
  .row.end {
    justify-content: flex-end;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .text {
    flex: 1 1 200px;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .text b {
    display: block;
    font-weight: 500;
  }
  .text small {
    display: block;
    margin-top: 2px;
    font-size: 13px;
    color: var(--muted);
  }
  .unit {
    width: 56px;
    color: var(--muted);
    font-size: 13px;
  }
  .empty {
    color: var(--muted);
  }
  .long {
    flex: 1 1 260px;
  }
  .hours {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    color: var(--muted);
  }
  .hours input {
    color: var(--fg);
  }
  .add {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .add input[type='text'] {
    flex: 1 1 220px;
  }
  .add input.name {
    flex: 0 1 150px;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .chips + .add {
    margin-top: 16px;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    height: 28px;
    padding: 0 4px 0 11px;
    border-radius: 999px;
    background: var(--soft);
    font-size: 13px;
  }
  .chip button {
    display: grid;
    place-items: center;
    width: 20px;
    min-height: 20px;
    padding: 0;
    border: 0;
    border-radius: 999px;
    background: none;
    color: var(--muted);
  }
  .chip button:hover:not(:disabled) {
    background: var(--line);
    color: var(--fg);
  }
  .days {
    display: inline-flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .days label {
    display: grid;
    place-items: center;
    min-width: 42px;
    height: 32px;
    border: 1px solid var(--line);
    border-radius: 9px;
    color: var(--muted);
    font-size: 13px;
    cursor: pointer;
  }
  .days label:hover {
    background: var(--soft);
  }
  .days label:has(input:checked) {
    border-color: transparent;
    background: var(--accent-soft);
    color: var(--accent);
    font-weight: 500;
  }
  .avatar {
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    border-radius: 999px;
    background: var(--accent-soft);
    color: var(--accent);
    font-weight: 600;
  }
  .today {
    display: flex;
    align-items: center;
    gap: 24px;
    margin-bottom: 12px;
    padding: 20px;
  }
  .today b {
    font-size: 20px;
    line-height: 1.2;
    font-weight: 600;
  }
  .today strong {
    display: block;
    font-size: 36px;
    font-weight: 600;
    line-height: 1.2;
    letter-spacing: -0.03em;
  }
  details {
    padding: 14px 16px;
    border-top: 1px solid var(--line);
    font-size: 13px;
    color: var(--muted);
  }
  summary {
    cursor: pointer;
    font-weight: 500;
  }
  details p {
    margin: 8px 0 0;
  }
  .toast {
    position: fixed;
    left: 50%;
    bottom: 24px;
    max-width: min(560px, calc(100vw - 32px));
    padding: 10px 16px;
    border-radius: 12px;
    background: var(--fg);
    color: var(--bg);
    font-size: 13px;
    font-weight: 500;
    box-shadow: var(--shadow);
    pointer-events: none;
    opacity: 0;
    transform: translate(-50%, 8px);
    transition:
      opacity 0.18s ease,
      transform 0.18s ease;
  }
  .toast.show {
    opacity: 1;
    transform: translate(-50%, 0);
  }
</style>
