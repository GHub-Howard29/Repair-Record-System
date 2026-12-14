import { describe, expect, it } from 'vitest'
import { DEFAULT_PART_CHARGES } from './repairOptions'
import { buildRepairRecord, copyRepairIdentityValues, getSerialNumberError, isCompletedRepairHistoryTarget, isRepairCompleted, toRepairFormValues, validateRepairCompletion, validateRepairForm } from './repairRules'

describe('製造號碼驗證', () => {
  it('接受 NIS- 加 12 碼英數字', () => {
    expect(getSerialNumberError('NIS-12AB34CD56EF')).toBeNull()
  })

  it('拒絕長度不足、空白與特殊字元', () => {
    expect(getSerialNumberError('NIS-12AB')).not.toBeNull()
    expect(getSerialNumberError('NIS-12AB 4CD56EF')).not.toBeNull()
    expect(getSerialNumberError('NIS-12AB-4CD56E')).not.toBeNull()
  })
})

describe('維修完成規則', () => {
  it('送回日期存在時判定為已完成', () => {
    expect(isRepairCompleted({ returnedDate: '2026-07-17' })).toBe(true)
    expect(isRepairCompleted({ returnedDate: '' })).toBe(false)
  })

  it('將不合法製造號碼列為表單錯誤', () => {
    const errors = validateRepairForm({
      receivedDate: '2026-07-17',
      returnLocation: '台北',
      serialNumber: 'NIS-123',
      customerName: '',
      shippedDate: '',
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
    })

    expect(errors).toHaveLength(1)
  })

  it('填寫送回日期時要求完整結案資料', () => {
    const errors = validateRepairCompletion({
      receivedDate: '2026-07-17',
      returnLocation: '台北',
      serialNumber: 'NIS-12AB34CD56EF',
      customerName: '',
      shippedDate: '',
      purchaseType: '',
      repairDate: '',
      faultCategory: '',
      faultPartsText: '',
      repairContent: '',
      note: '',
      includeNoteInPdf: false,
      returnedDate: '2026-07-20',
      inspectionFee: 0,
      shippingFee: 0,
      partChargeAmounts: {},
    })

    expect(errors).toEqual(['客戶姓名', '機器屬性', '維修日期', '故障分類', '維修內容或備註'])
  })

  it('未填送回日期時不套用結案資料限制', () => {
    expect(validateRepairCompletion({
      receivedDate: '2026-07-17',
      returnLocation: '台北',
      serialNumber: 'NIS-12AB34CD56EF',
      customerName: '',
      shippedDate: '',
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
    })).toEqual([])
  })
})

describe('故障零件預設收費', () => {
  it('只為指定零件設定預設金額', () => {
    expect(DEFAULT_PART_CHARGES).toEqual({
      水泵: 500,
      電源供應器: 400,
      燈盤: 1200,
      底部電路板: 500,
    })
  })

  it('勾選零件時預設金額可成為表單預覽及儲存金額，手動修改也會保留', () => {
    const values = {
      receivedDate: '2026-12-14', returnLocation: '台北', customerName: '',
      serialNumber: 'NIS-12AB34CD56EF', shippedDate: '', purchaseType: '',
      repairDate: '', faultCategory: '', faultPartsText: '水泵，電源供應器，連結桿',
      repairContent: '', note: '', includeNoteInPdf: false, returnedDate: '',
      inspectionFee: 0, shippingFee: 0,
      partChargeAmounts: { ...DEFAULT_PART_CHARGES, 連結桿: 0 },
    } satisfies Parameters<typeof buildRepairRecord>[0]
    const preview = buildRepairRecord(values)

    expect(preview.charges.map(({ label, amount }) => [label, amount])).toEqual([
      ['檢修測試費', 0], ['運費', 0], ['水泵', 500], ['電源供應器', 400], ['連結桿', 0],
    ])
    expect(buildRepairRecord({ ...values, partChargeAmounts: { ...values.partChargeAmounts, 水泵: 650 } })
      .charges.find((charge) => charge.label === '水泵')?.amount).toBe(650)
  })

  it('取消勾選後不會把已取消零件計入收費', () => {
    const values = {
      receivedDate: '2026-12-14', returnLocation: '台北', customerName: '',
      serialNumber: 'NIS-12AB34CD56EF', shippedDate: '', purchaseType: '',
      repairDate: '', faultCategory: '', faultPartsText: '水泵，燈盤',
      repairContent: '', note: '', includeNoteInPdf: false, returnedDate: '',
      inspectionFee: 0, shippingFee: 0,
      partChargeAmounts: { 水泵: 500, 燈盤: 1200 },
    } satisfies Parameters<typeof buildRepairRecord>[0]
    const unchecked = buildRepairRecord({ ...values, faultPartsText: '水泵' })

    expect(unchecked.charges.map(({ label }) => label)).toEqual(['檢修測試費', '運費', '水泵'])
    expect(unchecked.charges.reduce((total, charge) => total + charge.amount, 0)).toBe(500)
  })
})

