// Shared by the Playground and the npm schemas entry point. Preserve field order.
export const booking = {
  orderId: { type: 'string', description: 'booking, shipment, or order identifier', aliases: ['booking id', 'order #', 'shipment id'], required: true },
  customer: { type: 'string', description: 'customer or recipient name for the order or booking', aliases: ['recipient', 'client', 'customer name'], required: true },
  actionType: { type: 'enum', values: ['create', 'update', 'reschedule', 'reroute', 'cancel', 'expedite'], description: 'requested logistics or booking modification action', aliases: ['action'], required: true },
  destination: {
    type: 'object',
    description: 'delivery or destination address city and postal code',
    properties: {
      city: { type: 'string', description: 'destination city name' },
      postalCode: { type: 'string', description: 'destination ZIP or postal code', aliases: ['zip', 'postcode'] }
    }
  },
  scheduledDate: { type: 'date', description: 'scheduled delivery, pickup, or booking date', aliases: ['delivery date', 'date'] },
  priority: { type: 'boolean', description: 'whether priority or rush handling is requested', aliases: ['rush', 'urgent', 'expedited'] },
  items: {
    type: 'array',
    description: 'line items in the shipment or booking modification',
    items: {
      type: 'object',
      properties: {
        sku: { type: 'string', description: 'product SKU code' },
        itemName: { type: 'string', description: 'product or item name' },
        quantity: { type: 'number', description: 'item quantity' },
        action: { type: 'enum', values: ['add', 'remove', 'update', 'keep'], description: 'item-level modification action' }
      }
    }
  },
  specialInstructions: { type: 'string', description: 'special delivery, handling, or dock instructions', aliases: ['instructions', 'delivery notes'], nullable: true }
}

export const invoice = {
  vendor: { type: 'string', description: 'merchant, supplier, or vendor company name issuing the invoice or receipt', aliases: ['merchant', 'supplier', 'biller', 'from'], required: true },
  invoiceNumber: { type: 'string', description: 'unique invoice or receipt identifier or number', aliases: ['invoice id', 'invoice #', 'receipt number', 'inv'], required: true },
  currency: { type: 'enum', values: ['USD', 'EUR', 'GBP', 'CAD', 'JPY'], description: 'three-letter ISO currency code for monetary amounts' },
  subtotal: { type: 'money', description: 'pre-tax subtotal amount before tax or fees' },
  tax: { type: 'money', description: 'sales tax or VAT amount charged' },
  total: { type: 'money', description: 'final total amount due or paid', required: true },
  dueDate: { type: 'date', description: 'payment due date', aliases: ['due', 'pay by'] },
  paymentTerms: { type: 'string', description: 'payment terms such as Net 30, Net 15, or Due on receipt', aliases: ['terms'] },
  paid: { type: 'boolean', description: 'whether the invoice or receipt has already been paid or settled', aliases: ['is paid', 'settled'] },
  lineItems: {
    type: 'array',
    description: 'itemized billing line items',
    items: {
      type: 'object',
      properties: {
        description: { type: 'string', description: 'line item product or service description' },
        qty: { type: 'number', description: 'quantity of units' },
        unitPrice: { type: 'money', description: 'price per single unit' },
        lineTotal: { type: 'money', description: 'extended total price for this line item' }
      }
    }
  },
  notes: { type: 'string', description: 'additional open-ended billing or memo notes', nullable: true }
}

export const support = {
  customerName: { type: 'string', description: 'name of the customer or user reporting the issue', aliases: ['customer', 'reporter', 'user'], required: true },
  accountTier: { type: 'enum', values: ['free', 'starter', 'pro', 'enterprise'], description: 'subscription plan or account tier of the customer', aliases: ['tier', 'plan'] },
  severity: { type: 'enum', values: ['low', 'medium', 'high', 'critical'], description: 'incident or ticket severity level', aliases: ['priority', 'sev'], required: true },
  productArea: { type: 'string', description: 'affected product module, component, or feature area', aliases: ['area', 'component', 'module'], required: true },
  incidentId: { type: 'string', description: 'incident or ticket tracking identifier', aliases: ['ticket id', 'case id', 'incident #'] },
  affectedSystems: {
    type: 'array',
    description: 'list of impacted services, cloud regions, and error codes',
    items: {
      type: 'object',
      properties: {
        service: { type: 'string', description: 'service or microservice name' },
        region: { type: 'string', description: 'cloud region or datacenter' },
        errorCode: { type: 'string', description: 'HTTP status or application error code' }
      }
    }
  },
  workaroundAvailable: { type: 'boolean', description: 'whether a temporary workaround exists for the customer', aliases: ['has workaround'] },
  escalationNeeded: { type: 'boolean', description: 'whether the ticket needs escalation to engineering or on-call', aliases: ['escalate', 'needs escalation'] },
  summary: { type: 'string', description: 'concise open-vocabulary summary of the reported incident or request', nullable: true }
}
