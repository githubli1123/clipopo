import './appearance/bootstrap.js';
import { StrictMode, lazy, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import { ErrorBoundary } from './ErrorBoundary.js';
import 'katex/dist/katex.min.css';
import './styles.css';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Root mount element #root not found');
}

const Gallery =
  import.meta.env.DEV && window.location.hash === '#ui'
    ? lazy(() => import('./dev/ComponentGallery.js'))
    : null;

createRoot(rootElement).render(
  <StrictMode>
    <ErrorBoundary>
      {Gallery ? (
        <Suspense fallback={null}>
          <Gallery />
        </Suspense>
      ) : (
        <App />
      )}
    </ErrorBoundary>
  </StrictMode>,
);
