import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api.js';
import { useLiveReload } from '../live.js';
import { downloadReport } from '../reportDownload.js';
import { DownloadIcon } from './Icons.jsx';
import Analytics from './Analytics.jsx';
import LibraryVisitTrends from './LibraryVisitTrends.jsx';
import PeakUsage, { hourRange } from './PeakUsage.jsx';
import ProgramYearVisits, { summarize } from './ProgramYearVisits.jsx';
import CategoryFilter, { useWho } from './CategoryFilter.jsx';

const number = new Intl.NumberFormat();

// Loads a small piece of data for a preview card and refreshes it on new attendance.
function usePreviewData(path) {
  const [state, setState] = useState({ data: null, error: false });
  const latest = useRef(0);
  const load = useCallback(async () => {
    const id = ++latest.current;
    try {
      const data = await api(path);
      if (id === latest.current) setState({ data, error: false });
    } catch {
      if (id === latest.current) setState((s) => ({ ...s, error: true }));
    }
  }, [path]);
  useEffect(() => {
    load();
  }, [load]);
  useLiveReload(['attendance'], load);
  return state;
}

// ---- Miniature charts: no axes or labels, just the shape of the data ----

function MiniBars({ values }) {
  const max = Math.max(...values, 1);
  return (
    <div className="mini-bars" aria-hidden="true">
      {values.map((v, i) => (
        <span key={i} className={v === 0 ? 'is-zero' : ''} style={{ height: `${Math.max((v / max) * 100, v === 0 ? 3 : 6)}%` }} />
      ))}
    </div>
  );
}

