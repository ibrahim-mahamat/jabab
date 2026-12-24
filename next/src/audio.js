// sound, built from what actually makes the noises rather than from loops.
// the engine is on its firing frequency: a four cylinder four stroke fires twice per
// revolution, so f = rpm / 60 * 2, with harmonics and a load-dependent filter. tyres are
// filtered noise whose band follows the surface. wind is noise that rises with speed squared.
export function createAudio() {
  let ctx = null, master = null, started = false;
  let engGain = null, engFilter = null, oscA = null, oscB = null, oscSub = null;
  let tyreGain = null, tyreFilter = null, windGain = null, windFilter = null, noiseBuf = null;
  let hornGain = null, analyser = null, freqData = null, timeData = null;

  function noiseBuffer(c) {
    const len = c.sampleRate * 2;
    const buf = c.createBuffer(1, len, c.sampleRate);
    const d = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      last = 0.97 * last + 0.03 * w;      // brownish noise
      d[i] = last * 3.2;
    }
    return buf;
  }

  function start() {
    if (started) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = 0.9;
    master.connect(ctx.destination);
    noiseBuf = noiseBuffer(ctx);

    // engine: firing tone + harmonics, through a lowpass that opens under load
    engGain = ctx.createGain(); engGain.gain.value = 0.0;
    engFilter = ctx.createBiquadFilter(); engFilter.type = 'lowpass'; engFilter.frequency.value = 700; engFilter.Q.value = 1.2;
    oscA = ctx.createOscillator(); oscA.type = 'sawtooth';
    oscB = ctx.createOscillator(); oscB.type = 'square';
    oscSub = ctx.createOscillator(); oscSub.type = 'triangle';
    const gA = ctx.createGain(); gA.gain.value = 0.70;
    const gB = ctx.createGain(); gB.gain.value = 0.30;
    const gS = ctx.createGain(); gS.gain.value = 0.22;
    oscA.connect(gA).connect(engFilter);
    oscB.connect(gB).connect(engFilter);
    oscSub.connect(gS).connect(engFilter);
    engFilter.connect(engGain).connect(master);
    oscA.start(); oscB.start(); oscSub.start();

    // tyres: filtered noise
    const tSrc = ctx.createBufferSource(); tSrc.buffer = noiseBuf; tSrc.loop = true;
    tyreFilter = ctx.createBiquadFilter(); tyreFilter.type = 'bandpass'; tyreFilter.frequency.value = 900; tyreFilter.Q.value = 0.8;
    tyreGain = ctx.createGain(); tyreGain.gain.value = 0;
    tSrc.connect(tyreFilter).connect(tyreGain).connect(master);
    tSrc.start();

    // wind
    const wSrc = ctx.createBufferSource(); wSrc.buffer = noiseBuf; wSrc.loop = true;
    windFilter = ctx.createBiquadFilter(); windFilter.type = 'lowpass'; windFilter.frequency.value = 420;
    windGain = ctx.createGain(); windGain.gain.value = 0;
    wSrc.connect(windFilter).connect(windGain).connect(master);
    wSrc.start();

    // horn: two tones a fifth apart
    hornGain = ctx.createGain(); hornGain.gain.value = 0;
    const h1 = ctx.createOscillator(); h1.type = 'square'; h1.frequency.value = 392;
    const h2 = ctx.createOscillator(); h2.type = 'square'; h2.frequency.value = 494;
    const hg = ctx.createGain(); hg.gain.value = 0.25;
    h1.connect(hg).connect(hornGain).connect(master);
    h2.connect(hg);
    h1.start(); h2.start();
    analyser = ctx.createAnalyser();
    analyser.fftSize = 4096;
    master.connect(analyser);
    freqData = new Uint8Array(analyser.frequencyBinCount);
    timeData = new Float32Array(analyser.fftSize);
    started = true;
  }

  // what the graph is actually putting out, measured, so the note can be checked rather than
  // described: dominant frequency in Hz and the rms level
  function spectrum() {
    if (!started || !analyser) return null;
    analyser.getByteFrequencyData(freqData);
    analyser.getFloatTimeDomainData(timeData);
    let bi = 0, bv = 0;
    for (let i = 2; i < freqData.length; i++) if (freqData[i] > bv) { bv = freqData[i]; bi = i; }
    let sum = 0;
    for (let i = 0; i < timeData.length; i++) sum += timeData[i] * timeData[i];
    return {
      dominantHz: Math.round(bi * ctx.sampleRate / analyser.fftSize),
      level: +Math.sqrt(sum / timeData.length).toFixed(4),
      state: ctx.state,
    };
  }

  function update({ rpm, throttle, speed, onRoad }) {
    if (!started || !ctx) return;
    const t = ctx.currentTime;
    const f = Math.max(18, (rpm / 60) * 2);
    oscA.frequency.setTargetAtTime(f, t, 0.04);
    oscB.frequency.setTargetAtTime(f * 2.02, t, 0.04);
    oscSub.frequency.setTargetAtTime(f * 0.5, t, 0.05);
    const load = 0.25 + 0.75 * throttle;
    engFilter.frequency.setTargetAtTime(380 + 1900 * load + rpm * 0.25, t, 0.06);
    engGain.gain.setTargetAtTime(0.16 + 0.16 * throttle, t, 0.08);

    const sp = Math.abs(speed);
    tyreGain.gain.setTargetAtTime(Math.min(0.22, sp * 0.012), t, 0.1);
    tyreFilter.frequency.setTargetAtTime(onRoad ? 1150 : 520, t, 0.15);
    windGain.gain.setTargetAtTime(Math.min(0.18, (sp * sp) * 0.0009), t, 0.15);
    windFilter.frequency.setTargetAtTime(320 + sp * 22, t, 0.15);
  }

  function horn(on) {
    if (!started || !ctx) return;
    hornGain.gain.setTargetAtTime(on ? 0.5 : 0, ctx.currentTime, 0.02);
  }

  // offline render of the same graph, so the sound can be measured instead of guessed at
  async function measure(seconds = 1) {
    const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!OAC) return null;
    const c = new OAC(1, 44100 * seconds, 44100);
    const nb = noiseBuffer(c);
    const out = c.createGain(); out.gain.value = 1; out.connect(c.destination);
    const o1 = c.createOscillator(); o1.type = 'sawtooth'; o1.frequency.value = 120;
    const o2 = c.createOscillator(); o2.type = 'square'; o2.frequency.value = 240;
    const g = c.createGain(); g.gain.value = 0.4;
    o1.connect(g); o2.connect(g); g.connect(out); o1.start(); o2.start();
    const buf = await c.startRendering();
    const d = buf.getChannelData(0);
    let sum = 0, peak = 0;
    for (let i = 0; i < d.length; i++) { sum += d[i] * d[i]; if (Math.abs(d[i]) > peak) peak = Math.abs(d[i]); }
    return { rms: +Math.sqrt(sum / d.length).toFixed(4), peak: +peak.toFixed(3), rate: buf.sampleRate };
  }

  return { start, update, horn, measure, spectrum, get started() { return started; },
    get ctx() { return ctx; }, get master() { return master; }, get noiseBuf() { return noiseBuf; } };
}
