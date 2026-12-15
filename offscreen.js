(function () {
  'use strict';

  const CHIME_NOTES = Object.freeze({
    work: [587.33, 783.99, 987.77],
    break: [880.0, 659.25, 523.25],
  });

  let sharedAudioCtx = null;

  function getChimeNotes(phase) {
    return phase === 'break' ? CHIME_NOTES.break : CHIME_NOTES.work;
  }

  function getAudioContext(AudioContextCtor) {
    const Ctor =
      AudioContextCtor ||
      (typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext)) ||
      (typeof globalThis !== 'undefined' && (globalThis.AudioContext || globalThis.webkitAudioContext));
    if (!Ctor) {
      return null;
    }
    if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
      sharedAudioCtx = new Ctor();
    }
    return sharedAudioCtx;
  }

  async function playChime(phase, AudioContextCtor) {
    const ctx = getAudioContext(AudioContextCtor);
    if (!ctx) {
      return false;
    }
    if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      await ctx.resume();
    }

    const notes = getChimeNotes(phase);
    const now = ctx.currentTime;
    const noteSpacing = 0.16;
    const attackTime = 0.02;
    const noteDuration = 0.36;
    const peakGain = 0.22;
    const floorGain = 0.0001;

    notes.forEach((freq, idx) => {
      const start = now + idx * noteSpacing;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, start);

      gain.gain.setValueAtTime(floorGain, start);
      gain.gain.linearRampToValueAtTime(peakGain, start + attackTime);
      gain.gain.exponentialRampToValueAtTime(floorGain, start + noteDuration);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.onended = () => {
        try {
          osc.disconnect();
          gain.disconnect();
        } catch (_) {
          // Ignore disconnect errors if already disconnected.
        }
      };

      osc.start(start);
      osc.stop(start + noteDuration + 0.02);
    });

    return true;
  }

  function handleMessage(message, _sender, sendResponse) {
    if (!message || message.type !== 'PLAY_CHIME') {
      return false;
    }
    playChime(message.phase)
      .then((played) => {
        if (typeof sendResponse === 'function') {
          sendResponse({ ok: played });
        }
      })
      .catch((err) => {
        if (typeof sendResponse === 'function') {
          sendResponse({ ok: false, error: err && err.message ? err.message : String(err) });
        }
      });
    return true;
  }

  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener(handleMessage);
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      CHIME_NOTES,
      getChimeNotes,
      playChime,
      handleMessage,
      _resetAudioContext: () => {
        sharedAudioCtx = null;
      },
    };
  }
})();
