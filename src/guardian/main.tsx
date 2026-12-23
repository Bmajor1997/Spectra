import '../harden';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import Authorization from './Authorization';
import './guardian.css';
import { followDisplayPrefs } from '../state/displayPrefs';

followDisplayPrefs();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Authorization />
  </StrictMode>,
);