function MiniLine({ values }) {
  const max = Math.max(...values, 1);
  const n = values.length;
  const pts = values.map((v, i) => [n === 1 ? 50 : (i / (n - 1)) * 100, 92 - (v / max) * 84]);
  const line = pts.map((p) => p.join(',')).join(' ');
  const area = `0,100 ${line} ${pts[pts.length - 1][0]},100`;
  return (
    <svg className="mini-line" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      <polygon points={area} className="mini-area" />
      <polyline points={line} className="mini-stroke" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

// ---- Preview content for each chart ----

const withWho = (path, who) => (who ? `${path}&category=${who}` : path);

function SummaryPreview({ who }) {
  const { data, error } = usePreviewData(withWho('/statistics/visits?range=last30', who));
  if (error && !data) return <p className="mini-note">Could not load.</p>;
  if (!data) return <p className="mini-note">Loading…</p>;
  return (
    <>
      <p className="mini-figure">
        <strong>{number.format(data.periodTotal)}</strong> {data.periodTotal === 1 ? 'visit' : 'visits'}
        <span className="muted"> in the last 30 days</span>
      </p>
      <MiniBars values={data.bars.map((b) => b.visits)} />
      <p className="mini-foot muted">
        Today {number.format(data.summary.today)} · This week {number.format(data.summary.thisWeek)}
      </p>
    </>
  );
}

function TrendsPreview({ who }) {
  const { data, error } = usePreviewData(withWho('/statistics/trends?report=monthly', who));
  if (error && !data) return <p className="mini-note">Could not load.</p>;
  if (!data) return <p className="mini-note">Loading…</p>;
  const shown = data.buckets.filter((b) => !b.future);
  return (
    <>
      <p className="mini-figure">
        <strong>{number.format(data.total)}</strong> {data.total === 1 ? 'visit' : 'visits'}
        <span className="muted"> in {data.label}</span>
      </p>
      <MiniLine values={shown.length ? shown.map((b) => b.visits) : [0]} />
      <p className="mini-foot muted">Monthly visits this year</p>
    </>
  );
}

function PeakPreview({ who }) {
  const { data, error } = usePreviewData(withWho('/statistics/peak?range=last30', who));
  if (error && !data) return <p className="mini-note">Could not load.</p>;
  if (!data) return <p className="mini-note">Loading…</p>;
  const busiest = data.insights.busiestHour;
  return (
    <>
      <p className="mini-figure">
        <strong>{busiest ? hourRange(busiest.hour).split('–')[0] : '–'}</strong>
        <span className="muted"> {busiest ? 'is the busiest hour' : 'no visits yet'}</span>
      </p>
      <MiniBars values={data.byHour.map((h) => h.visits)} />
      <p className="mini-foot muted">Visits by hour, last 30 days</p>
    </>
  );
}

function ProgramPreview({ who }) {
  const { data, error } = usePreviewData('/statistics/program-year?range=all');
  if (error && !data) return <p className="mini-note">Could not load.</p>;
  if (!data) return <p className="mini-note">Loading…</p>;
  const { programs } = summarize(data.rows);
  if (!programs.length) return <p className="mini-note">No visits with a recorded program yet.</p>;
  const top = programs[0];
  return (
    <>
      <p className="mini-figure">
        <strong>{top.program}</strong>
        <span className="muted"> leads with {((top.total / data.total) * 100).toFixed(0)}% of visits</span>
      </p>
      <MiniBars values={programs.map((p) => p.total)} />
      <p className="mini-foot muted">
        {number.format(programs.length)} {programs.length === 1 ? 'program' : 'programs'} · {number.format(data.total)} {data.total === 1 ? 'visit' : 'visits'}
        {who && who !== 'student' ? ' · students only' : ''}
      </p>
    </>
  );
}

// ---- Registry: adding a chart later means adding one entry here ----
const CHARTS = [
  { id: 'summary', title: 'Library Visit Summary', blurb: 'Daily visits and key totals', Preview: SummaryPreview, Detail: Analytics },
  { id: 'trends', title: 'Library Visit Trends', blurb: 'Daily, monthly and yearly trends', Preview: TrendsPreview, Detail: LibraryVisitTrends },
  { id: 'peak', title: 'Peak Library Usage', blurb: 'Busiest hours, days and months', Preview: PeakPreview, Detail: PeakUsage },
  { id: 'programs', title: 'Visits by Program & Year Level', blurb: 'Programs and year levels compared', Preview: ProgramPreview, Detail: ProgramYearVisits },
];

// One PDF with every chart and its table, each chart on its own page, using the
// period and filters each chart opens with.
function ExportAllButton() {
  const [busy, setBusy] = useState(false);
  async function run() {
    setBusy(true);
    await downloadReport({ chart: 'all', format: 'pdf' });
    setBusy(false);
  }
  return (
    <button type="button" className="btn btn-primary" onClick={run} disabled={busy}>
      <DownloadIcon width={18} height={18} />
      {busy ? 'Preparing…' : 'Export all analytics'}
    </button>
  );
}

export default function AnalyticsHub() {
  const [params, setParams] = useSearchParams();
  const chart = CHARTS.find((c) => c.id === params.get('chart')) || null;
  const [who] = useWho();
  const keep = who ? { who } : {};
  const lastOpened = useRef(null);
  const detailRef = useRef(null);

  const open = (id) => {
    lastOpened.current = id;
    setParams({ view: 'analytics', chart: id, ...keep });
  };
  const back = () => setParams({ view: 'analytics', ...keep });

  // Keyboard users land on the detail view, or back on the card they opened.
  useEffect(() => {
    if (chart) {
      detailRef.current?.focus();
      window.scrollTo({ top: 0 });
    } else if (lastOpened.current) {
      document.getElementById(`chart-card-${lastOpened.current}`)?.focus();
      lastOpened.current = null;
    }
  }, [chart]);

  if (chart) {
    const { Detail } = chart;
    return (
      <div className="analytics-detail">
        <div className="detail-bar">
          <button type="button" className="btn btn-quiet back-btn" onClick={back}>
            <span aria-hidden="true">←</span> All charts
          </button>
          <p className="muted" ref={detailRef} tabIndex={-1} role="status">
            Viewing: {chart.title}
          </p>
        </div>
        <Detail />
      </div>
    );
  }

  return (
    <>
    <div className="analytics-toolbar">
      <div className="analytics-controls">
        <CategoryFilter />
      </div>
      <div className="analytics-toolbar-end">
        <p className="muted">Open a chart to see it in detail and export it, or print every chart at once.</p>
        <ExportAllButton />
      </div>
    </div>
    <ul className="chart-cards" aria-label="Analytics charts">
      {CHARTS.map((c) => (
        <li key={c.id}>
          <button id={`chart-card-${c.id}`} type="button" className="chart-card" onClick={() => open(c.id)}>
            <span className="chart-card-head">
              <span className="chart-card-title">{c.title}</span>
              <span className="chart-card-open">
                View details <span aria-hidden="true">→</span>
              </span>
            </span>
            <span className="chart-card-body">
              <c.Preview who={who} />
            </span>
          </button>
        </li>
      ))}
    </ul>
    </>
  );
}
