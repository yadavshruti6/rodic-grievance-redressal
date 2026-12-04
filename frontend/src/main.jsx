import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
// Plus Jakarta Sans (primary, 400–700) + Inter (secondary / data font,
// 400–700) bundled locally via @fontsource — no font CDN.
import '@fontsource/plus-jakarta-sans/400.css';
import '@fontsource/plus-jakarta-sans/500.css';
import '@fontsource/plus-jakarta-sans/600.css';
import '@fontsource/plus-jakarta-sans/700.css';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import './styles.css';

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
