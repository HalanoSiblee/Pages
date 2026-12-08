(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);

  const audioEl = $('audioEl');
  const fileInput = $('fileInput');
  const statusDot = $('statusDot');
  const trackTitle = $('trackTitle');
  const fileMetaBadge = $('fileMetaBadge');
  const standbyPrompt = $('standbyPrompt');
  const sysStatus = $('sysStatus');

  const tabDeckBtn = $('tabDeckBtn');
  const tabMetaBtn = $('tabMetaBtn');
  const viewDeckPanel = $('viewDeckPanel');
  const viewMetaPanel = $('viewMetaPanel');

  const coverFilterBtn = $('coverFilterBtn');
  const coverImg = $('coverImg');
  const coverFallbackCanvas = $('coverFallbackCanvas');
  const coverFallbackCtx = coverFallbackCanvas.getContext('2d', { alpha: false });
  const coverFormatText = $('coverFormatText');
  const coverDimText = $('coverDimText');

  const tagFormatBadge = $('tagFormatBadge');
  const metaTitle = $('metaTitle');
  const metaArtist = $('metaArtist');
  const metaAlbum = $('metaAlbum');
  const metaYear = $('metaYear');
  const metaTrack = $('metaTrack');
  const metaBpm = $('metaBpm');
  const metaGenre = $('metaGenre');

  const specSampleRate = $('specSampleRate');
  const specChannels = $('specChannels');
  const specBitrate = $('specBitrate');
  const specDynamics = $('specDynamics');

  const scopeCanvas = $('scopeCanvas');
  const overviewCanvas = $('overviewCanvas');
  const scopeCtx = scopeCanvas.getContext('2d', { alpha: false });
  const overviewCtx = overviewCanvas.getContext('2d', { alpha: false });

  const vizWaveBtn = $('vizWaveBtn');
  const vizFftBtn = $('vizFftBtn');
  const vizOffBtn = $('vizOffBtn');

  const scrubberBox = $('scrubberBox');
  const abRegion = $('abRegion');
  const progressFill = $('progressFill');
  const playheadLine = $('playheadLine');
  const hoverCursor = $('hoverCursor');
  const hoverTimeText = $('hoverTimeText');

  const curTimeText = $('curTimeText');
  const remTimeText = $('remTimeText');
  const durTimeText = $('durTimeText');
  const effTimeText = $('effTimeText');

  const setABtn = $('setABtn');
  const setBBtn = $('setBBtn');
  const clearABBtn = $('clearABBtn');
  const abStatusText = $('abStatusText');

  const playBtn = $('playBtn');
  const stopBtn = $('stopBtn');
  const rwBtn = $('rwBtn');
  const ffBtn = $('ffBtn');
  const loopBtn = $('loopBtn');
  const muteBtn = $('muteBtn');
  const volSlider = $('volSlider');
  const volText = $('volText');

  const modeTapeBtn = $('modeTapeBtn');
  const modeStretchBtn = $('modeStretchBtn');
  const rateReadout = $('rateReadout');
  const pctReadout = $('pctReadout');
  const pitchReadout = $('pitchReadout');

  const speedDeck = $('speedDeck');
  const speedSlider = $('speedSlider');
  const resetRateBtn = $('resetRateBtn');
  const halfSpeedBtn = $('halfSpeedBtn');
  const doubleSpeedBtn = $('doubleSpeedBtn');
  const nudgeBtns = document.querySelectorAll('.nudge-btn');
  const semiBtns = document.querySelectorAll('.semi-btn');
  const presetBtns = document.querySelectorAll('.preset-btn');

  // =========================================================================
  // STATE
  // =========================================================================
  const state = {
    hasFile: false,
    activeTab: 'deck',
    coverMono: true,
    coverUrl: null,
    rate: 1.0,
    tapeMode: true,
    loopTrack: true,
    vizMode: 'fft',
    loopA: null,
    loopB: null,
    objectUrl: null,
    audioCtx: null,
    analyser: null,
    sourceNode: null,
    graphReady: false,
    rafId: null,
    isScrubbing: false,
    lastVol: 0.90,
    peaks: null,
    scopeW: 0,
    scopeH: 0,
    lastTimeTextUpdate: 0,
    fileSize: 0,
    fileName: '',
  };

  const FFT_SIZE = 256;
  const timeDomainBuf = new Uint8Array(FFT_SIZE);
  const freqDomainBuf = new Uint8Array(FFT_SIZE >> 1);

  // =========================================================================
  // TABS
  // =========================================================================
  function setActiveTab(tab) {
    state.activeTab = tab;
    const isDeck = tab === 'deck';

    tabDeckBtn.classList.toggle('is-active', isDeck);
    tabDeckBtn.classList.toggle('font-bold', isDeck);
    tabMetaBtn.classList.toggle('is-active', !isDeck);
    tabMetaBtn.classList.toggle('font-bold', !isDeck);

    viewDeckPanel.classList.toggle('hidden', !isDeck);
    viewMetaPanel.classList.toggle('hidden', isDeck);

    if (isDeck) {
      resizeCanvases();
    } else {
      renderFallbackCover(state.fileName || 'NO SIGNAL');
    }
  }

  tabDeckBtn.addEventListener('click', () => setActiveTab('deck'));
  tabMetaBtn.addEventListener('click', () => setActiveTab('meta'));

  // =========================================================================
  // COVER ART
  // =========================================================================
  coverFilterBtn.addEventListener('click', () => {
    state.coverMono = !state.coverMono;
    coverImg.classList.toggle('cover-mono', state.coverMono);
    coverFilterBtn.classList.toggle('is-active', state.coverMono);
    coverFilterBtn.textContent = state.coverMono ? 'MONO' : 'ORIG';
  });

  coverImg.addEventListener('load', () => {
    coverDimText.textContent = `${coverImg.naturalWidth}x${coverImg.naturalHeight}`;
  });

  function renderFallbackCover(seedText) {
    const rect = coverFallbackCanvas.getBoundingClientRect();
    const w = Math.max(160, Math.round(rect.width || 220));
    const h = Math.max(150, Math.round(rect.height || 180));
    coverFallbackCanvas.width = w;
    coverFallbackCanvas.height = h;

    const ctx = coverFallbackCtx;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);

    let hash = 2166136261;
    for (let i = 0; i < seedText.length; i++) {
      hash ^= seedText.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }

    const cx = w * 0.5;
    const cy = h * 0.5;
    const maxR = Math.min(w, h) * 0.42;

    ctx.strokeStyle = '#262626';
    ctx.lineWidth = 1;
    for (let i = 1; i <= 6; i++) {
      ctx.beginPath();
      ctx.arc(cx, cy, (maxR / 6) * i, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.beginPath();
    ctx.moveTo(0, cy);
    ctx.lineTo(w, cy);
    ctx.moveTo(cx, 0);
    ctx.lineTo(cx, h);
    ctx.stroke();

    const sides = 3 + (Math.abs(hash) % 6);
    const rot = ((hash >>> 8) % 360) * (Math.PI / 180);
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    for (let s = 0; s <= sides; s++) {
      const a = rot + (s / sides) * Math.PI * 2;
      const r = maxR * (0.45 + (((hash >>> (s * 3)) & 7) / 14));
      const px = cx + Math.cos(a) * r;
      const py = cy + Math.sin(a) * r;
      if (s === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();

    ctx.fillStyle = '#000';
    ctx.fillRect(cx - 28, cy - 8, 56, 16);
    ctx.strokeStyle = '#555';
    ctx.strokeRect(cx - 28, cy - 8, 56, 16);
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 9px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(state.hasFile ? 'NO COVER' : 'STANDBY', cx, cy + 0.5);
  }

  // =========================================================================
  // METADATA PARSER
  // =========================================================================
  function resetMetadataUI(fallbackName) {
    if (state.coverUrl) {
      URL.revokeObjectURL(state.coverUrl);
      state.coverUrl = null;
    }
    coverImg.classList.add('hidden');
    coverImg.removeAttribute('src');
    coverFallbackCanvas.classList.remove('hidden');
    coverFormatText.textContent = 'NO EMBEDDED IMAGE';
    coverDimText.textContent = '-- x --';
    renderFallbackCover(fallbackName || 'STANDBY');

    tagFormatBadge.textContent = 'SCANNING...';
    metaTitle.textContent = fallbackName || '—';
    metaArtist.textContent = '—';
    metaAlbum.textContent = '—';
    metaYear.textContent = '—';
    metaTrack.textContent = '—';
    metaBpm.textContent = '—';
    metaGenre.textContent = '—';

    specSampleRate.textContent = '—';
    specChannels.textContent = '—';
    specBitrate.textContent = '—';
    specDynamics.textContent = '—';
  }

  function applyParsedMetadata(meta, fallbackTitle) {
    tagFormatBadge.textContent = meta.format || 'FILENAME ONLY';
    metaTitle.textContent = meta.title || fallbackTitle || '—';
    metaArtist.textContent = meta.artist || 'UNKNOWN ARTIST';
    metaAlbum.textContent = meta.album || '—';
    metaYear.textContent = meta.year || '—';
    metaTrack.textContent = meta.track || '—';

    const bpmParts = [];
    if (meta.bpm) bpmParts.push(`${meta.bpm} BPM`);
    if (meta.key) bpmParts.push(meta.key);
    metaBpm.textContent = bpmParts.length ? bpmParts.join(' / ') : '—';

    const genreParts = [];
    if (meta.genre) genreParts.push(meta.genre);
    if (meta.comment) genreParts.push(meta.comment);
    metaGenre.textContent = genreParts.length ? genreParts.join(' — ') : '—';

    if (meta.title) {
      const headline = meta.artist ? `${meta.artist} — ${meta.title}` : meta.title;
      trackTitle.textContent = headline.toUpperCase();
    }

    if (meta.coverBlob) {
      if (state.coverUrl) URL.revokeObjectURL(state.coverUrl);
      state.coverUrl = URL.createObjectURL(meta.coverBlob);
      coverImg.src = state.coverUrl;
      coverImg.classList.toggle('cover-mono', state.coverMono);
      coverImg.classList.remove('hidden');
      coverFallbackCanvas.classList.add('hidden');
      const mimeShort = (meta.coverBlob.type || 'IMAGE').replace('image/', '').toUpperCase();
      const kb = Math.max(1, Math.round(meta.coverBlob.size / 1024));
      coverFormatText.textContent = `${mimeShort} / ${kb}KB`;
    } else {
      renderFallbackCover(meta.title || fallbackTitle || 'NO COVER');
    }
  }

  async function extractAudioMetadata(file) {
    const baseName = file.name.replace(/\.[^/.]+$/, '');
    resetMetadataUI(baseName);

    const headSlice = file.slice(0, Math.min(file.size, 4 * 1024 * 1024));
    const buf = await headSlice.arrayBuffer();
    const bytes = new Uint8Array(buf);
    const view = new DataView(buf);

    let meta = null;

    if (bytes.length >= 10 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
      meta = parseID3v2(bytes, view);
    } else if (bytes.length >= 8 && bytes[0] === 0x66 && bytes[1] === 0x4C && bytes[2] === 0x61 && bytes[3] === 0x43) {
      meta = parseFLAC(bytes, view);
    } else if (bytes.length >= 16 && bytes[0] === 0x4F && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53) {
      meta = parseOgg(bytes);
    } else if (bytes.length >= 12 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
      meta = parseMP4(bytes, view);
    }

    if (!meta && file.size >= 128) {
      const tailBuf = await file.slice(file.size - 128, file.size).arrayBuffer();
      const tailBytes = new Uint8Array(tailBuf);
      if (tailBytes[0] === 0x54 && tailBytes[1] === 0x41 && tailBytes[2] === 0x47) {
        meta = parseID3v1(tailBytes);
      }
    }

    applyParsedMetadata(meta || { format: 'RAW STREAM' }, baseName);
  }

  function decodeTextBytes(bytes, encoding) {
    if (!bytes || !bytes.length) return '';
    let charset = 'utf-8';
    let offset = 0;

    if (encoding === 0) {
      charset = 'iso-8859-1';
    } else if (encoding === 1) {
      if (bytes.length >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) {
        charset = 'utf-16le';
        offset = 2;
      } else if (bytes.length >= 2 && bytes[0] === 0xFE && bytes[1] === 0xFF) {
        charset = 'utf-16be';
        offset = 2;
      } else {
        charset = 'utf-16le';
      }
    } else if (encoding === 2) {
      charset = 'utf-16be';
    } else {
      charset = 'utf-8';
      if (bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) {
        offset = 3;
      }
    }

    try {
      const dec = new TextDecoder(charset);
      return dec.decode(bytes.subarray(offset)).replace(/\0+$/g, '').trim();
    } catch (_) {
      return '';
    }
  }

  function findNullTerminator(bytes, start, isWide) {
    if (isWide) {
      for (let i = start; i + 1 < bytes.length; i += 2) {
        if (bytes[i] === 0 && bytes[i + 1] === 0) return i;
      }
      return bytes.length;
    }
    for (let i = start; i < bytes.length; i++) {
      if (bytes[i] === 0) return i;
    }
    return bytes.length;
  }

  function parseID3v2(bytes, view) {
    const verMajor = bytes[3];
    const flags = bytes[5];
    const tagSize = ((bytes[6] & 0x7F) << 21) | ((bytes[7] & 0x7F) << 14) | ((bytes[8] & 0x7F) << 7) | (bytes[9] & 0x7F);
    const limit = Math.min(bytes.length, 10 + tagSize);

    let pos = 10;
    if ((flags & 0x40) && pos + 4 <= limit) {
      const extSize = verMajor === 4
        ? (((bytes[pos] & 0x7F) << 21) | ((bytes[pos + 1] & 0x7F) << 14) | ((bytes[pos + 2] & 0x7F) << 7) | (bytes[pos + 3] & 0x7F))
        : view.getUint32(pos, false);
      pos += verMajor === 4 ? extSize : extSize + 4;
    }

    const meta = { format: `ID3v2.${verMajor}` };
    const isV22 = verMajor === 2;
    const headerLen = isV22 ? 6 : 10;

    while (pos + headerLen <= limit) {
      if (bytes[pos] === 0) break;

      let frameId = '';
      let frameSize = 0;

      if (isV22) {
        frameId = String.fromCharCode(bytes[pos], bytes[pos + 1], bytes[pos + 2]);
        frameSize = (bytes[pos + 3] << 16) | (bytes[pos + 4] << 8) | bytes[pos + 5];
      } else {
        frameId = String.fromCharCode(bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]);
        frameSize = verMajor === 4
          ? (((bytes[pos + 4] & 0x7F) << 21) | ((bytes[pos + 5] & 0x7F) << 14) | ((bytes[pos + 6] & 0x7F) << 7) | (bytes[pos + 7] & 0x7F))
          : view.getUint32(pos + 4, false);
      }

      pos += headerLen;
      if (frameSize <= 0 || pos + frameSize > limit) break;

      const frameData = bytes.subarray(pos, pos + frameSize);
      pos += frameSize;

      if (frameId === 'TIT2' || frameId === 'TT2') {
        meta.title = decodeTextBytes(frameData.subarray(1), frameData[0]);
      } else if (frameId === 'TPE1' || frameId === 'TP1') {
        meta.artist = decodeTextBytes(frameData.subarray(1), frameData[0]);
      } else if (frameId === 'TALB' || frameId === 'TAL') {
        meta.album = decodeTextBytes(frameData.subarray(1), frameData[0]);
      } else if (frameId === 'TDRC' || frameId === 'TYER' || frameId === 'TYE') {
        meta.year = decodeTextBytes(frameData.subarray(1), frameData[0]).slice(0, 4);
      } else if (frameId === 'TRCK' || frameId === 'TRK') {
        meta.track = decodeTextBytes(frameData.subarray(1), frameData[0]);
      } else if (frameId === 'TBPM' || frameId === 'TBP') {
        meta.bpm = decodeTextBytes(frameData.subarray(1), frameData[0]);
      } else if (frameId === 'TKEY' || frameId === 'TKE') {
        meta.key = decodeTextBytes(frameData.subarray(1), frameData[0]);
      } else if (frameId === 'TCON' || frameId === 'TCO') {
        meta.genre = decodeTextBytes(frameData.subarray(1), frameData[0]).replace(/^\(\d+\)/, '').trim();
      } else if ((frameId === 'APIC' || frameId === 'PIC') && !meta.coverBlob) {
        const enc = frameData[0];
        const isWide = enc === 1 || enc === 2;
        let cursor = 1;
        let mime = 'image/jpeg';

        if (isV22) {
          const imgFmt = String.fromCharCode(frameData[1], frameData[2], frameData[3]).toLowerCase();
          mime = imgFmt === 'png' ? 'image/png' : 'image/jpeg';
          cursor = 4;
        } else {
          const mimeEnd = findNullTerminator(frameData, cursor, false);
          mime = decodeTextBytes(frameData.subarray(cursor, mimeEnd), 0) || 'image/jpeg';
          if (!mime.includes('/')) mime = `image/${mime}`;
          cursor = mimeEnd + 1;
        }

        cursor += 1;
        const descEnd = findNullTerminator(frameData, cursor, isWide);
        cursor = descEnd + (isWide ? 2 : 1);

        if (cursor < frameData.length) {
          meta.coverBlob = new Blob([frameData.subarray(cursor)], { type: mime });
        }
      }
    }

    return meta;
  }

  function parseID3v1(bytes) {
    const dec = new TextDecoder('iso-8859-1');
    const readStr = (s, e) => dec.decode(bytes.subarray(s, e)).replace(/\0+$/g, '').trim();
    return {
      format: 'ID3v1',
      title: readStr(3, 33),
      artist: readStr(33, 63),
      album: readStr(63, 93),
      year: readStr(93, 97),
      comment: readStr(97, 125),
    };
  }

  function parseVorbisCommentBlock(bytes, startOffset, meta) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (startOffset + 8 > bytes.length) return;
    const vendorLen = view.getUint32(startOffset, true);
    let pos = startOffset + 4 + vendorLen;
    if (pos + 4 > bytes.length) return;

    const count = view.getUint32(pos, true);
    pos += 4;
    const dec = new TextDecoder('utf-8');

    for (let i = 0; i < count && pos + 4 <= bytes.length; i++) {
      const len = view.getUint32(pos, true);
      pos += 4;
      if (pos + len > bytes.length) break;
      const entry = dec.decode(bytes.subarray(pos, pos + len));
      pos += len;

      const eq = entry.indexOf('=');
      if (eq <= 0) continue;
      const k = entry.slice(0, eq).toUpperCase();
      const v = entry.slice(eq + 1).trim();

      if (k === 'TITLE') meta.title = v;
      else if (k === 'ARTIST') meta.artist = v;
      else if (k === 'ALBUM') meta.album = v;
      else if (k === 'DATE' || k === 'YEAR') meta.year = v.slice(0, 4);
      else if (k === 'TRACKNUMBER') meta.track = v;
      else if (k === 'BPM' || k === 'TEMPO') meta.bpm = v;
      else if (k === 'INITIALKEY' || k === 'KEY') meta.key = v;
      else if (k === 'GENRE') meta.genre = v;
    }
  }

  function parseFLAC(bytes, view) {
    const meta = { format: 'FLAC VORBIS' };
    let pos = 4;

    while (pos + 4 <= bytes.length) {
      const header = bytes[pos];
      const isLast = (header & 0x80) !== 0;
      const blockType = header & 0x7F;
      const blockLen = (bytes[pos + 1] << 16) | (bytes[pos + 2] << 8) | bytes[pos + 3];
      pos += 4;

      if (pos + blockLen > bytes.length) break;

      if (blockType === 4) {
        parseVorbisCommentBlock(bytes, pos, meta);
      } else if (blockType === 6 && !meta.coverBlob && blockLen > 32) {
        let p = pos + 4;
        const mimeLen = view.getUint32(p, false);
        p += 4;
        const mime = new TextDecoder('ascii').decode(bytes.subarray(p, p + mimeLen)) || 'image/jpeg';
        p += mimeLen;
        const descLen = view.getUint32(p, false);
        p += 4 + descLen + 16;
        if (p + 4 <= pos + blockLen) {
          const picLen = view.getUint32(p, false);
          p += 4;
          if (p + picLen <= pos + blockLen) {
            meta.coverBlob = new Blob([bytes.subarray(p, p + picLen)], { type: mime });
          }
        }
      }

      pos += blockLen;
      if (isLast) break;
    }
    return meta;
  }

  function parseOgg(bytes) {
    const meta = { format: 'OGG VORBIS / OPUS' };
    const scanLen = Math.min(bytes.length, 65536);
    for (let i = 0; i < scanLen - 8; i++) {
      if (bytes[i] === 0x03 && bytes[i + 1] === 0x76 && bytes[i + 2] === 0x6F && bytes[i + 3] === 0x72 &&
          bytes[i + 4] === 0x62 && bytes[i + 5] === 0x69 && bytes[i + 6] === 0x73) {
        parseVorbisCommentBlock(bytes, i + 7, meta);
        break;
      }
      if (bytes[i] === 0x4F && bytes[i + 1] === 0x70 && bytes[i + 2] === 0x75 && bytes[i + 3] === 0x73 &&
          bytes[i + 4] === 0x54 && bytes[i + 5] === 0x61 && bytes[i + 6] === 0x67 && bytes[i + 7] === 0x73) {
        parseVorbisCommentBlock(bytes, i + 8, meta);
        break;
      }
    }
    return meta;
  }

  function parseMP4(bytes, view) {
    const meta = { format: 'MP4 / M4A ATOM' };
    const dec = new TextDecoder('utf-8');

    function walkAtoms(start, end) {
      let pos = start;
      while (pos + 8 <= end) {
        let size = view.getUint32(pos, false);
        const type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
        let headerSize = 8;

        if (size === 1 && pos + 16 <= end) {
          size = Number(view.getBigUint64(pos + 8, false));
          headerSize = 16;
        }
        if (size < headerSize || pos + size > end) break;

        const bodyStart = pos + headerSize;
        const bodyEnd = pos + size;

        if (type === 'moov' || type === 'udta' || type === 'ilst') {
          walkAtoms(bodyStart, bodyEnd);
        } else if (type === 'meta' && bodyStart + 4 < bodyEnd) {
          walkAtoms(bodyStart + 4, bodyEnd);
        } else if (type === '\xA9nam' || type === '\xA9ART' || type === '\xA9alb' ||
                   type === '\xA9day' || type === '\xA9gen' || type === 'covr' || type === 'tmpo') {
          let dPos = bodyStart;
          while (dPos + 16 <= bodyEnd) {
            const dSize = view.getUint32(dPos, false);
            const dType = String.fromCharCode(bytes[dPos + 4], bytes[dPos + 5], bytes[dPos + 6], bytes[dPos + 7]);
            if (dSize < 16 || dPos + dSize > bodyEnd) break;
            if (dType === 'data') {
              const flags = view.getUint32(dPos + 8, false) & 0xFFFFFF;
              const payload = bytes.subarray(dPos + 16, dPos + dSize);
              if (type === '\xA9nam') meta.title = dec.decode(payload).trim();
              else if (type === '\xA9ART') meta.artist = dec.decode(payload).trim();
              else if (type === '\xA9alb') meta.album = dec.decode(payload).trim();
              else if (type === '\xA9day') meta.year = dec.decode(payload).trim().slice(0, 4);
              else if (type === '\xA9gen') meta.genre = dec.decode(payload).trim();
              else if (type === 'tmpo' && payload.length >= 2) {
                meta.bpm = String((payload[0] << 8) | payload[1]);
              } else if (type === 'covr' && !meta.coverBlob) {
                const mime = flags === 14 ? 'image/png' : 'image/jpeg';
                meta.coverBlob = new Blob([payload], { type: mime });
              }
            }
            dPos += dSize;
          }
        }
        pos += size;
      }
    }

    walkAtoms(0, bytes.length);
    return meta;
  }

  // =========================================================================
  // CANVAS
  // =========================================================================
  function resizeCanvases() {
    const dpr = window.devicePixelRatio || 1;

    const sRect = scopeCanvas.getBoundingClientRect();
    if (sRect.width > 0 && sRect.height > 0) {
      state.scopeW = sRect.width;
      state.scopeH = sRect.height;
      scopeCanvas.width = Math.round(sRect.width * dpr);
      scopeCanvas.height = Math.round(sRect.height * dpr);
      scopeCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    const oRect = overviewCanvas.getBoundingClientRect();
    if (oRect.width > 0 && oRect.height > 0) {
      overviewCanvas.width = Math.round(oRect.width * dpr);
      overviewCanvas.height = Math.round(oRect.height * dpr);
      overviewCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      renderOverviewWaveform(oRect.width, oRect.height);
    }

    if (!state.rafId) {
      drawIdleScope();
    }
  }

  function drawIdleScope() {
    const w = state.scopeW;
    const h = state.scopeH;
    if (!w || !h) return;
    scopeCtx.fillStyle = '#000';
    scopeCtx.fillRect(0, 0, w, h);
    scopeCtx.strokeStyle = '#262626';
    scopeCtx.lineWidth = 1;
    scopeCtx.beginPath();
    scopeCtx.moveTo(0, (h >> 1) + 0.5);
    scopeCtx.lineTo(w, (h >> 1) + 0.5);
    scopeCtx.stroke();
  }

  // =========================================================================
  // AUDIO GRAPH
  // =========================================================================
  function initAudioGraph() {
    if (!state.audioCtx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      state.audioCtx = new Ctx();
    }
    if (state.audioCtx.state === 'suspended') {
      state.audioCtx.resume();
    }
    if (!state.graphReady) {
      state.analyser = state.audioCtx.createAnalyser();
      state.analyser.fftSize = FFT_SIZE;
      state.analyser.smoothingTimeConstant = 0.78;
      state.sourceNode = state.audioCtx.createMediaElementSource(audioEl);
      state.sourceNode.connect(state.analyser);
      state.analyser.connect(state.audioCtx.destination);
      state.graphReady = true;
    }
  }

  async function loadLocalFile(file) {
    if (!file) return;

    if (state.objectUrl) {
      URL.revokeObjectURL(state.objectUrl);
    }

    state.objectUrl = URL.createObjectURL(file);
    state.hasFile = true;
    state.fileSize = file.size;
    state.fileName = file.name;
    state.loopA = null;
    state.loopB = null;
    updateABLoopUI();

    audioEl.src = state.objectUrl;
    audioEl.loop = state.loopTrack;
    applyVarispeed();

    standbyPrompt.style.display = 'none';
    trackTitle.textContent = file.name.toUpperCase();

    const ext = (file.name.split('.').pop() || 'AUDIO').toUpperCase();
    const mb = (file.size / (1024 * 1024)).toFixed(1);
    fileMetaBadge.textContent = `${ext} / ${mb}MB`;
    fileMetaBadge.classList.remove('hidden');
    sysStatus.textContent = 'LOADED';

    extractAudioMetadata(file).catch(() => {});

    if (file.size <= 80 * 1024 * 1024) {
      decodePeaksAsync(file);
    } else {
      state.peaks = null;
      const oRect = overviewCanvas.getBoundingClientRect();
      renderOverviewWaveform(oRect.width, oRect.height);
    }

    initAudioGraph();
    audioEl.play().catch(() => {
      sysStatus.textContent = 'READY';
    });
  }

  async function decodePeaksAsync(file) {
    try {
      const arrayBuffer = await file.arrayBuffer();
      const Ctx = window.AudioContext || window.webkitAudioContext;
      const tempCtx = new Ctx();
      const audioBuffer = await tempCtx.decodeAudioData(arrayBuffer);

      specSampleRate.textContent = `${audioBuffer.sampleRate} Hz`;
      const ch = audioBuffer.numberOfChannels;
      specChannels.textContent = ch === 1 ? '1 CH (MONO)' : ch === 2 ? '2 CH (STEREO)' : `${ch} CH`;
      if (audioBuffer.duration > 0 && state.fileSize > 0) {
        const kbps = Math.round((state.fileSize * 8) / (audioBuffer.duration * 1000));
        specBitrate.textContent = `~${kbps} kbps`;
      }

      const raw = audioBuffer.getChannelData(0);
      const bins = 240;
      const step = Math.max(1, Math.floor(raw.length / bins));
      const stride = Math.max(1, Math.floor(step / 16));
      const peaks = new Float32Array(bins);

      let globalMax = 0.001;
      let sumSq = 0;
      let sampleCount = 0;

      for (let i = 0; i < bins; i++) {
        let max = 0;
        const start = i * step;
        const end = Math.min(raw.length, start + step);
        for (let j = start; j < end; j += stride) {
          const s = raw[j];
          const v = s < 0 ? -s : s;
          if (v > max) max = v;
          sumSq += s * s;
          sampleCount++;
        }
        peaks[i] = max;
        if (max > globalMax) globalMax = max;
      }

      const rms = sampleCount > 0 ? Math.sqrt(sumSq / sampleCount) : 0.001;
      const peakDb = (20 * Math.log10(Math.max(0.0001, globalMax))).toFixed(1);
      const crestDb = (20 * Math.log10(Math.max(1, globalMax / Math.max(0.0001, rms)))).toFixed(1);
      specDynamics.textContent = `${peakDb}dB / +${crestDb}dB`;

      for (let i = 0; i < bins; i++) {
        peaks[i] = Math.max(0.06, peaks[i] / globalMax);
      }

      state.peaks = peaks;
      tempCtx.close();

      const oRect = overviewCanvas.getBoundingClientRect();
      renderOverviewWaveform(oRect.width, oRect.height);
    } catch (_) {
      state.peaks = null;
    }
  }

  function renderOverviewWaveform(w, h) {
    if (!w || !h) return;
    overviewCtx.fillStyle = '#000';
    overviewCtx.fillRect(0, 0, w, h);

    overviewCtx.fillStyle = '#1f1f1f';
    overviewCtx.fillRect(0, Math.floor(h / 2), w, 1);

    if (!state.peaks) return;

    const bins = state.peaks.length;
    const barW = w / bins;
    const midY = h * 0.5;
    overviewCtx.fillStyle = '#666';

    for (let i = 0; i < bins; i++) {
      const barH = state.peaks[i] * (h * 0.84);
      overviewCtx.fillRect(i * barW, midY - barH * 0.5, Math.max(1, barW - 1), barH);
    }
  }

  // =========================================================================
  // RENDER LOOP
  // =========================================================================
  function startRenderLoop() {
    if (state.rafId !== null) return;
    state.rafId = requestAnimationFrame(tick60fps);
  }

  function stopRenderLoop() {
    if (state.rafId !== null) {
      cancelAnimationFrame(state.rafId);
      state.rafId = null;
    }
  }

  function tick60fps(now) {
    const dur = audioEl.duration;
    let cur = audioEl.currentTime;

    if (state.loopA !== null && state.loopB !== null && state.loopB > state.loopA) {
      if (cur >= state.loopB || cur < state.loopA - 0.05) {
        audioEl.currentTime = state.loopA;
        cur = state.loopA;
      }
    }

    if (dur > 0 && isFinite(dur)) {
      const ratio = Math.max(0, Math.min(1, cur / dur));
      progressFill.style.transform = `scaleX(${ratio})`;
      playheadLine.style.left = `${ratio * 100}%`;
    }

    if (now - state.lastTimeTextUpdate > 48) {
      state.lastTimeTextUpdate = now;
      updateTimeReadouts(cur, dur);
    }

    renderSignalCanvas();

    if (!audioEl.paused || state.isScrubbing) {
      state.rafId = requestAnimationFrame(tick60fps);
    } else {
      state.rafId = null;
    }
  }

  function renderSignalCanvas() {
    const w = state.scopeW;
    const h = state.scopeH;
    if (!w || !h) return;

    scopeCtx.fillStyle = '#000';
    scopeCtx.fillRect(0, 0, w, h);

    if (state.vizMode === 'off' || !state.analyser) {
      scopeCtx.fillStyle = '#222';
      scopeCtx.fillRect(0, h >> 1, w, 1);
      return;
    }

    if (state.vizMode === 'wave') {
      state.analyser.getByteTimeDomainData(timeDomainBuf);
      scopeCtx.strokeStyle = '#fff';
      scopeCtx.lineWidth = 1.25;
      scopeCtx.beginPath();

      const sliceW = w / FFT_SIZE;
      const halfH = h * 0.5;
      for (let i = 0; i < FFT_SIZE; i++) {
        const y = (timeDomainBuf[i] / 128.0) * halfH;
        if (i === 0) scopeCtx.moveTo(0, y);
        else scopeCtx.lineTo(i * sliceW, y);
      }
      scopeCtx.stroke();
    } else {
      state.analyser.getByteFrequencyData(freqDomainBuf);
      const bins = 96;
      const barW = w / bins;
      scopeCtx.fillStyle = '#fff';

      for (let i = 0; i < bins; i++) {
        const barH = (freqDomainBuf[i] / 255) * (h - 4);
        if (barH > 0.5) {
          scopeCtx.fillRect(i * barW, h - barH, Math.max(1, barW - 1), barH);
        }
      }
    }
  }

  // =========================================================================
  // VARISPEED
  // =========================================================================
  function setRate(newRate) {
    const clamped = Math.max(0.25, Math.min(2.50, Math.round(newRate * 1000) / 1000));
    state.rate = clamped;
    speedSlider.value = clamped.toFixed(3);
    applyVarispeed();
  }

  function setTapeMode(isTape) {
    state.tapeMode = isTape;
    modeTapeBtn.classList.toggle('is-active', isTape);
    modeTapeBtn.classList.toggle('font-bold', isTape);
    modeStretchBtn.classList.toggle('is-active', !isTape);
    modeStretchBtn.classList.toggle('font-bold', !isTape);
    applyVarispeed();
  }

  function applyVarispeed() {
    const r = state.rate;
    const preserve = !state.tapeMode;

    audioEl.preservesPitch = preserve;
    if ('mozPreservesPitch' in audioEl) audioEl.mozPreservesPitch = preserve;
    if ('webkitPreservesPitch' in audioEl) audioEl.webkitPreservesPitch = preserve;

    audioEl.defaultPlaybackRate = r;
    audioEl.playbackRate = r;

    rateReadout.textContent = `${r.toFixed(3)}x`;
    pctReadout.textContent = `${(r * 100).toFixed(1)}%`;

    if (state.tapeMode) {
      const st = 12 * Math.log2(r);
      const sign = st >= 0 ? '+' : '';
      pitchReadout.textContent = `${sign}${st.toFixed(2)} st`;
    } else {
      pitchReadout.textContent = 'LOCKED';
    }

    for (let i = 0; i < presetBtns.length; i++) {
      const btn = presetBtns[i];
      const p = parseFloat(btn.dataset.preset);
      btn.classList.toggle('is-active', Math.abs(p - r) < 0.0005);
    }

    updateTimeReadouts(audioEl.currentTime || 0, audioEl.duration || 0);
  }

  // =========================================================================
  // SEEK & LOOP
  // =========================================================================
  function seekToSeconds(sec) {
    const dur = audioEl.duration;
    if (!isFinite(dur) || dur <= 0) return;
    const clamped = Math.max(0, Math.min(dur, sec));
    audioEl.currentTime = clamped;

    const ratio = clamped / dur;
    progressFill.style.transform = `scaleX(${ratio})`;
    playheadLine.style.left = `${ratio * 100}%`;
    updateTimeReadouts(clamped, dur);
  }

  function seekRelative(delta) {
    seekToSeconds((audioEl.currentTime || 0) + delta);
  }

  function seekPercent(pct) {
    const dur = audioEl.duration;
    if (!isFinite(dur) || dur <= 0) return;
    seekToSeconds(dur * pct);
  }

  function setLoopIn() {
    if (!state.hasFile) return;
    state.loopA = audioEl.currentTime || 0;
    if (state.loopB !== null && state.loopB <= state.loopA) {
      state.loopB = null;
    }
    updateABLoopUI();
  }

  function setLoopOut() {
    if (!state.hasFile) return;
    const cur = audioEl.currentTime || 0;
    if (state.loopA === null) state.loopA = 0;
    if (cur > state.loopA + 0.05) {
      state.loopB = cur;
      audioEl.currentTime = state.loopA;
      startRenderLoop();
    }
    updateABLoopUI();
  }

  function clearABLoop() {
    state.loopA = null;
    state.loopB = null;
    updateABLoopUI();
  }

  function updateABLoopUI() {
    const dur = audioEl.duration;
    setABtn.classList.toggle('is-active', state.loopA !== null);
    setBBtn.classList.toggle('is-active', state.loopB !== null);

    if (state.loopA === null && state.loopB === null) {
      abStatusText.textContent = '-- / --';
      abRegion.classList.add('hidden');
      return;
    }

    const aStr = state.loopA !== null ? formatTimeShort(state.loopA) : '--';
    const bStr = state.loopB !== null ? formatTimeShort(state.loopB) : '--';
    abStatusText.textContent = `${aStr}-${bStr}`;

    if (state.loopA !== null && state.loopB !== null && dur > 0) {
      const leftPct = (state.loopA / dur) * 100;
      const widthPct = ((state.loopB - state.loopA) / dur) * 100;
      abRegion.style.left = `${leftPct}%`;
      abRegion.style.width = `${widthPct}%`;
      abRegion.classList.remove('hidden');
    } else {
      abRegion.classList.add('hidden');
    }
  }

  // =========================================================================
  // TIME FORMAT
  // =========================================================================
  function formatTime(sec) {
    if (!isFinite(sec) || sec < 0) return '00:00.0';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    const d = Math.floor((sec % 1) * 10);
    return `${m < 10 ? '0' : ''}${m}:${s < 10 ? '0' : ''}${s}.${d}`;
  }

  function formatTimeShort(sec) {
    if (!isFinite(sec) || sec < 0) return '0:00';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  }

  function updateTimeReadouts(cur, dur) {
    const validDur = isFinite(dur) && dur > 0 ? dur : 0;
    const rem = Math.max(0, validDur - cur);
    const eff = validDur / state.rate;

    curTimeText.textContent = formatTime(cur);
    remTimeText.textContent = `-${formatTime(rem)}`;
    durTimeText.textContent = formatTime(validDur);
    effTimeText.textContent = formatTime(eff);
  }

  // =========================================================================
  // TRANSPORT
  // =========================================================================
  function togglePlay() {
    if (!state.hasFile) {
      fileInput.click();
      return;
    }
    initAudioGraph();
    if (audioEl.paused) {
      audioEl.play().catch(() => {});
    } else {
      audioEl.pause();
    }
  }

  audioEl.addEventListener('play', () => {
    playBtn.textContent = 'PAUSE';
    playBtn.classList.add('is-active');
    statusDot.className = 'dot live';
    sysStatus.textContent = 'PLAYING';
    startRenderLoop();
  });

  audioEl.addEventListener('pause', () => {
    playBtn.textContent = 'PLAY';
    playBtn.classList.remove('is-active');
    statusDot.className = 'dot';
    sysStatus.textContent = state.hasFile ? 'PAUSED' : 'IDLE';
    updateTimeReadouts(audioEl.currentTime || 0, audioEl.duration || 0);
  });

  audioEl.addEventListener('loadedmetadata', () => {
    applyVarispeed();
    updateABLoopUI();
    updateTimeReadouts(0, audioEl.duration);
  });

  audioEl.addEventListener('ratechange', () => {
    const expected = !state.tapeMode;
    if (audioEl.preservesPitch !== expected) {
      audioEl.preservesPitch = expected;
    }
  });

  playBtn.addEventListener('click', togglePlay);

  stopBtn.addEventListener('click', () => {
    audioEl.pause();
    seekToSeconds(state.loopA !== null ? state.loopA : 0);
    drawIdleScope();
    sysStatus.textContent = state.hasFile ? 'STOPPED' : 'IDLE';
  });

  rwBtn.addEventListener('click', () => seekRelative(-5));
  ffBtn.addEventListener('click', () => seekRelative(5));

  loopBtn.addEventListener('click', () => {
    state.loopTrack = !state.loopTrack;
    audioEl.loop = state.loopTrack;
    loopBtn.classList.toggle('is-active', state.loopTrack);
  });

  volSlider.addEventListener('input', (e) => {
    const v = parseFloat(e.target.value);
    audioEl.volume = v;
    audioEl.muted = v === 0;
    if (v > 0) state.lastVol = v;
    volText.textContent = `${Math.round(v * 100)}%`;
    muteBtn.classList.toggle('is-active', v === 0);
  });

  muteBtn.addEventListener('click', () => {
    if (audioEl.muted || audioEl.volume === 0) {
      audioEl.muted = false;
      const restore = state.lastVol > 0.05 ? state.lastVol : 0.90;
      audioEl.volume = restore;
      volSlider.value = restore;
      volText.textContent = `${Math.round(restore * 100)}%`;
      muteBtn.classList.remove('is-active');
    } else {
      audioEl.muted = true;
      volSlider.value = 0;
      volText.textContent = 'MUTE';
      muteBtn.classList.add('is-active');
    }
  });

  // Varispeed controls
  speedSlider.addEventListener('input', (e) => setRate(parseFloat(e.target.value)));
  resetRateBtn.addEventListener('click', () => setRate(1.0));
  modeTapeBtn.addEventListener('click', () => setTapeMode(true));
  modeStretchBtn.addEventListener('click', () => setTapeMode(false));
  halfSpeedBtn.addEventListener('click', () => setRate(state.rate * 0.5));
  doubleSpeedBtn.addEventListener('click', () => setRate(state.rate * 2.0));

  nudgeBtns.forEach((btn) => {
    btn.addEventListener('click', () => setRate(state.rate + parseFloat(btn.dataset.nudge)));
  });

  semiBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const factor = Math.pow(2, parseFloat(btn.dataset.semi) / 12);
      setRate(state.rate * factor);
    });
  });

  presetBtns.forEach((btn) => {
    btn.addEventListener('click', () => setRate(parseFloat(btn.dataset.preset)));
  });

  speedDeck.addEventListener('wheel', (e) => {
    e.preventDefault();
    const step = e.shiftKey ? 0.001 : 0.01;
    const dir = e.deltaY < 0 ? 1 : -1;
    setRate(state.rate + dir * step);
  }, { passive: false });

  // Visualizer modes
  function setVizMode(mode) {
    state.vizMode = mode;
    vizWaveBtn.classList.toggle('is-active', mode === 'wave');
    vizFftBtn.classList.toggle('is-active', mode === 'fft');
    vizOffBtn.classList.toggle('is-active', mode === 'off');
    if (audioEl.paused) renderSignalCanvas();
  }
  vizWaveBtn.addEventListener('click', () => setVizMode('wave'));
  vizFftBtn.addEventListener('click', () => setVizMode('fft'));
  vizOffBtn.addEventListener('click', () => setVizMode('off'));

  // A/B loop
  setABtn.addEventListener('click', setLoopIn);
  setBBtn.addEventListener('click', setLoopOut);
  clearABBtn.addEventListener('click', clearABLoop);

  // =========================================================================
  // SCRUBBER
  // =========================================================================
  function scrubFromClientX(clientX) {
    const dur = audioEl.duration;
    if (!isFinite(dur) || dur <= 0) return;
    const rect = scrubberBox.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    seekToSeconds(ratio * dur);
  }

  scrubberBox.addEventListener('mousedown', (e) => {
    if (!state.hasFile) return;
    state.isScrubbing = true;
    scrubFromClientX(e.clientX);
    startRenderLoop();
  });

  window.addEventListener('mousemove', (e) => {
    if (state.isScrubbing) scrubFromClientX(e.clientX);
  });

  window.addEventListener('mouseup', () => {
    state.isScrubbing = false;
  });

  scrubberBox.addEventListener('mousemove', (e) => {
    const dur = audioEl.duration;
    if (!isFinite(dur) || dur <= 0) return;
    const rect = scrubberBox.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
    hoverCursor.style.left = `${x}px`;
    hoverCursor.classList.remove('hidden');
    hoverTimeText.textContent = formatTime((x / rect.width) * dur);
  });

  scrubberBox.addEventListener('mouseleave', () => {
    hoverCursor.classList.add('hidden');
  });

  scrubberBox.addEventListener('wheel', (e) => {
    if (!state.hasFile) return;
    e.preventDefault();
    const step = e.shiftKey ? 0.25 : 2.0;
    const dir = e.deltaY < 0 ? 1 : -1;
    seekRelative(dir * step);
  }, { passive: false });

  scrubberBox.addEventListener('touchstart', (e) => {
    if (!state.hasFile || !e.touches.length) return;
    state.isScrubbing = true;
    scrubFromClientX(e.touches[0].clientX);
    startRenderLoop();
  }, { passive: true });

  scrubberBox.addEventListener('touchmove', (e) => {
    if (state.isScrubbing && e.touches.length) {
      scrubFromClientX(e.touches[0].clientX);
    }
  }, { passive: true });

  scrubberBox.addEventListener('touchend', () => {
    state.isScrubbing = false;
  });

  // =========================================================================
  // FILE INPUT & DRAG/DROP
  // =========================================================================
  fileInput.addEventListener('change', (e) => {
    if (e.target.files && e.target.files[0]) {
      loadLocalFile(e.target.files[0]);
      e.target.value = '';
    }
  });

  let dragCounter = 0;
  window.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragCounter++;
    document.body.classList.add('is-dragging');
  });

  window.addEventListener('dragover', (e) => {
    e.preventDefault();
  });

  window.addEventListener('dragleave', (e) => {
    e.preventDefault();
    dragCounter--;
    if (dragCounter <= 0) {
      dragCounter = 0;
      document.body.classList.remove('is-dragging');
    }
  });

  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragCounter = 0;
    document.body.classList.remove('is-dragging');
    const files = e.dataTransfer && e.dataTransfer.files;
    if (files && files[0]) {
      loadLocalFile(files[0]);
    }
  });

  // =========================================================================
  // HOTKEYS
  // =========================================================================
  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' && e.target.type !== 'range') return;

    if (e.code === 'Tab') {
      e.preventDefault();
      setActiveTab(state.activeTab === 'deck' ? 'meta' : 'deck');
      return;
    }

    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyO') {
      e.preventDefault();
      fileInput.click();
      return;
    }

    if (!e.ctrlKey && !e.metaKey && !e.altKey && e.code >= 'Digit0' && e.code <= 'Digit9') {
      e.preventDefault();
      const digit = parseInt(e.code.replace('Digit', ''), 10);
      seekPercent(digit / 10);
      return;
    }

    switch (e.code) {
      case 'Space':
        e.preventDefault();
        togglePlay();
        break;

      case 'ArrowLeft': {
        e.preventDefault();
        const step = e.shiftKey ? -1 : (e.ctrlKey || e.metaKey ? -15 : -5);
        seekRelative(step);
        break;
      }

      case 'ArrowRight': {
        e.preventDefault();
        const step = e.shiftKey ? 1 : (e.ctrlKey || e.metaKey ? 15 : 5);
        seekRelative(step);
        break;
      }

      case 'ArrowUp':
      case 'Equal':
      case 'NumpadAdd':
      case 'BracketRight': {
        e.preventDefault();
        const delta = e.altKey ? 0.001 : (e.shiftKey ? 0.01 : 0.05);
        setRate(state.rate + delta);
        break;
      }

      case 'ArrowDown':
      case 'Minus':
      case 'NumpadSubtract':
      case 'BracketLeft': {
        e.preventDefault();
        const delta = e.altKey ? -0.001 : (e.shiftKey ? -0.01 : -0.05);
        setRate(state.rate + delta);
        break;
      }

      case 'PageUp': {
        e.preventDefault();
        setRate(state.rate * Math.pow(2, 1 / 12));
        break;
      }

      case 'PageDown': {
        e.preventDefault();
        setRate(state.rate * Math.pow(2, -1 / 12));
        break;
      }

      case 'KeyR':
      case 'Backslash':
      case 'Backspace':
        e.preventDefault();
        setRate(1.0);
        break;

      case 'KeyP':
        e.preventDefault();
        setTapeMode(!state.tapeMode);
        break;

      case 'KeyL':
        e.preventDefault();
        loopBtn.click();
        break;

      case 'KeyI':
        e.preventDefault();
        setLoopIn();
        break;

      case 'KeyO':
        e.preventDefault();
        setLoopOut();
        break;

      case 'KeyC':
        e.preventDefault();
        clearABLoop();
        break;

      case 'KeyM':
        e.preventDefault();
        muteBtn.click();
        break;

      case 'KeyF':
        e.preventDefault();
        fileInput.click();
        break;

      case 'KeyT':
        e.preventDefault();
        setActiveTab(state.activeTab === 'deck' ? 'meta' : 'deck');
        break;

      case 'KeyV': {
        e.preventDefault();
        const order = ['wave', 'fft', 'off'];
        const next = order[(order.indexOf(state.vizMode) + 1) % order.length];
        setVizMode(next);
        break;
      }
    }
  });

  // =========================================================================
  // BOOT
  // =========================================================================
  window.addEventListener('resize', () => {
    resizeCanvases();
    if (state.activeTab === 'meta' && !state.coverUrl) {
      renderFallbackCover(state.fileName || 'STANDBY');
    }
  });

  window.addEventListener('load', () => {
    resizeCanvases();
    renderFallbackCover('STANDBY');
    setTapeMode(true);
    setRate(1.0);
  });
})();