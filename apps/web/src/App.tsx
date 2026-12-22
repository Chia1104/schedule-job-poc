import { useQuery } from '@tanstack/react-query';
import { NavLink, Navigate, Route, Routes } from 'react-router';
import { api } from './lib/api.ts';
import { ExperimentPage } from './pages/ExperimentPage.tsx';
import { LabPage } from './pages/LabPage.tsx';
import { SchedulesPage } from './pages/SchedulesPage.tsx';

const TAB = 'grid min-h-14 place-items-center border-y-3 border-transparent text-muted hover:text-ink aria-[current=page]:border-b-rail aria-[current=page]:font-semibold aria-[current=page]:text-ink';

export function App() {
  return (
    <>
      <header className="flex min-h-14 flex-wrap items-center gap-x-5 border-b border-rule bg-surface px-4 md:gap-x-8 md:px-8">
        <strong className="font-condensed text-lg font-semibold">排程調度實驗室</strong>
        <nav aria-label="主要" className="flex gap-6">
          <NavLink to="/schedules" className={TAB}>排程</NavLink>
          <NavLink to="/experiments" className={TAB}>實驗</NavLink>
        </nav>
        <InfraStatus />
      </header>
      <main className="mx-auto grid max-w-[85rem] gap-12 px-4 pt-6 pb-16 *:min-w-0 md:px-8 md:pt-8 md:pb-24">
        <Routes>
          <Route path="/schedules" element={<SchedulesPage />} />
          <Route path="/experiments" element={<LabPage />} />
          <Route path="/experiments/:id" element={<ExperimentPage />} />
          <Route path="*" element={<Navigate to="/schedules" replace />} />
        </Routes>
      </main>
    </>
  );
}

function InfraStatus() {
  const { data, error } = useQuery({ queryKey: ['health'], queryFn: api.health, refetchInterval: 10_000 });
  const down = data?.filter((h) => !h.ok).map((h) => h.component) ?? [];
  const problem = error ? error.message : down.length > 0 ? `連不上 ${down.join('、')}，請執行 pnpm infra:up` : null;
  return (
    <p role="status" className={`w-full pb-2.5 text-xs sm:ml-auto sm:w-auto sm:pb-0 ${problem ? 'text-critical' : 'text-muted'}`}>
      {problem ?? (data && `${data.length} 個基礎服務正常`)}
    </p>
  );
}
