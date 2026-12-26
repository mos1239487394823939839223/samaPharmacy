/** Arabic strings for the "employee" area. Merged into ar.employee (see ../ar.ts). */
export const employee = {
  // --- employee home (shown while the app is locked) ---
  homeTitle: 'أهلاً بيك',
  homeSubtitle: 'اختار الشغل اللي عايز تعمله',
  homeKeysHint: 'اضغط رقم الخانة، أو اتحرك بالأسهم واضغط Enter',
  tiles: {
    sale: { word: 'بيع', hint: 'زبون عايز يشتري' },
    return: { word: 'مرتجع', hint: 'زبون راجع بحاجة اشتراها' },
    receive: { word: 'استلام بضاعة', hint: 'وصلت بضاعة من المورد' },
    orders: { word: 'طلبيات الموردين', hint: 'اطلب الحاجات الناقصة من المورد' },
    shortages: { word: 'النواقص', hint: 'سجّل صنف خلص أو قرّب يخلص' },
  },
  quickTitle: 'شغل اليوم',

  // --- lock / unlock ---
  ownerLogin: 'دخول المدير',
  lock: 'قفل',
  lockTitle: 'رجوع لوضع الموظف',
  lockedBadge: 'وضع الموظف',
  blocked: 'الشاشة دي للمدير بس. اضغط «دخول المدير» الأول.',
  lockCancelled: 'لم يتم القفل: في شاشة فيها شغل لم يُحفظ.',
  unlocked: 'تم دخول المدير — كل الشاشات مفتوحة',
  lockedDone: 'تم القفل — رجعنا لوضع الموظف',

  // --- PIN dialog ---
  pinDialogTitle: 'دخول المدير',
  pinDialogHint: 'اكتب الرقم السري واضغط Enter',
  pinLabel: 'الرقم السري',
  pinWrong: 'الرقم السري غلط، حاول تاني',
  pinTooMany: 'محاولات كتير غلط. استنى {s} ثانية وحاول تاني',
  pinEnter: 'دخول',
  pinCancel: 'إلغاء (Esc)',

  // --- settings section ---
  settingsSection: 'وضع الموظف والرقم السري للمدير',
  settingsHint:
    'في وضع الموظف البرنامج يفتح على الشاشات اليومية بس (البيع، المرتجع، استلام البضاعة، الطلبيات، النواقص). باقي الشاشات تتفتح برقم المدير السري.',
  pinStatusSet: 'الرقم السري للمدير متسجل.',
  pinStatusNone: 'لسه مفيش رقم سري للمدير. لازم تعمل واحد قبل تشغيل وضع الموظف.',
  currentPin: 'الرقم السري الحالي',
  newPin: 'الرقم السري الجديد (٤ إلى ٨ أرقام)',
  confirmPin: 'اكتب الرقم السري الجديد تاني',
  savePin: 'حفظ الرقم السري',
  changePin: 'تغيير الرقم السري',
  pinSaved: 'تم حفظ الرقم السري',
  pinFormatError: 'الرقم السري لازم يكون من ٤ إلى ٨ أرقام',
  pinMismatch: 'الرقمين مش زي بعض',
  currentPinRequired: 'اكتب الرقم السري الحالي الأول',
  modeLabel: 'وضع الموظف',
  modeOn: 'شغّال — البرنامج يفتح مقفول على الشاشات اليومية',
  modeOff: 'مطفي — كل الشاشات ظاهرة للجميع',
  turnOn: 'تشغيل وضع الموظف',
  turnOff: 'إيقاف وضع الموظف',
  modeNeedsPin: 'اكتب الرقم السري الحالي فوق علشان تغيّر الوضع',
  modeTurnedOn: 'تم تشغيل وضع الموظف. اضغط «قفل» لما تسيب الجهاز.',
  modeTurnedOff: 'تم إيقاف وضع الموظف',
  shortcutHint: 'اختصار دخول المدير والقفل: Ctrl+Shift+L',
  failed: 'حصلت مشكلة، حاول تاني',
} as const;
