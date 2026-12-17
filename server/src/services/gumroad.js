import { createHash } from 'node:crypto';
import { PaperAccess, UsedLicenseKey } from '../models/index.js';
import { badRequest, conflict, HttpError } from '../utils/http.js';

export const PLATFORM_GUMROAD_PRODUCT_ID = '071FJaPs20cbwKRcE461IA==';

function hashLicenseKey(value) {
  return createHash('sha256').update(value).digest('hex');
}

/**
 * Verifies a Gumroad license and atomically reserves its hash so a key cannot activate
 * multiple unrelated listings or reader accounts. Plaintext license keys are never stored.
 */
export async function verifyGumroadLicense({
  licenseKey,
  productId,
  purpose,
  paperId = null,
  minimumPriceCents = 0,
}) {
  const key = typeof licenseKey === 'string' ? licenseKey.trim() : '';
  if (!key || key.length > 500) throw badRequest('Enter a valid Gumroad license key.', 'INVALID_LICENSE_KEY');
  if (!productId || !['listing_fee', 'reader_unlock'].includes(purpose)) {
    throw badRequest('The license verification request is incomplete.', 'INVALID_LICENSE_REQUEST');
  }

  const keyHash = hashLicenseKey(key);
  await UsedLicenseKey.deleteOne({
    keyHash,
    status: 'pending',
    createdAt: { $lt: new Date(Date.now() - 2 * 60 * 1000) },
  });
  let reservation;
  try {
    reservation = await UsedLicenseKey.create({ keyHash, purpose, paper: paperId, status: 'pending' });
  } catch (error) {
    if (error?.code === 11000) {
      throw conflict('This Gumroad license key has already been used.', 'LICENSE_ALREADY_USED');
    }
    throw error;
  }

  let data;
  try {
    const body = new URLSearchParams({
      product_id: String(productId),
      license_key: key,
      increment_uses_count: 'true',
    });
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    let response;
    try {
      response = await fetch('https://api.gumroad.com/v2/licenses/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeout);
    }
    if (!response.ok) throw new HttpError(502, 'Gumroad could not verify the license right now.', 'GUMROAD_UNAVAILABLE');
    try {
      data = await response.json();
    } catch {
      throw new HttpError(502, 'Gumroad returned an unreadable verification response.', 'GUMROAD_UNAVAILABLE');
    }
  } catch (error) {
    await UsedLicenseKey.deleteOne({ _id: reservation._id, status: 'pending' });
    if (error instanceof HttpError) throw error;
    throw new HttpError(502, 'Could not reach Gumroad to verify the license. Try again shortly.', 'GUMROAD_UNAVAILABLE');
  }

  const purchase = data?.purchase;
  const purchasePriceCents = Number(purchase?.price);
  if (data?.success !== true || !purchase || purchase.refunded || purchase.chargebacked) {
    await UsedLicenseKey.deleteOne({ _id: reservation._id, status: 'pending' });
    throw badRequest('Gumroad did not confirm an eligible, non-refunded purchase.', 'LICENSE_NOT_VALID');
  }
  if (!Number.isFinite(purchasePriceCents) || purchasePriceCents < minimumPriceCents) {
    await UsedLicenseKey.deleteOne({ _id: reservation._id, status: 'pending' });
    throw badRequest('The Gumroad purchase amount is less than the required amount.', 'LICENSE_AMOUNT_TOO_LOW');
  }

  const finalized = await UsedLicenseKey.updateOne(
    { _id: reservation._id, status: 'pending' },
    { $set: { status: 'verified', verifiedAt: new Date() } },
  );
  if (!finalized.matchedCount) throw conflict('This Gumroad license key is already being verified.', 'LICENSE_ALREADY_USED');
  return { keyHash, purchasePriceCents };
}

export async function hasPaperAccess(paperId, userId) {
  if (!userId) return false;
  return !!(await PaperAccess.exists({ paper: paperId, user: userId, status: 'active' }));
}

export async function getPaperAccessStatus(paperId, userId) {
  if (!userId) return null;
  const access = await PaperAccess.findOne({ paper: paperId, user: userId }).select('status').lean();
  return access?.status || null;
}
