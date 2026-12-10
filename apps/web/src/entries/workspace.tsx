import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { SystemStatusCard } from '../features/system/SystemStatusCard.js';

const container = document.getElementById('root');
if (container === null) throw new Error('Missing #root');
createRoot(container).render(
  <StrictMode>
    <SystemStatusCard />
  </StrictMode>,
);
