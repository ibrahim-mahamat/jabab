// the radio: three stations, each with its own scale, tempo and instrument, played by a
// lookahead scheduler that walks the scale instead of repeating a clip. between stations and
// far from a town you get static, not silence, because that is what a shortwave does here.
export function createRadio(ctx, destination, noiseBuf) {
  const bus = ctx.createGain(); bus.gain.value = 0;
  const music = ctx.createGain(); music.gain.value = 1;
  const stat = ctx.createGain(); stat.gain.value = 0;
  const tone = ctx.createBiquadFilter(); tone.type = 'bandpass'; tone.frequency.value = 1200; tone.Q.value = 0.7;
  music.connect(tone).connect(bus);
  // static: white noise through a narrow band, always running so tuning sounds continuous
  const stSrc = ctx.createBufferSource(); stSrc.buffer = noiseBuf; stSrc.loop = true;
  const stF = ctx.createBiquadFilter(); stF.type = 'bandpass'; stF.frequency.value = 2200; stF.Q.value = 0.6;
  stSrc.connect(stF).connect(stat).connect(bus);
  stSrc.start();
  bus.connect(destination);
  // the radio's own output, measured on its own bus so its level can be checked apart from the engine
  const an = ctx.createAnalyser(); an.fftSize = 2048; bus.connect(an);
  const fd = new Uint8Array(an.frequencyBinCount), td = new Float32Array(an.fftSize);
  function level() {
    an.getByteFrequencyData(fd); an.getFloatTimeDomainData(td);
    let bi = 2, bv = 0;
    for (let i = 2; i < fd.length; i++) if (fd[i] > bv) { bv = fd[i]; bi = i; }
    let sum = 0; for (let i = 0; i < td.length; i++) sum += td[i] * td[i];
    return { hz: Math.round(bi * ctx.sampleRate / an.fftSize), rms: +Math.sqrt(sum / td.length).toFixed(4) };
  }

  // stations: centre on the dial, scale in semitones, tempo, instrument
  const STATIONS = [
    { name: 'إذاعة تشاد الوطنية', dial: 0.18, scale: [0, 2, 4, 7, 9, 12, 14], root: 220, step: 0.30, inst: 'flute', drum: 0.5 },
    { name: 'إذاعة أفريقيا 1', dial: 0.50, scale: [0, 3, 5, 7, 10, 12], root: 196, step: 0.22, inst: 'pluck', drum: 0.8 },
    { name: 'راديو الساحل', dial: 0.82, scale: [0, 1, 5, 7, 8, 12], root: 165, step: 0.36, inst: 'voice', drum: 0.35 }
  ];

  let on = false, station = 0, dial = STATIONS[0].dial, strength = 0.0;
  let step = 0, nextTime = 0, timer = null;
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };

  function voice(freq, t, dur, kind) {
    const g = ctx.createGain(); g.gain.value = 0;
    const o = ctx.createOscillator();
    const f = ctx.createBiquadFilter();
    if (kind === 'flute') {
      o.type = 'sine'; f.type = 'lowpass'; f.frequency.value = 2400;
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.22, t + 0.05);
      g.gain.setValueAtTime(0.20, t + dur * 0.6); g.gain.linearRampToValueAtTime(0, t + dur);
      const vib = ctx.createOscillator(); vib.frequency.value = 5.2;
      const vg = ctx.createGain(); vg.gain.value = 3.5; vib.connect(vg).connect(o.frequency); vib.start(t); vib.stop(t + dur);
    } else if (kind === 'pluck') {
      o.type = 'triangle'; f.type = 'lowpass'; f.frequency.value = 3200;
      g.gain.setValueAtTime(0.26, t); g.gain.exponentialRampToValueAtTime(0.001, t + Math.min(dur, 0.35));
    } else {
      o.type = 'sawtooth'; f.type = 'bandpass'; f.frequency.value = 700; f.Q.value = 4;
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.16, t + 0.03);
      g.gain.setValueAtTime(0.15, t + dur * 0.7); g.gain.linearRampToValueAtTime(0, t + dur);
    }
    o.frequency.value = freq;
    o.connect(f).connect(g).connect(music);
    o.start(t); o.stop(t + dur + 0.02);
  }
  function drum(t, strong) {
    const src = ctx.createBufferSource(); src.buffer = noiseBuf;
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = strong ? 260 : 900;
    const g = ctx.createGain();
    g.gain.setValueAtTime(strong ? 0.5 : 0.16, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + (strong ? 0.22 : 0.09));
    src.connect(f).connect(g).connect(music);
    src.start(t); src.stop(t + 0.3);
  }

  function scheduleStep(s, t) {
    const st = STATIONS[station];
    const i = Math.floor(rnd() * st.scale.length);
    const oct = rnd() < 0.22 ? 12 : 0;
    voice(st.root * Math.pow(2, (st.scale[i] + oct) / 12), t, st.step * 1.6, st.inst);
    if (s % 4 === 0) drum(t, true);
    if (rnd() < st.drum) drum(t + st.step * 0.5, false);
  }
  function tick() {
    if (!on) return;
    while (nextTime < ctx.currentTime + 0.3) {
      scheduleStep(step++, nextTime);
      nextTime += STATIONS[station].step;
    }
  }

  function applyMix() {
    // signal: how close the dial is to a station centre, scaled by how far we are from a town
    let near = 1e9, which = 0;
    STATIONS.forEach((s, i) => { const d = Math.abs(dial - s.dial); if (d < near) { near = d; which = i; } });
    const tune = Math.max(0, 1 - near / 0.16);       // 0..1 as you close on the carrier
    const sig = tune * strength;
    station = which;
    music.gain.setTargetAtTime(sig * 1.6, ctx.currentTime, 0.05);
    stat.gain.setTargetAtTime(0.008 + 0.07 * (1 - sig), ctx.currentTime, 0.05);
    tone.frequency.setTargetAtTime(700 + 1800 * sig, ctx.currentTime, 0.08);
    bus.gain.setTargetAtTime(on ? 1.0 : 0, ctx.currentTime, 0.08);
    return { station, tune, sig };
  }

  return {
    start() { if (!timer) { nextTime = ctx.currentTime + 0.1; timer = setInterval(tick, 60); } },
    on(v) { on = v !== false; applyMix(); },
    isOn: () => on,
    cycle() {
      // off, then the three stations in order, then off again
      const n = STATIONS.length;
      const i = STATIONS.findIndex((s) => Math.abs(s.dial - dial) < 0.02);
      const nextI = i < 0 ? 0 : (i + 1) % n;
      on = true; dial = STATIONS[nextI].dial; applyMix();
      return STATIONS[nextI].name;
    },
    tune(d) { dial = Math.min(0.98, Math.max(0.02, dial + d)); return applyMix(); },
    setStrength(v) { strength = Math.max(0, Math.min(1, v)); return applyMix(); },
    state() { return { on, station, dial, strength, name: STATIONS[station].name }; },
    level,
    names: STATIONS.map((s) => s.name)
  };
}
