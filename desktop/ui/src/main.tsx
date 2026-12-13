import { createRoot } from 'react-dom/client';
import App from './App';
import { StudioProvider } from './StudioProvider';
import './theme.css';
import './styles.css';
import './app.css';

createRoot(document.getElementById('root')!).render(<StudioProvider><App /></StudioProvider>);
