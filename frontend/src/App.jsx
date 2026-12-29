import { useState, useEffect } from 'react';
import { Header, CouncilView, DxOView, AdversarialView } from './components';
import { loadConfig } from './api';

function App() {
  const [mode, setMode] = useState('council');
  const [apiStatus, setApiStatus] = useState(null);

  useEffect(() => {
    loadConfig()
      .then((cfg) => setApiStatus(cfg.configured ? 'live' : 'unconfigured'))
      .catch(() => setApiStatus('down'));
  }, []);

  const statusLabel = {
    live: 'API: Live',
    unconfigured: 'API: not configured (runs unavailable)',
    down: 'API: unreachable',
  }[apiStatus];

  return (
    <div className="min-h-screen bg-deepr-bg">
      <Header mode={mode} onModeChange={setMode} />

      <main className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {apiStatus && (
          <div className="mb-4 flex justify-end">
            <div
              className={`inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs ${
                apiStatus === 'live' ? 'bg-deepr-success/20 text-deepr-success' : 'bg-deepr-error/20 text-deepr-error'
              }`}
            >
              <span className={`w-2 h-2 rounded-full ${apiStatus === 'live' ? 'bg-deepr-success' : 'bg-deepr-error'}`} />
              {statusLabel}
            </div>
          </div>
        )}

        {/* Mode Views - all mounted to preserve state, visibility controlled via CSS */}
        <div className={mode === 'council' ? 'block' : 'hidden'}>
          <CouncilView />
        </div>
        <div className={mode === 'dxo' ? 'block' : 'hidden'}>
          <DxOView />
        </div>
        <div className={mode === 'adversarial' ? 'block' : 'hidden'}>
          <AdversarialView />
        </div>
      </main>

      <footer className="border-t border-deepr-border mt-16">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
          <div className="flex flex-col md:flex-row items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 bg-gradient-to-br from-deepr-accent to-deepr-info rounded-lg flex items-center justify-center">
                <span className="text-white font-bold text-sm">D</span>
              </div>
              <span className="text-deepr-text font-semibold">DeepR</span>
              <span className="text-deepr-text-muted text-sm">AI Decision Frameworks (public beta)</span>
            </div>
            <div className="text-deepr-text-muted text-sm">
              Models via OpenRouter. Answers can be wrong; do not enter personal data.
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}

export default App;
