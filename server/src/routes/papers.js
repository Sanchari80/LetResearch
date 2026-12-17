import { Router } from 'express';
import { PAPER_DOWNLOAD_ACCESS, PAPER_VIEW_ACCESS } from '../constants.js';
import { isValidId } from '../db.js';
import { isAdmin, optionalAuth, requireAuth } from '../middleware/auth.js';
import { uploadPaperFile } from '../middleware/upload.js';
import { Notification, Paper, PaperAccess, PaperDownload, Post, User, UsedLicenseKey } from '../models/index.js';
import { deleteFile, saveFile, signedFileUrl } from '../services/files.js';
import { PLATFORM_GUMROAD_PRODUCT_ID, verifyGumroadLicense, getPaperAccessStatus, hasPaperAccess } from '../services/gumroad.js';
import { notify, pushCounts } from '../services/notify.js';
import { canDownloadPaper, canViewPaper, downloadBlockReason, getRelation } from '../services/privacy.js';
import { paperDetail, paperSummary, SUMMARY_FIELDS, userSummary } from '../services/serializers.js';
import { badRequest, cleanList, cleanText, forbidden, HttpError, normalizeUrl, notFound, parseBool } from '../utils/http.js';

const router = Router();

function readPaidFields(body, current = {}) {
  const isPaid =
    body.isPaid !== undefined
      ? parseBool(body.isPaid)
      : body.downloadAccess !== undefined
        ? body.downloadAccess === 'paid'
        : current.isPaid === true;
  if (!isPaid) return { isPaid: false };

  const paperPrice = Number(body.paperPrice !== undefined ? body.paperPrice : current.paperPrice);
  if (!Number.isFinite(paperPrice) || paperPrice < 0.01 || paperPrice > 1000000) {
    throw badRequest('Enter a paper price between $0.01 and $1,000,000.', 'INVALID_PAPER_PRICE');
  }
  if (Math.round(paperPrice * 100) / 100 !== paperPrice) {
    throw badRequest('Paper prices can have at most two decimal places.', 'INVALID_PAPER_PRICE');
  }
  const authorGumroadUrl =
    body.authorGumroadUrl !== undefined ? normalizeUrl(body.authorGumroadUrl) : current.authorGumroadUrl || '';
  if (!authorGumroadUrl) throw badRequest('Enter your Gumroad product URL.', 'INVALID_GUMROAD_URL');
  let url;
  try {
    url = new URL(authorGumroadUrl);
  } catch {
    throw badRequest('Enter a valid Gumroad product URL.', 'INVALID_GUMROAD_URL');
  }
  if (url.protocol !== 'https:' || !(url.hostname === 'gumroad.com' || url.hostname.endsWith('.gumroad.com'))) {
    throw badRequest('Use a secure Gumroad product URL.', 'INVALID_GUMROAD_URL');
  }
  const authorGumroadProductId = cleanText(
    body.authorGumroadProductId !== undefined ? body.authorGumroadProductId : current.authorGumroadProductId,
    200,
  );
  if (!authorGumroadProductId) throw badRequest('Enter the Gumroad Product ID for this paper.', 'INVALID_GUMROAD_PRODUCT');
  const listingFeeAmount = Number((paperPrice * 0.03).toFixed(2));
  if (listingFeeAmount < 0.01) {
    throw badRequest('Set a paper price that results in a listing fee of at least $0.01.', 'INVALID_PAPER_PRICE');
  }
  return {
    isPaid: true,
    paperPrice,
    listingFeeAmount,
    authorGumroadUrl,
    authorGumroadProductId,
  };
}

async function applyPaidFields(paper, body, { creating = false } = {}) {
  const paid = readPaidFields(body, paper);
  if (!paid.isPaid) {
    paper.isPaid = false;
    paper.paperPrice = null;
    paper.listingFeeAmount = null;
    paper.listingLicenseKeyHash = null;
    paper.isListingActive = false;
    paper.authorGumroadUrl = '';
    paper.authorGumroadProductId = '';
    if (body.downloadAccess !== undefined) {
      paper.downloadAccess = body.downloadAccess === 'paid' ? 'everyone' : body.downloadAccess;
    } else if (paper.downloadAccess === 'paid') {
      paper.downloadAccess = 'everyone';
    }
    return null;
  }
  if (paper.kind !== 'file') {
    throw badRequest('Paid access is available only for uploaded paper files.', 'PAID_LINK_UNSUPPORTED');
  }

  const needsListingPayment =
    creating || paper.isListingActive !== true || Number(paper.paperPrice) !== paid.paperPrice;
  let licenseKeyHash = null;
  if (needsListingPayment) {
    const result = await verifyGumroadLicense({
      licenseKey: body.listingLicenseKey,
      productId: PLATFORM_GUMROAD_PRODUCT_ID,
      purpose: 'listing_fee',
      paperId: paper._id,
      minimumPriceCents: Math.round(paid.listingFeeAmount * 100),
    });
    licenseKeyHash = result.keyHash;
  }

  Object.assign(paper, paid, {
    downloadAccess: 'paid',
    isListingActive: true,
    ...(licenseKeyHash ? { listingLicenseKeyHash: licenseKeyHash } : {}),
  });
  return licenseKeyHash;
}

