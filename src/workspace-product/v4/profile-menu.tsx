import { useEffect, useRef, useState } from 'react';
import { cloudAccount, islxDesktop, useAccount, useCloudAccount } from './desktop';
import { errText, type SettingsSection, type V4Ctx } from './model';
import { Icon, Tag } from './ui';

/** Top-right account menu: who is signed in, quick links into Settings, signing in and logging out. */
export function ProfileMenu({ ctx, setup }: { setup: () => void; readonly ctx: V4Ctx }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const cloud = useCloudAccount();
  const who = useAccount();
  const desk = islxDesktop();

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        root.current?.querySelector<HTMLButtonElement>('.v4-avatar-btn')?.focus();
      }
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    root.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const go = (section: SettingsSection) => {
    setOpen(false);
    ctx.openSettings(section);
  };
  /** Signing in opens the browser and keeps the menu open, so the code to compare stays in view. */
  const account = async (type: 'signIn' | 'signOut') => {
    setBusy(true);
    try {
      const view = await cloudAccount({ type });
      if (view.error) ctx.toast(view.error, 'error');
    } catch (err) {
      ctx.toast(`${type === 'signIn' ? 'Could not open the sign-in page' : 'Could not log out'}: ${errText(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  const item = (icon: string, label: string, onClick: () => void, testId?: string, disabled = false, title?: string) => (
    <button type="button" role="menuitem" className="v4-menu-item" onClick={onClick} data-testid={testId} disabled={disabled} title={title}>
      <Icon name={icon} />
      {label}
    </button>
  );

  return (
    <div className="v4-profile" ref={root}>
      <button
        type="button"
        className="v4-avatar-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Account: ${who.name}`}
        title={who.name}
        data-testid="profile-btn"
        onClick={() => setOpen((v) => !v)}
      >
        <span className="v4-avatar">{who.initials}</span>
      </button>
      {open ? (
        <div className="v4-menu" role="menu" aria-label="Account" data-testid="profile-menu">
          <div className="v4-menu-who">
            <span className="v4-avatar lg">{who.initials}</span>
            <div className="stretch">
              <b>{who.name}</b>
              <small>{who.detail}</small>
            </div>
          </div>
          <div className="v4-menu-sep" />
          {item('settings', 'Settings', () => go('providers'))}
          {item('spark', 'Run setup again', () => { setOpen(false); setup(); }, 'profile-setup')}
          <div className="v4-menu-sep" />
          {who.signedIn
            ? item('logout', 'Log out', () => void account('signOut'), 'profile-signout', busy, 'Your projects and unsent words stay on this Mac. Agents already working carry on.')
            : cloud?.userCode ? <>
              <p className="v4-set-note" role="status">Finish in your browser. It should show <b className="mono" style={{ whiteSpace: 'nowrap' }}>{cloud.userCode}</b></p>
              {item('external', 'Open browser again', () => void account('signIn'), 'profile-again', busy)}
              {item('x', 'Cancel sign-in', () => void account('signOut'), 'profile-cancel', busy)}
            </>
            : item('user', busy ? 'Opening your browser…' : 'Sign in', () => void account('signIn'), 'profile-signin', busy || !desk)}
        </div>
      ) : null}
    </div>
  );
}
