import './harden';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { ErrorBoundary } from './ui/ErrorBoundary';
import './styles.css';
import './shell.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary region="application">
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