describe('維修歷史檢視', () => {
  it('僅允許已完成工單成為歷史檢視目標', () => {
    expect(isCompletedRepairHistoryTarget({ returnedDate: '2026-07-07' })).toBe(true)
    expect(isCompletedRepairHistoryTarget({ returnedDate: '' })).toBe(false)
  })
})

describe('複製已完成維修紀錄', () => {
  it('僅複製回送地點、製造號碼、客戶姓名及出貨日期，其餘欄位恢復新工單預設值', () => {
    const completedRecord = buildRepairRecord({
      receivedDate: '2026-06-15', returnLocation: '忠孝店', customerName: '王小明', serialNumber: 'NIS-1124WHXA51S7',
      shippedDate: '2024-03-29', purchaseType: 'customer', repairDate: '2026-06-15', faultCategory: '人為因素',
      faultPartsText: '水泵', repairContent: '既有維修內容', note: '既有備註', includeNoteInPdf: true,
      returnedDate: '2026-06-20', inspectionFee: 500, shippingFee: 100, partChargeAmounts: { 水泵: 300 },
    })

    const copied = copyRepairIdentityValues(completedRecord, '2026-12-14')

    expect(copied).toEqual({
      receivedDate: '2026-12-14', returnLocation: '忠孝店', customerName: '王小明',
      serialNumber: 'NIS-1124WHXA51S7', shippedDate: '2024-03-29', purchaseType: '',
      repairDate: '', faultCategory: '', faultPartsText: '', repairContent: '', note: '',
      includeNoteInPdf: false, returnedDate: '', inspectionFee: 0, shippingFee: 0, partChargeAmounts: {},
    })
    expect(completedRecord.returnedDate).toBe('2026-06-20')
    expect(completedRecord.attachments).toEqual([])
  })
})

describe('零件欄位排序', () => {
  it('依核取方塊固定順序建立零件收費欄位', () => {
    const values = {
      receivedDate: '2026-07-17', returnLocation: '台北', customerName: '', serialNumber: 'NIS-12AB34CD56EF',
      shippedDate: '', purchaseType: '', repairDate: '', faultCategory: '', faultPartsText: '燈盤，水泵，電源供應器',
      repairContent: '', note: '', includeNoteInPdf: false, returnedDate: '', inspectionFee: 0, shippingFee: 0,
      partChargeAmounts: { 水泵: 100, 電源供應器: 200, 燈盤: 300 },
    } as const
    const repairRecord = buildRepairRecord(values)

    expect(repairRecord.faultParts).toEqual(['水泵', '電源供應器', '燈盤'])
    expect(repairRecord.charges.map(({ label }) => label)).toEqual(['檢修測試費', '運費', '水泵', '電源供應器', '燈盤'])
    expect(toRepairFormValues({ ...repairRecord, faultParts: ['燈盤', '水泵'] }).faultPartsText).toBe('水泵，燈盤')
  })
})
