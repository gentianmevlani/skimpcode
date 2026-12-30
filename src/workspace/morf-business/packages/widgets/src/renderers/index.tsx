import type { ReactElement } from 'react';
import type { WidgetKind } from '../types.js';
import { Bar } from './Bar.js';
import { Line } from './Line.js';
import { List } from './List.js';
import type { WidgetRendererProps } from './parts.js';
import { Stat } from './Stat.js';
import { StatusBoard } from './StatusBoard.js';
import { Table } from './Table.js';

export const RENDERERS: Readonly<Record<WidgetKind, (props: WidgetRendererProps) => ReactElement>> = Object.freeze({
  stat: Stat,
  list: List,
  table: Table,
  bar: Bar,
  line: Line,
  'status-board': StatusBoard,
});

/** Render a widget by its kind. */
export function WidgetView(props: WidgetRendererProps) {
  const Renderer = RENDERERS[props.spec.kind];
  return <Renderer {...props} />;
}

export { Bar, Line, List, Stat, StatusBoard, Table };
export { ProvenanceFooter, StatusBadge, WidgetFrame, hasProvenance, type WidgetRendererProps } from './parts.js';
