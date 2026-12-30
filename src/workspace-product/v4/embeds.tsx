/*
 * Existing SkimpCode/Morf pieces mounted inside v4: the Morf spatial canvas (Creative mode) and the 3D code
 * atlas (Capital). Both are loaded on first use and run inside `.jw`, the scope their styles expect.
 */
import { Component, lazy, Suspense, type ErrorInfo, type ReactNode } from 'react';
import type { HubBridge } from '../../workspace/morf/apps/desktop/shared/hub-api';
import '../../workspace/workspace.css';

const WorkspaceMorfCanvas = lazy(async () => ({ default: (await import('../../workspace/WorkspaceMorfCanvas')).WorkspaceMorfCanvas }));
const Workspace3DMap = lazy(async () => ({ default: (await import('../../workspace/Workspace3DMap')).Workspace3DMap }));

class EmbedBoundary extends Component<{ readonly what: string; readonly children: ReactNode }, { error: string | null }> {
  state = { error: null as string | null };
  static getDerivedStateFromError(err: unknown) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
  componentDidCatch(err: unknown, info: ErrorInfo) {
    console.warn(`[v4] ${this.props.what} failed`, err, info.componentStack);
  }
  render() {
    return this.state.error ? (
      <div className="v4-embed-empty" role="alert">
        {this.props.what} could not start: {this.state.error}
      </div>
    ) : (
      this.props.children
    );
  }
}

const Loading = ({ what }: { readonly what: string }) => <div className="v4-embed-empty">Loading {what}…</div>;

export function CreativeCanvas({ root }: { readonly root: string | null }) {
  const bridged = typeof window !== 'undefined' && Boolean((window as unknown as { wholestackCanvas?: unknown }).wholestackCanvas);
  return (
    <div className="jw v4-embed" data-testid="morf-canvas">
      {bridged ? (
        <EmbedBoundary what="The canvas">
          <Suspense fallback={<Loading what="the canvas" />}>
            <WorkspaceMorfCanvas key={root ?? 'scratch'} root={root} />
          </Suspense>
        </EmbedBoundary>
      ) : (
        <div className="v4-embed-empty">The Morf canvas runs in the desktop app, where boards are saved per project.</div>
      )}
    </div>
  );
}

export function CodeAtlas3D({ root, onOpen }: { readonly root: string; readonly onOpen: (root: string) => void }) {
  const bridge = (window as unknown as { volitionHub?: HubBridge }).volitionHub;
  return (
    <div className="jw v4-embed v4-atlas" data-testid="code-atlas">
      {bridge ? (
        <EmbedBoundary what="The 3D map">
          <Suspense fallback={<Loading what="the 3D map" />}>
            <Workspace3DMap key={root} bridge={bridge} root={root} onOpen={onOpen} />
          </Suspense>
        </EmbedBoundary>
      ) : (
        <div className="v4-embed-empty">The 3D code map reads the repository from the desktop app.</div>
      )}
    </div>
  );
}
