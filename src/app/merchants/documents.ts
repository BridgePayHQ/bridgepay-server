import { OrganisationType } from './schemas/merchant.schema';

/**
 * The registration documents an organisation uploads for operations to
 * check (KYB). Which ones depends on the kind of organisation.
 */
export enum MerchantDocumentKind {
  CAC_CERTIFICATE = 'cac_certificate',
  CAC_STATUS_REPORT = 'cac_status_report',
  CAC_IT_CERTIFICATE = 'cac_it_certificate',
  CONSTITUTION = 'constitution',
  PROOF_OF_ADDRESS = 'proof_of_address',
}

export enum MerchantDocumentStatus {
  /** Waiting for operations. */
  IN_REVIEW = 'in_review',
  APPROVED = 'approved',
  /** Operations need a better copy; see `rejection_reason`. */
  REJECTED = 'rejected',
  /** A newer upload of the same kind replaced it (kept for the record). */
  REPLACED = 'replaced',
}

export interface DocumentRequirement {
  kind: MerchantDocumentKind;
  title: string;
  description: string;
}

const PROOF_OF_ADDRESS: DocumentRequirement = {
  kind: MerchantDocumentKind.PROOF_OF_ADDRESS,
  title: 'Proof of address',
  description:
    'A utility bill or bank statement from the last 3 months, showing the address you registered with.',
};

export const DOCUMENT_REQUIREMENTS: Record<
  OrganisationType,
  DocumentRequirement[]
> = {
  [OrganisationType.BUSINESS]: [
    {
      kind: MerchantDocumentKind.CAC_CERTIFICATE,
      title: 'CAC certificate',
      description:
        'The certificate of incorporation or business name registration from the Corporate Affairs Commission.',
    },
    {
      kind: MerchantDocumentKind.CAC_STATUS_REPORT,
      title: 'CAC status report',
      description:
        'The status report showing your directors and shareholders (formerly Form CAC 2 and 7).',
    },
    PROOF_OF_ADDRESS,
  ],
  [OrganisationType.NON_PROFIT]: [
    {
      kind: MerchantDocumentKind.CAC_IT_CERTIFICATE,
      title: 'Certificate of incorporated trustees',
      description:
        'The CAC/IT certificate registering your organisation’s trustees.',
    },
    {
      kind: MerchantDocumentKind.CONSTITUTION,
      title: 'Constitution',
      description:
        'Your organisation’s constitution as filed with the Corporate Affairs Commission.',
    },
    PROOF_OF_ADDRESS,
  ],
};

export function requirementsFor(
  type: OrganisationType | string | null | undefined,
): DocumentRequirement[] {
  return (
    DOCUMENT_REQUIREMENTS[type as OrganisationType] ??
    DOCUMENT_REQUIREMENTS[OrganisationType.BUSINESS]
  );
}

/** The whole set, as one word for Settings. */
export type DocumentsOverall =
  'incomplete' | 'in_review' | 'needs_attention' | 'approved';

export function overallStatus(
  statuses: (MerchantDocumentStatus | null)[],
): DocumentsOverall {
  if (statuses.some((s) => s === MerchantDocumentStatus.REJECTED)) {
    return 'needs_attention';
  }
  if (statuses.some((s) => s === null)) return 'incomplete';
  if (statuses.every((s) => s === MerchantDocumentStatus.APPROVED)) {
    return 'approved';
  }
  return 'in_review';
}

/** Files accepted, by their real type: the signature in their first bytes. */
const SIGNATURES: {
  mime: string;
  ext: string;
  matches: (b: Buffer) => boolean;
}[] = [
  {
    mime: 'application/pdf',
    ext: '.pdf',
    matches: (b) => b.subarray(0, 5).toString('latin1') === '%PDF-',
  },
  {
    mime: 'image/jpeg',
    ext: '.jpg',
    matches: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  },
  {
    mime: 'image/png',
    ext: '.png',
    matches: (b) =>
      b
        .subarray(0, 8)
        .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  },
  {
    mime: 'image/webp',
    ext: '.webp',
    matches: (b) =>
      b.subarray(0, 4).toString('latin1') === 'RIFF' &&
      b.subarray(8, 12).toString('latin1') === 'WEBP',
  },
];

/** A PDF or photo we accept, judged by its bytes (never its name), or null. */
export function detectDocumentType(
  buffer: Buffer,
): { mime: string; ext: string } | null {
  const found = SIGNATURES.find((s) => s.matches(buffer));
  return found ? { mime: found.mime, ext: found.ext } : null;
}

export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;