function readPaperFields(body, { partial = false } = {}) {
  const fields = {};
  const has = (key) => body[key] !== undefined;

  if (!partial || has('title')) {
    const title = cleanText(body.title, 300);
    if (title.length < 3) throw badRequest('Enter the paper title (at least 3 characters).', 'INVALID_TITLE');
    fields.title = title;
  }
  if (has('abstract')) fields.abstract = cleanText(body.abstract, 6000);
  if (has('authors')) fields.authors = cleanList(body.authors, { maxItems: 40, maxLength: 80 });
  if (has('venue')) fields.venue = cleanText(body.venue, 200);
  if (has('keywords')) fields.keywords = cleanList(body.keywords, { maxItems: 12, maxLength: 40 });
  if (has('doi')) fields.doi = cleanText(body.doi, 200).replace(/^https?:\/\/(dx\.)?doi\.org\//i, '');
  if (has('year')) {
    const year = Number(body.year);
    const max = new Date().getFullYear() + 1;
    if (body.year === '' || body.year === null) fields.year = null;
    else if (!Number.isInteger(year) || year < 1900 || year > max)
      throw badRequest(`Year must be between 1900 and ${max}.`, 'INVALID_YEAR');
    else fields.year = year;
  }
  if (has('viewAccess')) {
    if (!PAPER_VIEW_ACCESS.includes(body.viewAccess)) throw badRequest('Choose who can view this paper.', 'INVALID_ACCESS');
    fields.viewAccess = body.viewAccess;
  }
  if (has('downloadAccess')) {
    if (!PAPER_DOWNLOAD_ACCESS.includes(body.downloadAccess))
      throw badRequest('Choose who can download this paper.', 'INVALID_ACCESS');
    fields.downloadAccess = body.downloadAccess;
  }
  if (has('showOnProfile')) fields.showOnProfile = parseBool(body.showOnProfile);
  return fields;
}

async function loadOwnPaper(id, userId) {
  if (!isValidId(id)) throw notFound('Paper not found.');
  const paper = await Paper.findById(id);
  if (!paper) throw notFound('Paper not found.');
  if (String(paper.owner) !== String(userId)) throw forbidden('Only the author can change this paper.');
  return paper;
}

router.get('/mine', requireAuth, async (req, res) => {
  const papers = await Paper.find({ owner: req.userId }).sort({ order: 1, createdAt: -1 }).lean();
  res.json({ papers: papers.map((p) => paperSummary(p, 'self')) });
});

router.post('/', requireAuth, uploadPaperFile, async (req, res) => {
  const body = req.body || {};
  const kind = body.kind === 'link' ? 'link' : 'file';
  const fields = readPaperFields(body);
  if (kind === 'file') {
    if (!req.file) throw badRequest('Attach the paper as a PDF or Word file.', 'NO_FILE');
  } else {
    let link = normalizeUrl(body.link);
    if (!link && fields.doi) link = `https://doi.org/${fields.doi}`;
    if (!link) throw badRequest('Add a DOI, arXiv or journal link to the paper.', 'INVALID_LINK');
    fields.link = link;
  }

  const last = await Paper.findOne({ owner: req.userId }).sort({ order: -1 }).select('order').lean();
  const paper = new Paper({ ...fields, owner: req.userId, kind, order: last ? last.order + 1 : 0 });

  let verifiedKeyHash = null;
  let fileId = null;
  try {
    verifiedKeyHash = await applyPaidFields(paper, body, { creating: true });
    if (kind === 'file') {
      fileId = await saveFile({
        buffer: req.file.buffer,
        filename: req.file.originalname || `${fields.title}.pdf`,
        mime: req.file.mimetype,
        kind: 'paper',
        owner: req.userId,
        access: 'private',
      });
      paper.file = { id: fileId, name: req.file.originalname || 'paper', mime: req.file.mimetype, size: req.file.size };
    }
    await paper.save();
  } catch (error) {
    if (fileId) await deleteFile(fileId);
    if (verifiedKeyHash) await UsedLicenseKey.deleteOne({ keyHash: verifiedKeyHash, paper: paper._id });
    throw error;
  }
  res.status(201).json({ paper: paperSummary(paper.toObject(), 'self') });
});

/** Saves the author's order and which papers appear in the profile index. */
router.put('/order', requireAuth, async (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String).filter(isValidId) : [];
  const visible = Array.isArray(req.body?.visibleIds) ? new Set(req.body.visibleIds.map(String)) : null;
  if (!ids.length) throw badRequest('Send the papers in their new order.', 'INVALID_ORDER');
  const owned = await Paper.find({ owner: req.userId, _id: { $in: ids } })
    .select('_id')
    .lean();
  const ownedSet = new Set(owned.map((p) => String(p._id)));
  const ops = ids
    .filter((id) => ownedSet.has(id))
    .map((id, index) => ({
      updateOne: {
        filter: { _id: id, owner: req.userId },
        update: { $set: { order: index, ...(visible ? { showOnProfile: visible.has(id) } : {}) } },
      },
    }));
  if (ops.length) await Paper.bulkWrite(ops);
  const papers = await Paper.find({ owner: req.userId }).sort({ order: 1, createdAt: -1 }).lean();
  res.json({ papers: papers.map((p) => paperSummary(p, 'self')) });
});

