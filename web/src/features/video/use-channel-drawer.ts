import { useCallback, useEffect, useState } from 'react';

type Layout = 'wide' | 'landscape' | 'portrait';

function layout(): Layout {
  const { innerWidth: width, innerHeight: height } = window;
  if (width >= 721 && (height >= 540 || width >= 1024)) return 'wide';
  return width > height ? 'landscape' : 'portrait';
}

// Only deliberate choices survive another visit. Rotating a phone, locking the
// controls and entering fullscreen must not overwrite the normal layout.
export function useChannelDrawer(base: string, available: boolean, locked: boolean) {
  const [mode, setMode] = useState(layout);
  const [fullscreen, setFullscreen] = useState(() => !!document.fullscreenElement);
  const [overlay, setOverlay] = useState(false);
  const [choices, setChoices] = useState(() => {
    const prefs: Partial<Record<Layout, boolean>> = {};
    try {
      for (const size of ['wide', 'landscape'] as const) {
        const value = localStorage.getItem('reader.video.channelDrawer:' + JSON.stringify([base, size]));
        if (value === '0') prefs[size] = false;
      }
    } catch {}
    return prefs;
  });
  useEffect(() => {
    const resize = () => setMode(layout());
    const change = () => {
      setFullscreen(!!document.fullscreenElement);
      setOverlay(false);
    };
    window.addEventListener('resize', resize);
    document.addEventListener('fullscreenchange', change);
    return () => {
      window.removeEventListener('resize', resize);
      document.removeEventListener('fullscreenchange', change);
    };
  }, []);
  const open = !locked && (fullscreen ? overlay : (choices[mode] ?? (available && mode !== 'portrait')));
  const docked = open && mode === 'wide' && !fullscreen;
  const toggle = useCallback(
    (next: boolean) => {
      if (fullscreen) {
        setOverlay(next);
        return;
      }
      setChoices((prev) => ({ ...prev, [mode]: next }));
      if (mode !== 'portrait') {
        try {
          const key = 'reader.video.channelDrawer:' + JSON.stringify([base, mode]);
          if (next) localStorage.removeItem(key);
          else localStorage.setItem(key, '0');
        } catch {}
      }
    },
    [fullscreen, mode, base],
  );
  return {
    open,
    docked,
    fullscreen,
    toggle,
    afterTune() {
      if (fullscreen) setOverlay(false);
      else if (mode === 'landscape') setChoices((prev) => ({ ...prev, landscape: false }));
    },
  };
}
