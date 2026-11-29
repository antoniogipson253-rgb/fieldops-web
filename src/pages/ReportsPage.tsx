import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { supabase } from '../lib/supabase';
import { useIsMobile } from '../hooks/useIsMobile';
import { fetchAllPages, exactCount } from '../lib/fetchAllPages';
import { btn, card, colors, fonts, sectionLabel, tint } from '../theme';
import PageHeader from '../components/ui/PageHeader';
import EmptyState from '../components/ui/EmptyState';
import Skeleton from '../components/ui/Skeleton';
import StatCard from '../components/ui/StatCard';
import Icon, { type IconName } from '../components/ui/Icon';

type HoursByProject = { name: string; hours: number };

type ReportsStats = {
  monthHours: number;
  tasksCompleted: number;
  activeProjects: number;
  totalProjects: number;
  incidents: number;
  hoursByProject: HoursByProject[];
};

type TimeEntryRow = { total_minutes: number | null; project_id: string | null; project: { name: string } | null };

async function loadReportsStats(): Promise<ReportsStats> {
  const { data: { user } } = await supabase.auth.getUser();
  const { data: profile } = await supabase.from('profiles').select('company_id').eq('id', user!.id).single();
  const companyId = profile?.company_id;

  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  const monthStartIso = monthStart.toISOString();
  const monthEndIso = monthEnd.toISOString();
  // tasks.completed_at is a plain `date` column -- compare against date strings, not instants.
  const monthStartDate = monthStart.toISOString().slice(0, 10);
  const monthEndDate = monthEnd.toISOString().slice(0, 10);

  const [projectsRes, tasksCompleted, incidents, hoursRows] = await Promise.all([
    supabase.from('projects').select('id, status').eq('archived', false),
    exactCount(
      supabase.from('tasks').select('id', { count: 'exact', head: true })
        .eq('status', 'completed')
        .gte('completed_at', monthStartDate)
        .lt('completed_at', monthEndDate)
    ),
    exactCount(
      supabase.from('incidents').select('id', { count: 'exact', head: true })
        .eq('company_id', companyId)
        .gte('incident_date', monthStartIso)
        .lt('incident_date', monthEndIso)
    ),
    // Only the columns needed for the sum + per-project breakdown, paginated past the
    // 1,000-row PostgREST cap (a busy company can log more than 1,000 entries in a month).
    fetchAllPages<TimeEntryRow>((from, to) =>
      supabase.from('time_entries')
        .select('total_minutes, project_id, project:project_id(name)')
        .eq('company_id', companyId)
        .gte('clock_in', monthStartIso)
        .lt('clock_in', monthEndIso)
        .not('clock_out', 'is', null)
        .order('id')
        .range(from, to) as unknown as PromiseLike<{ data: TimeEntryRow[] | null; error: any }>
    ),
  ]);

  if (projectsRes.error) throw projectsRes.error;
  const projects = projectsRes.data ?? [];
  const activeProjects = projects.filter((p: any) => p.status === 'active').length;
  const totalProjects = projects.length;

  const totalMinutes = hoursRows.reduce((s, r) => s + (r.total_minutes ?? 0), 0);
  const monthHours = Math.round((totalMinutes / 60) * 10) / 10;

  const byProject = new Map<string, { name: string; minutes: number }>();
  for (const r of hoursRows) {
    if (!r.project_id) continue;
    const existing = byProject.get(r.project_id);
    const name = r.project?.name ?? 'Unknown project';
    if (existing) existing.minutes += r.total_minutes ?? 0;
    else byProject.set(r.project_id, { name, minutes: r.total_minutes ?? 0 });
  }
  const hoursByProject = [...byProject.values()]
    .map((e) => ({ name: e.name, hours: Math.round((e.minutes / 60) * 10) / 10 }))
    .sort((a, b) => b.hours - a.hours)
    .slice(0, 6);

  return { monthHours, tasksCompleted, activeProjects, totalProjects, incidents, hoursByProject };
}

