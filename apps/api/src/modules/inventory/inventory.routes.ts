import { Router } from 'express';
import { InventoryController } from './inventory.controller.js';
import { requireAuth } from '../../middleware/auth.js';
import { requirePermission } from '../../middleware/requireRole.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

export const inventoryRouter = Router();

inventoryRouter.use(requireAuth);

// 1. Warehouses
inventoryRouter.get(
  '/warehouses',
  requirePermission(['warehouses.view', 'inventory.view'], 'any'),
  asyncHandler(InventoryController.listWarehouses)
);
inventoryRouter.post('/warehouses', requirePermission('warehouses.create'), asyncHandler(InventoryController.createWarehouse));
inventoryRouter.put('/warehouses/:id', requirePermission('warehouses.edit'), asyncHandler(InventoryController.updateWarehouse));
inventoryRouter.delete('/warehouses/:id', requirePermission('warehouses.delete'), asyncHandler(InventoryController.deleteWarehouse));

// 2. Meta (warehouse-summary)
inventoryRouter.get(
  '/meta/warehouse-summary',
  requirePermission(['warehouses.view', 'inventory.view'], 'any'),
  asyncHandler(InventoryController.getWarehouseSummary)
);
inventoryRouter.get(
  '/warehouse-summary',
  requirePermission(['warehouses.view', 'inventory.view'], 'any'),
  asyncHandler(InventoryController.getWarehouseSummary)
);

// 3. Stock Movements (Ledger)
inventoryRouter.get('/movements', requirePermission('inventory.view'), asyncHandler(InventoryController.listMovements));

// 4. Finished Inventory (Read and Metadata Update only)
inventoryRouter.get('/finished', requirePermission('inventory.view'), asyncHandler(InventoryController.listFinished));
inventoryRouter.put('/finished/:id', requirePermission('inventory.edit'), asyncHandler(InventoryController.updateFinished));

// 5. In-Progress / Semi-finished (Live derived rows only)
inventoryRouter.get('/semi-finished/live', requirePermission('inventory.view'), asyncHandler(InventoryController.getLiveSemiFinished));

// 6. Raw Materials Inventory
inventoryRouter.get('/raw', requirePermission('inventory.view'), asyncHandler(InventoryController.listRaw));
inventoryRouter.post('/raw', requirePermission('inventory.create'), asyncHandler(InventoryController.createRaw));
inventoryRouter.put('/raw/:id', requirePermission('inventory.edit'), asyncHandler(InventoryController.updateRaw));
inventoryRouter.delete('/raw/:id', requirePermission('inventory.delete'), asyncHandler(InventoryController.deleteRaw));
