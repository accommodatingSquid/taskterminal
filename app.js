(function () {
  'use strict';

  const TASKS_KEY = 'terminal-tasks-v1';
  const ARCHIVE_KEY = 'terminal-archive-v1';
  const POMO_KEY = 'terminal-pomo-v1';
  const USERNAME_KEY = 'terminal-username-v1';
  const NOISE_KEY = 'terminal-mynoise-v1';
  const WRAP_KEY = 'terminal-wrap-v1';
  const CLEAR_ARCHIVE_KEY = 'terminal-clear-archive-v1';
  const POMO_ALARM_NAME = 'pomo-phase-end';
  const DEFAULT_USERNAME = 'guest';
  const DEFAULT_WRAP = false;
  const DEFAULT_CLEAR_TO_ARCHIVE = false;
  const FIXED_HOST = 'site';

  const DEFAULT_NOISE_PRESETS = Object.freeze({
    rain: 'https://mynoise.net/NoiseMachines/rainNoiseGenerator.php',
    white: 'https://mynoise.net/NoiseMachines/whiteNoiseGenerator.php',
    library: 'https://mynoise.net/NoiseMachines/customMedievalLibrary.php',
    thunder: 'https://mynoise.net/NoiseMachines/thunderNoiseGenerator.php',
  });

  // ---------------------------------------------------------------------------
  // Pure Helpers (exported for unit verification)
  // ---------------------------------------------------------------------------

  function parseNameInput(raw) {
    if (typeof raw !== 'string') {
      return '';
    }
    let text = raw.trim();
    if (
      (text.startsWith('"') && text.endsWith('"') && text.length >= 2) ||
      (text.startsWith("'") && text.endsWith("'") && text.length >= 2)
    ) {
      text = text.slice(1, -1).trim();
    }
    if (!text) {
      return '';
    }
    const normalized = text
      .replace(/[@:/\\\r\n\t\0]/g, '')
      .trim()
      .replace(/\s+/g, '_');
    return normalized;
  }

  function parseIds(input, maxId) {
    const rawTokens = Array.isArray(input)
      ? input.map((v) => String(v))
      : typeof input === 'string'
        ? [input]
        : [];

    const parts = rawTokens
      .join(' ')
      .split(/[,\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    const idSet = new Set();
    const invalid = [];

    for (const part of parts) {
      const rangeMatch = part.match(/^(\d+)-(\d+)$/);
      if (rangeMatch) {
        const a = Number(rangeMatch[1]);
        const b = Number(rangeMatch[2]);
        if (a < 1 || b < 1) {
          invalid.push(part);
          continue;
        }
        const lo = Math.min(a, b);
        const hi = Math.max(a, b);
        if (typeof maxId === 'number' && (lo > maxId || hi > maxId)) {
          invalid.push(part);
          continue;
        }
        for (let i = lo; i <= hi; i += 1) {
          idSet.add(i);
        }
        continue;
      }

      if (/^\d+$/.test(part)) {
        const num = Number(part);
        if (num < 1 || (typeof maxId === 'number' && num > maxId)) {
          invalid.push(part);
          continue;
        }
        idSet.add(num);
        continue;
      }

      invalid.push(part);
    }

    const ids = Array.from(idSet).sort((x, y) => x - y);
    return { ids, invalid };
  }

  function tokenizeArgs(line) {
    const tokens = [];
    let current = '';
    let quote = null;
    let escaping = false;

    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (escaping) {
        current += ch;
        escaping = false;
        continue;
      }
      if (ch === '\\' && quote !== "'") {
        escaping = true;
        continue;
      }
      if (quote) {
        if (ch === quote) {
          quote = null;
        } else {
          current += ch;
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }
      if (/\s/.test(ch)) {
        if (current.length > 0) {
          tokens.push(current);
          current = '';
        }
        continue;
      }
      current += ch;
    }

    if (escaping) {
      current += '\\';
    }
    if (current.length > 0) {
      tokens.push(current);
    }
    return tokens;
  }

  function isValidMinutes(n) {
    return typeof n === 'number' && Number.isFinite(n) && n > 0 && n <= 720;
  }

  function parsePomoArgs(argsInput) {
    const tokens = Array.isArray(argsInput)
      ? argsInput.map((s) => String(s))
      : typeof argsInput === 'string'
        ? tokenizeArgs(argsInput)
        : [];

    if (tokens.length === 0) {
      return {
        action: 'start',
        isBare: true,
        work: 25,
        brk: 5,
        confirmNext: false,
        noisePreset: null,
        error: null,
      };
    }

    const first = tokens[0].toLowerCase();
    const subcommandMap = {
      pause: 'pause',
      resume: 'resume',
      skip: 'skip',
      stop: 'stop',
      cancel: 'stop',
      reset: 'stop',
      end: 'stop',
      status: 'status',
      st: 'status',
      help: 'help',
    };

    if (subcommandMap[first]) {
      return {
        action: subcommandMap[first],
        isBare: false,
        work: 25,
        brk: 5,
        confirmNext: false,
        noisePreset: null,
        error: null,
      };
    }

    let startIdx = first === 'start' ? 1 : 0;
    let work = 25;
    let brk = 5;
    let confirmNext = false;
    let noisePreset = null;
    const positional = [];

    for (let i = startIdx; i < tokens.length; i += 1) {
      const tok = tokens[i];
      const lower = tok.toLowerCase();

      if (lower === '--confirm' || lower === '-c') {
        confirmNext = true;
        continue;
      }

      if (lower === '--noise' || lower === '-n') {
        if (i + 1 >= tokens.length || tokens[i + 1].startsWith('-')) {
          return {
            action: 'start',
            isBare: false,
            work,
            brk,
            confirmNext,
            noisePreset: null,
            error: 'Missing preset or URL after --noise.',
          };
        }
        noisePreset = tokens[i + 1];
        i += 1;
        continue;
      }

      if (lower.startsWith('--noise=')) {
        const val = tok.slice('--noise='.length).trim();
        if (!val) {
          return {
            action: 'start',
            isBare: false,
            work,
            brk,
            confirmNext,
            noisePreset: null,
            error: 'Missing preset or URL after --noise=.',
          };
        }
        noisePreset = val;
        continue;
      }

      if (tok.startsWith('-')) {
        return {
          action: 'start',
          isBare: false,
          work,
          brk,
          confirmNext,
          noisePreset,
          error: `Unknown pomo flag: ${tok}`,
        };
      }

      positional.push(tok);
    }

    if (positional.length === 1) {
      const spec = positional[0];
      if (spec.includes('/')) {
        const parts = spec.split('/');
        if (parts.length !== 2 || !parts[0] || !parts[1]) {
          return {
            action: 'start',
            isBare: false,
            work,
            brk,
            confirmNext,
            noisePreset,
            error: `Invalid duration format "${spec}". Expected <work>/<break> (e.g. 25/5).`,
          };
        }
        const w = Number(parts[0]);
        const b = Number(parts[1]);
        if (!isValidMinutes(w) || !isValidMinutes(b)) {
          return {
            action: 'start',
            isBare: false,
            work,
            brk,
            confirmNext,
            noisePreset,
            error: `Durations must be numbers between 0 and 720 minutes (got "${spec}").`,
          };
        }
        work = w;
        brk = b;
      } else {
        const w = Number(spec);
        if (!isValidMinutes(w)) {
          return {
            action: 'start',
            isBare: false,
            work,
            brk,
            confirmNext,
            noisePreset,
            error: `Invalid work duration "${spec}". Use minutes (e.g. 25 or 25/5).`,
          };
        }
        work = w;
      }
    } else if (positional.length === 2) {
      const w = Number(positional[0]);
      const b = Number(positional[1]);
      if (!isValidMinutes(w) || !isValidMinutes(b)) {
        return {
          action: 'start',
          isBare: false,
          work,
          brk,
          confirmNext,
          noisePreset,
          error: `Invalid durations "${positional.join(' ')}". Use positive minutes (e.g. 25/5).`,
        };
      }
      work = w;
      brk = b;
    } else if (positional.length > 2) {
      return {
        action: 'start',
        isBare: false,
        work,
        brk,
        confirmNext,
        noisePreset,
        error: `Too many arguments for pomo: ${positional.join(' ')}`,
      };
    }

    return {
      action: 'start',
      isBare: false,
      work,
      brk,
      confirmNext,
      noisePreset,
      error: null,
    };
  }

  function normalizeMyNoiseUrl(input) {
    if (typeof input !== 'string') {
      return null;
    }
    const trimmed = input.trim();
    if (!trimmed) {
      return null;
    }

    let candidate = trimmed;
    if (/^(www\.)?mynoise\.net(\/|$)/i.test(candidate)) {
      candidate = `https://${candidate}`;
    }

    if (!/^https:\/\//i.test(candidate)) {
      return null;
    }

    try {
      const parsed = new URL(candidate);
      const host = parsed.hostname.toLowerCase();
      const isMyNoiseHost = host === 'mynoise.net' || host.endsWith('.mynoise.net');
      if (parsed.protocol !== 'https:' || !isMyNoiseHost || parsed.username || parsed.password) {
        return null;
      }
      return parsed.href;
    } catch (_) {
      return null;
    }
  }

  function getMergedNoisePresets(customPresets) {
    const merged = { ...DEFAULT_NOISE_PRESETS };
    if (customPresets && typeof customPresets === 'object') {
      for (const [k, v] of Object.entries(customPresets)) {
        if (typeof k === 'string' && typeof v === 'string' && k.trim()) {
          const validUrl = normalizeMyNoiseUrl(v);
          if (validUrl) {
            merged[k.trim().toLowerCase()] = validUrl;
          }
        }
      }
    }
    return merged;
  }

  function resolveNoiseUrl(input, customPresets) {
    if (typeof input !== 'string') {
      return null;
    }
    const trimmed = input.trim();
    if (!trimmed) {
      return null;
    }

    const presets = getMergedNoisePresets(customPresets);
    const key = trimmed.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(presets, key)) {
      return {
        url: presets[key],
        label: key,
        isPreset: true,
      };
    }

    const validUrl = normalizeMyNoiseUrl(trimmed);
    if (validUrl) {
      return {
        url: validUrl,
        label: validUrl,
        isPreset: false,
      };
    }

    return null;
  }

  function handleAwaitingConfirmInput(input, pomo, now) {
    if (!pomo || !pomo.awaitingConfirm) {
      return { handled: false, decision: null, nextPomo: pomo };
    }

    const normalized = String(input == null ? '' : input).trim().toLowerCase();
    if (normalized === 'y' || normalized === 'yes') {
      const ts = typeof now === 'number' ? now : Date.now();
      const phase = pomo.phase === 'break' ? 'break' : 'work';
      const durationMin = phase === 'work' ? Number(pomo.work) || 25 : Number(pomo.brk) || 5;
      return {
        handled: true,
        decision: 'yes',
        nextPomo: {
          ...pomo,
          phase,
          awaitingConfirm: false,
          pausedLeft: null,
          endsAt: ts + Math.round(durationMin * 60 * 1000),
        },
      };
    }

    if (normalized === '' || normalized === 'n' || normalized === 'no') {
      return {
        handled: true,
        decision: 'no',
        nextPomo: null,
      };
    }

    return { handled: false, decision: null, nextPomo: pomo };
  }

  function normalizeIsoDate(val) {
    if (typeof val !== 'string' || !val.trim()) {
      return null;
    }
    const d = new Date(val);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }

  function getTaskElapsedMs(task, now) {
    if (!task || typeof task !== 'object') {
      return 0;
    }
    const base = Math.max(0, Number(task.elapsedMs) || 0);
    if (task.focus && task.focusedSince != null && Number.isFinite(Number(task.focusedSince))) {
      const ts = typeof now === 'number' ? now : Date.now();
      return base + Math.max(0, ts - Number(task.focusedSince));
    }
    return base;
  }

  function pauseTaskTimer(task, now) {
    if (!task || typeof task !== 'object') {
      return task;
    }
    const ts = typeof now === 'number' ? now : Date.now();
    return {
      ...task,
      focus: false,
      elapsedMs: getTaskElapsedMs(task, ts),
      focusedSince: null,
    };
  }

  function normalizeTasks(raw, now) {
    if (!Array.isArray(raw)) {
      return [];
    }
    const ts = typeof now === 'number' ? now : Date.now();
    let seenFocus = false;
    return raw
      .filter((item) => item && typeof item.text === 'string' && item.text.trim())
      .map((item) => {
        const done = Boolean(item.done);
        let focus = Boolean(item.focus) && !done;
        if (focus) {
          if (seenFocus) {
            focus = false;
          } else {
            seenFocus = true;
          }
        }
        const elapsedMs = Math.max(0, Number(item.elapsedMs) || 0);
        const focusedSince = focus
          ? item.focusedSince != null && Number.isFinite(Number(item.focusedSince))
            ? Number(item.focusedSince)
            : ts
          : null;
        const completedAt = done ? normalizeIsoDate(item.completedAt) : null;
        return {
          text: item.text.trim(),
          done,
          focus,
          elapsedMs,
          focusedSince,
          completedAt,
        };
      });
  }

  function normalizeArchivedTasks(raw, now) {
    if (!Array.isArray(raw)) {
      return [];
    }
    const ts = typeof now === 'number' ? now : Date.now();
    return raw
      .filter((item) => item && typeof item.text === 'string' && item.text.trim())
      .map((item) => {
        const done = Boolean(item.done);
        return {
          text: item.text.trim(),
          done,
          focus: false,
          elapsedMs: Math.max(0, Number(item.elapsedMs) || 0),
          focusedSince: null,
          completedAt: done ? normalizeIsoDate(item.completedAt) : null,
          archivedAt: normalizeIsoDate(item.archivedAt) || new Date(ts).toISOString(),
        };
      });
  }

  function addTasksFromRaw(tasks, rawText) {
    const items = String(rawText || '')
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    const added = items.map((text) => ({
      text,
      done: false,
      focus: false,
      elapsedMs: 0,
      focusedSince: null,
      completedAt: null,
    }));
    return {
      tasks: tasks.concat(added),
      added,
    };
  }

  function markTasksDone(tasks, ids, now) {
    const ts = typeof now === 'number' ? now : Date.now();
    const idSet = new Set(ids);
    const changed = [];
    const next = tasks.map((task, idx) => {
      if (idSet.has(idx + 1)) {
        changed.push(idx + 1);
        const paused = pauseTaskTimer(task, ts);
        return {
          ...paused,
          done: true,
          completedAt: task.done && task.completedAt ? task.completedAt : new Date(ts).toISOString(),
        };
      }
      return task;
    });
    return { tasks: next, changed };
  }

  function markTasksUndone(tasks, ids) {
    const idSet = new Set(ids);
    const changed = [];
    const next = tasks.map((task, idx) => {
      if (idSet.has(idx + 1)) {
        changed.push(idx + 1);
        return { ...task, done: false, completedAt: null };
      }
      return task;
    });
    return { tasks: next, changed };
  }

  function focusTask(tasks, id, now) {
    if (id < 1 || id > tasks.length) {
      return { tasks, focused: null };
    }
    const ts = typeof now === 'number' ? now : Date.now();
    let focused = null;
    const next = tasks.map((task, idx) => {
      if (idx + 1 === id) {
        if (task.focus && !task.done) {
          const since =
            task.focusedSince != null && Number.isFinite(Number(task.focusedSince))
              ? Number(task.focusedSince)
              : ts;
          focused = { ...task, focus: true, focusedSince: since };
          return focused;
        }
        focused = {
          ...task,
          done: false,
          completedAt: null,
          focus: true,
          elapsedMs: Math.max(0, Number(task.elapsedMs) || 0),
          focusedSince: ts,
        };
        return focused;
      }
      return task.focus ? pauseTaskTimer(task, ts) : task;
    });
    return { tasks: next, focused };
  }

  function unfocusTasks(tasks, now) {
    const ts = typeof now === 'number' ? now : Date.now();
    return tasks.map((task) => (task.focus ? pauseTaskTimer(task, ts) : task));
  }

  function editTask(tasks, id, newText) {
    const cleaned = String(newText || '').trim();
    if (id < 1 || id > tasks.length || !cleaned) {
      return { tasks, updated: null };
    }
    let updated = null;
    const next = tasks.map((task, idx) => {
      if (idx + 1 === id) {
        updated = { ...task, text: cleaned };
        return updated;
      }
      return task;
    });
    return { tasks: next, updated };
  }

  function removeTasks(tasks, ids) {
    const idSet = new Set(ids);
    const removed = [];
    const next = tasks.filter((task, idx) => {
      if (idSet.has(idx + 1)) {
        removed.push({ id: idx + 1, task });
        return false;
      }
      return true;
    });
    return { tasks: next, removed };
  }

  function clearTasks(tasks, mode) {
    if (mode === 'all') {
      return { tasks: [], removedCount: tasks.length };
    }
    if (mode === 'new' || mode === 'open' || mode === 'todo' || mode === 'pending') {
      const remaining = tasks.filter((task) => task.done);
      return { tasks: remaining, removedCount: tasks.length - remaining.length };
    }
    const remaining = tasks.filter((task) => !task.done);
    return { tasks: remaining, removedCount: tasks.length - remaining.length };
  }

  function archiveTasksByIds(tasks, archive, ids, now) {
    const ts = typeof now === 'number' ? now : Date.now();
    const archivedAt = new Date(ts).toISOString();
    const idSet = new Set(ids);
    const archived = [];
    const nextTasks = [];
    tasks.forEach((task, idx) => {
      if (idSet.has(idx + 1)) {
        const paused = pauseTaskTimer(task, ts);
        const entry = {
          text: paused.text,
          done: Boolean(paused.done),
          focus: false,
          elapsedMs: paused.elapsedMs,
          focusedSince: null,
          completedAt: paused.done ? normalizeIsoDate(paused.completedAt) : null,
          archivedAt,
        };
        archived.push({ id: idx + 1, task: entry });
      } else {
        nextTasks.push(task);
      }
    });
    return {
      tasks: nextTasks,
      archive: archive.concat(archived.map((item) => item.task)),
      archived,
    };
  }

  function archiveTasksByMode(tasks, archive, mode, now) {
    const matchingIds = [];
    tasks.forEach((task, idx) => {
      if (mode === 'all') {
        matchingIds.push(idx + 1);
      } else if (mode === 'new' || mode === 'open' || mode === 'todo' || mode === 'pending') {
        if (!task.done) matchingIds.push(idx + 1);
      } else if (task.done) {
        matchingIds.push(idx + 1);
      }
    });
    return archiveTasksByIds(tasks, archive, matchingIds, now);
  }

  function restoreArchivedTasks(tasks, archive, ids) {
    const idSet = new Set(ids);
    const restored = [];
    const nextArchive = [];
    archive.forEach((entry, idx) => {
      if (idSet.has(idx + 1)) {
        const task = {
          text: entry.text,
          done: Boolean(entry.done),
          focus: false,
          elapsedMs: Math.max(0, Number(entry.elapsedMs) || 0),
          focusedSince: null,
          completedAt: entry.done ? normalizeIsoDate(entry.completedAt) : null,
        };
        restored.push({ id: idx + 1, task });
      } else {
        nextArchive.push(entry);
      }
    });
    return {
      tasks: tasks.concat(restored.map((item) => item.task)),
      archive: nextArchive,
      restored,
    };
  }

  function removeArchivedTasks(archive, ids) {
    const idSet = new Set(ids);
    const removed = [];
    const nextArchive = archive.filter((entry, idx) => {
      if (idSet.has(idx + 1)) {
        removed.push({ id: idx + 1, task: entry });
        return false;
      }
      return true;
    });
    return { archive: nextArchive, removed };
  }

  function formatDuration(ms) {
    const totalSeconds = Math.max(0, Math.ceil((Number(ms) || 0) / 1000));
    const mins = Math.floor(totalSeconds / 60);
    const secs = totalSeconds % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }

  function formatElapsed(ms) {
    const totalSeconds = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    const hours = Math.floor(totalSeconds / 3600);
    const mins = Math.floor((totalSeconds % 3600) / 60);
    const secs = totalSeconds % 60;
    if (hours > 0) {
      return `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    }
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }

  function formatShortDate(iso) {
    if (!iso || typeof iso !== 'string') {
      return '';
    }
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) {
      return '';
    }
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function getRemainingMs(pomo, now) {
    if (!pomo) {
      return 0;
    }
    if (pomo.awaitingConfirm) {
      const dur = pomo.phase === 'break' ? pomo.brk : pomo.work;
      return Math.round((Number(dur) || 0) * 60 * 1000);
    }
    if (pomo.pausedLeft != null) {
      return Math.max(0, Number(pomo.pausedLeft) || 0);
    }
    const ts = typeof now === 'number' ? now : Date.now();
    return Math.max(0, (Number(pomo.endsAt) || 0) - ts);
  }

  function escapeBrackets(str) {
    const text = String(str == null ? '' : str);
    if (typeof $ !== 'undefined' && $.terminal && typeof $.terminal.escape_brackets === 'function') {
      return $.terminal.escape_brackets(text);
    }
    return text.replace(/\[/g, '&#91;').replace(/\]/g, '&#93;');
  }

  function getFocusedTask(tasks) {
    if (!Array.isArray(tasks)) {
      return null;
    }
    const idx = tasks.findIndex((task) => task && task.focus && !task.done);
    if (idx === -1) {
      return null;
    }
    return { id: idx + 1, text: tasks[idx].text };
  }

  function formatTimerPromptTag(pomo, tasks, now) {
    if (!pomo) {
      return null;
    }
    const focused = getFocusedTask(tasks);
    const focusSuffix = focused ? ` | #${focused.id} ${escapeBrackets(focused.text)}` : '';

    if (pomo.awaitingConfirm) {
      const label = pomo.phase === 'break' ? 'break' : 'work';
      const dur = pomo.phase === 'break' ? pomo.brk : pomo.work;
      return `[[b;#fb923c;]&#91;start ${label} ${dur}m? y/N${focusSuffix}&#93;]`;
    }

    const rem = formatDuration(getRemainingMs(pomo, now));
    if (pomo.pausedLeft != null) {
      return `[[b;#a1a1aa;]&#91;paused ${pomo.phase} ${rem}${focusSuffix}&#93;]`;
    }

    const color = pomo.phase === 'work' ? '#facc15' : '#38bdf8';
    return `[[b;${color};]&#91;${pomo.phase} ${rem}${focusSuffix}&#93;]`;
  }

  function parseToggleArg(raw, currentValue, label) {
    const token = String(raw == null ? '' : raw).trim().toLowerCase();
    if (!token || token === 'status') {
      return { action: 'status', value: Boolean(currentValue), error: null };
    }
    if (token === 'on' || token === 'true' || token === '1' || token === 'enable') {
      return { action: 'set', value: true, error: null };
    }
    if (token === 'off' || token === 'false' || token === '0' || token === 'disable') {
      return { action: 'set', value: false, error: null };
    }
    if (token === 'toggle') {
      return { action: 'set', value: !currentValue, error: null };
    }
    return {
      action: null,
      value: Boolean(currentValue),
      error: `Invalid ${label} option "${raw}". Use: ${label} [on|off|toggle]`,
    };
  }

  function parseWrapArg(raw, currentWrap) {
    return parseToggleArg(raw, currentWrap, 'wrap');
  }

  // ---------------------------------------------------------------------------
  // Extension / Browser Runtime Application
  // ---------------------------------------------------------------------------

  function initBrowserApp() {
    if (typeof window === 'undefined' || typeof document === 'undefined' || typeof $ === 'undefined') {
      return;
    }

    const hasChromeStorage =
      typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local;
    const hasChromeAlarms = typeof chrome !== 'undefined' && chrome.alarms;
    const hasChromeRuntime =
      typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function';
    const hasChromeCommands =
      typeof chrome !== 'undefined' && chrome.commands && typeof chrome.commands.getAll === 'function';

    let state = {
      tasks: [],
      archive: [],
      pomo: null,
      username: DEFAULT_USERNAME,
      noisePresets: { ...DEFAULT_NOISE_PRESETS },
      wrap: DEFAULT_WRAP,
      clearToArchive: DEFAULT_CLEAR_TO_ARCHIVE,
    };

    let term = null;
    let lastLocalPomoSnapshot = null;
    let phaseCheckInFlight = false;
    let toggleShortcut = null;

    function refreshToggleShortcut() {
      if (!hasChromeCommands) {
        return;
      }
      try {
        const applyCommands = (commands) => {
          if (!Array.isArray(commands)) {
            return;
          }
          const actionCmd = commands.find((c) => c && c.name === '_execute_action');
          toggleShortcut = actionCmd && actionCmd.shortcut ? String(actionCmd.shortcut).trim() : null;
        };
        const maybePromise = chrome.commands.getAll(applyCommands);
        if (maybePromise && typeof maybePromise.then === 'function') {
          maybePromise.then(applyCommands).catch(() => {});
        }
      } catch (_) {
        // Ignore commands API errors outside extension context.
      }
    }

    function readLocalStorageJson(key, fallback) {
      try {
        const raw = window.localStorage.getItem(key);
        if (raw == null) {
          return fallback;
        }
        return JSON.parse(raw);
      } catch (_) {
        return fallback;
      }
    }

    function writeLocalStorage(key, value) {
      try {
        if (key === USERNAME_KEY) {
          window.localStorage.setItem(key, String(value));
        } else if (value == null) {
          window.localStorage.removeItem(key);
        } else {
          window.localStorage.setItem(key, JSON.stringify(value));
        }
      } catch (_) {
        // Ignore storage quota or private-mode errors.
      }
    }

    function loadInitialFromLocalStorage() {
      state.tasks = normalizeTasks(readLocalStorageJson(TASKS_KEY, []));
      state.archive = normalizeArchivedTasks(readLocalStorageJson(ARCHIVE_KEY, []));
      state.pomo = readLocalStorageJson(POMO_KEY, null);
      const storedUser = window.localStorage.getItem(USERNAME_KEY);
      state.username = parseNameInput(storedUser || '') || DEFAULT_USERNAME;
      state.noisePresets = getMergedNoisePresets(readLocalStorageJson(NOISE_KEY, {}));
      const storedWrap = readLocalStorageJson(WRAP_KEY, DEFAULT_WRAP);
      state.wrap = typeof storedWrap === 'boolean' ? storedWrap : DEFAULT_WRAP;
      const storedClearArchive = readLocalStorageJson(CLEAR_ARCHIVE_KEY, DEFAULT_CLEAR_TO_ARCHIVE);
      state.clearToArchive =
        typeof storedClearArchive === 'boolean' ? storedClearArchive : DEFAULT_CLEAR_TO_ARCHIVE;
    }

    function syncPomoAlarm(pomo) {
      if (!hasChromeAlarms) {
        return;
      }
      try {
        if (pomo && pomo.pausedLeft == null && !pomo.awaitingConfirm && pomo.endsAt > Date.now()) {
          Promise.resolve(chrome.alarms.create(POMO_ALARM_NAME, { when: pomo.endsAt })).catch((err) => {
            console.warn('[Task Terminal] Alarm create failed:', err);
          });
        } else {
          Promise.resolve(chrome.alarms.clear(POMO_ALARM_NAME)).catch((err) => {
            console.warn('[Task Terminal] Alarm clear failed:', err);
          });
        }
      } catch (err) {
        console.warn('[Task Terminal] Alarm sync failed:', err);
      }
    }

    function persistKey(key, value) {
      writeLocalStorage(key, value);
      if (key === POMO_KEY) {
        lastLocalPomoSnapshot = JSON.stringify(value);
        syncPomoAlarm(value);
      }
      if (hasChromeStorage) {
        try {
          Promise.resolve(chrome.storage.local.set({ [key]: value })).catch((err) => {
            console.warn('[Task Terminal] chrome.storage.local.set failed:', err);
          });
        } catch (err) {
          console.warn('[Task Terminal] chrome.storage.local.set failed:', err);
        }
      }
    }

    function saveTasks(nextTasks) {
      state.tasks = normalizeTasks(nextTasks);
      persistKey(TASKS_KEY, state.tasks);
      refreshPrompt();
    }

    function saveArchive(nextArchive) {
      state.archive = normalizeArchivedTasks(nextArchive);
      persistKey(ARCHIVE_KEY, state.archive);
    }

    function saveTasksAndArchive(nextTasks, nextArchive) {
      state.tasks = normalizeTasks(nextTasks);
      state.archive = normalizeArchivedTasks(nextArchive);
      persistKey(TASKS_KEY, state.tasks);
      persistKey(ARCHIVE_KEY, state.archive);
      refreshPrompt();
    }

    function saveClearToArchive(nextVal) {
      state.clearToArchive = Boolean(nextVal);
      persistKey(CLEAR_ARCHIVE_KEY, state.clearToArchive);
    }

    function savePomo(nextPomo) {
      state.pomo = nextPomo;
      persistKey(POMO_KEY, state.pomo);
      refreshPrompt();
    }

    function saveUsername(nextUsername) {
      state.username = nextUsername || DEFAULT_USERNAME;
      persistKey(USERNAME_KEY, state.username);
      refreshPrompt();
    }

    function saveNoisePresets(customPresets) {
      state.noisePresets = getMergedNoisePresets(customPresets);
      persistKey(NOISE_KEY, state.noisePresets);
    }

    function applyWrapSetting() {
      const el = document.getElementById('terminal');
      if (el) {
        el.classList.toggle('no-wrap', !state.wrap);
      }
      if (term) {
        term.option('wrap', state.wrap);
        term.resize(true);
      }
    }

    function saveWrap(nextWrap) {
      state.wrap = Boolean(nextWrap);
      persistKey(WRAP_KEY, state.wrap);
      applyWrapSetting();
    }

    function openUrlInNewTab(url) {
      if (typeof chrome !== 'undefined' && chrome.tabs && typeof chrome.tabs.create === 'function') {
        chrome.tabs.create({ url });
        return;
      }
      window.open(url, '_blank', 'noopener,noreferrer');
    }

    function buildPrompt() {
      const base = `[[b;#4ade80;]${escapeBrackets(state.username)}@${FIXED_HOST}][[;#9ca3af;]:][[b;#60a5fa;]~][[;#9ca3af;]$ ]`;
      const timerTag = formatTimerPromptTag(state.pomo, state.tasks);
      if (!timerTag) {
        return base;
      }
      return `${timerTag} ${base}`;
    }

    function refreshPrompt() {
      if (term) {
        term.set_prompt(buildPrompt());
      }
    }

    function echoAwaitingConfirmBanner(pomo) {
      if (!term || !pomo || !pomo.awaitingConfirm) {
        return;
      }
      const upcoming = pomo.phase === 'break' ? 'break' : 'work';
      const dur = upcoming === 'break' ? pomo.brk : pomo.work;
      const doneMsg =
        upcoming === 'break'
          ? `Work session #${pomo.count} complete!`
          : 'Break complete!';
      term.echo(
        `[[b;#fb923c;]${doneMsg}] Start ${dur}m ${upcoming} phase? Type [[b;#4ade80;]y]/[[b;#4ade80;]yes] to continue or [[b;#f87171;]n]/[[b;#f87171;]no] (or Enter) to stop.`
      );
    }

    function echoPomoStatus(t) {
      const p = state.pomo;
      if (!p) {
        t.echo('[[;#9ca3af;]No active Pomodoro timer. Start one with: pomo &#91;work/break&#93; &#91;--confirm|-c&#93; &#91;--noise <preset>&#93;]');
        return;
      }
      const dur = p.phase === 'break' ? p.brk : p.work;
      const rem = formatDuration(getRemainingMs(p));
      let statusLabel;
      if (p.awaitingConfirm) {
        statusLabel = `[[b;#fb923c;]AWAITING CONFIRM] (next: ${p.phase} ${dur}m — type y or n)`;
      } else if (p.pausedLeft != null) {
        statusLabel = `[[b;#a1a1aa;]PAUSED] (${p.phase}, ${rem} left)`;
      } else {
        statusLabel = `[[b;#4ade80;]RUNNING] (${p.phase}, ${rem} left)`;
      }
      t.echo(`Pomodoro: ${statusLabel}`);
      const focused = getFocusedTask(state.tasks);
      if (focused) {
        t.echo(`  Focus: [[b;#facc15;]#${focused.id} ${escapeBrackets(focused.text)}]`);
      } else {
        t.echo('  Focus: [[;#9ca3af;]none (use "focus <id>" to attach a task)]');
      }
      t.echo(
        `  Config: ${p.work}m work / ${p.brk}m break | Completed work sessions: ${p.count || 0} | Confirm between phases: ${p.confirmNext ? 'on' : 'off'}`
      );
      if (p.noisePreset) {
        t.echo(`  Noise: ${escapeBrackets(p.noisePreset)}`);
      }
    }

    function echoTaskList(t, filter) {
      const mode = (filter || 'all').toLowerCase();
      let items = state.tasks.map((task, idx) => ({ id: idx + 1, ...task }));

      if (mode === 'todo' || mode === 'pending' || mode === 'open') {
        items = items.filter((item) => !item.done);
      } else if (mode === 'done' || mode === 'completed') {
        items = items.filter((item) => item.done);
      }

      if (items.length === 0) {
        t.echo(
          state.tasks.length === 0
            ? '[[;#9ca3af;]No tasks yet. Use "add <task>" (or "add t1; t2" for batch).]'
            : `[[;#9ca3af;]No tasks matching filter "${escapeBrackets(mode)}".]`
        );
        return;
      }

      const now = Date.now();
      const doneCount = state.tasks.filter((x) => x.done).length;
      t.echo(`[[b;#e5e7eb;]Tasks (${doneCount}/${state.tasks.length} done):]`);
      for (const item of items) {
        const idStr = String(item.id).padStart(2, ' ');
        const safeText = escapeBrackets(item.text);
        const timeStr = formatElapsed(getTaskElapsedMs(item, now));
        const doneDate = item.done ? formatShortDate(item.completedAt) : '';
        const dateSuffix = doneDate ? ` (done ${doneDate})` : '';
        if (item.focus) {
          t.echo(`  [[b;#facc15;]${idStr}. &#91;*&#93; &#91;${timeStr}&#93; ${safeText}  <-- FOCUS]`);
        } else if (item.done) {
          t.echo(`  [[;#6b7280;]${idStr}. &#91;x&#93; &#91;${timeStr}&#93; ${safeText}${dateSuffix}]`);
        } else {
          t.echo(`  [[;#e5e7eb;]${idStr}. &#91; &#93; &#91;${timeStr}&#93; ${safeText}]`);
        }
      }
    }

    function echoArchiveList(t) {
      if (state.archive.length === 0) {
        t.echo('[[;#9ca3af;]Archive is empty.]');
        return;
      }
      t.echo(`[[b;#e5e7eb;]Archived Tasks (${state.archive.length}):]`);
      state.archive.forEach((item, idx) => {
        const idStr = String(idx + 1).padStart(2, ' ');
        const safeText = escapeBrackets(item.text);
        const timeStr = formatElapsed(item.elapsedMs);
        const mark = item.done ? 'x' : ' ';
        const doneDate = item.done ? formatShortDate(item.completedAt) : '';
        const archivedDate = formatShortDate(item.archivedAt);
        const metaParts = [
          doneDate ? `done ${doneDate}` : null,
          archivedDate ? `archived ${archivedDate}` : null,
        ].filter(Boolean);
        const metaSuffix = metaParts.length > 0 ? ` (${metaParts.join(' | ')})` : '';
        t.echo(`  [[;#9ca3af;]${idStr}. &#91;${mark}&#93; &#91;${timeStr}&#93; ${safeText}${metaSuffix}]`);
      });
    }

    function handleArchiveCommand(t, rawArgs) {
      const trimmed = String(rawArgs || '').trim();
      const tokens = tokenizeArgs(trimmed);
      const sub = (tokens[0] || '').toLowerCase();

      if (!sub || sub === 'list' || sub === 'ls' || sub === 'l') {
        echoArchiveList(t);
        return;
      }

      if (sub === 'on-clear' || sub === 'autoclear') {
        const arg = tokens.slice(1).join(' ');
        const parsed = parseToggleArg(arg, state.clearToArchive, 'archive on-clear');
        if (parsed.error) {
          t.echo(`[[;#f87171;]${escapeBrackets(parsed.error)}]`);
          return;
        }
        if (parsed.action === 'status') {
          t.echo(
            `Archive on clear: [[b;#4ade80;]${state.clearToArchive ? 'on (clear sends tasks to archive)' : 'off (clear deletes permanently)'}] (usage: archive on-clear &#91;on|off|toggle&#93;)`
          );
          return;
        }
        saveClearToArchive(parsed.value);
        t.echo(
          `[[;#4ade80;]Archive on clear ${state.clearToArchive ? 'enabled (clear sends tasks to archive)' : 'disabled (clear deletes permanently)'}.]`
        );
        return;
      }

      if (sub === 'completed' || sub === 'done' || sub === 'new' || sub === 'open' || sub === 'todo' || sub === 'pending' || sub === 'all') {
        const label = sub === 'all' ? 'all' : sub === 'completed' || sub === 'done' ? 'completed' : 'new';
        const { tasks: nextTasks, archive: nextArchive, archived } = archiveTasksByMode(
          state.tasks,
          state.archive,
          label,
          Date.now()
        );
        if (archived.length === 0) {
          t.echo(`[[;#9ca3af;]No ${label === 'all' ? '' : `${label} `}tasks to archive.]`);
          return;
        }
        saveTasksAndArchive(nextTasks, nextArchive);
        t.echo(`[[;#4ade80;]Archived ${archived.length} ${label === 'all' ? '' : `${label} `}task(s).]`);
        return;
      }

      if (sub === 'restore') {
        const idText = tokens.slice(1).join(' ');
        if (!idText) {
          t.echo('[[;#f87171;]Usage: archive restore <id...>]');
          return;
        }
        const { ids, invalid } = parseIds(idText, state.archive.length);
        if (invalid.length > 0) {
          t.echo(`[[;#fb923c;]Ignored invalid archive ID(s): ${escapeBrackets(invalid.join(', '))}]`);
        }
        if (ids.length === 0) {
          t.echo('[[;#f87171;]No valid archive IDs specified.]');
          return;
        }
        const { tasks: nextTasks, archive: nextArchive, restored } = restoreArchivedTasks(
          state.tasks,
          state.archive,
          ids
        );
        saveTasksAndArchive(nextTasks, nextArchive);
        t.echo(`[[;#38bdf8;]Restored ${restored.length} task(s) from archive.]`);
        return;
      }

      if (sub === 'remove' || sub === 'rm' || sub === 'del' || sub === 'delete') {
        const idText = tokens.slice(1).join(' ');
        if (!idText) {
          t.echo('[[;#f87171;]Usage: archive rm <id...>]');
          return;
        }
        const { ids, invalid } = parseIds(idText, state.archive.length);
        if (invalid.length > 0) {
          t.echo(`[[;#fb923c;]Ignored invalid archive ID(s): ${escapeBrackets(invalid.join(', '))}]`);
        }
        if (ids.length === 0) {
          t.echo('[[;#f87171;]No valid archive IDs specified.]');
          return;
        }
        const { archive: nextArchive, removed } = removeArchivedTasks(state.archive, ids);
        saveArchive(nextArchive);
        t.echo(`[[;#f87171;]Permanently removed ${removed.length} archived task(s).]`);
        return;
      }

      if (sub === 'clear') {
        const count = state.archive.length;
        if (count === 0) {
          t.echo('[[;#9ca3af;]Archive is already empty.]');
          return;
        }
        saveArchive([]);
        t.echo(`[[;#f87171;]Cleared ${count} archived task(s).]`);
        return;
      }

      const { ids, invalid } = parseIds(trimmed, state.tasks.length);
      if (invalid.length > 0) {
        t.echo(`[[;#fb923c;]Ignored invalid ID(s): ${escapeBrackets(invalid.join(', '))}]`);
      }
      if (ids.length === 0) {
        t.echo('[[;#f87171;]Usage: archive &#91;list|<ids...>|completed|new|all|restore <ids>|rm <ids>|clear|on-clear&#93;]');
        return;
      }
      const { tasks: nextTasks, archive: nextArchive, archived } = archiveTasksByIds(
        state.tasks,
        state.archive,
        ids,
        Date.now()
      );
      saveTasksAndArchive(nextTasks, nextArchive);
      t.echo(`[[;#4ade80;]Archived ${archived.length} task(s):] #${archived.map((a) => a.id).join(', #')}`);
    }

    function echoHelp(t) {
      t.echo('[[b;#4ade80;]Task Terminal — Commands]');
      t.echo('[[b;#93c5fd;]Tasks:]');
      t.echo('  add, a, new <text>          Add task(s); separate multiple with ";"');
      t.echo('  list, ls, l [all|todo|done] List tasks');
      t.echo('  done, d [ids...]            Mark focused task done (no args) or specified ID(s)');
      t.echo('  undo, u <ids...>            Reopen completed task(s)');
      t.echo('  edit, e <id> <new text>     Edit task text');
      t.echo('  focus, f <id|off>           Focus task (starts/resumes timer; reopens if done)');
      t.echo('  now                         Show focused task, elapsed time & active Pomodoro');
      t.echo('  remove, rm, del <ids...>    Remove task(s)');
      t.echo('  clear [completed|new|all]   Clear display (bare clear), or clear completed/new/all tasks');
      t.echo('[[b;#93c5fd;]Archive:]');
      t.echo('  archive [list]              List archived tasks');
      t.echo('  archive <ids...|completed|new|all>  Move task(s) to archive');
      t.echo('  archive restore <ids...>    Restore archived task(s) (alias: unarchive)');
      t.echo('  archive rm <ids...> | clear Permanently delete archived task(s)');
      t.echo('  archive on-clear [on|off|toggle]    Send cleared tasks to archive instead of deleting');
      t.echo('[[b;#93c5fd;]Pomodoro:]');
      t.echo('  pomo, timer [w/b] [-c] [--noise <preset|url>]');
      t.echo('                              Start Pomodoro (default 25/5); -c/--confirm asks y/n');
      t.echo('  pomo pause | resume | skip | stop | status');
      t.echo('[[b;#93c5fd;]myNoise:]');
      t.echo('  noise                       List myNoise presets');
      t.echo('  noise open <name|url>       Open myNoise soundscape in a new tab');
      t.echo('  noise add <name> <url>      Save a custom https://mynoise.net preset');
      t.echo('  noise rm <name>             Remove a custom preset');
      t.echo('[[b;#93c5fd;]Identity & Display:]');
      t.echo('  name "<new name>"           Change username handle (spaces -> _)');
      t.echo('  whoami                      Show current username');
      t.echo('  wrap [on|off|toggle]        Toggle line wrapping (default: off / horizontal scroll)');
      t.echo('  cls                         Clear terminal output');
      t.echo('  help, ?                     Show this help');
      const shortcutLine = toggleShortcut
        ? `[[b;#93c5fd;]Panel Hotkey:] [[b;#4ade80;]${escapeBrackets(toggleShortcut)}] [[;#9ca3af;](customize at brave://extensions/shortcuts)]`
        : '[[b;#93c5fd;]Panel Hotkey:] [[;#9ca3af;]unset (bind at brave://extensions/shortcuts)]';
      t.echo(shortcutLine);
    }

    function handlePomoCommand(t, rawArgs) {
      const parsed = parsePomoArgs(rawArgs);
      if (parsed.error) {
        t.echo(`[[;#f87171;]${escapeBrackets(parsed.error)}]`);
        return;
      }

      if (parsed.action === 'help') {
        t.echo('Usage: pomo [work[/break]] [--confirm|-c] [--noise <preset|url>]');
        t.echo('Subcommands: start, pause, resume, skip, stop, status');
        return;
      }

      if (parsed.action === 'status' || (parsed.isBare && state.pomo)) {
        echoPomoStatus(t);
        return;
      }

      if (parsed.action === 'pause') {
        if (!state.pomo) {
          t.echo('[[;#f87171;]No active Pomodoro timer to pause.]');
          return;
        }
        if (state.pomo.awaitingConfirm) {
          t.echo('[[;#fb923c;]Timer is waiting for y/n confirmation, not running.]');
          return;
        }
        if (state.pomo.pausedLeft != null) {
          t.echo('[[;#9ca3af;]Pomodoro is already paused.]');
          return;
        }
        const left = Math.max(0, state.pomo.endsAt - Date.now());
        savePomo({ ...state.pomo, pausedLeft: left });
        t.echo(`[[;#a1a1aa;]Paused ${state.pomo.phase} phase with ${formatDuration(left)} remaining.]`);
        return;
      }

      if (parsed.action === 'resume') {
        if (!state.pomo || state.pomo.pausedLeft == null) {
          t.echo('[[;#f87171;]No paused Pomodoro timer to resume.]');
          return;
        }
        const left = Math.max(1000, state.pomo.pausedLeft);
        savePomo({
          ...state.pomo,
          pausedLeft: null,
          endsAt: Date.now() + left,
        });
        t.echo(`[[;#4ade80;]Resumed ${state.pomo.phase} phase (${formatDuration(left)} remaining).]`);
        return;
      }

      if (parsed.action === 'skip') {
        if (!state.pomo) {
          t.echo('[[;#f87171;]No active Pomodoro timer to skip.]');
          return;
        }
        const nextPhase = state.pomo.phase === 'work' ? 'break' : 'work';
        const durMin = nextPhase === 'work' ? state.pomo.work : state.pomo.brk;
        const nextEndsAt = Date.now() + Math.round(durMin * 60 * 1000);
        savePomo({
          ...state.pomo,
          phase: nextPhase,
          endsAt: nextEndsAt,
          pausedLeft: null,
          awaitingConfirm: false,
        });
        t.echo(`[[;#38bdf8;]Skipped to ${nextPhase} phase (${durMin}m).]`);
        return;
      }

      if (parsed.action === 'stop') {
        if (!state.pomo) {
          t.echo('[[;#9ca3af;]No active Pomodoro timer.]');
          return;
        }
        const count = state.pomo.count || 0;
        savePomo(null);
        t.echo(`[[;#f87171;]Pomodoro stopped.] Completed work sessions: ${count}.`);
        return;
      }

      // action === 'start'
      let resolvedNoise = null;
      if (parsed.noisePreset) {
        resolvedNoise = resolveNoiseUrl(parsed.noisePreset, state.noisePresets);
        if (!resolvedNoise) {
          t.echo(
            `[[;#f87171;]Unknown noise preset or invalid URL "${escapeBrackets(parsed.noisePreset)}". Run "noise" to list presets.]`
          );
          return;
        }
      }

      const endsAt = Date.now() + Math.round(parsed.work * 60 * 1000);
      const nextPomo = {
        phase: 'work',
        work: parsed.work,
        brk: parsed.brk,
        count: 0,
        endsAt,
        pausedLeft: null,
        confirmNext: parsed.confirmNext,
        awaitingConfirm: false,
        noisePreset: resolvedNoise ? resolvedNoise.label : null,
      };
      savePomo(nextPomo);

      const flagsSummary = [
        parsed.confirmNext ? 'confirm=on' : null,
        resolvedNoise ? `noise=${resolvedNoise.label}` : null,
      ]
        .filter(Boolean)
        .join(', ');

      t.echo(
        `[[b;#4ade80;]Started Pomodoro:] ${parsed.work}m work / ${parsed.brk}m break${flagsSummary ? ` (${escapeBrackets(flagsSummary)})` : ''}.`
      );

      const focused = getFocusedTask(state.tasks);
      if (focused) {
        t.echo(`  Focus: [[b;#facc15;]#${focused.id} ${escapeBrackets(focused.text)}]`);
      }

      if (resolvedNoise) {
        openUrlInNewTab(resolvedNoise.url);
        t.echo(`[[;#38bdf8;]Opened myNoise in new tab:] ${escapeBrackets(resolvedNoise.url)}`);
      }
    }

    function handleNoiseCommand(t, rawArgs) {
      const tokens = tokenizeArgs(rawArgs);
      if (tokens.length === 0 || tokens[0].toLowerCase() === 'list' || tokens[0].toLowerCase() === 'ls') {
        t.echo('[[b;#38bdf8;]myNoise Presets:]');
        const entries = Object.entries(state.noisePresets).sort(([a], [b]) => a.localeCompare(b));
        for (const [key, url] of entries) {
          const tag = Object.prototype.hasOwnProperty.call(DEFAULT_NOISE_PRESETS, key) ? 'default' : 'custom';
          t.echo(`  [[b;#4ade80;]${escapeBrackets(key.padEnd(10, ' '))}] [[;#9ca3af;](${tag})] ${escapeBrackets(url)}`);
        }
        t.echo('[[;#9ca3af;]Tip: "noise open <name|url>" or "noise add <name> <url>"]');
        return;
      }

      const sub = tokens[0].toLowerCase();

      if (sub === 'open') {
        const target = tokens.slice(1).join(' ').trim();
        if (!target) {
          t.echo('[[;#f87171;]Usage: noise open <preset|url>]');
          return;
        }
        const resolved = resolveNoiseUrl(target, state.noisePresets);
        if (!resolved) {
          t.echo(`[[;#f87171;]Preset or valid URL not found: "${escapeBrackets(target)}"]`);
          return;
        }
        openUrlInNewTab(resolved.url);
        t.echo(`[[;#38bdf8;]Opening myNoise (${escapeBrackets(resolved.label)}) in new tab:] ${escapeBrackets(resolved.url)}`);
        return;
      }

      if (sub === 'add') {
        if (tokens.length < 3) {
          t.echo('[[;#f87171;]Usage: noise add <name> <url>]');
          return;
        }
        const presetName = tokens[1].trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
        if (!presetName) {
          t.echo('[[;#f87171;]Invalid preset name. Use letters, digits, "_" or "-".]');
          return;
        }
        const validUrl = normalizeMyNoiseUrl(tokens[2]);
        if (!validUrl) {
          t.echo(
            `[[;#f87171;]Invalid URL: "${escapeBrackets(tokens[2])}". Only https://mynoise.net/ URLs are allowed.]`
          );
          return;
        }
        const updated = { ...state.noisePresets, [presetName]: validUrl };
        saveNoisePresets(updated);
        t.echo(`[[;#4ade80;]Saved myNoise preset "${escapeBrackets(presetName)}" -> ${escapeBrackets(validUrl)}]`);
        return;
      }

      if (sub === 'remove' || sub === 'rm' || sub === 'del') {
        const presetName = (tokens[1] || '').trim().toLowerCase();
        if (!presetName) {
          t.echo('[[;#f87171;]Usage: noise rm <name>]');
          return;
        }
        if (!Object.prototype.hasOwnProperty.call(state.noisePresets, presetName)) {
          t.echo(`[[;#f87171;]Preset "${escapeBrackets(presetName)}" not found.]`);
          return;
        }
        if (Object.prototype.hasOwnProperty.call(DEFAULT_NOISE_PRESETS, presetName) &&
            state.noisePresets[presetName] === DEFAULT_NOISE_PRESETS[presetName]) {
          t.echo(`[[;#fb923c;]Cannot remove built-in preset "${escapeBrackets(presetName)}".]`);
          return;
        }
        const nextCustom = { ...state.noisePresets };
        delete nextCustom[presetName];
        saveNoisePresets(nextCustom);
        const restored = Object.prototype.hasOwnProperty.call(DEFAULT_NOISE_PRESETS, presetName);
        t.echo(
          restored
            ? `[[;#4ade80;]Restored built-in preset "${escapeBrackets(presetName)}".]`
            : `[[;#4ade80;]Removed preset "${escapeBrackets(presetName)}".]`
        );
        return;
      }

      // Shorthand: `noise <preset|url>` opens directly if valid
      const direct = resolveNoiseUrl(tokens.join(' '), state.noisePresets);
      if (direct) {
        openUrlInNewTab(direct.url);
        t.echo(`[[;#38bdf8;]Opening myNoise (${escapeBrackets(direct.label)}) in new tab:] ${escapeBrackets(direct.url)}`);
        return;
      }

      t.echo('[[;#f87171;]Unknown noise subcommand. Use: noise, noise open <name|url>, noise add <name> <url>]');
    }

    function processAwaitingConfirm(rawLine, t) {
      const outcome = handleAwaitingConfirmInput(rawLine, state.pomo, Date.now());
      if (!outcome.handled) {
        return false;
      }
      if (outcome.decision === 'yes') {
        const phase = outcome.nextPomo.phase;
        const dur = phase === 'break' ? outcome.nextPomo.brk : outcome.nextPomo.work;
        savePomo(outcome.nextPomo);
        t.echo(`[[b;#4ade80;]Started ${dur}m ${phase} phase.]`);
      } else {
        const count = state.pomo ? state.pomo.count || 0 : 0;
        savePomo(null);
        t.echo(`[[;#f87171;]Pomodoro stopped.] Completed work sessions: ${count}.`);
      }
      return true;
    }

    function executeLine(rawLine, t) {
      const trimmed = String(rawLine == null ? '' : rawLine).trim();

      if (state.pomo && state.pomo.awaitingConfirm) {
        if (processAwaitingConfirm(trimmed, t)) {
          return;
        }
      }

      if (!trimmed) {
        return;
      }

      const firstSpace = trimmed.search(/\s/);
      const cmd = (firstSpace === -1 ? trimmed : trimmed.slice(0, firstSpace)).toLowerCase();
      const rest = firstSpace === -1 ? '' : trimmed.slice(firstSpace + 1).trim();

      switch (cmd) {
        case 'help':
        case 'h':
        case '?':
          echoHelp(t);
          break;

        case 'cls':
          t.clear();
          break;

        case 'whoami':
          t.echo(escapeBrackets(state.username));
          break;

        case 'name': {
          if (!rest) {
            t.echo(`Current user: [[b;#4ade80;]${escapeBrackets(state.username)}] (usage: name "<new name>")`);
            break;
          }
          const normalized = parseNameInput(rest);
          if (!normalized) {
            t.echo('[[;#f87171;]Invalid name. Usage: name "<new name>"]');
            break;
          }
          saveUsername(normalized);
          t.echo(`[[;#4ade80;]Prompt updated to ${escapeBrackets(normalized)}@${FIXED_HOST}:~$]`);
          break;
        }

        case 'add':
        case 'a':
        case 'new': {
          if (!rest) {
            t.echo('[[;#f87171;]Usage: add <task> (separate batch tasks with ";")]');
            break;
          }
          const { tasks: nextTasks, added } = addTasksFromRaw(state.tasks, rest);
          if (added.length === 0) {
            t.echo('[[;#f87171;]Nothing to add.]');
            break;
          }
          const startId = state.tasks.length + 1;
          saveTasks(nextTasks);
          if (added.length === 1) {
            t.echo(`[[;#4ade80;]Added #${startId}:] ${escapeBrackets(added[0].text)}`);
          } else {
            t.echo(`[[;#4ade80;]Added ${added.length} tasks (#${startId}-#${startId + added.length - 1}):]`);
            added.forEach((item, i) => {
              t.echo(`  ${startId + i}. ${escapeBrackets(item.text)}`);
            });
          }
          break;
        }

        case 'list':
        case 'ls':
        case 'l':
        case 'tasks':
          echoTaskList(t, rest);
          break;

        case 'done':
        case 'd':
        case 'check':
        case 'complete': {
          let ids = [];
          let invalid = [];
          if (!rest) {
            const focused = getFocusedTask(state.tasks);
            if (!focused) {
              t.echo('[[;#f87171;]Error: No task is currently focused. Use "done <id...>" or focus a task first.]');
              break;
            }
            ids = [focused.id];
          } else {
            const parsed = parseIds(rest, state.tasks.length);
            ids = parsed.ids;
            invalid = parsed.invalid;
          }
          if (invalid.length > 0) {
            t.echo(`[[;#fb923c;]Ignored invalid ID(s): ${escapeBrackets(invalid.join(', '))}]`);
          }
          if (ids.length === 0) {
            t.echo('[[;#f87171;]No valid task IDs specified.]');
            break;
          }
          const now = Date.now();
          const { tasks: nextTasks, changed } = markTasksDone(state.tasks, ids, now);
          saveTasks(nextTasks);
          if (changed.length === 1) {
            const finished = nextTasks[changed[0] - 1];
            const timeStr = formatElapsed(finished ? finished.elapsedMs : 0);
            t.echo(`[[;#4ade80;]Marked done:] #${changed[0]} &#91;${timeStr}&#93;`);
          } else {
            t.echo(`[[;#4ade80;]Marked done:] #${changed.join(', #')}`);
          }
          break;
        }

        case 'undo':
        case 'u':
        case 'uncheck':
        case 'reopen': {
          if (!rest) {
            t.echo('[[;#f87171;]Usage: undo <id...>]');
            break;
          }
          const { ids, invalid } = parseIds(rest, state.tasks.length);
          if (invalid.length > 0) {
            t.echo(`[[;#fb923c;]Ignored invalid ID(s): ${escapeBrackets(invalid.join(', '))}]`);
          }
          if (ids.length === 0) {
            t.echo('[[;#f87171;]No valid task IDs specified.]');
            break;
          }
          const { tasks: nextTasks, changed } = markTasksUndone(state.tasks, ids);
          saveTasks(nextTasks);
          t.echo(`[[;#38bdf8;]Reopened:] #${changed.join(', #')}`);
          break;
        }

        case 'edit':
        case 'e':
        case 'rename': {
          const match = rest.match(/^(\d+)\s+(.+)$/);
          if (!match) {
            t.echo('[[;#f87171;]Usage: edit <id> <new text>]');
            break;
          }
          const id = Number(match[1]);
          const newText = match[2].trim();
          const { tasks: nextTasks, updated } = editTask(state.tasks, id, newText);
          if (!updated) {
            t.echo(`[[;#f87171;]Task #${id} not found.]`);
            break;
          }
          saveTasks(nextTasks);
          t.echo(`[[;#4ade80;]Updated #${id}:] ${escapeBrackets(updated.text)}`);
          break;
        }

        case 'focus':
        case 'f': {
          const now = Date.now();
          if (!rest) {
            const idx = state.tasks.findIndex((x) => x.focus);
            if (idx === -1) {
              t.echo('[[;#9ca3af;]No task focused. Use "focus <id>" to focus one.]');
            } else {
              const timeStr = formatElapsed(getTaskElapsedMs(state.tasks[idx], now));
              t.echo(`[[b;#facc15;]Focused #${idx + 1} &#91;${timeStr}&#93;:] ${escapeBrackets(state.tasks[idx].text)}`);
            }
            break;
          }
          const lowerRest = rest.toLowerCase();
          if (lowerRest === 'off' || lowerRest === 'none' || lowerRest === 'clear') {
            saveTasks(unfocusTasks(state.tasks, now));
            t.echo('[[;#9ca3af;]Focus cleared.]');
            break;
          }
          const { ids } = parseIds(rest, state.tasks.length);
          if (ids.length !== 1) {
            t.echo('[[;#f87171;]Usage: focus <single-id> | focus off]');
            break;
          }
          const targetId = ids[0];
          const wasDone = state.tasks[targetId - 1] && state.tasks[targetId - 1].done;
          const { tasks: nextTasks, focused } = focusTask(state.tasks, targetId, now);
          if (!focused) {
            t.echo(`[[;#f87171;]Task #${targetId} not found.]`);
            break;
          }
          saveTasks(nextTasks);
          const timeStr = formatElapsed(getTaskElapsedMs(focused, now));
          t.echo(
            `[[b;#facc15;]Focused #${targetId} &#91;${timeStr}&#93;:] ${escapeBrackets(focused.text)}${wasDone ? ' [[;#38bdf8;](reopened)]' : ''}`
          );
          break;
        }

        case 'now': {
          const now = Date.now();
          const idx = state.tasks.findIndex((x) => x.focus);
          if (idx === -1) {
            t.echo('[[;#9ca3af;]Focus: none (use "focus <id>" to pick your current task)]');
          } else {
            const timeStr = formatElapsed(getTaskElapsedMs(state.tasks[idx], now));
            t.echo(`[[b;#facc15;]Now (#${idx + 1}) &#91;${timeStr}&#93;:] ${escapeBrackets(state.tasks[idx].text)}`);
          }
          if (state.pomo) {
            echoPomoStatus(t);
          }
          break;
        }

        case 'remove':
        case 'rm':
        case 'del':
        case 'delete': {
          if (!rest) {
            t.echo('[[;#f87171;]Usage: remove <id...>]');
            break;
          }
          const { ids, invalid } = parseIds(rest, state.tasks.length);
          if (invalid.length > 0) {
            t.echo(`[[;#fb923c;]Ignored invalid ID(s): ${escapeBrackets(invalid.join(', '))}]`);
          }
          if (ids.length === 0) {
            t.echo('[[;#f87171;]No valid task IDs specified.]');
            break;
          }
          const { tasks: nextTasks, removed } = removeTasks(state.tasks, ids);
          saveTasks(nextTasks);
          t.echo(`[[;#f87171;]Removed ${removed.length} task(s):] #${removed.map((r) => r.id).join(', #')}`);
          break;
        }

        case 'clear': {
          const mode = rest.toLowerCase();
          if (!mode || mode === 'screen' || mode === 'term' || mode === 'terminal') {
            t.clear();
            break;
          }
          const clearMode =
            mode === 'all' || mode === 'tasks'
              ? 'all'
              : mode === 'completed' || mode === 'done'
                ? 'done'
                : mode === 'new' || mode === 'open' || mode === 'todo' || mode === 'pending'
                  ? 'new'
                  : null;
          if (!clearMode) {
            t.echo('[[;#f87171;]Usage: clear &#91;completed|new|all|screen&#93;]');
            break;
          }

          const label = clearMode === 'all' ? '' : clearMode === 'done' ? 'completed ' : 'new ';
          if (state.clearToArchive) {
            const { tasks: nextTasks, archive: nextArchive, archived } = archiveTasksByMode(
              state.tasks,
              state.archive,
              clearMode,
              Date.now()
            );
            if (archived.length === 0) {
              t.echo(`[[;#9ca3af;]No ${label}tasks to archive.]`);
            } else {
              saveTasksAndArchive(nextTasks, nextArchive);
              t.echo(`[[;#4ade80;]Archived ${archived.length} ${label}task(s)] [[;#9ca3af;](archive on-clear is on).]`);
            }
            break;
          }

          const { tasks: nextTasks, removedCount } = clearTasks(state.tasks, clearMode);
          if (removedCount === 0 && clearMode !== 'all') {
            t.echo(
              clearMode === 'done'
                ? '[[;#9ca3af;]No completed tasks to clear.]'
                : '[[;#9ca3af;]No new/incomplete tasks to clear.]'
            );
          } else {
            saveTasks(nextTasks);
            if (clearMode === 'all') {
              t.echo(`[[;#f87171;]Cleared all ${removedCount} task(s).]`);
            } else if (clearMode === 'done') {
              t.echo(`[[;#4ade80;]Cleared ${removedCount} completed task(s).]`);
            } else {
              t.echo(`[[;#f87171;]Cleared ${removedCount} new task(s).]`);
            }
          }
          break;
        }

        case 'archive':
          handleArchiveCommand(t, rest);
          break;

        case 'unarchive':
          handleArchiveCommand(t, rest ? `restore ${rest}` : 'restore');
          break;

        case 'pomo':
        case 'timer':
        case 'p':
          handlePomoCommand(t, rest);
          break;

        case 'noise':
        case 'mynoise':
          handleNoiseCommand(t, rest);
          break;

        case 'wrap': {
          const parsed = parseWrapArg(rest, state.wrap);
          if (parsed.error) {
            t.echo(`[[;#f87171;]${escapeBrackets(parsed.error)}]`);
            break;
          }
          if (parsed.action === 'status') {
            t.echo(
              `Text wrap: [[b;#4ade80;]${state.wrap ? 'on' : 'off (horizontal scroll)'}] (usage: wrap [on|off|toggle])`
            );
            break;
          }
          saveWrap(parsed.value);
          t.echo(
            `[[;#4ade80;]Text wrap ${state.wrap ? 'enabled' : 'disabled (horizontal scroll enabled)'}.]`
          );
          break;
        }

        default:
          t.echo(`[[;#f87171;]Unknown command: ${escapeBrackets(cmd)}. Type "help" for available commands.]`);
      }
    }

    function applyExternalPomoUpdate(prevPomo, nextPomo, shouldAnnounce) {
      state.pomo = nextPomo || null;
      writeLocalStorage(POMO_KEY, state.pomo);
      refreshPrompt();

      if (!shouldAnnounce || !term || !state.pomo) {
        return;
      }

      if (state.pomo.awaitingConfirm && (!prevPomo || !prevPomo.awaitingConfirm)) {
        echoAwaitingConfirmBanner(state.pomo);
      } else if (
        prevPomo &&
        !state.pomo.awaitingConfirm &&
        (prevPomo.phase !== state.pomo.phase || prevPomo.count !== state.pomo.count)
      ) {
        const dur = state.pomo.phase === 'break' ? state.pomo.brk : state.pomo.work;
        term.echo(
          `[[b;#38bdf8;]Pomodoro phase complete!] Now in ${dur}m ${state.pomo.phase} phase (completed work sessions: ${state.pomo.count || 0}).`
        );
      }
    }

    async function hydrateFromChromeStorage(announceIfAwaiting) {
      if (!hasChromeStorage) {
        return;
      }
      try {
        const data = await chrome.storage.local.get([
          TASKS_KEY,
          ARCHIVE_KEY,
          POMO_KEY,
          USERNAME_KEY,
          NOISE_KEY,
          WRAP_KEY,
          CLEAR_ARCHIVE_KEY,
        ]);
        const prevPomo = state.pomo;

        if (Object.prototype.hasOwnProperty.call(data, TASKS_KEY)) {
          state.tasks = normalizeTasks(data[TASKS_KEY]);
          writeLocalStorage(TASKS_KEY, state.tasks);
        } else if (state.tasks.length > 0) {
          chrome.storage.local.set({ [TASKS_KEY]: state.tasks });
        }

        if (Object.prototype.hasOwnProperty.call(data, ARCHIVE_KEY)) {
          state.archive = normalizeArchivedTasks(data[ARCHIVE_KEY]);
          writeLocalStorage(ARCHIVE_KEY, state.archive);
        } else if (state.archive.length > 0) {
          chrome.storage.local.set({ [ARCHIVE_KEY]: state.archive });
        }

        if (Object.prototype.hasOwnProperty.call(data, USERNAME_KEY)) {
          const parsedName = parseNameInput(data[USERNAME_KEY] || '') || DEFAULT_USERNAME;
          state.username = parsedName;
          writeLocalStorage(USERNAME_KEY, state.username);
        } else {
          chrome.storage.local.set({ [USERNAME_KEY]: state.username });
        }

        if (Object.prototype.hasOwnProperty.call(data, NOISE_KEY)) {
          state.noisePresets = getMergedNoisePresets(data[NOISE_KEY]);
          writeLocalStorage(NOISE_KEY, state.noisePresets);
        } else {
          chrome.storage.local.set({ [NOISE_KEY]: state.noisePresets });
        }

        if (Object.prototype.hasOwnProperty.call(data, WRAP_KEY) && typeof data[WRAP_KEY] === 'boolean') {
          state.wrap = data[WRAP_KEY];
          writeLocalStorage(WRAP_KEY, state.wrap);
          applyWrapSetting();
        } else {
          chrome.storage.local.set({ [WRAP_KEY]: state.wrap });
        }

        if (
          Object.prototype.hasOwnProperty.call(data, CLEAR_ARCHIVE_KEY) &&
          typeof data[CLEAR_ARCHIVE_KEY] === 'boolean'
        ) {
          state.clearToArchive = data[CLEAR_ARCHIVE_KEY];
          writeLocalStorage(CLEAR_ARCHIVE_KEY, state.clearToArchive);
        } else {
          chrome.storage.local.set({ [CLEAR_ARCHIVE_KEY]: state.clearToArchive });
        }

        if (Object.prototype.hasOwnProperty.call(data, POMO_KEY)) {
          const incomingPomo = data[POMO_KEY] || null;
          const prevStr = JSON.stringify(prevPomo);
          const nextStr = JSON.stringify(incomingPomo);
          state.pomo = incomingPomo;
          writeLocalStorage(POMO_KEY, state.pomo);
          if (announceIfAwaiting && state.pomo && state.pomo.awaitingConfirm) {
            echoAwaitingConfirmBanner(state.pomo);
          } else if (prevStr !== nextStr) {
            applyExternalPomoUpdate(prevPomo, state.pomo, true);
          }
        } else if (state.pomo) {
          chrome.storage.local.set({ [POMO_KEY]: state.pomo });
          syncPomoAlarm(state.pomo);
        }

        refreshPrompt();
      } catch (err) {
        console.warn('[Task Terminal] Failed to hydrate from chrome.storage.local:', err);
      }
    }

    function setupStorageListener() {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.onChanged) {
        return;
      }
      chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName !== 'local') {
          return;
        }
        if (changes[TASKS_KEY]) {
          state.tasks = normalizeTasks(changes[TASKS_KEY].newValue);
          writeLocalStorage(TASKS_KEY, state.tasks);
          refreshPrompt();
        }
        if (changes[ARCHIVE_KEY]) {
          state.archive = normalizeArchivedTasks(changes[ARCHIVE_KEY].newValue);
          writeLocalStorage(ARCHIVE_KEY, state.archive);
        }
        if (changes[USERNAME_KEY]) {
          state.username = parseNameInput(changes[USERNAME_KEY].newValue || '') || DEFAULT_USERNAME;
          writeLocalStorage(USERNAME_KEY, state.username);
          refreshPrompt();
        }
        if (changes[NOISE_KEY]) {
          state.noisePresets = getMergedNoisePresets(changes[NOISE_KEY].newValue);
          writeLocalStorage(NOISE_KEY, state.noisePresets);
        }
        if (changes[WRAP_KEY] && typeof changes[WRAP_KEY].newValue === 'boolean') {
          state.wrap = changes[WRAP_KEY].newValue;
          writeLocalStorage(WRAP_KEY, state.wrap);
          applyWrapSetting();
        }
        if (changes[CLEAR_ARCHIVE_KEY] && typeof changes[CLEAR_ARCHIVE_KEY].newValue === 'boolean') {
          state.clearToArchive = changes[CLEAR_ARCHIVE_KEY].newValue;
          writeLocalStorage(CLEAR_ARCHIVE_KEY, state.clearToArchive);
        }
        if (changes[POMO_KEY]) {
          const incoming = changes[POMO_KEY].newValue || null;
          const incomingJson = JSON.stringify(incoming);
          if (incomingJson === lastLocalPomoSnapshot) {
            lastLocalPomoSnapshot = null;
            return;
          }
          const prevPomo = state.pomo;
          applyExternalPomoUpdate(prevPomo, incoming, true);
        }
      });
    }

    function triggerDueTransitionIfNeeded() {
      const p = state.pomo;
      if (!p || p.pausedLeft != null || p.awaitingConfirm || !p.endsAt) {
        return;
      }
      if (Date.now() < p.endsAt || phaseCheckInFlight) {
        return;
      }

      if (hasChromeRuntime) {
        phaseCheckInFlight = true;
        chrome.runtime.sendMessage({ type: 'POMO_TRANSITION_IF_DUE' }, () => {
          // Consume chrome.runtime.lastError silently if service worker woke mid-transition.
          void chrome.runtime.lastError;
          phaseCheckInFlight = false;
        });
        return;
      }

      // Standalone browser fallback (outside extension runtime)
      const completedPhase = p.phase === 'break' ? 'break' : 'work';
      const upcomingPhase = completedPhase === 'work' ? 'break' : 'work';
      const nextCount = completedPhase === 'work' ? (p.count || 0) + 1 : p.count || 0;
      if (p.confirmNext) {
        const nextPomo = {
          ...p,
          phase: upcomingPhase,
          count: nextCount,
          endsAt: 0,
          pausedLeft: null,
          awaitingConfirm: true,
        };
        savePomo(nextPomo);
        echoAwaitingConfirmBanner(nextPomo);
      } else {
        const dur = upcomingPhase === 'work' ? p.work : p.brk;
        const nextPomo = {
          ...p,
          phase: upcomingPhase,
          count: nextCount,
          endsAt: Date.now() + Math.round(dur * 60 * 1000),
          pausedLeft: null,
          awaitingConfirm: false,
        };
        savePomo(nextPomo);
        if (term) {
          term.echo(
            `[[b;#38bdf8;]Pomodoro phase complete!] Now in ${dur}m ${upcomingPhase} phase (completed work sessions: ${nextCount}).`
          );
        }
      }
    }

    loadInitialFromLocalStorage();

    $(function () {
      term = $('#terminal').terminal(
        function (command) {
          executeLine(command, this);
        },
        {
          greetings:
            '[[b;#4ade80;]Task Terminal] [[;#9ca3af;]— type "help" for commands, "add <task>" to begin, "pomo" for focus timer.]',
          name: 'task_terminal',
          prompt: buildPrompt(),
          wrap: state.wrap,
          clear: false,
          checkArity: false,
          processArguments: false,
          invokeMethods: false,
          keymap: {
            ENTER: function (_e, original) {
              if (state.pomo && state.pomo.awaitingConfirm && term.get_command().trim() === '') {
                term.echo(term.get_prompt());
                processAwaitingConfirm('', term);
                return false;
              }
              return original();
            },
          },
        }
      );

      applyWrapSetting();
      term.focus();
      refreshToggleShortcut();
      setupStorageListener();
      hydrateFromChromeStorage(true);

      window.addEventListener('focus', () => {
        hydrateFromChromeStorage(false);
        refreshToggleShortcut();
        if (term) {
          term.focus();
        }
      });

      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) {
          hydrateFromChromeStorage(false);
          refreshToggleShortcut();
          if (term) {
            term.focus();
          }
        }
      });

      window.setInterval(() => {
        if (state.pomo && !state.pomo.awaitingConfirm && state.pomo.pausedLeft == null) {
          refreshPrompt();
          triggerDueTransitionIfNeeded();
        }
      }, 1000);
    });
  }

  initBrowserApp();

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      TASKS_KEY,
      ARCHIVE_KEY,
      POMO_KEY,
      USERNAME_KEY,
      NOISE_KEY,
      WRAP_KEY,
      CLEAR_ARCHIVE_KEY,
      POMO_ALARM_NAME,
      DEFAULT_USERNAME,
      DEFAULT_WRAP,
      DEFAULT_CLEAR_TO_ARCHIVE,
      FIXED_HOST,
      DEFAULT_NOISE_PRESETS,
      parseNameInput,
      parseIds,
      tokenizeArgs,
      parsePomoArgs,
      normalizeMyNoiseUrl,
      getMergedNoisePresets,
      resolveNoiseUrl,
      handleAwaitingConfirmInput,
      getTaskElapsedMs,
      pauseTaskTimer,
      normalizeTasks,
      normalizeArchivedTasks,
      addTasksFromRaw,
      markTasksDone,
      markTasksUndone,
      focusTask,
      unfocusTasks,
      editTask,
      removeTasks,
      clearTasks,
      archiveTasksByIds,
      archiveTasksByMode,
      restoreArchivedTasks,
      removeArchivedTasks,
      formatDuration,
      formatElapsed,
      formatShortDate,
      getRemainingMs,
      escapeBrackets,
      getFocusedTask,
      formatTimerPromptTag,
      parseToggleArg,
      parseWrapArg,
    };
  }
})();
