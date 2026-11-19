import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext.jsx';
import { MANAGER_ROLES } from '../auth/roles.js';
import { DashboardGreeting, SummaryTiles, useDashboardSummary } from '../components/DashboardSummary.jsx';
import ManualAttendance from '../components/ManualAttendance.jsx';
import MessageConfiguration from '../components/MessageConfiguration.jsx';

const TABS = [
  { id: 'attendance', label: 'Manual Attendance' },
  { id: 'messages', label: 'Message Configuration' },
];

// Manual Attendance and Message Configuration share one spot under the
// summary tiles, switched by tabs. The choice lives in the address (?tab=)
// so a refresh keeps the same tab open.
function DashboardTabs() {
  const [params, setParams] = useSearchParams();
  const tab = TABS.find((t) => t.id === params.get('tab')) || TABS[0];

  const choose = (id) => {
    if (id === tab.id) return;
    setParams(id === 'attendance' ? {} : { tab: id }, { replace: true });
  };

  return (
    <div className="dashboard-tabs">
      <div className="view-tabs view-tabs-sm" role="tablist" aria-label="Dashboard sections">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`dash-tab-${t.id}`}
            aria-selected={t.id === tab.id}
            aria-controls="dash-tabpanel"
            tabIndex={t.id === tab.id ? 0 : -1}
            className={`view-tab${t.id === tab.id ? ' is-active' : ''}`}
            onClick={() => choose(t.id)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                const next = TABS[(TABS.indexOf(tab) + 1) % TABS.length];
                choose(next.id);
                document.getElementById(`dash-tab-${next.id}`)?.focus();
              }
            }}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div id="dash-tabpanel" role="tabpanel" aria-labelledby={`dash-tab-${tab.id}`}>
        {tab.id === 'messages' ? <MessageConfiguration inTab /> : <ManualAttendance inTab />}
      </div>
    </div>
  );
}

export default function Dashboard() {
  const { user } = useAuth();
  const summary = useDashboardSummary();
  const firstName = user.fullName.split(' ')[0];
  const canRecordAttendance = MANAGER_ROLES.includes(user.role) || user.role === 'student_assistant';
  const canManage = MANAGER_ROLES.includes(user.role);

  return (
    <div className="dashboard">
      <DashboardGreeting name={firstName} summary={summary} />
      <SummaryTiles summary={summary} />
      {canRecordAttendance && canManage ? (
        <DashboardTabs />
      ) : (
        <>
          {canRecordAttendance && <ManualAttendance />}
          {canManage && <MessageConfiguration />}
        </>
      )}
    </div>
  );
}