router.get('/:id', optionalAuth, async (req, res) => {
  if (!isValidId(req.params.id)) throw notFound('Paper not found.');
  const paper = await Paper.findById(req.params.id).populate('owner', SUMMARY_FIELDS).lean();
  if (!paper) throw notFound('Paper not found.');
  const { status } = await getRelation(req.userId, paper.owner._id);
  if ((paper.isPaid || paper.downloadAccess === 'paid') && !paper.isListingActive && status !== 'self') {
    throw notFound('Paper not found.');
  }
  if (!canViewPaper(paper, status)) {
    throw new HttpError(
      403,
      paper.viewAccess === 'private'
        ? 'This paper is private.'
        : `Only ${paper.owner.name.split(' ')[0]}'s connections can view this paper.`,
      'PAPER_LOCKED',
      { owner: userSummary(paper.owner), viewAccess: paper.viewAccess },
    );
  }
  const accessStatus = await getPaperAccessStatus(paper._id, req.userId);
  const hasPaidAccess = status === 'self' || accessStatus === 'active';
  const hasPendingAccess = accessStatus === 'pending_author';
  const hasRevokedAccess = accessStatus === 'revoked';
  if (status !== 'self') await Paper.updateOne({ _id: paper._id }, { $inc: { 'stats.views': 1 } });
  res.json({
    paper: paperDetail(paper, status, hasPaidAccess, hasPendingAccess, hasRevokedAccess),
    relation: status,
    downloadNote: canDownloadPaper(paper, status, hasPaidAccess) ? '' : downloadBlockReason(paper, status),
  });
});

router.patch('/:id', requireAuth, uploadPaperFile, async (req, res) => {
  const paper = await loadOwnPaper(req.params.id, req.userId);
  const fields = readPaperFields(req.body || {}, { partial: true });
  if (paper.kind === 'link' && req.body?.link !== undefined) {
    const link = normalizeUrl(req.body.link);
    if (!link) throw badRequest('Enter a valid DOI, arXiv or journal link.', 'INVALID_LINK');
    fields.link = link;
  }
  Object.assign(paper, fields);
  let verifiedKeyHash = null;
  let newFileId = null;
  const oldFileId = paper.file?.id;
  try {
    verifiedKeyHash = await applyPaidFields(paper, req.body || {});
    if (req.file && paper.kind === 'file') {
      newFileId = await saveFile({
        buffer: req.file.buffer,
        filename: req.file.originalname || 'paper',
        mime: req.file.mimetype,
        kind: 'paper',
        owner: req.userId,
        access: 'private',
      });
      paper.file = { id: newFileId, name: req.file.originalname || 'paper', mime: req.file.mimetype, size: req.file.size };
    }
    await paper.save();
  } catch (error) {
    if (newFileId) await deleteFile(newFileId);
    if (verifiedKeyHash) await UsedLicenseKey.deleteOne({ keyHash: verifiedKeyHash, paper: paper._id });
    throw error;
  }
  if (newFileId && oldFileId) await deleteFile(oldFileId);
  res.json({ paper: paperSummary(paper.toObject(), 'self') });
});

