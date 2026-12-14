import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { applyTheme } from './store';
import './styles/all';

applyTheme('system'); // the saved choice is applied once settings load

const root = createRoot(document.getElementById('root')!);
// The preview is removed entirely from production bundles by Vite.
if (import.meta.env.DEV && location.pathname === '/__dev/avatars') {
  void import('./avatar/Preview').then(({ AvatarPreview }) => root.render(<AvatarPreview />));
} else {
  root.render(<StrictMode><App /></StrictMode>);
}
