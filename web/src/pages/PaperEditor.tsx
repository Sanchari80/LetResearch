import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState, type DragEvent, type FormEvent } from 'react';
import { useSearchParams } from 'react-router';
import { IconCircleAlert, IconDownload, IconEye, IconExternalLink, IconFileText, IconLink, IconTrash, IconUpload, IconX } from '@/components/icons';
import { OptionList, VISIBILITY_ICON } from '@/components/privacy/PrivacyControls';
import {
  Button,
  Card,
  confirm,
  ErrorState,
  IconButton,
  InlineNotice,
  LoadingRow,
  PageHeader,
  ProgressBar,
  Segmented,
  TextField,
  Toggle,
} from '@/components/ui';
import { useUnsavedChanges } from '@/components/useUnsavedChanges';
import { api, errorMessage, upload, type UploadFile } from '@/lib/api';
import { feedback } from '@/lib/feedback';
import { fileKindLabel, fileSize } from '@/lib/format';
import { usePageTitle, useShake } from '@/lib/hooks';
import { goBack } from '@/lib/nav';
import { PAPER_TYPES, pickDocument, toUpload } from '@/lib/pickers';
import { DOWNLOAD_ACCESS_OPTIONS, VIEW_ACCESS_OPTIONS } from '@/lib/privacy';
import { keys, usePaper } from '@/lib/queries';
import type { PaperDownloadAccess, PaperViewAccess } from '@/lib/types';
import { toast } from '@/store/toast';
import { colors } from '@/theme';
import styles from './PaperEditor.module.css';
import page from './Page.module.css';

const MAX_BYTES = 20 * 1024 * 1024;

