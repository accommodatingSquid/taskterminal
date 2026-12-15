(function () {
  'use strict';

  const POMO_KEY = 'terminal-pomo-v1';
  const POMO_ALARM_NAME = 'pomo-phase-end';
  const OFFSCREEN_DOCUMENT_PATH = 'offscreen.html';
  const EARLY_ALARM_TOLERANCE_MS = 1500;

  let creatingOffscreen = null;
  let transitionInFlight = null;

  async function configureSidePanel() {
    if (
      typeof chrome !== 'undefined' &&
      chrome.sidePanel &&
      typeof chrome.sidePanel.setPanelBehavior === 'function'
    ) {
      try {
        await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
      } catch (err) {
        console.warn('[Task Terminal] Failed to configure side panel behavior:', err);
      }
    }
  }

  function computeNextPomoState(pomo, now) {
    if (!pomo || typeof pomo !== 'object') {
      return null;
    }
    if (pomo.pausedLeft != null || pomo.awaitingConfirm) {
      return null;
    }

    const completedPhase = pomo.phase === 'break' ? 'break' : 'work';
    const upcomingPhase = completedPhase === 'work' ? 'break' : 'work';
    const nextCount =
      completedPhase === 'work' ? (Number(pomo.count) || 0) + 1 : Number(pomo.count) || 0;

    if (pomo.confirmNext) {
      return {
        completedPhase,
        upcomingPhase,
        nextPomo: {
          ...pomo,
          phase: upcomingPhase,
          count: nextCount,
          endsAt: 0,
          pausedLeft: null,
          awaitingConfirm: true,
        },
        nextAlarmWhen: null,
      };
    }

    const durationMin = upcomingPhase === 'work' ? Number(pomo.work) || 25 : Number(pomo.brk) || 5;
    const nextEndsAt = now + Math.round(durationMin * 60 * 1000);

    return {
      completedPhase,
      upcomingPhase,
      nextPomo: {
        ...pomo,
        phase: upcomingPhase,
        count: nextCount,
        endsAt: nextEndsAt,
        pausedLeft: null,
        awaitingConfirm: false,
      },
      nextAlarmWhen: nextEndsAt,
    };
  }

  async function ensureOffscreenDocument() {
    if (typeof chrome === 'undefined' || !chrome.offscreen || !chrome.runtime) {
      return false;
    }

    const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_DOCUMENT_PATH);

    if (typeof chrome.runtime.getContexts === 'function') {
      const existingContexts = await chrome.runtime.getContexts({
        contextTypes: ['OFFSCREEN_DOCUMENT'],
        documentUrls: [offscreenUrl],
      });
      if (existingContexts && existingContexts.length > 0) {
        return true;
      }
    } else if (typeof chrome.offscreen.hasDocument === 'function') {
      const hasDoc = await chrome.offscreen.hasDocument();
      if (hasDoc) {
        return true;
      }
    }

    if (creatingOffscreen) {
      await creatingOffscreen;
      return true;
    }

    creatingOffscreen = chrome.offscreen.createDocument({
      url: OFFSCREEN_DOCUMENT_PATH,
      reasons: ['AUDIO_PLAYBACK'],
      justification: 'Play Pomodoro phase transition audio chimes when the side panel is closed.',
    });

    try {
      await creatingOffscreen;
      return true;
    } finally {
      creatingOffscreen = null;
    }
  }

  async function playPhaseChime(upcomingPhase) {
    try {
      const ready = await ensureOffscreenDocument();
      if (!ready) {
        return false;
      }
      await chrome.runtime.sendMessage({
        type: 'PLAY_CHIME',
        phase: upcomingPhase,
      });
      return true;
    } catch (err) {
      console.warn('[Task Terminal] Failed to play chime:', err);
      return false;
    }
  }

  async function postPhaseNotification(completedPhase, upcomingPhase, nextPomo) {
    if (typeof chrome === 'undefined' || !chrome.notifications || !chrome.runtime) {
      return false;
    }

    const title =
      completedPhase === 'work'
        ? `Task Terminal — Work #${nextPomo.count} Complete`
        : 'Task Terminal — Break Complete';

    let message;
    if (nextPomo.awaitingConfirm) {
      const dur = upcomingPhase === 'work' ? nextPomo.work : nextPomo.brk;
      const label = upcomingPhase === 'work' ? 'work session' : 'break';
      message = `Open Task Terminal and type "y" to start ${dur}m ${label}, or "n" to stop.`;
    } else {
      const dur = upcomingPhase === 'work' ? nextPomo.work : nextPomo.brk;
      const label = upcomingPhase === 'work' ? 'work session' : 'break';
      message = `Starting ${dur}m ${label} now.`;
    }

    try {
      await chrome.notifications.create(`pomo-${Date.now()}`, {
        type: 'basic',
        iconUrl: chrome.runtime.getURL('icon128.png'),
        title,
        message,
        priority: 2,
      });
      return true;
    } catch (err) {
      console.warn('[Task Terminal] Failed to show notification:', err);
      return false;
    }
  }

  async function runPhaseEndTransition(options) {
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
      return null;
    }

    const opts = options || {};
    const data = await chrome.storage.local.get(POMO_KEY);
    const pomo = data ? data[POMO_KEY] : null;

    if (!pomo || pomo.pausedLeft != null || pomo.awaitingConfirm) {
      if (chrome.alarms) {
        await chrome.alarms.clear(POMO_ALARM_NAME);
      }
      return null;
    }

    const now = typeof opts.now === 'number' ? opts.now : Date.now();
    if (!opts.force && typeof pomo.endsAt === 'number' && pomo.endsAt - now > EARLY_ALARM_TOLERANCE_MS) {
      // Stale/early alarm after timer reset: re-sync alarm to the authoritative endsAt.
      if (chrome.alarms) {
        await chrome.alarms.create(POMO_ALARM_NAME, { when: pomo.endsAt });
      }
      return null;
    }

    const transition = computeNextPomoState(pomo, now);
    if (!transition) {
      return null;
    }

    const { completedPhase, upcomingPhase, nextPomo, nextAlarmWhen } = transition;
    await chrome.storage.local.set({ [POMO_KEY]: nextPomo });

    if (chrome.alarms) {
      if (nextAlarmWhen) {
        await chrome.alarms.create(POMO_ALARM_NAME, { when: nextAlarmWhen });
      } else {
        await chrome.alarms.clear(POMO_ALARM_NAME);
      }
    }

    await Promise.all([
      playPhaseChime(upcomingPhase),
      postPhaseNotification(completedPhase, upcomingPhase, nextPomo),
    ]);

    return transition;
  }

  function handlePhaseEnd(options) {
    if (transitionInFlight) {
      return transitionInFlight;
    }
    transitionInFlight = runPhaseEndTransition(options).finally(() => {
      transitionInFlight = null;
    });
    return transitionInFlight;
  }

  async function reconcileAlarmOnStartup() {
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local || !chrome.alarms) {
      return;
    }
    try {
      const data = await chrome.storage.local.get(POMO_KEY);
      const pomo = data ? data[POMO_KEY] : null;
      if (!pomo || pomo.pausedLeft != null || pomo.awaitingConfirm || !pomo.endsAt) {
        await chrome.alarms.clear(POMO_ALARM_NAME);
        return;
      }
      if (pomo.endsAt <= Date.now()) {
        await handlePhaseEnd();
      } else {
        await chrome.alarms.create(POMO_ALARM_NAME, { when: pomo.endsAt });
      }
    } catch (err) {
      console.warn('[Task Terminal] Failed to reconcile alarm on startup:', err);
    }
  }

  if (typeof chrome !== 'undefined') {
    configureSidePanel();

    if (chrome.runtime && chrome.runtime.onInstalled) {
      chrome.runtime.onInstalled.addListener(() => {
        configureSidePanel();
        reconcileAlarmOnStartup();
      });
    }

    if (chrome.runtime && chrome.runtime.onStartup) {
      chrome.runtime.onStartup.addListener(() => {
        configureSidePanel();
        reconcileAlarmOnStartup();
      });
    }

    if (chrome.alarms && chrome.alarms.onAlarm) {
      chrome.alarms.onAlarm.addListener((alarm) => {
        if (alarm && alarm.name === POMO_ALARM_NAME) {
          handlePhaseEnd();
        }
      });
    }

    if (chrome.runtime && chrome.runtime.onMessage) {
      chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
        if (message && message.type === 'POMO_TRANSITION_IF_DUE') {
          handlePhaseEnd()
            .then((result) => sendResponse({ ok: true, transitioned: Boolean(result), result }))
            .catch((err) =>
              sendResponse({ ok: false, error: err && err.message ? err.message : String(err) })
            );
          return true;
        }
        return false;
      });
    }
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      POMO_KEY,
      POMO_ALARM_NAME,
      OFFSCREEN_DOCUMENT_PATH,
      configureSidePanel,
      computeNextPomoState,
      ensureOffscreenDocument,
      playPhaseChime,
      postPhaseNotification,
      handlePhaseEnd,
      reconcileAlarmOnStartup,
    };
  }
})();
