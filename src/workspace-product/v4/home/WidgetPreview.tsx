import { createContext, useContext, type ReactNode } from 'react';
import {
  Activity, ArrowUpRight, AudioLines, Bell, BookOpen, Boxes, Brain, Calculator, CalendarDays,
  CalendarRange, ChartNoAxesCombined, CircleDollarSign, CodeXml, Folder, GitBranch, Globe, LayoutGrid,
  MessagesSquare, Network, Newspaper, Play, Radio, ShieldCheck, StickyNote, Timer, TrendingUp,
  Music, Trophy, Users, Zap, type LucideIcon,
} from 'lucide-react';
import type { WidgetKind } from './home-layout';
import './widget-preview.css';

type Preview = { kind: WidgetKind; label: string; expand: () => void };
export const PreviewContext = createContext<Preview | null>(null);
export function usePreview() { return useContext(PreviewContext); }

const icons: Record<Exclude<WidgetKind, `feed-${string}`>, LucideIcon> = {
  threads: MessagesSquare, health: Activity, decisions: GitBranch, approvals: ShieldCheck,
  repo: CodeXml, efficiency: Zap, usage: ChartNoAxesCombined, projects: Folder, accounts: Users,
  insights: TrendingUp, date: CalendarDays, 'world-clock': Globe, 'focus-timer': Timer, notes: StickyNote,
  calculator: Calculator, calendar: CalendarRange, 'calendar-agenda': CalendarDays, 'calendar-week': CalendarRange, spotify: AudioLines, music: Music, hackertube: Play,
  news: Newspaper, 'ai-news': Brain, hackathons: Trophy, bounties: CircleDollarSign,
  markets: TrendingUp, 'social-x': Radio, 'social-linkedin': Network, 'social-reddit': Bell,
  apps: LayoutGrid, 'open-models': Boxes, 'frontier-models': BookOpen, 'stack-pulse': Activity,
};

const shortLabels: Partial<Record<WidgetKind, string>> = {
  threads: 'Threads', health: 'Health', repo: 'Findings', usage: 'Usage', projects: 'Projects',
  'focus-timer': 'Timer', news: 'News', hackertube: 'Videos', bounties: 'Bounties',
  insights: 'Insights', 'stack-pulse': 'Stack', 'open-models': 'Open', 'frontier-models': 'Frontier',
};

/** The compact view uses the same data and state as the open widget. */
export function WidgetPreview({ value, detail, mark, ratio, trend, readings, text = false }: {
  value: string | number; detail?: string; mark?: ReactNode;
  ratio?: number; trend?: readonly number[]; text?: boolean;
  readings?: readonly { label: string; value: string | number }[];
}) {
  const preview = usePreview();
  if (!preview) return null;
  const { kind, label, expand } = preview;
  const Glyph = kind in icons ? icons[kind as keyof typeof icons] : Boxes;
  const summary = [label, value, detail, ...(readings ?? []).map(r => r.label + ' ' + r.value)]
    .filter(v => v !== undefined && v !== '').join(' · ');
  const peak = Math.max(1, ...(trend ?? []));
  return (
    <button type="button" className="widget-preview" onClick={expand} aria-label={'Expand ' + summary}
      title={summary} aria-haspopup="dialog" data-text={text || String(value).length > 12 || undefined}>
      <span className="widget-preview__heading">
        <span className="widget-preview__icon" aria-hidden="true">{mark ?? <Glyph size={16} strokeWidth={1.85} />}</span>
        <span className="widget-preview__label">{label}</span>
        <span className="widget-preview__short">{shortLabels[kind] ?? label}</span>
        <ArrowUpRight className="widget-preview__arrow" size={14} aria-hidden="true" />
      </span>
      <span className="widget-preview__reading">
        <strong>{value}</strong>
        {detail && <small>{detail}</small>}
      </span>
      {readings?.length ? (
        <span className="widget-preview__readings">
          {readings.map((r, index) => (
            <span key={index}><span>{r.label}</span><b>{r.value}</b></span>
          ))}
        </span>
      ) : null}
      {ratio != null && Number.isFinite(ratio) ?
        <span className="widget-preview__meter" aria-hidden="true"><i style={{ width: Math.max(0, Math.min(100, ratio * 100)) + '%' }} /></span>
        : trend?.some(v => v > 0) ?
          <span className="widget-preview__trend" aria-hidden="true">
            {trend.map((v, i) => <i key={i} style={{ height: Math.max(8, 100 * v / peak) + '%', opacity: v ? 1 : .25 }} />)}
          </span> : null}
    </button>
  );
}
