export async function fetchSyncedLrcLyrics(song) {
  try {
    const rawTitle = song?.name || song?.title || song?.song || '';
    const artist = Array.isArray(song?.artist) ? song.artist[0] : (song?.artist || song?.singer || '');
    if (!rawTitle) return [];

    const cleanTitles = [rawTitle];
    const stripped = rawTitle.replace(/[（(].*?[）)]/g, '').replace(/\s*-\s*(Live|Remix|Cover|Acoustic|Instrumental).*/i, '').trim();
    if (stripped && stripped !== rawTitle) cleanTitles.push(stripped);
    const short = rawTitle.replace(/[（(].*?[）)]/g, '').trim();
    if (short && short !== rawTitle && short !== stripped) cleanTitles.push(short);

    let lrc = '';
    for (const title of cleanTitles) {
      try {
        const r = await fetch(`https://lrclib.net/api/get?artist_name=${encodeURIComponent(artist || '')}&track_name=${encodeURIComponent(title)}`);
        if (r.ok) {
          const j = await r.json();
          if (j?.syncedLyrics) { lrc = j.syncedLyrics; break; }
          if (j?.plainLyrics) { lrc = j.plainLyrics; break; }
        }
      } catch { /* next */ }
    }

    if (!lrc) return [];
    const parsed = [];
    for (const line of lrc.split('\n')) {
      const m = line.match(/\[(\d{2,}):(\d{2})(?:\.(\d{2,3}))?\](.*)/);
      if (m) {
        const t = parseInt(m[1], 10) * 60 + parseInt(m[2], 10) + (parseInt(m[3] || '0', 10) / (m[3]?.length === 3 ? 1000 : 100));
        const txt = m[4].trim();
        if (txt) parsed.push({ time: t, txt });
      }
    }
    parsed.sort((a, b) => a.time - b.time);
    return parsed;
  } catch {
    console.warn('[Settings] Lyrics parse failed for:', song?.name);
    return [];
  }
}

export function formatMusicPlaybackTime(seconds) {
  const safe = Math.max(0, Number(seconds) || 0);
  const m = Math.floor(safe / 60);
  const sec = Math.floor(safe % 60);
  return `${m}:${String(sec).padStart(2, '0')}`;
}

export function findSyncedLyricLineIndex(lyrics, time) {
  if (!lyrics?.length) return -1;
  let lo = 0, hi = lyrics.length - 1, idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (lyrics[mid].time <= time) { idx = mid; lo = mid + 1; }
    else { hi = mid - 1; }
  }
  return idx;
}

const MUSIC_LYRIC_SVG_ICONS = Object.freeze({
  shuffle: '<svg viewBox="0 0 24 24"><path d="M10.59 9.17L5.41 4 4 5.41l5.17 5.17 1.42-1.41zM14.5 4l2.04 2.04L4 18.59 5.41 20 17.96 7.46 20 9.5V4h-5.5zm.33 9.41l-1.41 1.41 3.13 3.13L14.5 20H20v-5.5l-2.04 2.04-3.13-3.13z"/></svg>',
  prev: '<svg viewBox="0 0 24 24"><path d="M6 6h2v12H6zm3.5 6l8.5 6V6z"/></svg>',
  play: '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/></svg>',
  next: '<svg viewBox="0 0 24 24"><path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z"/></svg>',
  loop: '<svg viewBox="0 0 24 24"><path d="M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z"/></svg>',
  minimize: '<svg viewBox="0 0 24 24"><path d="M19 13H5v-2h14v2z"/></svg>',
  close: '<svg viewBox="0 0 24 24"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>'
});

export function getMusicLyricSvgIcon(name) {
  return MUSIC_LYRIC_SVG_ICONS[name] || '';
}

export function bindFloatingLyricWindowDrag(el) {
  let dragging = false, sx = 0, sy = 0, dx = 0, dy = 0, raf = null;
  const onDown = e => {
    if (e.target.closest('button') || e.target.tagName === 'INPUT') return;
    dragging = true;
    const r = el.getBoundingClientRect();
    if (!el.classList.contains('dragging')) {
      el.style.left = r.left + 'px';
      el.style.top = r.top + 'px';
      el.style.transform = 'none';
      el.style.bottom = 'auto';
      el.style.right = 'auto';
      el.classList.add('dragging');
    }
    const evt = e.touches ? e.touches[0] : e;
    sx = evt.clientX;
    sy = evt.clientY;
    dx = parseFloat(el.style.left) || r.left;
    dy = parseFloat(el.style.top) || r.top;
  };
  const onMove = e => {
    if (!dragging) return;
    e.preventDefault();
    const evt = e.touches ? e.touches[0] : e;
    const nx = dx + evt.clientX - sx;
    const ny = dy + evt.clientY - sy;
    if (raf) return;
    raf = requestAnimationFrame(() => {
      el.style.left = `${nx}px`;
      el.style.top = `${ny}px`;
      raf = null;
    });
  };
  const onUp = () => {
    if (!dragging) return;
    dragging = false;
    el.classList.remove('dragging');
  };

  el.addEventListener('mousedown', onDown);
  el.addEventListener('touchstart', onDown, { passive: false });
  document.addEventListener('mousemove', onMove);
  document.addEventListener('touchmove', onMove, { passive: false });
  document.addEventListener('mouseup', onUp);
  document.addEventListener('touchend', onUp);

  return [
    () => el.removeEventListener('mousedown', onDown),
    () => el.removeEventListener('touchstart', onDown),
    () => document.removeEventListener('mousemove', onMove),
    () => document.removeEventListener('touchmove', onMove),
    () => document.removeEventListener('mouseup', onUp),
    () => document.removeEventListener('touchend', onUp)
  ];
}