router.delete('/:id', requireAuth, async (req, res) => {
  const paper = await loadOwnPaper(req.params.id, req.userId);
  if (paper.file?.id) await deleteFile(paper.file.id);
  await Promise.all([
    PaperDownload.deleteMany({ paper: paper._id }),
    PaperAccess.deleteMany({ paper: paper._id }),
    Notification.deleteMany({ paper: paper._id }),
    Post.updateMany({ paper: paper._id }, { $set: { paper: null } }),
    paper.deleteOne(),
  ]);
  pushCounts(req.userId);
  res.json({ ok: true });
});

/**
 * Download (or open the external link of) a paper. Access is checked against the author's
 * download setting and the viewer's connection status. The author is notified in real time.
 */
router.post('/:id/download', requireAuth, async (req, res) => {
  if (!isValidId(req.params.id)) throw notFound('Paper not found.');
  const paper = await Paper.findById(req.params.id).lean();
  if (!paper) throw notFound('Paper not found.');
  const { status } = await getRelation(req.userId, paper.owner);
  if ((paper.isPaid || paper.downloadAccess === 'paid') && !paper.isListingActive && status !== 'self') {
    throw notFound('Paper not found.');
  }
  const hasPaidAccess = status === 'self' || (await hasPaperAccess(paper._id, req.userId));
  if (!canDownloadPaper(paper, status, hasPaidAccess)) {
    throw forbidden(downloadBlockReason(paper, status), 'DOWNLOAD_BLOCKED');
  }

  const isOwner = status === 'self';
  if (!isOwner) {
    const recent = await PaperDownload.exists({
      paper: paper._id,
      user: req.userId,
      createdAt: { $gte: new Date(Date.now() - 10 * 60 * 1000) },
    });
    await PaperDownload.create({ paper: paper._id, owner: paper.owner, user: req.userId, kind: paper.kind });
    await Paper.updateOne({ _id: paper._id }, { $inc: { 'stats.downloads': 1 } });
    // One alert per person per paper every 10 minutes keeps notifications meaningful.
    if (!recent) {
      await notify({
        recipient: paper.owner,
        actor: req.userId,
        type: 'paper_download',
        paper: paper._id,
        snippet: paper.kind === 'link' ? 'link' : 'file',
      });
    }
  }

  if (paper.kind === 'link') return res.json({ kind: 'link', url: paper.link });
  res.json({
    kind: 'file',
    url: signedFileUrl(paper.file.id, { ttlSeconds: 15 * 60, download: true, name: paper.file.name, exactExpiry: true }),
    viewUrl: signedFileUrl(paper.file.id, { ttlSeconds: 15 * 60, name: paper.file.name, exactExpiry: true }),
    filename: paper.file.name,
    mime: paper.file.mime,
  });
});

/** The author's list of people who downloaded a paper. */
router.get('/:id/downloads', requireAuth, async (req, res) => {
  const paper = await loadOwnPaper(req.params.id, req.userId);
  const rows = await PaperDownload.find({ paper: paper._id })
    .sort({ createdAt: -1 })
    .limit(100)
    .populate('user', SUMMARY_FIELDS)
    .lean();
  res.json({
    total: paper.stats?.downloads || 0,
    results: rows
      .filter((r) => r.user)
      .map((r) => ({ id: String(r._id), user: userSummary(r.user), kind: r.kind, at: r.createdAt })),
  });
});

async function loadManagedPaper(id, user) {
  if (!isValidId(id)) throw notFound('Paper not found.');
  const paper = await Paper.findById(id);
  if (!paper) throw notFound('Paper not found.');
  if (String(paper.owner) !== String(user._id) && !isAdmin(user)) {
    throw forbidden('Only the paper author or an admin can manage access.');
  }
  return paper;
}

router.get('/:id/accesses', requireAuth, async (req, res) => {
  const paper = await loadManagedPaper(req.params.id, req.user);
  const rows = await PaperAccess.find({ paper: paper._id })
    .sort({ requestedAt: -1, unlockedAt: -1 })
    .limit(500)
    .populate('user', SUMMARY_FIELDS)
    .lean();
  res.json({
    results: rows
      .filter((row) => row.user)
      .map((row) => ({
        id: String(row._id),
        user: userSummary(row.user),
        accessSource: row.accessSource,
        status: row.status,
        note: row.note || '',
        requestedAt: row.requestedAt,
        unlockedAt: row.unlockedAt,
        revokedAt: row.revokedAt,
      })),
  });
});

