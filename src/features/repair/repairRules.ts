import type { RepairCharge, RepairFormValues, RepairRecord } from '../../types/repair'
import { isValidIsoDate } from '../warranty/warranty'
import { sortFaultPartsByOptionOrder } from './repairOptions'

const baseCharges: RepairCharge[] = [
  { id: 'inspection', label: '檢修測試費', amount: 0, kind: 'inspection' },
  { id: 'shipping', label: '運費', amount: 0, kind: 'shipping' },
]

export function isRepairCompleted(record: Pick<RepairRecord, 'returnedDate'>): boolean {
  return Boolean(record.returnedDate)
}

export function getRepairStatusLabel(record: Pick<RepairRecord, 'returnedDate'>): string {
  return isRepairCompleted(record) ? '已完成' : '維修中'
}

export function validateRepairForm(values: RepairFormValues): string[] {
  const errors: string[] = []

  if (!isValidIsoDate(values.receivedDate)) {
    errors.push('請填寫正確的收到日期。')
  }

  if (values.shippedDate && !isValidIsoDate(values.shippedDate)) {
    errors.push('請填寫正確的出貨日期。')
  }

  if (values.repairDate && !isValidIsoDate(values.repairDate)) {
    errors.push('請填寫正確的維修日期。')
  }

  if (values.returnedDate && !isValidIsoDate(values.returnedDate)) {
    errors.push('請填寫正確的送回日期。')
  }

  if (!values.returnLocation.trim()) {
    errors.push('請填寫回送地點。')
  }

  const serialNumberError = getSerialNumberError(values.serialNumber)

  if (serialNumberError) {
    errors.push(serialNumberError)
  }

  return errors
}

export function validateRepairCompletion(values: RepairFormValues): string[] {
  if (!values.returnedDate) {
    return []
  }

  const errors: string[] = []

  if (!values.customerName.trim()) {
    errors.push('客戶姓名')
  }

  if (!values.purchaseType) {
    errors.push('機器屬性')
  }

  if (!isValidIsoDate(values.repairDate)) {
    errors.push('維修日期')
  }

  if (!values.faultCategory.trim()) {
    errors.push('故障分類')
  }

  if (!values.repairContent.trim() && !values.note.trim()) {
    errors.push('維修內容或備註')
  }

  return errors
}

export function hasOpenRepairWithSerial(
  records: RepairRecord[],
  serialNumber: string,
  currentRecordId?: string,
): boolean {
  const normalizedSerial = serialNumber.trim().toLowerCase()

  return records.some(
    (record) =>
      record.id !== currentRecordId &&
      record.serialNumber.trim().toLowerCase() === normalizedSerial &&
      !isRepairCompleted(record),
  )
}

export function parseFaultParts(text: string): string[] {
  return text
    .split(/[,，\n]/)
    .map((part) => part.trim())
    .filter(Boolean)
}

export function toRepairFormValues(record?: RepairRecord): RepairFormValues {
  return {
    receivedDate: record?.receivedDate ?? getLocalToday(),
    returnLocation: record?.returnLocation ?? '',
    customerName: record?.customerName ?? '',
    serialNumber: record?.serialNumber ?? 'NIS-',
    shippedDate: record?.shippedDate ?? '',
    purchaseType: record?.purchaseType ?? '',
    repairDate: record?.repairDate ?? '',
    faultCategory: record?.faultCategory ?? '',
    faultPartsText: record ? sortFaultPartsByOptionOrder(record.faultParts).join('，') : '',
    repairContent: record?.repairContent ?? '',
    note: record?.note ?? '',
    includeNoteInPdf: record?.includeNoteInPdf ?? false,
    inspectionFee: record?.charges.find((charge) => charge.id === 'inspection')?.amount ?? 0,
    shippingFee: record?.charges.find((charge) => charge.id === 'shipping')?.amount ?? 0,
    partChargeAmounts:
      record?.charges
        .filter((charge) => charge.kind === 'part')
        .reduce<Record<string, number>>((amounts, charge) => {
          amounts[charge.label] = charge.amount
          return amounts
        }, {}) ?? {},
    returnedDate: record?.returnedDate ?? '',
  }
}

export function isCompletedRepairHistoryTarget(record: Pick<RepairRecord, 'returnedDate'>): boolean {
  return isRepairCompleted(record)
}

export function copyRepairIdentityValues(record: RepairRecord, receivedDate: string): RepairFormValues {
  return {
    receivedDate,
    returnLocation: record.returnLocation,
    customerName: record.customerName,
    serialNumber: record.serialNumber,
    shippedDate: record.shippedDate,
    purchaseType: '',
    repairDate: '',
    faultCategory: '',
    faultPartsText: '',
    repairContent: '',
    note: '',
    includeNoteInPdf: false,
    returnedDate: '',
    inspectionFee: 0,
    shippingFee: 0,
    partChargeAmounts: {},
  }
}

export function getSerialNumberError(serialNumber: string): string | null {
  if (!serialNumber.trim()) {
    return '請填寫製造號碼。'
  }

  if (!/^NIS-[A-Z0-9]{12}$/.test(serialNumber)) {
    return '製造號碼須為共 16 碼的「NIS-」加 12 碼英數字，NIS- 後不得有空格或特殊字元。'
  }

  return null
}

function getLocalToday(): string {
  const now = new Date()
  const timezoneOffset = now.getTimezoneOffset() * 60_000

  return new Date(now.getTime() - timezoneOffset).toISOString().slice(0, 10)
}

export function buildRepairRecord(
  values: RepairFormValues,
  existingRecord?: RepairRecord,
): RepairRecord {
  const now = new Date().toISOString()
  const faultParts = sortFaultPartsByOptionOrder(parseFaultParts(values.faultPartsText))
  const partCharges = faultParts.map<RepairCharge>((part) => {
    const existingCharge = existingRecord?.charges.find((charge) => charge.label === part)

    return {
      id: `part-${part}`,
      label: part,
      amount: Number(values.partChargeAmounts[part] ?? existingCharge?.amount ?? 0),
      kind: 'part',
    }
  })

  return {
    id: existingRecord?.id ?? crypto.randomUUID(),
    receivedDate: values.receivedDate,
    returnLocation: values.returnLocation.trim(),
    customerName: values.customerName.trim(),
    serialNumber: values.serialNumber.trim().toUpperCase(),
    shippedDate: values.shippedDate,
    purchaseType: values.purchaseType,
    repairDate: values.repairDate,
    faultCategory: values.faultCategory.trim(),
    faultParts,
    repairContent: values.repairContent.trim(),
    note: values.note.trim(),
    includeNoteInPdf: values.includeNoteInPdf ?? false,
    returnedDate: values.returnedDate,
    charges: [
      { ...baseCharges[0], amount: Number(values.inspectionFee) || 0 },
      { ...baseCharges[1], amount: Number(values.shippingFee) || 0 },
      ...partCharges,
    ],
    attachments: existingRecord?.attachments ?? [],
    textSyncStatus: 'pending',
    createdAt: existingRecord?.createdAt ?? now,
    updatedAt: now,
  }
}

export function sumCharges(charges: RepairCharge[]): number {
  return charges.reduce((total, charge) => total + charge.amount, 0)
}
