import { useState, type FormEvent } from 'react';
import { UserRoundCheck, UserRoundPlus } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { Modal } from './Modal';

type Member = { id: number; email: string };
const endpoint = '/api/auth/access/';

export function ManageAccess({ compact = false }: { compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const [members, setMembers] = useState<Member[] | null>(null);
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmId, setConfirmId] = useState<number | null>(null);

  async function update(action: () => Promise<Member[]>) {
    setBusy(true);
    setError('');
    try {
      setMembers(await action());
      setConfirmId(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not update access. Try again.');
    } finally {
      setBusy(false);
    }
  }

  function show() {
    setMembers(null);
    setEmail('');
    setConfirmId(null);
    setOpen(true);
    void update(() => api.get<Member[]>(endpoint));
  }

  function approve(event: FormEvent) {
    event.preventDefault();
    void update(async () => {
      const result = await api.post<Member[]>(endpoint, { email: email.trim() });
      setEmail('');
      return result;
    });
  }

  function revoke(id: number) {
    void update(async () => {
      await api.delete(`${endpoint}${id}/`);
      return (members ?? []).filter((member) => member.id !== id);
    });
  }

  return (
    <>
      <button
        type="button" onClick={show} aria-label="Manage access" title="Manage access"
        className={compact ? 'icon-btn' : 'mx-3.5 mb-3 flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold text-muted hover:bg-ink/5 hover:text-ink'}
      >
        <UserRoundPlus className="h-[18px] w-[18px]" />
        {!compact && 'Manage access'}
      </button>
      <Modal
        open={open} onClose={() => setOpen(false)} dismissible={!busy}
        icon={<UserRoundCheck className="h-5 w-5" />} title="Manage access"
        description="Each person gets a private library. Only you can approve accounts."
      >
        <form onSubmit={approve}>
          <label className="label" htmlFor="guest-email">Gmail or Google Workspace address</label>
          <div className="flex gap-2">
            <input
              className="field min-w-0 flex-1" type="email" id="guest-email" placeholder="name@gmail.com"
              value={email} required maxLength={254} disabled={busy}
              onChange={(event) => setEmail(event.target.value)}
            />
            <button type="submit" className="btn-primary" disabled={busy || !email.trim()}>Approve</button>
          </div>
          <p className="mt-2 text-xs leading-relaxed text-muted">
            Share the site address yourself. Approving an email won’t send a message.
          </p>
        </form>
        {error && <p role="alert" className="mt-3 text-sm text-clay">{error}</p>}
        <h3 className="mt-6 border-t border-line pt-5 text-sm font-bold text-ink">Approved emails</h3>
        <div aria-live="polite" className="mt-2 text-sm text-muted">
          {!members && busy && 'Loading…'}
          {members?.length === 0 && 'Only you have access.'}
          {members?.map((member) => (
            <div key={member.id} className="border-b border-line py-2.5 last:border-0">
              <div className="flex items-center justify-between gap-3">
                <span className="min-w-0 break-all text-ink">{member.email}</span>
                <button
                  type="button" disabled={busy} className="font-semibold text-clay"
                  onClick={() => setConfirmId(confirmId === member.id ? null : member.id)}
                >
                  {confirmId === member.id ? 'Cancel' : 'Revoke'}
                </button>
              </div>
              {confirmId === member.id && (
                <div className="mt-2 rounded-xl bg-raised p-3 text-xs leading-relaxed">
                  This will block access and end their sessions. Their files will be kept.
                  <button type="button" disabled={busy} onClick={() => revoke(member.id)}
                    className="mt-2 block font-bold text-clay">Confirm revocation</button>
                </div>
              )}
            </div>
          ))}
        </div>
      </Modal>
    </>
  );
}
