/** A short two-note chime for a pop-up that cannot wait. One tab plays it, not every open tab. */
export function playAlertTone() {
  try {
    const KEY = 'innovo.alerts.toneAt';
    const now = Date.now();
    if (now - Number(window.localStorage.getItem(KEY) ?? 0) < 2_000) return;
    window.localStorage.setItem(KEY, String(now));
    const Ctx =
      window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    [880, 660].forEach((freq, i) => {
      const start = ctx.currentTime + i * 0.18;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.18, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.16);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.17);
    });
    setTimeout(() => void ctx.close(), 600);
  } catch {
    // Sound is a nicety; a blocked or missing audio device changes nothing else.
  }
}
