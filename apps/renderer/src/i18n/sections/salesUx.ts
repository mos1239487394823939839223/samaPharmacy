/** Arabic strings for the "salesUx" area. Merged into ar.salesUx (see ../ar.ts). */
export const salesUx = {
  // Empty cart — what to do first, in the words the counter uses.
  emptyTitle: 'امسح باركود العلبة أو اكتب اسم الدوا ثم Enter',
  emptyHint: 'الأصناف هتظهر هنا. لما تخلص اضغط F12 للدفع.',

  // Buttons whose key now shows as a badge instead of "(F8)" in the label.
  hold: 'تعليق',
  alternatives: 'البدائل',
  printLast: 'طباعة آخر فاتورة',
  clearSearch: 'مسح',

  // Per-line discount column, hidden until asked for.
  showDiscount: 'خصم على صنف',
  hideDiscount: 'إخفاء الخصم',

  // Line tools, tucked under the item name.
  editItem: 'تعديل الصنف',

  // Big confirmation after a sale.
  doneTitle: 'تم البيع ✓',
  doneInvoice: 'فاتورة رقم {serial}',
  doneChange: 'الباقي للعميل',
  doneCredit: 'على حساب: {customer}',
  doneNext: 'امسح الصنف التالي للعميل الجديد',
} as const;
