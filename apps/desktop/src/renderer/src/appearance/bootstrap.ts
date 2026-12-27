import '../styles/foundations.css';
import { createAppearanceStore } from './preferences.js';

// Both renderer entry points apply the preference before mounting their UI.
export const appearance = createAppearanceStore();
if (import.meta.hot) import.meta.hot.dispose(appearance.dispose);
