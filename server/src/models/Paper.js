import mongoose from 'mongoose';
import { PAPER_DOWNLOAD_ACCESS, PAPER_VIEW_ACCESS } from '../constants.js';

const { Schema } = mongoose;

const paperSchema = new Schema(
  {
    owner: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    title: { type: String, required: true, trim: true, maxlength: 300 },
    abstract: { type: String, default: '', maxlength: 6000 },
    authors: { type: [String], default: [] },
    venue: { type: String, default: '', maxlength: 200 },
    year: { type: Number, default: null },
    doi: { type: String, default: '', maxlength: 200 },
    keywords: { type: [String], default: [] },
    // "file" = uploaded PDF/DOCX, "link" = external DOI / arXiv / journal link.
    kind: { type: String, enum: ['file', 'link'], required: true },
    link: { type: String, default: '' },
    file: {
      id: { type: Schema.Types.ObjectId, default: null },
      name: { type: String, default: '' },
      mime: { type: String, default: '' },
      size: { type: Number, default: 0 },
    },
    viewAccess: { type: String, enum: PAPER_VIEW_ACCESS, default: 'public' },
    downloadAccess: { type: String, enum: PAPER_DOWNLOAD_ACCESS, default: 'everyone' },
    isPaid: { type: Boolean, default: false },
    paperPrice: { type: Number, min: 0.01, default: null },
    listingFeeAmount: { type: Number, min: 0, default: null },
    listingLicenseKeyHash: { type: String, default: null, select: false },
    isListingActive: { type: Boolean, default: false },
    authorGumroadUrl: { type: String, default: '' },
    authorGumroadProductId: { type: String, default: '' },
    manualUnlockEnabled: { type: Boolean, default: true },
    // The author decides which papers appear in their profile index and in which order.
    showOnProfile: { type: Boolean, default: true },
    order: { type: Number, default: 0 },
    stats: {
      views: { type: Number, default: 0 },
      downloads: { type: Number, default: 0 },
    },
  },
  { timestamps: true },
);

paperSchema.index({ owner: 1, order: 1 });

export const Paper = mongoose.model('Paper', paperSchema);

const paperDownloadSchema = new Schema(
  {
    paper: { type: Schema.Types.ObjectId, ref: 'Paper', required: true, index: true },
    owner: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    kind: { type: String, enum: ['file', 'link'], default: 'file' },
  },
  { timestamps: true },
);

paperDownloadSchema.index({ paper: 1, user: 1, createdAt: -1 });

export const PaperDownload = mongoose.model('PaperDownload', paperDownloadSchema);

const paperAccessSchema = new Schema(
  {
    paper: { type: Schema.Types.ObjectId, ref: 'Paper', required: true },
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    unlockMethod: { type: String, enum: ['gumroad_auto', 'manual_author'], required: true },
    accessSource: { type: String, enum: ['gumroad_auto', 'manual_author'], required: true },
    licenseKeyHash: { type: String, default: null, select: false },
    unlockedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    note: { type: String, default: '', maxlength: 1000 },
    requestedAt: { type: Date, default: Date.now },
    unlockedAt: { type: Date, default: null },
    approvedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    approvedAt: { type: Date, default: null },
    status: { type: String, enum: ['pending_author', 'active', 'revoked'], default: 'pending_author' },
    revokedAt: { type: Date, default: null },
    revokedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);

paperAccessSchema.index({ paper: 1, user: 1 }, { unique: true });
paperAccessSchema.index({ paper: 1, status: 1, unlockedAt: -1 });

export const PaperAccess = mongoose.model('PaperAccess', paperAccessSchema);

const usedLicenseKeySchema = new Schema(
  {
    keyHash: { type: String, required: true, unique: true, select: false },
    purpose: { type: String, enum: ['listing_fee', 'reader_unlock'], required: true },
    paper: { type: Schema.Types.ObjectId, ref: 'Paper', default: null },
    status: { type: String, enum: ['pending', 'verified'], default: 'pending' },
    verifiedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

export const UsedLicenseKey = mongoose.model('UsedLicenseKey', usedLicenseKeySchema);
