import { pathToFileURL } from 'node:url';

export interface RepairLab {
  getState(): unknown;
  setEnabled(enabled: boolean): unknown;
  setEnforced(enabled: boolean): unknown;
  previewVerifiedStdlib?(): Promise<unknown>;
  previewShadowRepair(input: { filePath: string }): Promise<unknown>;
}
type Setup = {
  studio(): { mainFrame: { url: string } } | undefined;
  page: string;
  active(): string;
  controller(): Promise<{ workspaceRoot: string; getRepairLab?(): Promise<RepairLab> }>;
};

// The project supplied by the renderer is an expectation, never a selector.
// Re-check after asynchronous work to avoid returning another project's data.
export async function withRepairLab(
  event: { sender: unknown; senderFrame: unknown }, project: unknown, setup: Setup,
  run: (lab: RepairLab) => unknown,
) {
  function current() {
    const studio = setup.studio();
    if (!studio || event.sender !== studio || event.senderFrame !== studio.mainFrame ||
        setup.active() !== project) throw Error('Repair Lab requires the current project in Studio.');
    const url = new URL(studio.mainFrame.url);
    if (url.searchParams.get('surface') !== 'studio') throw Error('Studio required.');
    url.search = url.hash = '';
    if (url.href !== pathToFileURL(setup.page).href) throw Error('Studio required.');
  }
  current();
  const host = await setup.controller();
  if (!host.getRepairLab || host.workspaceRoot !== project) throw Error('Repair Lab is unavailable.');
  const lab = await host.getRepairLab();
  current();
  if (host.workspaceRoot !== project) throw Error('The project changed.');
  const result = await run(lab);
  current();
  if (host.workspaceRoot !== project) throw Error('The project changed.');
  return result;
}
