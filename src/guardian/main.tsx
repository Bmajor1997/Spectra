import '../harden';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import Authorization from './Authorization';
import './guardian.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Authorization />
  </StrictMode>,
);
