import clsx from 'clsx';
import { BookOpen, CloudLightning, Monitor, Moon, Sun } from 'lucide-react';
import { useEffect } from 'react';

import { MapView } from './components/map/MapView';
import { PlannerForm } from './components/planner/PlannerForm';
import { ResultsPanel } from './components/results/ResultsPanel';
import { type ThemePref, watchSystemTheme } from './lib/theme';
import { queryToForm } from './lib/url';
import { useStore } from './state/store';

const THEME_OPTIONS: { value: ThemePref; label: string; icon: typeof Sun }[] = [
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
  { value: 'system', label: 'System', icon: Monitor },
];

function ThemeToggle() {
  const pref = useStore((s) => s.themePref);
  const setPref = useStore((s) => s.setThemePref);
  return (
    <div role="radiogroup" aria-label="Colour mode" className="flex rounded-lg border border-line bg-raised p-0.5">
      {THEME_OPTIONS.map(({ value, label, icon: Icon }) => (
        <button
          key={value}
          type="button"
          role="radio"
          aria-checked={pref === value}
          aria-label={`${label} mode`}
          title={`${label} mode`}
          onClick={() => setPref(value)}
          className={clsx(
            'flex h-6 w-7 items-center justify-center rounded-md transition-colors',
            pref === value ? 'bg-panel text-ink shadow-sm ring-1 ring-line-strong' : 'text-ink-3 hover:text-ink',
          )}
        >
          <Icon className="h-3.5 w-3.5" />
        </button>
      ))}
    </div>
  );
}

function Header() {
  return (
    <header className="flex items-center justify-between gap-3 border-b border-line px-5 py-3.5">
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-raised ring-1 ring-line">
          <CloudLightning className="h-4 w-4 text-risk-moderate" />
        </span>
        <div className="min-w-0">
          <h1 className="truncate text-sm leading-tight font-semibold text-ink">Weather-Aware Truck Routing</h1>
          <p className="truncate text-[11px] leading-tight text-ink-3">Safest route by weather, load & time</p>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <a
          href="/api/docs/"
          target="_blank"
          rel="noreferrer"
          className="flex h-7 w-7 items-center justify-center rounded-md text-ink-3 hover:bg-hover hover:text-ink"
          title="REST API documentation"
          aria-label="REST API documentation"
        >
          <BookOpen className="h-4 w-4" />
        </a>
        <ThemeToggle />
      </div>
    </header>
  );
}

export default function App() {
  const loadConfig = useStore((s) => s.loadConfig);

  // "System" mode follows the OS live.
  useEffect(() => watchSystemTheme(() => useStore.getState().syncSystemTheme()), []);

  useEffect(() => {
    void loadConfig();
    // A shared link (?from=…&to=…) re-runs that plan.
    const fromUrl = queryToForm(window.location.search);
    if (fromUrl) {
      const { setForm, submitPlan } = useStore.getState();
      const departure = fromUrl.departureLocal ? new Date(fromUrl.departureLocal) : null;
      // Stale links: keep the route and load but depart now rather than in the past.
      if (departure && departure.getTime() < Date.now() - 30 * 60_000) delete fromUrl.departureLocal;
      setForm(fromUrl);
      void submitPlan();
    }
  }, [loadConfig]);

  return (
    <div className="flex h-full flex-col lg:flex-row">
      <aside className="flex w-full flex-col border-line bg-panel lg:h-full lg:w-[440px] lg:shrink-0 lg:border-r">
        <Header />
        <div className="scroll-thin flex-1 lg:overflow-y-auto">
          <PlannerForm />
          <ResultsPanel />
        </div>
      </aside>
      <main className="relative h-[85svh] min-h-[520px] flex-1 lg:h-full">
        <MapView />
      </main>
    </div>
  );
}
