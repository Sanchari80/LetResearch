import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import {
  IconCopy,
  IconDownload,
  IconExternalLink,
  IconEye,
  IconFileText,
  IconLink,
  IconLock,
  IconPencil,
  IconShare,
  IconUser,
} from '@/components/icons';
import { AccessBadge } from '@/components/privacy/PrivacyControls';
import { Avatar, Button, Card, Chip, confirm, EmptyState, ErrorState, Skeleton, TextField } from '@/components/ui';
import { copyToClipboard, downloadPaper, openUrl } from '@/lib/actions';
import { ApiError, api, errorMessage } from '@/lib/api';
import { paperLink } from '@/lib/config';
import { citation, fileKindLabel, fileSize, firstName, timeAgo } from '@/lib/format';
import { usePageTitle } from '@/lib/hooks';
import { downloadLabel, visibilityLabel } from '@/lib/privacy';
import { keys, usePaper, usePaperAccesses, usePaperDownloads } from '@/lib/queries';
import { stagger } from '@/lib/style';
import type { PaperAccess, UserSummary } from '@/lib/types';
import { useAuth } from '@/providers/AuthProvider';
import { feedback } from '@/lib/feedback';
import { toast } from '@/store/toast';
import { colors } from '@/theme';
import styles from './PaperDetail.module.css';
import { PublicBar } from './PublicBar';