function HoursByProjectChart({ data }: { data: HoursByProject[] | undefined }) {
  if (data === undefined) {
    return (
      <div style={{ height: 250, display: 'flex', alignItems: 'flex-end', gap: 14, padding: '0 4px' }}>
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <div key={i} style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
            <Skeleton width="60%" height={Math.max(40, 220 - i * 28)} />
          </div>
        ))}
      </div>
    );
  }
  if (data.length === 0) {
    return <EmptyState compact title="No hours logged this month" />;
  }
  const max = Math.max(...data.map((d) => d.hours), 1);
  return (
    <div style={{ height: 250, display: 'flex', alignItems: 'flex-end', gap: 14, padding: '0 4px' }}>
      {data.map((d) => {
        const barHeight = Math.max(4, Math.round((d.hours / max) * 190));
        return (
          <div key={d.name} style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-end', height: '100%' }}>
            <div style={{ fontFamily: fonts.ui, fontSize: 12, fontWeight: 600, color: colors.text2, marginBottom: 6 }}>{d.hours}h</div>
            <div style={{ width: '100%', maxWidth: 48, height: barHeight, backgroundColor: colors.accent, borderRadius: '6px 6px 0 0' }} />
            <div
              style={{
                fontFamily: fonts.ui,
                fontSize: 11,
                color: colors.text3,
                marginTop: 8,
                maxWidth: '100%',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
              title={d.name}
            >
              {d.name}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export default function ReportsPage() {
  const navigate = useNavigate();
  const isMobile = useIsMobile();

  const { data: stats, isError: statsError } = useQuery({
    queryKey: ['reports-page-stats'],
    queryFn: loadReportsStats,
  });

  const { data: projects, isLoading: projectsLoading } = useQuery({
    queryKey: ['web-projects-for-reports'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('projects')
        .select('id, name, status')
        .eq('archived', false)
        .order('name', { ascending: true });
      if (error) throw error;
      return data;
    },
  });

  const reportLinks: { title: string; description: string; action: () => void; icon: IconName }[] = [
    {
      title: 'Payroll reports',
      description: 'Automated weekly payroll emails with hours, lunch deductions, net hours, flags and missing clock-outs.',
      action: () => navigate('/payroll'),
      icon: 'dollar',
    },
    {
      title: 'Time tracking',
      description: 'Detailed timesheet entries for your team across all projects.',
      action: () => navigate('/timesheet'),
      icon: 'clock',
    },
    {
      title: 'Safety incidents',
      description: 'Reported safety incidents and their severity.',
      action: () => navigate('/incidents'),
      icon: 'shield',
    },
    {
      title: 'Punch list',
      description: 'Open and resolved punch list items across all projects.',
      action: () => navigate('/punch-list'),
      icon: 'clipboard',
    },
  ];

  return (
    <div style={{ padding: isMobile ? 16 : 32, color: colors.text }}>
      <PageHeader title="Reports" subtitle="Hours, tasks and safety across projects" />

      {statsError ? (
        <div style={{ marginBottom: 32 }}>
          <EmptyState compact title="Couldn't load the stats" message="Try refreshing the page." />
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: isMobile ? 'repeat(2, minmax(0, 1fr))' : 'repeat(4, minmax(0, 1fr))', gap: 16, marginBottom: 32 }}>
          <StatCard label="Hours this month" tone="accent" value={stats ? `${stats.monthHours}h` : undefined} sub="all projects" />
          <StatCard label="Tasks completed" tone="green" value={stats?.tasksCompleted} sub="this month" />
          <StatCard label="Active projects" tone="blue" value={stats?.activeProjects} sub={stats ? `of ${stats.totalProjects} total` : undefined} />
          <StatCard label="Incidents" tone="gray" alert={!!stats && stats.incidents > 0} value={stats?.incidents} sub="this month" />
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: isMobile ? 'minmax(0, 1fr)' : 'minmax(0, 1.5fr) minmax(0, 1fr)', gap: 16, marginBottom: 36 }}>
        {/* Hours by project */}
        <div style={card}>
          <div style={sectionLabel}>Hours by project</div>
          <div style={{ marginTop: 14 }}>
            <HoursByProjectChart data={statsError ? [] : stats?.hoursByProject} />
          </div>
        </div>

        {/* Report destinations */}
        <div style={{ ...card, padding: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
          {reportLinks.map((report, i) => (
            <div
              key={report.title}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 12,
                padding: '14px 16px',
                borderTop: i ? `1px solid ${colors.border}` : 'none',
                flex: 1,
              }}
            >
              <span
                aria-hidden="true"
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: 8,
                  flexShrink: 0,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  backgroundColor: tint(colors.accent, 0.15),
                  color: colors.accent,
                }}
              >
                <Icon name={report.icon} size={16} />
              </span>
              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{ display: 'block', fontFamily: fonts.display, fontSize: 16, fontWeight: 700, letterSpacing: '0.02em', lineHeight: 1.2 }}>
                  {report.title}
                </span>
                <span
                  style={{
                    display: 'block',
                    fontSize: 12,
                    color: colors.text2,
                    lineHeight: 1.4,
                    marginTop: 2,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                  title={report.description}
                >
                  {report.description}
                </span>
              </span>
              <button type="button" onClick={report.action} {...btn('primary', { padding: '7px 16px', fontSize: 13, flexShrink: 0 })}>
                Open
              </button>
            </div>
          ))}
        </div>
      </div>

      {/* Daily Reports by project */}
      <h2 style={{ margin: 0, fontFamily: fonts.display, fontSize: 26, fontWeight: 700, letterSpacing: '0.02em' }}>Daily reports</h2>
      <p style={{ color: colors.text2, fontSize: 14, margin: '4px 0 14px', lineHeight: 1.5 }}>
        Every automatic daily report that was emailed, by project, exactly as it was sent. Set them up per project under Edit.
      </p>

      {projectsLoading ? (
        <div style={{ ...card, padding: 0 }} role="status" aria-label="Loading projects">
          {[0, 1, 2].map((i) => (
            <div key={i} style={{ padding: '14px 18px', borderTop: i ? `1px solid ${colors.border}` : 'none' }}><Skeleton width="40%" height={14} /></div>
          ))}
        </div>
      ) : !projects || projects.length === 0 ? (
        <EmptyState title="No active projects" message="Daily reports appear here for each active project." actionLabel="Go to Projects" onAction={() => navigate('/projects')} />
      ) : (
        <div style={{ ...card, padding: 0, overflow: 'hidden' }}>
          {projects.map((project: any, i: number) => (
            <div key={project.id} className="fo-row" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, padding: isMobile ? '12px 14px' : '12px 18px', borderTop: i ? `1px solid ${colors.border}` : 'none' }}>
              <span style={{ fontSize: 15, fontWeight: 600, minWidth: 0, overflowWrap: 'anywhere' }}>{project.name}</span>
              <button type="button" onClick={() => navigate(`/projects/${project.id}/daily-reports`)} aria-label={`View daily reports for ${project.name}`} {...btn('secondary', { padding: '7px 14px', fontSize: 13 })}>
                View
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
