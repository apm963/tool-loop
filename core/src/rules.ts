import type { EventId, PublicKey, TransferOffer } from './events';

export interface LoanLink {
  holder: PublicKey;
  lender: PublicKey;
  due?: number;
  /** The accept event that started this link. */
  accept: EventId;
}

/** Custody of a tool at one point in its chain. */
export interface Custody {
  status: 'home' | 'onLoan' | 'lost';
  /** Null only when the tool is lost. */
  holder: PublicKey | null;
  /** The current loan chain, outermost first: owner lent to loans[0], who lent to loans[1], and so on. */
  loans: LoanLink[];
  /** Whether the owner allowed sub-loans for the current loan. */
  allowReshare: boolean;
}

export type OfferRejection =
  | 'tool-lost'
  | 'giver-not-holder'
  | 'self-transfer'
  | 'reshare-flag-not-owner'
  | 'due-on-return'
  | 'reshare-not-allowed';

export function atHome(owner: PublicKey): Custody {
  return { status: 'home', holder: owner, loans: [], allowReshare: false };
}

export const LOST: Custody = { status: 'lost', holder: null, loans: [], allowReshare: false };

/** A transfer to the owner or to anyone earlier in the current loan chain is a return. */
export function isReturn(custody: Custody, owner: PublicKey, to: PublicKey): boolean {
  return to === owner || custody.loans.some((link) => link.holder === to);
}

/** Checks an offer against the custody it is made from. Returns null when valid. */
export function validateOffer(custody: Custody, owner: PublicKey, offer: TransferOffer): OfferRejection | null {
  if (custody.status === 'lost') return 'tool-lost';
  if (offer.author !== custody.holder) return 'giver-not-holder';
  if (offer.to === offer.author) return 'self-transfer';
  if (offer.author === owner) return null;

  if (offer.allowReshare) return 'reshare-flag-not-owner';
  if (isReturn(custody, owner, offer.to)) return offer.due === undefined ? null : 'due-on-return';
  return custody.allowReshare ? null : 'reshare-not-allowed';
}

/** Custody after a valid offer has been accepted. */
export function applyTransfer(custody: Custody, owner: PublicKey, offer: TransferOffer, accept: EventId): Custody {
  if (offer.to === owner) return atHome(owner);

  const returnedTo = custody.loans.findIndex((link) => link.holder === offer.to);
  if (returnedTo >= 0) {
    return { ...custody, holder: offer.to, loans: custody.loans.slice(0, returnedTo + 1) };
  }

  const link: LoanLink = {
    holder: offer.to,
    lender: offer.author,
    accept,
    ...(offer.due !== undefined ? { due: offer.due } : {}),
  };
  return {
    status: 'onLoan',
    holder: offer.to,
    loans: [...custody.loans, link],
    allowReshare: offer.author === owner ? offer.allowReshare : custody.allowReshare,
  };
}