export default function PaperEditorPage() {
  const [params] = useSearchParams();
  const id = params.get('id') ?? undefined;
  const editing = !!id;
  usePageTitle(editing ? 'Edit paper' : 'Add a paper');
  const queryClient = useQueryClient();
  const existing = usePaper(id);
  const [kind, setKind] = useState<'file' | 'link'>('file');
  const [file, setFile] = useState<UploadFile | null>(null);
  const [link, setLink] = useState('');
  const [doi, setDoi] = useState('');
  const [title, setTitle] = useState('');
  const [authors, setAuthors] = useState('');
  const [venue, setVenue] = useState('');
  const [year, setYear] = useState('');
  const [abstract, setAbstract] = useState('');
  const [keywords, setKeywords] = useState('');
  const [viewAccess, setViewAccess] = useState<PaperViewAccess>('public');
  const [downloadAccess, setDownloadAccess] = useState<PaperDownloadAccess>('everyone');
  const [isPaid, setIsPaid] = useState(false);
  const [paperPrice, setPaperPrice] = useState('');
  const [authorGumroadUrl, setAuthorGumroadUrl] = useState('');
  const [authorGumroadProductId, setAuthorGumroadProductId] = useState('');
  const [listingLicenseKey, setListingLicenseKey] = useState('');
  const [showOnProfile, setShowOnProfile] = useState(true);
  const [saving, setSaving] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [prefilled, setPrefilled] = useState(false);
  const [dragging, setDragging] = useState(false);
  const { shakeRef, shake } = useShake<HTMLFormElement>();

  const snapshot = JSON.stringify([
    kind, file?.uri, link, doi, title, authors, venue, year, abstract, keywords,
    viewAccess, downloadAccess, isPaid, paperPrice, authorGumroadUrl, authorGumroadProductId, listingLicenseKey, showOnProfile,
  ]);
  const [initial, setInitial] = useState<string | null>(editing ? null : snapshot);
  const dirty = useMemo(() => initial !== null && snapshot !== initial, [snapshot, initial]);
  const { allowLeave } = useUnsavedChanges(dirty && !saving, 'This paper has not been saved.');

  const paper = existing.data?.paper;
  const numericPaperPrice = Number(paperPrice);
  const listingFee = Number.isFinite(numericPaperPrice) && numericPaperPrice > 0 ? Number((numericPaperPrice * 0.03).toFixed(2)) : 0;
  const needsListingPayment =
    isPaid && (!paper?.isListingActive || Number(paper.paperPrice) !== numericPaperPrice);
  const listingCheckoutUrl = `https://sskarmakar.gumroad.com/l/Sktix?price=${listingFee.toFixed(2)}`;

  useEffect(() => {
    if (!paper || prefilled) return;
    setKind(paper.kind);
    setDoi(paper.doi);
    setTitle(paper.title);
    setAuthors(paper.authors.join(', '));
    setVenue(paper.venue);
    setYear(paper.year ? String(paper.year) : '');
    setAbstract(paper.abstract);
    setKeywords(paper.keywords.join(', '));
    setViewAccess(paper.viewAccess);
    setDownloadAccess(paper.downloadAccess);
    setShowOnProfile(paper.showOnProfile);
    setIsPaid(paper.isPaid);
    setPaperPrice(paper.paperPrice ? String(paper.paperPrice) : '');
    setAuthorGumroadUrl(paper.authorGumroadUrl || '');
    setAuthorGumroadProductId(paper.authorGumroadProductId || '');
    setPrefilled(true);
    setInitial(
      JSON.stringify([
        paper.kind,
        undefined,
        '',
        paper.doi,
        paper.title,
        paper.authors.join(', '),
        paper.venue,
        paper.year ? String(paper.year) : '',
        paper.abstract,
        paper.keywords.join(', '),
        paper.viewAccess,
        paper.downloadAccess,
        paper.isPaid,
        paper.paperPrice ? String(paper.paperPrice) : '',
        paper.authorGumroadUrl || '',
        paper.authorGumroadProductId || '',
        '',
        paper.showOnProfile,
      ]),
    );
  }, [paper, prefilled]);

  const useFile = (picked: UploadFile | null) => {
    if (!picked) return;
    if (!/\.(pdf|docx?)$/i.test(picked.name) && !PAPER_TYPES.includes(picked.type)) {
      feedback.error();
      toast.error('Unsupported file', 'Choose a PDF or Word (DOC/DOCX) file.');
      return;
    }
    if (picked.size && picked.size > MAX_BYTES) {
      feedback.error();
      toast.error('File is too large', 'Papers can be up to 20 MB.');
      return;
    }
    feedback.success();
    setFile(picked);
    setError(null);
    if (!title) setTitle(picked.name.replace(/\.(pdf|docx?)$/i, '').replace(/[_-]+/g, ' '));
  };

  const chooseFile = async () => useFile(await pickDocument(PAPER_TYPES));

  // Computers can drop a file straight onto the upload area.
  const onDrop = async (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    const dropped = event.dataTransfer.files?.[0];
    if (dropped) useFile(await toUpload(dropped));
  };

  const fail = (message: string) => {
    setError(message);
    shake();
    feedback.error();
  };

  const save = async (event?: FormEvent) => {
    event?.preventDefault();
    if (saving) return;
    if (title.trim().length < 3) return fail('Enter the paper title.');
    if (!editing && kind === 'file' && !file) return fail('Attach the paper as a PDF or Word file.');
    if (kind === 'link' && !link.trim() && !doi.trim() && !editing) return fail('Add a DOI, arXiv or journal link.');
    if (year && (!/^\d{4}$/.test(year) || Number(year) < 1900)) return fail('Enter a four-digit year.');
    if (isPaid) {
      if (!Number.isFinite(numericPaperPrice) || numericPaperPrice < 0.01) return fail('Enter a valid paper price.');
      if (Math.round(numericPaperPrice * 100) / 100 !== numericPaperPrice) return fail('Paper prices can have at most two decimal places.');
      if (listingFee < 0.01) return fail('Choose a price that results in a listing fee of at least $0.01.');
      if (!authorGumroadUrl.trim() || !authorGumroadProductId.trim()) {
        return fail('Add your Gumroad product URL and Product ID before enabling paid access.');
      }
      if (needsListingPayment && !listingLicenseKey.trim()) {
        return fail('Pay the 3% listing fee and enter its Gumroad license key to activate paid access.');
      }
    }
    setError(null);
    setSaving(true);
    setProgress(0);
    const fields: Record<string, unknown> = {
      title: title.trim(),
      authors,
      venue: venue.trim(),
      year: year.trim(),
      abstract: abstract.trim(),
      keywords,
      doi: doi.trim(),
      viewAccess,
      downloadAccess,
      isPaid: String(isPaid),
      paperPrice: isPaid ? String(numericPaperPrice) : '',
      authorGumroadUrl: isPaid ? authorGumroadUrl.trim() : '',
      authorGumroadProductId: isPaid ? authorGumroadProductId.trim() : '',
      listingLicenseKey: isPaid ? listingLicenseKey.trim() : '',
      showOnProfile: String(showOnProfile),
    };
    if (kind === 'link' && link.trim()) fields.link = link.trim();
    try {
      if (editing) {
        if (file) await upload(`/api/papers/${id}`, { method: 'PATCH', fields, files: [{ field: 'file', file }], onProgress: setProgress });
        else await api(`/api/papers/${id}`, { method: 'PATCH', body: fields });
      } else if (kind === 'file') {
        await upload('/api/papers', { fields: { ...fields, kind }, files: [{ field: 'file', file: file! }], onProgress: setProgress });
      } else {
        await api('/api/papers', { method: 'POST', body: { ...fields, kind } });
      }
      feedback.success();
      setListingLicenseKey('');
      toast.success(
        editing ? 'Paper updated' : 'Paper added',
        showOnProfile ? 'It appears in your profile paper index.' : 'It is hidden from your profile index.',
      );
      void queryClient.invalidateQueries({ queryKey: keys.myPapers });
      void queryClient.invalidateQueries({ queryKey: ['profile'] });
      if (id) void queryClient.invalidateQueries({ queryKey: keys.paper(id) });
      allowLeave();
      goBack('/papers');
    } catch (e) {
      fail(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    const ok = await confirm({
      title: 'Delete this paper?',
      message: 'The file, its download history and its place in your index will be removed. Posts that shared it will show it as removed.',
      confirmLabel: 'Delete paper',
      destructive: true,
    });
    if (!ok || !id) return;
    try {
      await api(`/api/papers/${id}`, { method: 'DELETE' });
      feedback.success();
      toast.success('Paper deleted');
      void queryClient.invalidateQueries({ queryKey: keys.myPapers });
      void queryClient.invalidateQueries({ queryKey: ['profile'] });
      allowLeave();
      goBack('/papers');
    } catch (e) {
      toast.error('Delete failed', errorMessage(e));
    }
  };

  const header = <PageHeader title={editing ? 'Edit paper' : 'Add a paper'} back backIcon={IconX} backLabel="Close" backFallback="/papers" width="form" />;

  if (editing && existing.isLoading) {
    return (
      <>
        {header}
        <LoadingRow label="Loading paper" style={{ marginTop: 40 }} />
      </>
    );
  }
  if (editing && (existing.error || !paper)) {
    return (
      <>
        {header}
        <ErrorState message={errorMessage(existing.error, 'This paper could not be loaded.')} onRetry={() => existing.refetch()} />
      </>
    );
  }

  return (
    <>
      {header}
      <form ref={shakeRef} className={`container w-form ${page.body} enter`} style={{ gap: 18, paddingBottom: 64 }} onSubmit={save} noValidate>
        {!editing ? (
          <Segmented
            label="Paper source"
            value={kind}
            onChange={(next) => {
              setKind(next);
              if (next === 'link' && downloadAccess === 'paid') setDownloadAccess('everyone');
              if (next === 'link') setIsPaid(false);
            }}
            options={[
              { value: 'file', label: 'Upload a file' },
              { value: 'link', label: 'Add a link' },
            ]}
          />
        ) : null}

        {kind === 'file' ? (
          <Card as="section" className="col gap-12">
            <h2 className="t-title">Paper file</h2>
            {file ? (
              <div className={`${styles.fileRow} enter-zoom`}>
                <span className={styles.fileIcon}>
                  <IconFileText size={22} color={colors.white} aria-hidden />
                </span>
                <span className="col grow">
                  <span className="t-strong nowrap">{file.name}</span>
                  <span className="t-caption">
                    {fileKindLabel(file.type)} {fileSize(file.size)}
                  </span>
                </span>
                <IconButton icon={IconX} label="Remove file" onClick={() => setFile(null)} color={colors.text2} />
              </div>
            ) : editing && paper?.file ? (
              <div className={styles.fileRow}>
                <span className={styles.fileIcon}>
                  <IconFileText size={22} color={colors.white} aria-hidden />
                </span>
                <span className="col grow">
                  <span className="t-strong nowrap">{paper.file.name}</span>
                  <span className="t-caption">Current file, {fileSize(paper.file.size)}</span>
                </span>
              </div>
            ) : null}
            <button
              type="button"
              className={`${styles.drop} ${dragging ? styles.dropActive : ''} press`}
              onClick={chooseFile}
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={onDrop}
            >
              <IconUpload size={22} color={colors.accent} aria-hidden />
              <span className="t-strong" style={{ color: colors.accent }}>
                {file || (editing && paper?.file) ? 'Replace file' : 'Choose a PDF or Word file'}
              </span>
              <span className="t-caption">{dragging ? 'Drop the file here' : 'Up to 20 MB'}</span>
            </button>
          </Card>
        ) : (
          <Card as="section" className="col gap-12">
            <h2 className="t-title">Where the paper lives</h2>
            <TextField
              label="Link"
              type="url"
              value={link}
              onChange={setLink}
              placeholder={editing ? 'Leave empty to keep the current link' : 'https://arxiv.org/abs/… or a journal page'}
              autoCapitalize="none"
            />
            <TextField
              label="DOI"
              value={doi}
              onChange={setDoi}
              placeholder="10.1234/abcd.5678"
              autoCapitalize="none"
              hint="With only a DOI, the link opens doi.org."
            />
          </Card>
        )}

        <Card as="section" className="col gap-14">
          <h2 className="t-title">Details</h2>
          <TextField label="Title" value={title} onChange={setTitle} placeholder="Full paper title" maxLength={300} />
          <TextField label="Authors" value={authors} onChange={setAuthors} placeholder="Separate names with commas" />
          <div className={styles.pair}>
            <TextField
              label="Journal or conference"
              value={venue}
              onChange={setVenue}
              placeholder="e.g. Nature Communications"
              className={styles.venue}
            />
            <TextField
              label="Year"
              value={year}
              onChange={(v) => setYear(v.replace(/[^\d]/g, ''))}
              placeholder="2025"
              inputMode="numeric"
              maxLength={4}
              className={styles.year}
            />
          </div>
          {kind === 'file' ? (
            <TextField label="DOI (optional)" value={doi} onChange={setDoi} placeholder="10.1234/abcd.5678" autoCapitalize="none" />
          ) : null}
          <TextField
            label="Abstract"
            value={abstract}
            onChange={setAbstract}
            placeholder="A short summary of the paper"
            multiline
            maxLength={6000}
            autoCapitalize="sentences"
          />
          <TextField label="Keywords" value={keywords} onChange={setKeywords} placeholder="Separate keywords with commas" />
        </Card>

        <Card as="section" className="col gap-12">
          <h2 className="row gap-8 t-title">
            <IconEye size={18} color={colors.inkSoft} aria-hidden />
            Who can view it
          </h2>
          <OptionList
            label="Who can view it"
            options={VIEW_ACCESS_OPTIONS}
            value={viewAccess}
            icons={VISIBILITY_ICON}
            onSelect={(v) => {
              feedback.toggle();
              setViewAccess(v);
            }}
          />
        </Card>

        <Card as="section" className="col gap-12">
          <h2 className="row gap-8 t-title">
            <IconDownload size={18} color={colors.inkSoft} aria-hidden />
            Who can {kind === 'link' ? 'open the link' : 'download it'}
          </h2>
          {kind === 'file' ? (
            <Segmented
              label="Full-paper access"
              value={isPaid ? 'paid' : 'free'}
              onChange={(value) => {
                const nextIsPaid = value === 'paid';
                setIsPaid(nextIsPaid);
                setDownloadAccess(nextIsPaid ? 'paid' : 'everyone');
                feedback.toggle();
              }}
              options={[
                { value: 'free', label: 'Free' },
                { value: 'paid', label: 'Paid paper' },
              ]}
            />
          ) : null}
          {isPaid ? (
              <div className="col gap-12">
                <TextField
                  label="Reader price (USD)"
                  value={paperPrice}
                  onChange={(value) => setPaperPrice(value.replace(/[^\d.]/g, ''))}
                  placeholder="10.00"
                  inputMode="decimal"
                  hint={listingFee > 0 ? `Upfront listing fee (3%): $${listingFee.toFixed(2)} USD.` : 'Enter a price to calculate the 3% listing fee.'}
                />
                {listingFee >= 0.01 ? (
                  <a className="text-link" href={listingCheckoutUrl} target="_blank" rel="noopener noreferrer">
                    <IconExternalLink size={16} aria-hidden /> Pay 3% Listing Fee (${listingFee.toFixed(2)})
                  </a>
                ) : null}
                <TextField
                  label="Platform listing-fee license key"
                  type="password"
                  value={listingLicenseKey}
                  onChange={setListingLicenseKey}
                  autoComplete="off"
                  autoCapitalize="none"
                  hint={
                    paper?.isListingActive && !needsListingPayment
                      ? 'Your listing fee is verified. A new key is required if you change the reader price.'
                      : 'Pay the fee above first, then enter the license key Gumroad emails for the Sktix product.'
                  }
                />
                <TextField
                  label="Your Gumroad product URL"
                  type="url"
                  value={authorGumroadUrl}
                  onChange={setAuthorGumroadUrl}
                  placeholder="https://author.gumroad.com/l/paper"
                  autoCapitalize="none"
                />
                <TextField
                  label="Your Gumroad Product ID"
                  value={authorGumroadProductId}
                  onChange={setAuthorGumroadProductId}
                  autoCapitalize="none"
                  hint="Readers buy the paper from your Gumroad page, then enter the license key Gumroad emails them to unlock the file here."
                />
                <InlineNotice tone={paper?.isListingActive ? 'success' : 'warning'} icon={IconCircleAlert}>
                  {paper?.isListingActive && !needsListingPayment
                    ? `Paid access is active. The 3% listing fee on this price is $${listingFee.toFixed(2)}.`
                    : 'You must pay the 3% fee and verify the license key before this paper can be listed or sold.'}
                </InlineNotice>
              </div>
          ) : (
              <>
                <OptionList
                  label={`Who can ${kind === 'link' ? 'open the link' : 'download it'}`}
                  options={DOWNLOAD_ACCESS_OPTIONS.filter((option) => option.value !== 'paid')}
                  value={downloadAccess === 'paid' ? 'everyone' : downloadAccess}
                  onSelect={(value) => {
                    feedback.toggle();
                    setDownloadAccess(value);
                  }}
                />
                <p className="t-caption">You get a notification every time someone downloads your paper.</p>
              </>
            )}
          </Card>

        <Card>
          <Toggle
            value={showOnProfile}
            onChange={setShowOnProfile}
            label="Show in my profile paper index"
            description="Visitors see indexed papers in the order you arrange them."
          />
        </Card>

        {error ? (
          <InlineNotice tone="danger" icon={IconCircleAlert} className="enter-fade">
            {error}
          </InlineNotice>
        ) : null}
        {saving && file ? (
          <div className="col gap-6">
            <ProgressBar value={progress} />
            <p className="t-caption">Uploading {Math.round(progress * 100)}%</p>
          </div>
        ) : null}
        <Button
          label={isPaid && needsListingPayment ? 'Verify listing fee and publish' : editing ? 'Save changes' : 'Add paper'}
          type="submit"
          icon={kind === 'link' ? IconLink : IconUpload}
          size="lg"
          fullWidth
          loading={saving}
          silent
        />
        {editing ? <Button label="Delete paper" icon={IconTrash} variant="danger" fullWidth onClick={remove} /> : null}
      </form>
    </>
  );
}
