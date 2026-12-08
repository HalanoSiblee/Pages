// script.js – all audio trimming logic, monochrome UI

(function() {
  // ---------- DOM references ----------
  const $ = id => document.getElementById(id);
  const canvas = $('canvas');
  const canvasWrap = $('canvasWrap');
  const ctx = canvas.getContext('2d', { alpha: false });
  const offscreen = document.createElement('canvas');
  const offCtx = offscreen.getContext('2d', { alpha: false });

  // ---------- state ----------
  let audioCtx, buffer, source, playing = false, looping = false, fileName = 'audio';
  let startSec = 0, endSec = 0, duration = 0;
  let playStartCtxTime = 0, playStartAudioSec = 0, playEndAudioSec = 0, currentSec = 0;
  let drag = null, dirty = true, lastPosStr = '';
  let viewW = 1, viewH = 1, dpr = 1;

  // ---------- 1. canvas scaling & waveform cache (monochrome) ----------
  function resizeCanvas() {
    dpr = Math.max(1, window.devicePixelRatio || 1);
    const rect = canvasWrap.getBoundingClientRect();
    viewW = Math.max(1, rect.width);
    viewH = Math.max(1, rect.height);

    canvas.width = offscreen.width = Math.max(1, Math.round(viewW * dpr));
    canvas.height = offscreen.height = Math.max(1, Math.round(viewH * dpr));

    if (buffer) {
      cacheWaveform();
    } else {
      offCtx.setTransform(1, 0, 0, 1, 0, 0);
      offCtx.fillStyle = '#0a0a0a';
      offCtx.fillRect(0, 0, offscreen.width, offscreen.height);
      dirty = true;
    }
  }

  function cacheWaveform() {
    const w = offscreen.width;
    const h = offscreen.height;

    offCtx.setTransform(1, 0, 0, 1, 0, 0);
    offCtx.fillStyle = '#0a0a0a';
    offCtx.fillRect(0, 0, w, h);

    const data = buffer.getChannelData(0);
    const step = Math.max(1, Math.ceil(data.length / w));
    const mid = h * 0.5;

    // monochrome waveform – light grey
    offCtx.fillStyle = '#5a5a5a';
    for (let x = 0; x < w; x++) {
      let min = 1, max = -1;
      const base = x * step;
      const end = Math.min(base + step, data.length);
      for (let j = base; j < end; j++) {
        const v = data[j];
        if (v < min) min = v;
        if (v > max) max = v;
      }
      const yTop = (1 + min) * mid;
      const barH = Math.max(1, (max - min) * mid);
      offCtx.fillRect(x, yTop, 1, barH);
    }
    dirty = true;
  }

  new ResizeObserver(resizeCanvas).observe(canvasWrap);
  resizeCanvas();

  // ---------- 2. decode audio ----------
  $('fileInput').onchange = async e => {
    const file = e.target.files[0];
    if (!file) return;
    stopPlayback(true);
    fileName = file.name.replace(/\.[^/.]+$/, '');
    $('status').textContent = 'decoding…';

    audioCtx ??= new AudioContext();
    if (audioCtx.state === 'suspended') await audioCtx.resume();
    buffer = await audioCtx.decodeAudioData(await file.arrayBuffer());
    duration = buffer.duration;
    startSec = 0;
    endSec = duration;
    currentSec = 0;

    cacheWaveform();

    $('startIn').disabled = $('endIn').disabled =
    $('playBtn').disabled = $('stopBtn').disabled =
    $('loopBtn').disabled = $('exportBtn').disabled = false;

    $('startIn').max = $('endIn').max = duration.toFixed(3);
    syncInputs();
    $('status').textContent = `${buffer.sampleRate}Hz · ${buffer.numberOfChannels}ch · ${duration.toFixed(2)}s`;
  };

  // ---------- 3. real‑time seeker & 60fps render (monochrome overlay) ----------
  function updateSeeker() {
    if (!playing || !audioCtx) return;
    const elapsed = audioCtx.currentTime - playStartCtxTime;
    const span = playEndAudioSec - playStartAudioSec;
    if (span <= 0) return;

    if (looping) {
      currentSec = playStartAudioSec + (elapsed % span);
    } else {
      currentSec = playStartAudioSec + elapsed;
      if (currentSec >= playEndAudioSec) {
        currentSec = playEndAudioSec;
        pausePlayback();
      }
    }
    dirty = true;
  }

  function render() {
    updateSeeker();

    if (dirty) {
      dirty = false;
      const w = canvas.width;
      const h = canvas.height;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(offscreen, 0, 0);

      if (buffer && duration > 0) {
        const x1 = Math.round((startSec / duration) * w);
        const x2 = Math.round((endSec / duration) * w);
        const xPlay = Math.round((currentSec / duration) * w);
        const handleW = Math.max(2, Math.round(2 * dpr));

        // monochrome selection overlay – subtle light grey
        ctx.fillStyle = 'rgba(180, 180, 180, 0.15)';
        ctx.fillRect(x1, 0, Math.max(0, x2 - x1), h);

        // start handle – lighter grey
        ctx.fillStyle = '#a0a0a0';
        ctx.fillRect(x1, 0, handleW, h);

        // end handle – slightly brighter
        ctx.fillStyle = '#c0c0c0';
        ctx.fillRect(Math.max(0, x2 - handleW), 0, handleW, h);

        // playhead – pure white, unmistakable
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(Math.max(0, Math.min(w - handleW, xPlay - Math.floor(handleW * 0.5))), 0, handleW, h);

        const posStr = `pos: ${currentSec.toFixed(2)}s`;
        if (posStr !== lastPosStr) {
          $('posOut').textContent = posStr;
          lastPosStr = posStr;
        }
      }
    }
    requestAnimationFrame(render);
  }
  requestAnimationFrame(render);

  // ---------- 4. selection, right‑click seek inside, hotkeys ----------
  function clientXToTime(clientX) {
    const rect = canvas.getBoundingClientRect();
    const norm = (clientX - rect.left) / Math.max(1, rect.width);
    return Math.max(0, Math.min(1, norm)) * duration;
  }

  function clampInsideSelection(t) {
    if (endSec <= startSec) return startSec;
    return Math.max(startSec, Math.min(t, endSec));
  }

  function updateDurLabel() {
    $('durOut').textContent = `sel: ${Math.max(0, endSec - startSec).toFixed(2)}s`;
  }

  function syncInputs() {
    $('startIn').value = startSec.toFixed(2);
    $('endIn').value = endSec.toFixed(2);
    updateDurLabel();
    dirty = true;
  }

  function restartPlaybackIfNeeded() {
    if (playing) {
      playFrom(clampInsideSelection(currentSec));
    }
  }

  $('startIn').oninput = () => {
    if (!buffer) return;
    startSec = Math.max(0, Math.min(+$('startIn').value || 0, endSec - 0.01));
    currentSec = clampInsideSelection(currentSec);
    updateDurLabel();
    restartPlaybackIfNeeded();
    dirty = true;
  };

  $('endIn').oninput = () => {
    if (!buffer) return;
    endSec = Math.min(duration, Math.max(+$('endIn').value || 0, startSec + 0.01));
    currentSec = clampInsideSelection(currentSec);
    updateDurLabel();
    restartPlaybackIfNeeded();
    dirty = true;
  };

  canvas.onpointerdown = e => {
    if (!buffer) return;
    canvas.setPointerCapture(e.pointerId);
    const t = clientXToTime(e.clientX);

    if (e.button === 2) {
      drag = 'seek-inside';
    } else if (e.shiftKey) {
      drag = 'seek-any';
    } else {
      drag = Math.abs(t - startSec) < Math.abs(t - endSec) ? 'start' : 'end';
    }
    applyPointerTime(t);
  };

  canvas.oncontextmenu = e => e.preventDefault();
  canvas.onpointermove = e => {
    if (!drag || !buffer) return;
    applyPointerTime(clientXToTime(e.clientX));
  };
  canvas.onpointerup = e => {
    if (!drag) return;
    if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
    drag = null;
    restartPlaybackIfNeeded();
  };

  function applyPointerTime(t) {
    if (drag === 'seek-inside') {
      // 👇 seeker works while playing: update currentSec and restart playback
      //    without pausing – keeps the playhead moving from the new position.
      currentSec = clampInsideSelection(t);
      dirty = true;
      if (playing) {
        // restart from the new position seamlessly (audio restarts at that offset)
        playFrom(currentSec);
      }
      return;
    }
    if (drag === 'seek-any') {
      currentSec = Math.max(0, Math.min(t, duration));
      dirty = true;
      if (playing) {
        playFrom(currentSec);   // seeker also works during playback
      }
      return;
    }
    if (drag === 'start') {
      startSec = Math.min(t, endSec - 0.01);
      currentSec = clampInsideSelection(currentSec);
    } else {
      endSec = Math.max(t, startSec + 0.01);
      currentSec = clampInsideSelection(currentSec);
    }
    syncInputs();
    // if playing, restart at new clamped position (handled in restartPlaybackIfNeeded on pointerup)
    // but also keep real‑time while dragging? for start/end we just update; 
    // playback will restart on release via restartPlaybackIfNeeded – already works.
  }

  function seekBy(deltaSec) {
    if (!buffer) return;
    currentSec = clampInsideSelection(currentSec + deltaSec);
    dirty = true;
    if (playing) playFrom(currentSec);
  }

  window.onkeydown = e => {
    if (!buffer) return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;

    const step = e.shiftKey ? 1.0 : 0.25;
    switch (e.code) {
      case 'ArrowLeft':
        e.preventDefault();
        seekBy(-step);
        break;
      case 'ArrowRight':
        e.preventDefault();
        seekBy(step);
        break;
      case 'Space':
      case 'KeyP':
        e.preventDefault();
        togglePlayPause();
        break;
      case 'KeyS':
      case 'Escape':
        e.preventDefault();
        stopPlayback(true);
        break;
    }
  };

  // ---------- 5. playback, pause, stop ----------
  function detachSource() {
    if (!source) return;
    source.onended = null;
    try { source.stop(); } catch {}
    source.disconnect();
    source = null;
  }

  async function playFrom(fromSec) {
    if (!buffer || endSec <= startSec) return;
    if (audioCtx.state === 'suspended') await audioCtx.resume();
    detachSource();

    const offset = clampInsideSelection(fromSec);
    const clampedOffset = offset >= endSec ? startSec : offset;
    const span = endSec - clampedOffset;

    source = audioCtx.createBufferSource();
    source.buffer = buffer;
    source.loop = looping;
    if (looping) {
      source.loopStart = startSec;
      source.loopEnd = endSec;
    }
    source.connect(audioCtx.destination);

    playStartCtxTime = audioCtx.currentTime;
    playStartAudioSec = clampedOffset;
    playEndAudioSec = endSec;
    currentSec = clampedOffset;

    if (looping) {
      source.start(0, clampedOffset);
    } else {
      source.start(0, clampedOffset, span);
      source.onended = () => {
        if (playing && !looping) pausePlayback();
      };
    }

    playing = true;
    $('playBtn').textContent = 'pause';
    $('playBtn').classList.add('active');
    dirty = true;
  }

  function pausePlayback() {
    detachSource();
    playing = false;
    $('playBtn').textContent = 'play';
    $('playBtn').classList.remove('active');
    dirty = true;
  }

  function stopPlayback(resetToStart = true) {
    detachSource();
    playing = false;
    if (resetToStart) currentSec = startSec;
    $('playBtn').textContent = 'play';
    $('playBtn').classList.remove('active');
    dirty = true;
  }

  function togglePlayPause() {
    if (playing) {
      pausePlayback();
    } else {
      const startPoint = (currentSec >= startSec && currentSec < endSec) ? currentSec : startSec;
      playFrom(startPoint);
    }
  }

  $('playBtn').onclick = togglePlayPause;
  $('stopBtn').onclick = () => stopPlayback(true);

  $('loopBtn').onclick = () => {
    looping = !looping;
    $('loopBtn').textContent = looping ? 'loop: on' : 'loop: off';
    $('loopBtn').classList.toggle('active', looping);
    if (playing) playFrom(currentSec);
  };

  // ---------- 6. export WAV (lossless, monochrome UI) ----------
  $('exportBtn').onclick = () => {
    if (!buffer) return;
    const sr = buffer.sampleRate;
    const s0 = Math.floor(startSec * sr);
    const s1 = Math.floor(endSec * sr);
    const len = s1 - s0;
    const chCount = buffer.numberOfChannels;
    const dataBytes = len * chCount * 2;

    const out = new ArrayBuffer(44 + dataBytes);
    const view = new DataView(out);
    const writeStr = (o, s) => { for (let i = 0; i < s.length; i++) view.setUint8(o + i, s.charCodeAt(i)); };

    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + dataBytes, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, chCount, true);
    view.setUint32(24, sr, true);
    view.setUint32(28, sr * chCount * 2, true);
    view.setUint16(32, chCount * 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, dataBytes, true);

    const pcm = new Int16Array(out, 44);
    const channels = Array.from({ length: chCount }, (_, c) => buffer.getChannelData(c).subarray(s0, s1));

    let idx = 0;
    for (let i = 0; i < len; i++) {
      for (let c = 0; c < chCount; c++) {
        const s = channels[c][i];
        pcm[idx++] = s < 0 ? (s <= -1 ? -32768 : s * 32768) : (s >= 1 ? 32767 : s * 32767);
      }
    }

    const url = URL.createObjectURL(new Blob([out], { type: 'audio/wav' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${fileName}_trimmed.wav`;
    a.click();
    URL.revokeObjectURL(url);
  };
})();