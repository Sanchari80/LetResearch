import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { isValidId } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { Notification, Paper, PaperAccess, UsedLicenseKey } from '../models/index.js';
import { getPaperAccessStatus, hasPaperAccess, verifyGumroadLicense } from '../services/gumroad.js';
import { notify } from '../services/notify.js';
import { canViewPaper, getRelation } from '../services/privacy.js';
import { badRequest, notFound } from '../utils/http.js';

const router = Router();
const verifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: { message: 'Too many license checks. Wait a few minutes and try again.', code: 'RATE_LIMITED' } },
});

async function ensurePurchaseRequestNotification(paper, userId) {
  const access = await PaperAccess.findOne({ paper: paper._id, user: userId, status: 'pending_author' })
    .select('requestedAt updatedAt')
    .lean();
  if (!access) return;
  const requestStartedAt = access.requestedAt || access.updatedAt || new Date(0);
  const existing = await Notification.exists({
    recipient: paper.owner,
    actor: userId,
    paper: paper._id,
    type: 'paper_access_request',
    createdAt: { $gte: requestStartedAt },
  });
  if (existing) return;
  await notify({
    recipient: paper.owner,
    actor: userId,
    type: 'paper_access_request',
    paper: paper._id,
  });
}

router.post('/verify-license', verifyLimiter, requireAuth, async (req, res) => {
  const paperId = typeof req.body?.paperId === 'string' ? req.body.paperId : '';
  if (!isValidId(paperId)) throw notFound('Paper not found.');
  const paper = await Paper.findById(paperId).lean();
  if (!paper || paper.isPaid !== true || paper.isListingActive !== true || !paper.authorGumroadProductId) {
    throw notFound('This paid paper is not available.');
  }
  const { status } = await getRelation(req.userId, paper.owner);
  if (!canViewPaper(paper, status)) throw notFound('Paper not found.');
  if (status === 'self' || (await hasPaperAccess(paper._id, req.userId))) {
    return res.json({ unlocked: true, alreadyUnlocked: true });
  }
  if ((await getPaperAccessStatus(paper._id, req.userId)) === 'pending_author') {
    await ensurePurchaseRequestNotification(paper, req.userId);
    return res.json({ unlocked: false, pendingApproval: true, alreadyPending: true });
  }

  const { keyHash } = await verifyGumroadLicense({
    licenseKey: req.body?.licenseKey,
    productId: paper.authorGumroadProductId,
    purpose: 'reader_unlock',
    paperId: paper._id,
    minimumPriceCents: Math.round(Number(paper.paperPrice) * 100),
  });
  try {
    await PaperAccess.findOneAndUpdate(
      { paper: paper._id, user: req.userId },
      {
        $set: {
          unlockMethod: 'gumroad_auto',
          accessSource: 'gumroad_auto',
          licenseKeyHash: keyHash,
          unlockedBy: null,
          requestedAt: new Date(),
          unlockedAt: null,
          approvedBy: null,
          approvedAt: null,
          note: '',
          status: 'pending_author',
          revokedAt: null,
          revokedBy: null,
        },
        $setOnInsert: { paper: paper._id, user: req.userId },
      },
      { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true },
    );
  } catch (error) {
    if (error?.code === 11000) {
      const currentStatus = await getPaperAccessStatus(paper._id, req.userId);
      if (currentStatus === 'active') return res.json({ unlocked: true, alreadyUnlocked: true });
      if (currentStatus === 'pending_author') {
        await ensurePurchaseRequestNotification(paper, req.userId);
        return res.json({ unlocked: false, pendingApproval: true, alreadyPending: true });
      }
    }
    await UsedLicenseKey.deleteOne({ keyHash, purpose: 'reader_unlock', paper: paper._id });
    throw error;
  }
  await ensurePurchaseRequestNotification(paper, req.userId);
  res.json({ unlocked: false, pendingApproval: true, alreadyPending: false });
});

export default router;