router.post('/:id/accesses', requireAuth, async (req, res) => {
  const paper = await loadManagedPaper(req.params.id, req.user);
  if (!paper.isPaid || !paper.isListingActive) {
    throw badRequest('Activate paid access before manually unlocking this paper.', 'LISTING_NOT_ACTIVE');
  }
  if (paper.manualUnlockEnabled === false && !isAdmin(req.user)) {
    throw forbidden('Manual unlocks are disabled for this paper.');
  }
  const userId = cleanText(req.body?.userId, 100);
  const email = cleanText(req.body?.email, 160).toLowerCase();
  if (!userId && !email) throw badRequest('Enter a user email or user ID.', 'USER_REQUIRED');
  const target = userId
    ? isValidId(userId)
      ? await User.findById(userId).select('name username headline avatar profile.institution visibility.institution openToCollaborate lastSeenAt').lean()
      : null
    : await User.findOne({ email }).select('name username headline avatar profile.institution visibility.institution openToCollaborate lastSeenAt').lean();
  if (!target) throw notFound('No LetResearch user matches that email or ID.');
  if (String(target._id) === String(paper.owner)) throw badRequest('The paper author already has access.', 'AUTHOR_ACCESS');
  const note = cleanText(req.body?.note, 1000);
  if (note.length < 3) {
    throw badRequest('Add the payment or approval reference before granting access.', 'PAYMENT_REFERENCE_REQUIRED');
  }
  const access = await PaperAccess.findOneAndUpdate(
    { paper: paper._id, user: target._id },
    {
      $set: {
        unlockMethod: 'manual_author',
        accessSource: 'manual_author',
        licenseKeyHash: null,
        unlockedBy: req.userId,
        approvedBy: req.userId,
        approvedAt: new Date(),
        requestedAt: new Date(),
        unlockedAt: new Date(),
        note,
        status: 'active',
        revokedAt: null,
        revokedBy: null,
      },
    },
    { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true },
  ).lean();
  await notify({
    recipient: target._id,
    actor: req.userId,
    type: 'paper_access_granted',
    paper: paper._id,
  });
  res.status(201).json({
    access: {
      id: String(access._id),
      user: userSummary(target),
      accessSource: access.accessSource,
      status: access.status,
      note: access.note || '',
      requestedAt: access.requestedAt,
      unlockedAt: access.unlockedAt,
      revokedAt: access.revokedAt,
    },
  });
});

router.patch('/:id/accesses/:accessId', requireAuth, async (req, res) => {
  const paper = await loadManagedPaper(req.params.id, req.user);
  if (!isValidId(req.params.accessId)) throw notFound('Access record not found.');
  const access = await PaperAccess.findOne({ _id: req.params.accessId, paper: paper._id });
  if (!access) throw notFound('Access record not found.');
  const previousStatus = access.status;
  const update = {};
  if (req.body?.note !== undefined) update.note = cleanText(req.body.note, 1000);
  if (req.body?.status !== undefined) {
    if (!['active', 'revoked'].includes(req.body.status)) throw badRequest('Choose active or revoked access.', 'INVALID_ACCESS_STATUS');
    if (req.body.status !== access.status) {
      const reference = cleanText(req.body?.note, 1000);
      if (reference.length < 3) {
        throw badRequest('Add a payment reference or revocation reason before changing access.', 'ACCESS_NOTE_REQUIRED');
      }
      update.note = reference;
    }
    if (req.body.status === 'active' && access.status !== 'active') {
      update.unlockedAt = new Date();
      update.unlockedBy = req.userId;
      update.approvedAt = new Date();
      update.approvedBy = req.userId;
    }
    update.status = req.body.status;
    update.revokedAt = req.body.status === 'revoked' ? new Date() : null;
    update.revokedBy = req.body.status === 'revoked' ? req.userId : null;
  }
  if (!Object.keys(update).length) throw badRequest('Add a note or change the access status.', 'EMPTY_UPDATE');
  Object.assign(access, update);
  await access.save();
  if (previousStatus !== access.status) {
    if (access.status === 'active') {
      await notify({
        recipient: access.user,
        actor: req.userId,
        type: 'paper_access_granted',
        paper: paper._id,
      });
    } else {
      await notify({
        recipient: access.user,
        actor: req.userId,
        type: 'paper_access_revoked',
        paper: paper._id,
        snippet: previousStatus === 'pending_author' ? 'request_declined' : '',
      });
    }
  }
  res.json({ ok: true });
});

export default router;
