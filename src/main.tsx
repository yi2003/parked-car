import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './ui/App';
import { preloadVehicleModels } from './assets/vehicleLoader';
import './ui/styles.css';

// Warm the .glb cache first so the first level (player car, parked cars,
// traffic) is built from the real models; missing files fall back instantly.
preloadVehicleModels().finally(() =>
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  ),
);