function DownloadLog({ paperId }: { paperId: string }) {
  const query = usePaperDownloads(paperId);
  const rows = query.data?.results ?? [];
  return (
    <Card as="section" className="col gap-10">
      <h2 className="t-title">Downloaded by</h2>
      {query.isLoading ? (
        <Skeleton height={40} />
      ) : rows.length === 0 ? (
        <p className="t-meta">No downloads yet. You'll be notified the moment someone downloads this paper.</p>
      ) : (
        <ul className={styles.downloads}>
          {rows.map((row, i) => (
            <li key={row.id} className="enter" style={stagger(i)}>
              <Link to={`/u/${row.user.username}`} className={`${styles.downloadRow} press`}>
                <Avatar name={row.user.name} url={row.user.avatarUrl} size={36} />
                <span className="col grow">
                  <span className="t-strong nowrap">{row.user.name}</span>
                  <span className="t-caption">
                    {row.kind === 'link' ? 'Opened the link' : 'Downloaded'} {timeAgo(row.at)}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function LockedPaper({ owner, message }: { owner?: UserSummary; message: string }) {
  return (
    <EmptyState
      icon={IconLock}
      title="This paper is restricted"
      message={message}
      action={owner ? <Button label={`View ${firstName(owner.name)}'s profile`} icon={IconUser} to={`/u/${owner.username}`} /> : undefined}
    />
  );
}

function PaperAccessManagement({
  paperId,
  manualUnlockEnabled,
  isAdmin,
}: {
  paperId: string;
  manualUnlockEnabled: boolean;
  isAdmin: boolean;
}) {
  const queryClient = useQueryClient();
  const query = usePaperAccesses(paperId);
  const [target, setTarget] = useState('');
  const [note, setNote] = useState('');
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const rows = query.data ?? [];
  const canUnlock = manualUnlockEnabled || isAdmin;

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: keys.paperAccesses(paperId) });
    void queryClient.invalidateQueries({ queryKey: keys.paper(paperId) });
  };

  const manuallyUnlock = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !target.trim()) return;
    if (note.trim().length < 3) {
      setError('Enter the confirmed payment reference or reason before granting access.');
      return;
    }
    const confirmed = await confirm({
      title: 'Grant access after payment confirmation?',
      message: 'Only unlock after confirming the payment reached your Gumroad balance or payout account. Add the payment reference above.',
      confirmLabel: 'Confirm payment & grant access',
    });
    if (!confirmed) return;
    setBusy(true);
    setError('');
    try {
      await api(`/api/papers/${paperId}/accesses`, {
        method: 'POST',
        body: { email: target.includes('@') ? target.trim() : undefined, userId: target.includes('@') ? undefined : target.trim(), note },
      });
      setTarget('');
      setNote('');
      feedback.success();
      toast.success('Paper access granted', 'The payment reference was saved.');
      refresh();
    } catch (e) {
      setError(errorMessage(e));
      feedback.error();
    } finally {
      setBusy(false);
    }
  };

  const updateAccess = async (access: PaperAccess, body: { note?: string; status?: PaperAccess['status'] }) => {
    if (body.status && body.status !== access.status) {
      const reference = notes[access.id] ?? access.note;
      if (reference.trim().length < 3 || reference === access.note) {
        setError(
          body.status === 'active'
            ? 'Enter a new Gumroad payout or payment reference before unlocking.'
            : 'Enter a new refund or revocation reason before removing access.',
        );
        return;
      }
      const approving = body.status === 'active';
      const confirmed = await confirm(
        approving
          ? {
              title: 'Confirm payment received?',
              message: 'Unlock only after you have confirmed the payment reached your Gumroad balance or payout account. This confirmation is recorded.',
              confirmLabel: 'Confirm payment & unlock',
            }
          : {
              title: 'Revoke paper access?',
              message: 'Confirm that the payment was refunded, reversed, or otherwise should no longer grant access. Record the reason above.',
              confirmLabel: 'Revoke access',
              destructive: true,
            },
      );
      if (!confirmed) return;
      body.note = reference;
    }
    setBusy(true);
    setError('');
    try {
      await api(`/api/papers/${paperId}/accesses/${access.id}`, { method: 'PATCH', body });
      feedback.success();
      toast.success(body.status === 'active' ? 'Payment confirmed; paper unlocked' : body.status ? `Access ${body.status}` : 'Access note updated');
      refresh();
    } catch (e) {
      setError(errorMessage(e));
      feedback.error();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card as="section" className="col gap-12">
      <div className="col gap-4">
        <h2 className="t-title">Paper access management</h2>
        <p className="t-caption">Gumroad-verified purchases wait here. Confirm the money reached your account before unlocking. Record a payment reference for the audit trail.</p>
      </div>
      <form className="col gap-10" onSubmit={manuallyUnlock}>
        <TextField
          label="User email or LetResearch user ID"
          value={target}
          onChange={setTarget}
          placeholder="reader@example.com"
          autoCapitalize="none"
        />
        <TextField label="Payment reference / confirmation note" value={note} onChange={setNote} placeholder="Gumroad sale ID or verified transfer reference" />
        <Button
          label="Manually Unlock for User"
          type="submit"
          disabled={!canUnlock || !target.trim() || note.trim().length < 3}
          loading={busy}
          variant="secondary"
        />
        {!canUnlock ? <p className="t-caption">Manual unlocks are disabled for this paper.</p> : null}
      </form>
      {query.isLoading ? <Skeleton height={40} /> : null}
      {query.error ? <ErrorState message={errorMessage(query.error)} onRetry={() => query.refetch()} /> : null}
      {!query.isLoading && !query.error && rows.length === 0 ? <p className="t-meta">No user access records yet.</p> : null}
      {rows.map((access) => (
        <div key={access.id} className="col gap-8" style={{ borderTop: '1px solid var(--hairline)', paddingTop: 12 }}>
          <Link to={`/u/${access.user.username}`} className={`${styles.downloadRow} press`}>
            <Avatar name={access.user.name} url={access.user.avatarUrl} size={36} />
            <span className="col grow">
              <span className="t-strong">{access.user.name}</span>
              <span className="t-caption">
                {access.accessSource === 'gumroad_auto' ? 'Gumroad purchase verified' : 'Manual payment'} ·{' '}
                {access.status === 'pending_author'
                  ? `awaiting payment confirmation · ${timeAgo(access.requestedAt)}`
                  : `${access.status} · ${timeAgo(access.unlockedAt ?? access.requestedAt)}`}
              </span>
            </span>
          </Link>
          <TextField
            label={
              access.status === 'pending_author'
                ? 'Payment receipt / payout reference'
                : access.status === 'active'
                  ? 'Access note / refund or revocation reason'
                  : 'New payment reference to restore access'
            }
            value={notes[access.id] ?? access.note}
            onChange={(value) => setNotes((current) => ({ ...current, [access.id]: value }))}
            placeholder="Payment reference, refund ID, or reason"
          />
          <div className="row wrap gap-8">
            <Button
              label="Save note"
              size="sm"
              variant="secondary"
              disabled={busy || (notes[access.id] ?? access.note) === access.note}
              onClick={() => updateAccess(access, { note: notes[access.id] ?? access.note })}
            />
            <Button
              label={
                access.status === 'pending_author'
                  ? 'Confirm payment received & unlock'
                  : access.status === 'active'
                    ? 'Revoke access'
                    : 'Confirm payment & restore'
              }
              size="sm"
              variant={access.status === 'active' ? 'danger' : 'primary'}
              disabled={
                busy ||
                (notes[access.id] ?? access.note).trim().length < 3 ||
                (notes[access.id] ?? access.note) === access.note
              }
              onClick={() => updateAccess(access, { status: access.status === 'active' ? 'revoked' : 'active' })}
            />
            {access.status === 'pending_author' ? (
              <Button
                label="Reject pending request"
                size="sm"
                variant="danger"
                disabled={busy || (notes[access.id] ?? access.note).trim().length < 3 || (notes[access.id] ?? access.note) === access.note}
                onClick={() => updateAccess(access, { status: 'revoked' })}
              />
            ) : null}
          </div>
        </div>
      ))}
      {error ? <p className="t-caption" style={{ color: 'var(--danger)' }}>{error}</p> : null}
    </Card>
  );
}

export default function PaperDetailPage() {
  const { id = '' } = useParams();
  const { status, isAdmin } = useAuth();
  const queryClient = useQueryClient();
  const query = usePaper(id);
  const signedIn = status === 'signedIn';
  const paper = query.data?.paper;
  const error = query.error;
  const locked = error instanceof ApiError && error.code === 'PAPER_LOCKED';
  usePageTitle(paper?.title ?? 'Paper');
  const cite = paper ? citation(paper.venue, paper.year) : '';
  const [licenseKey, setLicenseKey] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const [unlockError, setUnlockError] = useState('');

  const unlockPaper = async (event: FormEvent) => {
    event.preventDefault();
    if (!licenseKey.trim() || unlocking) return;
    setUnlocking(true);
    setUnlockError('');
    try {
      await api('/api/gumroad/verify-license', { method: 'POST', body: { paperId: id, licenseKey: licenseKey.trim() } });
      setLicenseKey('');
      feedback.success();
      toast.success('Purchase verified', 'The author will unlock the paper after confirming payment receipt.');
      await queryClient.invalidateQueries({ queryKey: keys.paper(id) });
    } catch (e) {
      setUnlockError(errorMessage(e));
      feedback.error();
    } finally {
      setUnlocking(false);
    }
  };

  return (
    <>
      <PublicBar title="Paper" />
      <main className={`container w-page ${styles.body}`}>
        {query.isLoading ? (
          <div className="col gap-12">
            <Skeleton width="30%" height={22} />
            <Skeleton width="90%" height={28} />
            <Skeleton width="70%" height={28} />
            <Skeleton width="50%" height={14} />
          </div>
        ) : locked ? (
          <LockedPaper owner={(error as ApiError).details?.owner as UserSummary | undefined} message={(error as ApiError).message} />
        ) : error || !paper ? (
          <ErrorState message={errorMessage(error, 'This paper could not be loaded.')} onRetry={() => query.refetch()} />
        ) : (
          <div className={styles.layout}>
            <article className={`${styles.main} enter`}>
              <div className={styles.badges}>
                <span className={styles.kind}>
                  {paper.kind === 'link' ? <IconLink size={13} aria-hidden /> : <IconFileText size={13} aria-hidden />}
                  {paper.kind === 'link' ? paper.linkHost || 'External link' : `${fileKindLabel(paper.file?.mime)} ${fileSize(paper.file?.size)}`}
                </span>
                <AccessBadge label={`View: ${visibilityLabel(paper.viewAccess)}`} value={paper.viewAccess} icon={IconEye} />
                <AccessBadge label={`Download: ${downloadLabel(paper.downloadAccess)}`} value={paper.downloadAccess} icon={IconDownload} />
              </div>
              <h1 className={styles.title}>{paper.title}</h1>
              {paper.authors.length ? (
                <p className="t-lead" style={{ color: colors.inkSoft }}>
                  {paper.authors.join(', ')}
                </p>
              ) : null}
              {cite ? <p className={styles.venue}>{cite}</p> : null}
              {paper.doi ? (
                <a href={`https://doi.org/${paper.doi}`} target="_blank" rel="noopener noreferrer" className="t-meta text-link" style={{ fontWeight: 500 }}>
                  DOI: {paper.doi}
                </a>
              ) : null}

              <div className={styles.actions}>
                {paper.canDownload ? (
                  <Button
                    label={paper.kind === 'link' ? 'Open paper' : 'Download paper'}
                    icon={paper.kind === 'link' ? IconExternalLink : IconDownload}
                    size="lg"
                    onClick={() => downloadPaper(paper.id, { signedIn, kind: paper.kind })}
                  />
                ) : paper.downloadAccess !== 'paid' ? (
                  <p className={styles.blocked}>
                    <IconLock size={16} color={colors.text2} aria-hidden />
                    <span className="t-meta">{query.data?.downloadNote}</span>
                  </p>
                ) : null}
                {!signedIn && !paper.canDownload && paper.downloadAccess !== 'paid' ? (
                  <Button label="Sign in" variant="secondary" to="/login" />
                ) : null}
                {paper.isOwner ? (
                  <>
                    <Button label="Share to feed" icon={IconShare} variant="secondary" to={`/compose?paperId=${paper.id}`} />
                    <Button label="Edit" icon={IconPencil} variant="secondary" to={`/paper-editor?id=${paper.id}`} />
                  </>
                ) : null}
                <Button
                  label="Copy link"
                  icon={IconCopy}
                  variant="ghost"
                  onClick={() => copyToClipboard(paperLink(paper.id), 'Paper link copied')}
                />
              </div>

              {paper.isPaid && paper.isListingActive && !paper.isOwner ? (
                <Card as="section" className={`col gap-8 ${styles.paidAccess}`}>
                  <h2 className="t-title">Full paper · ${paper.paperPrice?.toFixed(2) ?? '—'} USD</h2>
                  {paper.hasPaidAccess ? (
                    <p className="t-meta">Your purchase is verified. The full paper is unlocked.</p>
                  ) : paper.hasPendingAccess ? (
                    <p className="t-meta">Your Gumroad purchase was verified. The author must confirm the payment reached their account before the full paper unlocks. Please do not submit the same key again; contact the author if the status does not change.</p>
                  ) : (
                    <>
                      {paper.hasRevokedAccess ? (
                        <p className="t-meta">Your previous access was revoked. If you have made a new purchase, enter its new license key below; contact the author if you believe the revocation was a mistake.</p>
                      ) : null}
                      <p className="t-meta">Buy directly from the author, then enter the Gumroad license key to unlock the full paper.</p>
                      {paper.authorGumroadUrl ? (
                        <Button label="Buy from author on Gumroad" icon={IconExternalLink} variant="secondary" onClick={() => openUrl(paper.authorGumroadUrl)} />
                      ) : null}
                      {signedIn ? (
                        <form className="col gap-10" onSubmit={unlockPaper}>
                          <TextField
                            label="Reader purchase license key"
                            type="password"
                            value={licenseKey}
                            onChange={setLicenseKey}
                            autoComplete="off"
                            autoCapitalize="none"
                            hint="Enter the key Gumroad emailed after you bought this paper from its author."
                          />
                          {unlockError ? <p className="t-caption" style={{ color: 'var(--danger)' }}>{unlockError}</p> : null}
                          <Button label="Unlock Paper" type="submit" icon={IconLock} loading={unlocking} disabled={!licenseKey.trim()} />
                        </form>
                      ) : (
                        <Button label="Sign in to unlock" variant="secondary" to="/login" />
                      )}
                    </>
                  )}
                </Card>
              ) : null}
              {paper.isPaid && !paper.isListingActive && paper.isOwner ? (
                <Card className="col gap-8">
                  <h2 className="t-title">Paid listing is inactive</h2>
                  <p className="t-meta">Pay and verify the 3% listing fee in Edit paper before readers can buy or unlock this paper.</p>
                </Card>
              ) : null}

              {paper.abstract ? (
                <section className="col gap-6">
                  <h2 className="t-title">Abstract</h2>
                  <p className={`${styles.abstract} pre-wrap`}>{paper.abstract}</p>
                </section>
              ) : null}
              {paper.keywords.length ? (
                <div className="row wrap gap-6" aria-label="Keywords">
                  {paper.keywords.map((k) => (
                    <Chip key={k} label={k} tone="steel" small />
                  ))}
                </div>
              ) : null}
            </article>

            <aside className={`${styles.side} enter`} style={stagger(2)}>
              <Card className="col gap-12">
                <Link to={`/u/${paper.owner.username}`} className={`${styles.author} press`}>
                  <Avatar name={paper.owner.name} url={paper.owner.avatarUrl} size={46} online={paper.owner.online} />
                  <span className="col grow">
                    <span className={styles.authorName}>{paper.owner.name}</span>
                    <span className="t-caption clamp-2">{paper.owner.headline || 'Researcher'}</span>
                  </span>
                </Link>
                <div className={styles.stats}>
                  <div className="grow">
                    <p className={styles.statValue}>{paper.stats?.views ?? 0}</p>
                    <p className="t-caption">Views</p>
                  </div>
                  <div className="grow">
                    <p className={styles.statValue}>{paper.stats?.downloads ?? 0}</p>
                    <p className="t-caption">{paper.kind === 'link' ? 'Opens' : 'Downloads'}</p>
                  </div>
                </div>
              </Card>
              {paper.isOwner ? <DownloadLog paperId={paper.id} /> : null}
              {(paper.isOwner || isAdmin) && paper.isPaid && paper.isListingActive ? (
                <PaperAccessManagement
                  paperId={paper.id}
                  manualUnlockEnabled={paper.manualUnlockEnabled !== false}
                  isAdmin={isAdmin}
                />
              ) : null}
            </aside>
          </div>
        )}
      </main>
    </>
  );
}
