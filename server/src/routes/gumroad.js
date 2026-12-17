import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { isValidId } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { Paper, PaperAccess, UsedLicenseKey } from '../models/index.js';
import { hasPaperAccess, verifyGumroadLicense } from '../services/gumroad.js';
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

  const { keyHash } = await verifyGumroadLicense({
    licenseKey: req.body?.licenseKey,
    productId: paper.authorGumroadProductId,
    purpose: 'reader_unlock',
    paperId: paper._id,
    minimumPriceCents: Math.round(Number(paper.paperPrice) * 100),
  });
  try {
    await PaperAccess.create({
      paper: paper._id,
      user: req.userId,
      unlockMethod: 'gumroad_auto',
      accessSource: 'gumroad_auto',
      licenseKeyHash: keyHash,
      unlockedBy: null,
      status: 'active',
    });
  } catch (error) {
    if (error?.code === 11000 && (await hasPaperAccess(paper._id, req.userId))) {
      return res.json({ unlocked: true, alreadyUnlocked: true });
    }
    await UsedLicenseKey.deleteOne({ keyHash, purpose: 'reader_unlock', paper: paper._id });
    throw error;
  }
  res.json({ unlocked: true, alreadyUnlocked: false });
});

export default router;
