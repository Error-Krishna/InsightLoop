import { normalizePhoneNumber, roundPy, type InventoryItemType } from '@insightloop/shared';
import type { TenantScope } from '../../types/tenant.js';
import { BillsRepository } from '../bills/bills.repository.js';
import { InventoryRepository } from '../inventory/inventory.repository.js';
import { WorkersRepository } from '../workers/workers.repository.js';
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

const cleanHint = (s?: string | null): string => s?.trim() ?? '';

function pickExactOrPartial<T>(items: T[], hint: string, getName: (item: T) => string): T[] {
  const lower = hint.trim().toLowerCase();
  const matches = items.filter((item) => getName(item).toLowerCase().includes(lower));
  const exact = matches.filter((item) => getName(item).toLowerCase() === lower);
  return exact.length > 0 ? exact : matches;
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

  static async resolveBillAnyStatus(
    scope: TenantScope,
    billNumberHint?: string | null,
    partyNameHint?: string | null,
    partyPhoneHint?: string | null
  ): Promise<{
    matched: boolean;
    ambiguous: boolean;
    billId: string | null;
    billNumber: string | null;
    billType: 'kacha' | 'pakka' | null;
    buyerName: string | null;
    candidates: { id: string; invoiceNumber: string; buyerName: string; grandTotal: number }[];
    warnings: string[];
  }> {
    const bills = await BillsRepository.findBills(scope);
    const invHint = cleanHint(billNumberHint);
    const nameHint = cleanHint(partyNameHint).toLowerCase();
    const phoneDigits = partyPhoneHint ? normalizePhoneNumber(partyPhoneHint) : '';

    const list = invHint
      ? pickExactOrPartial(bills, invHint, (b) => b.invoice_number ?? '')
      : bills.filter((b) => {
          const buyerName = (b.buyer?.name ?? '').toLowerCase();
          const buyerPhone = normalizePhoneNumber(b.buyer?.phone ?? '');
          return (nameHint && buyerName.includes(nameHint)) || (phoneDigits && buyerPhone.endsWith(phoneDigits.slice(-10)));
        });

    if (list.length === 0) {
      const targetHint = invHint || nameHint || phoneDigits;
      return {
        matched: false,
        ambiguous: false,
        billId: null,
        billNumber: null,
        billType: null,
        buyerName: null,
        candidates: [],
        warnings: targetHint ? [`No bill matched "${targetHint}".`] : [],
      };
    }

    const candidates = list.slice(0, 8).map((b) => ({
      id: b._id.toString(),
      invoiceNumber: b.invoice_number ?? '',
      buyerName: b.buyer?.name ?? '',
      grandTotal: Number(b.grand_total) || 0,
    }));

    if (list.length > 1) {
      return {
        matched: true,
        ambiguous: true,
        billId: null,
        billNumber: null,
        billType: null,
        buyerName: null,
        candidates,
        warnings: [`Multiple bills matched (${candidates.map((c) => c.invoiceNumber).join(', ')}). Specify invoice number.`],
      };
    }

    const bill = list[0];
    return {
      matched: true,
      ambiguous: false,
      billId: bill._id.toString(),
      billNumber: bill.invoice_number ?? '',
      billType: bill.bill_type === 'pakka' ? 'pakka' : 'kacha',
      buyerName: bill.buyer?.name ?? null,
      candidates,
      warnings: [],
    };
  }

  static async resolveInventoryItemByHint(
    scope: TenantScope,
    nameHint?: string | null,
    itemType?: InventoryItemType | null
  ): Promise<{
    matched: boolean;
    ambiguous: boolean;
    itemId: string | null;
    itemType: InventoryItemType | null;
    name: string | null;
    unit: string | null;
    quantity: number | null;
    candidates: { id: string; name: string; type: InventoryItemType; quantity: number; unit: string }[];
    warnings: string[];
  }> {
    const hint = cleanHint(nameHint);
    const items = hint ? await InventoryRepository.findItems(scope, itemType ? { type: itemType } : {}) : [];
    const list = hint ? pickExactOrPartial(items, hint, (i) => i.name) : [];

    if (list.length === 0) {
      return {
        matched: false,
        ambiguous: false,
        itemId: null,
        itemType: itemType ?? null,
        name: null,
        unit: null,
        quantity: null,
        candidates: [],
        warnings: hint ? [`No inventory item matched "${hint}".`] : [],
      };
    }

    const toInventoryType = (t: string): InventoryItemType =>
      t === 'raw' || t === 'semi_finished' ? t : 'finished';

    const candidates = list.slice(0, 8).map((i) => ({
      id: i._id.toString(),
      name: i.name,
      type: toInventoryType(i.type),
      quantity: Number(i.quantity) || 0,
      unit: i.unit || 'pcs',
    }));

    if (list.length > 1) {
      return {
        matched: true,
        ambiguous: true,
        itemId: null,
        itemType: null,
        name: null,
        unit: null,
        quantity: null,
        candidates,
        warnings: [`Multiple inventory items matched (${candidates.map((c) => `${c.name} [${c.type}]`).join(', ')}).`],
      };
    }

    const first = candidates[0];
    return {
      matched: true,
      ambiguous: false,
      itemId: first.id,
      itemType: first.type,
      name: first.name,
      unit: first.unit,
      quantity: first.quantity,
      candidates,
      warnings: [],
    };
  }

  static async resolveWarehouseByHint(
    scope: TenantScope,
    nameHint?: string | null
  ): Promise<{
    matched: boolean;
    ambiguous: boolean;
    warehouseId: string | null;
    name: string | null;
    location: string | null;
    warnings: string[];
  }> {
    const hint = cleanHint(nameHint);
    const final = hint ? pickExactOrPartial(await InventoryRepository.findWarehouses(scope), hint, (w) => w.name) : [];
    if (final.length === 0) {
      return {
        matched: false,
        ambiguous: false,
        warehouseId: null,
        name: null,
        location: null,
        warnings: hint ? [`No warehouse matched "${hint}".`] : [],
      };
    }
    if (final.length > 1) {
      return {
        matched: true,
        ambiguous: true,
        warehouseId: null,
        name: null,
        location: null,
        warnings: [`Multiple warehouses matched "${hint}".`],
      };
    }
    return {
      matched: true,
      ambiguous: false,
      warehouseId: final[0]._id.toString(),
      name: final[0].name,
      location: final[0].location ?? '',
      warnings: [],
    };
  }

  static async resolveOpenAssignment(
    scope: TenantScope,
    workerId: string,
    materialNameHint?: string | null
  ): Promise<{
    matched: boolean;
    ambiguous: boolean;
    assignmentId: string | null;
    materialName: string | null;
    candidates: { id: string; materialName: string; quantity: number }[];
    warnings: string[];
  }> {
    const open = (await WorkersRepository.findAssignmentsByWorker(scope, workerId)).filter((a) => a.status === 'open');
    const hint = cleanHint(materialNameHint);
    const filtered = hint ? pickExactOrPartial(open, hint, (a) => a.material_name) : open;

    if (filtered.length === 0) {
      return {
        matched: false,
        ambiguous: false,
        assignmentId: null,
        materialName: null,
        candidates: [],
        warnings: ['No open material assignment found for this worker.'],
      };
    }
    const candidates = filtered.slice(0, 8).map((a) => ({
      id: a._id.toString(),
      materialName: a.material_name,
      quantity: Number(a.quantity) || 0,
    }));
    if (filtered.length > 1) {
      return {
        matched: true,
        ambiguous: true,
        assignmentId: null,
        materialName: null,
        candidates,
        warnings: [`Multiple open assignments found (${candidates.map((c) => c.materialName).join(', ')}); specify which one.`],
      };
    }
    return {
      matched: true,
      ambiguous: false,
      assignmentId: candidates[0].id,
      materialName: candidates[0].materialName,
      candidates,
      warnings: [],
    };
  }
}
