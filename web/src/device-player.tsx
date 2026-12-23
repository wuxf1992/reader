import './styles/theme-tokens.css';
import './styles/reader.css';
import './styles/reader-custom.css';
import './styles/glass.css';
import { createRoot } from 'react-dom/client';
import { VideoPlayerPage } from './features/video/VideoPlayerPage.tsx';

import { initI18n } from './shared/i18n/index.ts';

void initI18n().then(() => createRoot(document.getElementById('device-player')!).render(<VideoPlayerPage />));
