import React, { useCallback, useEffect, useState } from 'react';
import { Layout } from './components/Layout';
import { DeckList } from './components/DeckList';
import { CardEditor } from './components/CardEditor';
import { StudyView } from './components/StudyView';
import { Settings } from './components/Settings';
import { LocalStudyView } from './components/LocalStudyView';
import { PracticeView } from './components/PracticeView';
import { NotesView } from './components/NotesView';
import { ArchiveExportView } from './components/ArchiveExportView';
import { ArchiveImportView } from './components/ArchiveImportView';

import { desktopApi } from './desktopApi';
import { applyTheme } from './theme';

export type DesktopView =
  | 'decks'
  | 'editor'
  | 'notes'
  | 'study'
  | 'local'
  | 'practice'
  | 'import'
  | 'export'
  | 'settings';
type ToastType = 'info' | 'success' | 'error';

interface Toast {
  id: number;
  type: ToastType;
  message: string;
}

let toastSeq = 0;

function App() {
  const [currentView, setCurrentView] = useState<DesktopView>('decks');
  const [selectedDeck, setSelectedDeck] = useState<string | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);

  const addToast = (type: ToastType, message: string) => {
    const id = ++toastSeq;
    setToasts(prev => [...prev, { id, type, message }]);
    setTimeout(
      () => setToasts(prev => prev.filter(t => t.id !== id)),
      type === 'error' ? 5000 : 3000
    );
  };

  const triggerSync = useCallback(async () => {
    addToast('info', 'Syncing with AnkiWeb…');
    try {
      await desktopApi.anki.sync();
      addToast('success', 'Sync complete');
    } catch (err) {
      addToast(
        'error',
        `Sync failed: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }, []);

  useEffect(() => {
    desktopApi.settings
      .get()
      .then(settings => applyTheme(settings.theme))
      .catch(() => applyTheme('system'));
  }, []);

  useEffect(() => {
    let unlisteners: (() => void)[] = [];

    const setupMenuListeners = async () => {
      const u1 = await desktopApi.menu.onNewCard(() =>
        setCurrentView('editor')
      );
      const u2 = await desktopApi.menu.onReview(() => setCurrentView('study'));
      const u3 = await desktopApi.menu.onSync(() => triggerSync());
      const u4 = await desktopApi.menu.onAbout(() =>
        addToast('info', 'Ankiniki v0.1.0 — Anki companion tool for engineers')
      );
      unlisteners = [u1, u2, u3, u4];
    };

    setupMenuListeners();

    return () => {
      unlisteners.forEach(u => u());
    };
  }, [triggerSync]);

  const renderCurrentView = () => {
    switch (currentView) {
      case 'decks':
        return (
          <DeckList
            onSelectDeck={setSelectedDeck}
            onStudy={deck => {
              setSelectedDeck(deck);
              setCurrentView('study');
            }}
            onPractice={() => setCurrentView('practice')}
          />
        );
      case 'editor':
        return <CardEditor selectedDeck={selectedDeck} />;
      case 'study':
        return <StudyView selectedDeck={selectedDeck} />;
      case 'local':
        return <LocalStudyView />;
      case 'practice':
        return <PracticeView />;
      case 'notes':
      case 'import':
      case 'export':
        return null; // Always mounted below.
      case 'settings':
        return <Settings />;
    }
  };

  return (
    <>
      <Layout
        currentView={currentView}
        onViewChange={setCurrentView}
        selectedDeck={selectedDeck}
      >
        {renderCurrentView()}
        {/* Hiding keeps unsaved edits. */}
        <div hidden={currentView !== 'notes'}>
          <NotesView active={currentView === 'notes'} />
        </div>
        {/* An import keeps running, so its result must outlive a view change. */}
        <div hidden={currentView !== 'import'}>
          <ArchiveImportView />
        </div>
        <div hidden={currentView !== 'export'}>
          <ArchiveExportView active={currentView === 'export'} />
        </div>
      </Layout>

      {toasts.length > 0 && (
        <div className='toast-container'>
          {toasts.map(t => (
            <div key={t.id} className={`toast toast-${t.type}`}>
              {t.message}
            </div>
          ))}
        </div>
      )}

      <style>{`
        .toast-container {
          position: fixed;
          bottom: 1.5rem;
          right: 1.5rem;
          display: flex;
          flex-direction: column;
          gap: 0.5rem;
          z-index: 9999;
        }

        .toast {
          padding: 0.75rem 1.25rem;
          border-radius: 8px;
          font-size: 0.9rem;
          font-weight: 500;
          box-shadow: 0 4px 12px rgba(0,0,0,0.15);
          animation: slide-in 0.2s ease;
          max-width: 320px;
        }

        .toast-info    { background: #3b82f6; color: white; }
        .toast-success { background: #22c55e; color: white; }
        .toast-error   { background: #ef4444; color: white; }

        @keyframes slide-in {
          from { transform: translateX(120%); opacity: 0; }
          to   { transform: translateX(0);    opacity: 1; }
        }
      `}</style>
    </>
  );
}

export default App;
