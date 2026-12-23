import { useState, type Dispatch, type SetStateAction } from 'react';
import { useI18n } from '../../shared/i18n/index.ts';
import { liveText, resolveLiveText, type LiveText } from '../media/services/localized-text.ts';

/** Keep generated playback feedback live across interface-language changes. */
export function usePlaybackMessage(initial: LiveText = ''): [string, Dispatch<SetStateAction<LiveText>>] {
  useI18n();
  const [value, setValue] = useState<LiveText>(initial);
  return [resolveLiveText(value), setValue];
}

export { liveText };
