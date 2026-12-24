import '../harden';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ErrorBoundary } from '../ui/ErrorBoundary';
import Panel from './Panel';
import '../styles.css';
import { follow_display_prefs } from '../state/displayPrefs';

follow_display_prefs();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary region="panel">
      <Panel />
    </ErrorBoundary>
  </StrictMode>,
);
