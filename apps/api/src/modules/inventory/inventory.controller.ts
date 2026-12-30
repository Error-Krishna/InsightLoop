import type { Request, Response } from 'express';
import { hasEffectivePermission } from '@insightloop/shared';
import type { TenantScope } from '../../types/tenant.js';
import { applyPaginationHeaders, parseOptionalPagination } from '../../utils/pagination.js';
import { wsEvents } from '../../ws/gateway.js';
import { AuditService } from '../audit/audit.service.js';
import { InventoryService, type ItemInput, type WarehouseInput } from './inventory.service.js';

function canViewInventoryPricing(req: Request): boolean {
  if (!req.auth) return true;
  if (req.auth.isOwner) return true;
  return hasEffectivePermission(
    req.auth.permissions,
    ['inventory.edit', 'bills.view', 'invoices.view', 'financial_ledger.view', 'reports.view'],
    'any'
  );
}

function redactItemPricingIfRestricted(req: Request, items: Record<string, unknown>[]) {
  if (canViewInventoryPricing(req)) return items;
  return items.map((item) => ({
    ...item,
    selling_price: null,
    cost_price: null,
    pricing_restricted: true,
  }));
}

export class InventoryController {
  // Warehouses
  static async listWarehouses(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const list = await InventoryService.listWarehouses(scope);
    res.status(200).json(list);
  }

  static async createWarehouse(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const item = await InventoryService.createWarehouse(scope, req.body as WarehouseInput);
    await AuditService.recordFromRequest(req, {
      action: 'CREATE',
      module: 'warehouses',
      entityType: 'warehouse',
      entityId: String(item.id ?? ''),
      newValues: item,
    });
    res.status(201).json(item);
  }

  static async updateWarehouse(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const id = req.params.id as string;
    const item = await InventoryService.updateWarehouse(scope, id, req.body as WarehouseInput);
    await AuditService.recordFromRequest(req, {
      action: 'UPDATE',
      module: 'warehouses',
      entityType: 'warehouse',
      entityId: id,
      newValues: req.body,
    });
    res.status(200).json(item);
  }

  static async deleteWarehouse(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const id = req.params.id as string;
    await InventoryService.deleteWarehouse(scope, id);
    await AuditService.recordFromRequest(req, {
      action: 'DELETE',
      module: 'warehouses',
      entityType: 'warehouse',
      entityId: id,
    });
    res.status(204).send();
  }

  // Warehouse Summary
  static async getWarehouseSummary(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const summary = await InventoryService.getWarehouseSummary(scope);
    res.status(200).json(summary);
  }

  // Items (finished, semi_finished, raw)
  static async listFinished(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const items = redactItemPricingIfRestricted(
      req,
      await InventoryService.listItems(scope, 'finished')
    );
    res.status(200).json(applyPaginationHeaders(res, items, parseOptionalPagination(req)));
  }

  static async updateFinished(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const id = req.params.id as string;
    const item = await InventoryService.updateItem(scope, 'finished', id, req.body as ItemInput);
    wsEvents.emit('dashboard.update', { companyId: scope.companyId });
    await AuditService.recordFromRequest(req, {
      action: 'UPDATE',
      module: 'inventory',
      entityType: 'inventory_item',
      entityId: id,
      newValues: req.body,
    });
    res.status(200).json(item);
  }

  // Semi-finished / In-Progress (Live only)
  static async getLiveSemiFinished(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const result = await InventoryService.getLiveSemiFinished(scope);
    res.status(200).json(result);
  }

  // Stock Movements Ledger (Read-only)
  static async listMovements(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const billId = typeof req.query.bill_id === 'string' ? req.query.bill_id : undefined;
    const movements = await InventoryService.listMovements(scope, billId);
    res.status(200).json(movements);
  }

  // Raw
  static async listRaw(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const items = redactItemPricingIfRestricted(
      req,
      await InventoryService.listItems(scope, 'raw')
    );
    res.status(200).json(applyPaginationHeaders(res, items, parseOptionalPagination(req)));
  }

  static async createRaw(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const item = await InventoryService.createItem(scope, 'raw', req.body as ItemInput);
    wsEvents.emit('dashboard.update', { companyId: scope.companyId });
    await AuditService.recordFromRequest(req, {
      action: 'CREATE',
      module: 'inventory',
      entityType: 'inventory_item',
      entityId: String(item.id ?? ''),
      newValues: item,
    });
    res.status(201).json(item);
  }

  static async updateRaw(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const id = req.params.id as string;
    const item = await InventoryService.updateItem(scope, 'raw', id, req.body as ItemInput);
    wsEvents.emit('dashboard.update', { companyId: scope.companyId });
    await AuditService.recordFromRequest(req, {
      action: 'UPDATE',
      module: 'inventory',
      entityType: 'inventory_item',
      entityId: id,
      newValues: req.body,
    });
    res.status(200).json(item);
  }

  static async deleteRaw(req: Request, res: Response): Promise<void> {
    const scope: TenantScope = { companyId: req.companyId! };
    const id = req.params.id as string;
    await InventoryService.deleteItem(scope, 'raw', id);
    wsEvents.emit('dashboard.update', { companyId: scope.companyId });
    await AuditService.recordFromRequest(req, {
      action: 'DELETE',
      module: 'inventory',
      entityType: 'inventory_item',
      entityId: id,
    });
    res.status(204).send();
  }
}
