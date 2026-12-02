import { normalizePhoneNumber, roundPy } from '@insightloop/shared';
import type { TenantScope } from '../../types/tenant.js';
import { EntityResolverRepository } from './entityResolver.repository.js';

export interface ResolvedCustomerResult {
  matched: boolean;
  ambiguous: boolean;
  customerName: string | null;
  customerPhone: string | null;
  openBills: {
    billId: string;
    invoiceNumber: string;
    buyerName: string;
    buyerPhone: string;
    grandTotal: number;
    balanceDue: number;
  }[];
  warnings: string[];
}

export interface ResolvedProductResult {
  matched: boolean;
  ambiguous: boolean;
  inventoryItemId: string | null;
  name: string | null;
  unit: string | null;
  sellingPrice: number | null;
}

export interface ResolvedWorkerResult {
  matched: boolean;
  ambiguous: boolean;
  workerId: string | null;
  workerName: string | null;
  openPayRecords: {
    payRecordId: string;
    productName: string;
    totalOwed: number;
    amountPaid: number;
    balanceDue: number;
  }[];
  warnings: string[];
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export class EntityResolverService {
  static async resolveCustomer(
    scope: TenantScope,
    phoneHint?: string | null,
    nameHint?: string | null,
    billNumberHint?: string | null
  ): Promise<ResolvedCustomerResult> {
    const orFilters: Record<string, unknown>[] = [];

    if (billNumberHint?.trim()) {
      orFilters.push({
        invoice_number: {
          // eslint-disable-next-line security/detect-non-literal-regexp -- reason: escaped user hint
          $regex: new RegExp(`^${escapeRegex(billNumberHint.trim())}$`, 'i'),
        },
      });
    }
    if (phoneHint?.trim()) {
      const normalized = normalizePhoneNumber(phoneHint);
      const tail10 = normalized.length >= 10 ? normalized.slice(-10) : normalized;
      const phoneVariants = Array.from(
        new Set([phoneHint.trim(), normalized, tail10, `+${normalized}`, `0${tail10}`].filter(Boolean))
      );
      orFilters.push({ 'buyer.phone': { $in: phoneVariants } });
    }
    if (nameHint?.trim()) {
      orFilters.push({
        'buyer.name': {
          // eslint-disable-next-line security/detect-non-literal-regexp -- reason: escaped name hint
          $regex: new RegExp(escapeRegex(nameHint.trim()), 'i'),
        },
      });
    }

    if (orFilters.length === 0) {
      return {
        matched: false,
        ambiguous: false,
        customerName: null,
        customerPhone: null,
        openBills: [],
        warnings: [],
      };
    }

    const bills = await EntityResolverRepository.findMatchingBills(scope, orFilters);

    if (bills.length === 0) {
      return {
        matched: false,
        ambiguous: false,
        customerName: nameHint?.trim() || null,
        customerPhone: phoneHint ? normalizePhoneNumber(phoneHint) : null,
        openBills: [],
        warnings: nameHint || billNumberHint ? [`No existing customer bill matched "${nameHint || billNumberHint}".`] : [],
      };
    }

    const distinctNames = new Set(bills.map((b) => (b.buyer?.name || '').trim().toLowerCase()).filter(Boolean));
    const ambiguous = distinctNames.size > 1 && !phoneHint && !billNumberHint;

    const openBills = bills
      .map((b) => {
        const grandTotal = Number(b.grand_total) || 0;
        const paid = Array.isArray(b.payments)
          ? b.payments.reduce((acc, p) => acc + (Number(p.amount) || 0), 0)
          : 0;
        const balanceDue = roundPy(Math.max(grandTotal - paid, 0), 2);
        return {
          billId: b._id.toString(),
          invoiceNumber: b.invoice_number ?? '',
          buyerName: b.buyer?.name ?? '',
          buyerPhone: b.buyer?.phone ?? '',
          grandTotal,
          balanceDue,
        };
      })
      .filter((b) => b.balanceDue > 0 || Boolean(billNumberHint));

    return {
      matched: true,
      ambiguous,
      customerName: bills[0].buyer?.name || nameHint || null,
      customerPhone: normalizePhoneNumber(bills[0].buyer?.phone || phoneHint || '') || null,
      openBills,
      warnings: ambiguous ? ['Multiple customers matched this hint; select exact bill/customer before approving.'] : [],
    };
  }

  static async resolveProduct(scope: TenantScope, productText: string): Promise<ResolvedProductResult> {
    const cleaned = productText.trim();
    if (!cleaned) {
      return { matched: false, ambiguous: false, inventoryItemId: null, name: null, unit: null, sellingPrice: null };
    }

    // eslint-disable-next-line security/detect-non-literal-regexp -- reason: escaped product text
    const exactMatches = await EntityResolverRepository.findMatchingProducts(scope, new RegExp(`^${escapeRegex(cleaned)}$`, 'i'));

    const candidates =
      exactMatches.length > 0
        ? exactMatches
        : await EntityResolverRepository.findMatchingProducts(
            scope,
            // eslint-disable-next-line security/detect-non-literal-regexp -- reason: escaped product text
            new RegExp(escapeRegex(cleaned), 'i')
          );

    if (candidates.length === 0) {
      return { matched: false, ambiguous: false, inventoryItemId: null, name: null, unit: null, sellingPrice: null };
    }
    if (candidates.length > 1 && exactMatches.length === 0) {
      return { matched: false, ambiguous: true, inventoryItemId: null, name: null, unit: null, sellingPrice: null };
    }

    const item = candidates[0];
    return {
      matched: true,
      ambiguous: false,
      inventoryItemId: item._id.toString(),
      name: item.name,
      unit: item.unit || 'pcs',
      sellingPrice: typeof item.selling_price === 'number' && item.selling_price > 0 ? item.selling_price : null,
    };
  }

  static async resolveWorker(scope: TenantScope, nameHint?: string | null): Promise<ResolvedWorkerResult> {
    if (!nameHint?.trim()) {
      return { matched: false, ambiguous: false, workerId: null, workerName: null, openPayRecords: [], warnings: [] };
    }

    // eslint-disable-next-line security/detect-non-literal-regexp -- reason: escaped worker hint
    const workers = await EntityResolverRepository.findMatchingWorkers(scope, new RegExp(escapeRegex(nameHint.trim()), 'i'));

    if (workers.length === 0) {
      return {
        matched: false,
        ambiguous: false,
        workerId: null,
        workerName: null,
        openPayRecords: [],
        warnings: [`No worker matched "${nameHint.trim()}".`],
      };
    }

    if (workers.length > 1) {
      return {
        matched: true,
        ambiguous: true,
        workerId: null,
        workerName: null,
        openPayRecords: [],
        warnings: [`Multiple workers matched "${nameHint.trim()}"; owner clarification required.`],
      };
    }

    const worker = workers[0];
    const payRecords = await EntityResolverRepository.findOpenPayRecordsByWorker(scope, worker._id);

    const openPayRecords = payRecords.map((p) => {
      const totalOwed = roundPy((Number(p.units_produced) || 0) * (Number(p.rate_per_unit) || 0), 2);
      const amountPaid = roundPy(Number(p.amount_paid) || 0, 2);
      return {
        payRecordId: p._id.toString(),
        productName: p.product_name || 'Wage',
        totalOwed,
        amountPaid,
        balanceDue: roundPy(Math.max(totalOwed - amountPaid, 0), 2),
      };
    });

    return {
      matched: true,
      ambiguous: false,
      workerId: worker._id.toString(),
      workerName: worker.name,
      openPayRecords,
      warnings: [],
    };
  }
}
