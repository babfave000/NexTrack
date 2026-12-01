    // Version 10 - Scope durable outbox operations to the authenticated cloud user.
    this.version(10).stores({
      users: '++id, &email, createdAt',
      sessions: '++id, userId, token, expiresAt',
      organizations: '++id, name, ownerId, createdAt, updatedAt',
      userOrganizations: '++id, userId, organizationId, role, joinedAt',
      products: '++id, name, description, sku, brand, category, supplier, costPrice, salePrice, stock, minStock, userId, organizationId, createdAt, updatedAt',
      salesOrders: '++id, customer, date, status, paymentStatus, userId, organizationId',
      purchaseOrders: '++id, supplier, date, status, paymentStatus, userId, organizationId',
      invoices: '++id, relatedOrderId, type, date, userId, organizationId',
      inventoryHistory: '++id, productId, date, reason, userId, organizationId',
      categories: '++id, name, userId, organizationId',
      brands: '++id, name, userId, organizationId',
      suppliers: '++id, name, address, userId, organizationId, createdAt, updatedAt',
      userProfile: 'id, userId, organizationId, website, socialLinks, logoUrl',
      settings: '&key, value, userId, organizationId',
      changeLeft: '++id, orderId, customerName, status, createdAt, userId, organizationId',
      syncOperations: '++id, &operationId, actorUserId, businessId, status, enqueueSequence, createdAt',
    }).upgrade(async (trans) => {
      // Records created by an earlier preview without an owner cannot be
      // safely attributed to the current account. Preserve them for review.
      await trans.table('syncOperations').toCollection().modify((operation) => {
        if (!operation.actorUserId) {
          operation.actorUserId = '';
          operation.status = 'needs_review';
          operation.lastError = 'This queued operation predates account scoping and needs manual review.';
          operation.updatedAt = new Date();
        }
      });
    });
  }

  async ensureOpen() {
    if (!this.isOpen()) {
      await this.open();
    }
    return this;
  }
}

export const db = new NexTrackDB();