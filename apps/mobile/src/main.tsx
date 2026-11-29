import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/app.css';
import { App } from './app/App';
import { Session } from './app/session';
import { SessionProvider } from './app/SessionContext';
import { initTheme } from './app/theme';
import { I18nProvider } from './i18n/i18n';

void initTheme();

const session = new Session();
const root = document.getElementById('root');
if (!root) throw new Error('#root missing');

createRoot(root).render(
  <StrictMode>
    <I18nProvider>
      <SessionProvider session={session}>
        <App />
      </SessionProvider>
    </I18nProvider>
  </StrictMode>,
);
