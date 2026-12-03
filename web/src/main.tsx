import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { applyTheme } from './store';
import './styles/tokens.css';
import './styles/base.css';
import './styles/layout.css';
import './styles/shell.css';
import './styles/chat.css';
import './styles/work.css';
import './styles/voice.css';
import './styles/avatars.css';
import './styles/signin.css';
import './styles/rooms.css';
import './styles/brain.css';
import './styles/terminal.css';

applyTheme('system'); // the saved choice is applied once settings load

const root = createRoot(document.getElementById('root')!);
// The preview is removed entirely from production bundles by Vite.
if (import.meta.env.DEV && location.pathname === '/__dev/avatars') {
  void import('./avatar/Preview').then(({ AvatarPreview }) => root.render(<AvatarPreview />));
} else {
  root.render(<StrictMode><App /></StrictMode>);
}
