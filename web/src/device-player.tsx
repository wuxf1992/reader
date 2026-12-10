import './styles/theme-tokens.css';
import './styles/reader.css';
import './styles/reader-custom.css';
import './styles/glass.css';
import { createRoot } from 'react-dom/client';
import { VideoPlayerPage } from './features/video/VideoPlayerPage.tsx';

createRoot(document.getElementById('device-player')!).render(<VideoPlayerPage />);
