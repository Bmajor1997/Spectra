import '../harden';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import Authorization from './Authorization';
import './guardian.css';
import { follow_display_prefs } from '../state/displayPrefs';

follow_display_prefs();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Authorization />
  </StrictMode>,
);
