import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import './App.css'
import {
  clearStoredAuthUser,
  getStoredAuthUser,
  renderGoogleSignInButton,
  signInWithGoogle,
  type AuthUser,
} from './auth/googleAuth'
import { appConfig, isFirebaseConfigured, isGoogleAuthConfigured, isGoogleDriveConfigured } from './config/appConfig'
import { buildSyncPlan } from './features/sync/syncPlan'
import { getSyncEnvironment } from './features/sync/syncEnvironment'
import { processSyncQueue } from './features/sync/syncProcessor'
import { getCloudRecordsSafeToPersist, mergeCloudRecordsForDisplay } from './features/sync/syncRecordMerge'
import { createCoalescingSyncRunner, type CoalescingSyncRunner } from './features/sync/syncRunner'
import {
  discardAttachmentSync,
  enqueueAttachmentDeletionSync,
  enqueueAttachmentSync,
  enqueueRepairTextSync,
  loadSyncQueue,
  retryFailedSyncTasks,
  saveSyncQueue,
  summarizeSyncQueue,
  type SyncTask,
} from './features/sync/syncQueue'
import {
  buildRepairRecord,
  copyRepairIdentityValues,
  getSerialNumberError,
  isCompletedRepairHistoryTarget,
  getRepairStatusLabel,
  hasOpenRepairWithSerial,
  isRepairCompleted,
  parseFaultParts,
  sumCharges,
  toRepairFormValues,
  validateRepairCompletion,
  validateRepairForm,
} from './features/repair/repairRules'
import { buildChargeSummaryItems } from './features/repair/chargeSummary'
import {
  getDateInputDraft,
  promoteInitialValidDate,
  restoreInvalidDateInput,
  toStoredDateValue,
} from './features/repair/dateInput'
import {
  createAttachmentFromFile,
  getAttachmentLabel,
  getAttachmentSyncStatusLabel,
  MAX_ATTACHMENT_COUNT,
  relabelAttachments,
  validateAttachmentFile,
} from './features/attachment/attachmentRules'
import { runWithMinimumLock } from './features/attachment/attachmentDeleteLock'
import { ATTACHMENT_DESCRIPTIONS, DEFAULT_FAULT_CATEGORIES, DEFAULT_FAULT_PARTS, sortFaultPartsByOptionOrder } from './features/repair/repairOptions'
import { filterRepairRecords, hasRecordSearchFilters } from './features/search/recordSearch'
import { getPurchaseTypeLabel } from './features/repair/purchaseType'
import { getWarrantyStatus, isValidIsoDate } from './features/warranty/warranty'
import {
  isInstallPromptDismissed,
  isIosDevice,
  isPwaStandalone,
  PWA_INSTALL_DISMISS_STORAGE_KEY,
  PWA_INSTALL_INSTALLED_STORAGE_KEY,
  type BeforeInstallPromptEvent,
} from './features/pwa/installPrompt'
import { localAttachmentStorageService } from './services/attachmentStorageService'
import { googleDriveAttachmentService } from './services/googleDriveAttachmentService'
import { firestoreRepairRecordService, subscribeToRepairRecords } from './services/firestoreRepairRecordService'
import { localRepairRecordService } from './storage/repairRepository'
import type { PurchaseType, RepairAttachment, RepairFormValues, RepairRecord } from './types/repair'

const repairRecordService = isFirebaseConfigured() ? firestoreRepairRecordService : localRepairRecordService
const attachmentStorageService = isGoogleDriveConfigured() ? googleDriveAttachmentService : localAttachmentStorageService

function getSyncTaskStatusLabel(status: 'local' | 'pending' | 'syncing' | 'synced' | 'failed'): string {
  return {
    local: '保留在本機',
    pending: '等待同步',
    syncing: '同步中',
    synced: '已完成同步',
    failed: '同步失敗',
  }[status]
}

function getAttachmentPreviewUrl(attachment: RepairAttachment): string | undefined {
  if (attachment.previewUrl) {
    return attachment.previewUrl
  }

  return attachment.driveFileId ? `https://drive.google.com/thumbnail?id=${attachment.driveFileId}&sz=w1000` : undefined
}

function getHistoryChargeSummary(record: RepairRecord): string {
  const chargedItems = record.charges.filter((charge) => charge.amount !== 0).map((charge) => charge.label)

  return chargedItems.length > 0 ? chargedItems.join('、') : '無收費項目'
}

function isSameRepairForm(left: RepairFormValues, right: RepairFormValues): boolean {
  const normalizePartAmounts = (amounts: Record<string, number>) => Object.entries(amounts)
    .sort(([leftPart], [rightPart]) => leftPart.localeCompare(rightPart))

  return JSON.stringify({ ...left, partChargeAmounts: normalizePartAmounts(left.partChargeAmounts) })
    === JSON.stringify({ ...right, partChargeAmounts: normalizePartAmounts(right.partChargeAmounts) })
}

function DateField({
  value,
  disabled,
  onChange,
  fieldName,
  required = false,
  errorMessage,
}: {
  value: string
  disabled: boolean
  onChange: (value: string) => void
  fieldName: string
  required?: boolean
  errorMessage?: string
}) {
  const pickerRef = useRef<HTMLInputElement>(null)
  const valueBeforeEditingRef = useRef(value)
  const draft = value.replaceAll('-', '/')

  function restoreInvalidValue() {
    const restoredValue = restoreInvalidDateInput(value, valueBeforeEditingRef.current, required)

    if (restoredValue !== value) {
      onChange(restoredValue)
    }
  }

  function chooseDate() {
    const picker = pickerRef.current

    if (!picker) {
      return
    }

    if (typeof picker.showPicker === 'function') {
      picker.showPicker()
      return
    }

    picker.focus()
  }

  return (
    <>
    <div className="date-field" aria-label="日期輸入">
      <input
        className="date-text-input"
        type="text"
        inputMode="numeric"
        autoComplete="off"
        placeholder="YYYY/MM/DD"
        maxLength={10}
        value={draft}
        disabled={disabled}
        aria-label="日期，請輸入年份 4 碼、月份 2 碼、日期 2 碼"
        data-date-field={fieldName}
        data-date-required={required}
        onFocus={() => {
          valueBeforeEditingRef.current = value
        }}
        onChange={(event) => {
          const nextDraft = getDateInputDraft(event.target.value, draft, event.target.selectionStart)
          const nextValue = toStoredDateValue(nextDraft)

          valueBeforeEditingRef.current = promoteInitialValidDate(valueBeforeEditingRef.current, nextValue)
          onChange(nextValue)
        }}
        onBlur={restoreInvalidValue}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            onChange(valueBeforeEditingRef.current)
          }
        }}
      />
      <button type="button" className="date-picker-button" onClick={chooseDate} disabled={disabled} aria-label="選擇日期">
        📅
      </button>
      <input
        ref={pickerRef}
        className="date-picker-control"
        type="date"
        value={/^\d{4}-\d{2}-\d{2}$/.test(value) ? value : ''}
        disabled={disabled}
        tabIndex={-1}
        onChange={(event) => {
          onChange(event.target.value)
        }}
      />
    </div>
      {errorMessage ? <small className="date-input-error">{errorMessage}</small> : null}
    </>
  )
}

function App() {
  const historyRecordId = new URLSearchParams(window.location.search).get('historyRecord')
  const isHistoryViewer = Boolean(historyRecordId)
  const [installPromptEvent, setInstallPromptEvent] = useState<BeforeInstallPromptEvent | null>(null)
  const [showInstallPrompt, setShowInstallPrompt] = useState(() => {
    if (isHistoryViewer) {
      return false
    }

    const standaloneMedia = window.matchMedia('(display-mode: standalone)').matches
    const navigatorStandalone = (navigator as Navigator & { standalone?: boolean }).standalone

    return localStorage.getItem(PWA_INSTALL_INSTALLED_STORAGE_KEY) !== 'true'
      && !isPwaStandalone(standaloneMedia, navigatorStandalone)
      && !isInstallPromptDismissed(localStorage.getItem(PWA_INSTALL_DISMISS_STORAGE_KEY))
  })
  const [isIosInstall] = useState(() =>
    isIosDevice(navigator.userAgent, navigator.platform, navigator.maxTouchPoints),
  )
  const [user, setUser] = useState<AuthUser | null>(() => getStoredAuthUser())
  const [records, setRecords] = useState<RepairRecord[]>([])
  const [syncTasks, setSyncTasks] = useState<SyncTask[]>(() => loadSyncQueue())
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const selectedRecord = records.find((record) => record.id === selectedId)
  const [isLoadingRecords, setIsLoadingRecords] = useState(true)
  const historyRecord = historyRecordId ? records.find((record) => record.id === historyRecordId) : undefined
  const isValidHistoryView = Boolean(historyRecord && isCompletedRepairHistoryTarget(historyRecord))
  const historyChargeSummaryItems = historyRecord ? buildChargeSummaryItems(historyRecord.charges) : []
  const historyViewError = !isHistoryViewer
    ? ''
    : isLoadingRecords
      ? '正在載入已完成工單…'
      : !historyRecord
        ? '找不到這筆維修紀錄，或你沒有檢視權限。'
        : !isCompletedRepairHistoryTarget(historyRecord)
          ? '此連結僅提供已完成維修工單的唯讀檢視。'
          : ''
  const [form, setForm] = useState<RepairFormValues>(() => toRepairFormValues())
  const [draftAttachments, setDraftAttachments] = useState<RepairAttachment[]>([])
  const [dateNavigationError, setDateNavigationError] = useState<{ fieldName: string; message: string } | null>(null)
  const [attachmentDescription, setAttachmentDescription] = useState<(typeof ATTACHMENT_DESCRIPTIONS)[number]>('維修前')
  const [customAttachmentDescription, setCustomAttachmentDescription] = useState('')
  const [searchText, setSearchText] = useState('')
  const [startDateFilter, setStartDateFilter] = useState('')
  const [endDateFilter, setEndDateFilter] = useState('')
  const [faultPartFilter, setFaultPartFilter] = useState('')
  const [recordStatusFilter, setRecordStatusFilter] = useState<'active' | 'completed' | ''>('active')
  const [isStatusFilterExplicit, setIsStatusFilterExplicit] = useState(false)
  const [mobileView, setMobileView] = useState<'records' | 'editor' | 'details'>('records')
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false)
  const [isScrollToTopVisible, setIsScrollToTopVisible] = useState(() => window.scrollY > 0)
  const [isMutating, setIsMutating] = useState(false)
  const [isSyncing, setIsSyncing] = useState(false)
  const [message, setMessage] = useState(
    isGoogleAuthConfigured() ? '請先使用新增按鈕後開始作業。' : '尚未設定 Google Client ID，目前使用本機開發登入。',
  )
  const [attachmentMessage, setAttachmentMessage] = useState('可先加入照片，儲存維修單後會自動上傳。')
  const [syncMessage, setSyncMessage] = useState('同步清單會保留維修單與照片，連線恢復後會再次送出。')
  const [exportMessage, setExportMessage] = useState('可匯出單筆維修紀錄或全部資料；電腦以列印視窗另存 PDF，手機可選擇 PDF 預覽程式。')
  const [exportSelectionMode, setExportSelectionMode] = useState<'pdf' | null>(null)
  const [previewAttachment, setPreviewAttachment] = useState<RepairAttachment | null>(null)
  const [pendingExitAction, setPendingExitAction] = useState<'logout' | 'close' | null>(null)
  const [pendingSwitchTarget, setPendingSwitchTarget] = useState<RepairRecord | 'new' | null>(null)
  const [authMessage, setAuthMessage] = useState(
    isGoogleAuthConfigured() ? '正式 Google OAuth 已設定。' : '請在 .env 設定 VITE_GOOGLE_CLIENT_ID 啟用正式登入。',
  )
  const googleButtonRef = useRef<HTMLDivElement | null>(null)
  const mutationInProgressRef = useRef(false)
  const syncRunnerRef = useRef<CoalescingSyncRunner | null>(null)
  const suppressBeforeUnloadRef = useRef(false)
  const completed = selectedRecord ? isRepairCompleted(selectedRecord) : false
  const operationInProgress = isMutating
  const serialNumberError = getSerialNumberError(form.serialNumber)
  const formFaultParts = useMemo(
    () => sortFaultPartsByOptionOrder(parseFaultParts(form.faultPartsText)),
    [form.faultPartsText],
  )
  const attachmentList = selectedRecord ? selectedRecord.attachments : draftAttachments
  const chargeSummaryItems = selectedRecord ? buildChargeSummaryItems(selectedRecord.charges) : []
  const savedForm = useMemo(
    () => toRepairFormValues(selectedRecord),
    [selectedRecord],
  )
  const hasUnsavedChanges = draftAttachments.length > 0 || !isSameRepairForm(form, savedForm)

  if (!syncRunnerRef.current) {
    syncRunnerRef.current = createCoalescingSyncRunner({
      async runRound() {
        const tasksToSync = loadSyncQueue()
        const hasRunnableTasks = tasksToSync.some((task) => task.status === 'pending' || task.status === 'local')

        setSyncTasks(tasksToSync)

        if (!hasRunnableTasks) {
          if (tasksToSync.length === 0) {
            setSyncMessage('目前沒有待同步資料。')
          }
          return
        }

        const result = await processSyncQueue({
          environment: getSyncEnvironment(),
          repairRecordService,
          localRepairRecordService,
          attachmentStorageService,
          onProgress(nextRecords, nextTasks) {
            setRecords(nextRecords)
            setSyncTasks(nextTasks)
          },
        })

        setRecords(result.records)
        setSyncTasks(result.tasks)
        setSyncMessage(result.message)
      },
      hasTrailingWork: () => loadSyncQueue().some((task) => task.status === 'pending'),
      onRunningChange: setIsSyncing,
    })
  }
  const availableFaultParts = useMemo(
    () => Array.from(new Set([...DEFAULT_FAULT_PARTS, ...formFaultParts])),
    [formFaultParts],
  )
  const recordSearchFilters = useMemo(() => ({
    searchText,
    startDate: startDateFilter,
    endDate: endDateFilter,
    faultPart: faultPartFilter,
    status: recordStatusFilter,
    statusExplicit: isStatusFilterExplicit,
  } as const), [endDateFilter, faultPartFilter, isStatusFilterExplicit, recordStatusFilter, searchText, startDateFilter])
  const hasRecordSearch = hasRecordSearchFilters(recordSearchFilters)
  const serialHistory = useMemo(
    () => {
      const now = Date.now()

      return records
        .filter(
          (record) =>
            record.id !== selectedRecord?.id &&
            record.serialNumber.trim().toLowerCase() === form.serialNumber.trim().toLowerCase(),
        )
        .sort((left, right) => {
          const leftTime = left.returnedDate ? new Date(`${left.returnedDate}T00:00:00`).getTime() : Number.NaN
          const rightTime = right.returnedDate ? new Date(`${right.returnedDate}T00:00:00`).getTime() : Number.NaN
          const leftDistance = Number.isNaN(leftTime) ? Number.POSITIVE_INFINITY : Math.abs(leftTime - now)
          const rightDistance = Number.isNaN(rightTime) ? Number.POSITIVE_INFINITY : Math.abs(rightTime - now)

          return leftDistance - rightDistance || rightTime - leftTime
        })
    },
    [form.serialNumber, records, selectedRecord?.id],
  )

  const stats = useMemo(
    () => ({
      total: records.length,
      active: records.filter((record) => !isRepairCompleted(record)).length,
      completed: records.filter(isRepairCompleted).length,
      pendingSync: records.filter((record) => record.textSyncStatus !== 'synced').length,
    }),
    [records],
  )
  const syncSummary = useMemo(() => summarizeSyncQueue(syncTasks), [syncTasks])
  const syncPlan = useMemo(() => buildSyncPlan(syncTasks), [syncTasks])
  const filteredRecords = useMemo(
    () => filterRepairRecords(records, recordSearchFilters),
    [recordSearchFilters, records],
  )

  useEffect(() => {
    let ignore = false

    async function loadRecords() {
      if (!user) {
        setRecords([])
        setIsLoadingRecords(false)
        return
      }

      if (isHistoryViewer && (!isFirebaseConfigured() || user.provider !== 'google')) {
        setRecords([])
        setIsLoadingRecords(false)
        return
      }

      setIsLoadingRecords(true)
      try {
        const cloudRecords = await repairRecordService.list()
        if (isHistoryViewer) {
          const historyTarget = cloudRecords.find((record) => record.id === historyRecordId)
          if (!ignore && historyTarget && isCompletedRepairHistoryTarget(historyTarget)) {
            setRecords([historyTarget])
            setSelectedId(historyTarget.id)
            setForm(toRepairFormValues(historyTarget))
          }
          return
        }

        const localRecords = await localRepairRecordService.list()
        const recordsById = new Map(cloudRecords.map((record) => [record.id, record]))
        const queuedTasks = loadSyncQueue()

        localRecords.forEach((localRecord) => {
          const hasPendingTasks = queuedTasks.some((task) => task.recordId === localRecord.id)
          const cloudRecord = recordsById.get(localRecord.id)

          if (hasPendingTasks) {
            recordsById.set(localRecord.id, localRecord)
            return
          }

          if (cloudRecord) {
            const localAttachments = new Map(localRecord.attachments.map((attachment) => [attachment.id, attachment]))

            recordsById.set(localRecord.id, {
              ...cloudRecord,
              attachments: cloudRecord.attachments.map((attachment) => ({
                ...attachment,
                previewUrl: localAttachments.get(attachment.id)?.previewUrl ?? attachment.previewUrl,
              })),
            })
          }
        })
        const nextRecords = Array.from(recordsById.values())
        const nextTasks = saveSyncQueue(queuedTasks.filter((task) => recordsById.has(task.recordId)))

        await localRepairRecordService.replaceAll(nextRecords)

        if (!ignore) {
          setRecords(nextRecords)
          setSyncTasks(nextTasks)

          if (nextTasks.some((task) => task.status === 'pending' || task.status === 'local')) {
            void runSyncQueue()
          }
        }
      } catch (error) {
        if (!ignore) {
          if (isHistoryViewer) {
            setRecords([])
          } else {
            setRecords(await localRepairRecordService.list())
          }
          setMessage(error instanceof Error ? error.message : '資料載入失敗，請稍後再試。')
        }
      } finally {
        if (!ignore) {
          setIsLoadingRecords(false)
        }
      }
    }

    void loadRecords()

    return () => {
      ignore = true
    }
  }, [historyRecordId, isHistoryViewer, user])

  useEffect(() => {
    if (isHistoryViewer || !user || !isFirebaseConfigured()) {
      return
    }

    return subscribeToRepairRecords(
      (cloudRecords) => {
        const queuedTasks = loadSyncQueue()
        const selectedCloudRecord = cloudRecords.find((record) => record.id === selectedId)
        const selectedRecordHasPendingTasks = queuedTasks.some((task) => task.recordId === selectedId)

        if (selectedCloudRecord && !selectedRecordHasPendingTasks && !mutationInProgressRef.current) {
          setForm(toRepairFormValues(selectedCloudRecord))
        }

        setRecords((currentRecords) => {
          return mergeCloudRecordsForDisplay(cloudRecords, currentRecords, queuedTasks)
        })

        void localRepairRecordService.list().then((storedRecords) => {
          const safeCloudRecords = getCloudRecordsSafeToPersist(cloudRecords, storedRecords, loadSyncQueue())

          return Promise.all(safeCloudRecords.map((record) => localRepairRecordService.save(record)))
        })
      },
      (error) => setSyncMessage(`即時同步失敗：${error.message}`),
    )
  }, [isHistoryViewer, selectedId, user])

  useEffect(() => {
    if (isHistoryViewer) {
      return
    }

    const standaloneMedia = window.matchMedia('(display-mode: standalone)')
    const navigatorStandalone = (navigator as Navigator & { standalone?: boolean }).standalone
    const dismissed = isInstallPromptDismissed(localStorage.getItem(PWA_INSTALL_DISMISS_STORAGE_KEY))
    const installed = localStorage.getItem(PWA_INSTALL_INSTALLED_STORAGE_KEY) === 'true'
    if (installed || isPwaStandalone(standaloneMedia.matches, navigatorStandalone) || dismissed) {
      return
    }

    const captureInstallPrompt = (event: Event) => {
      event.preventDefault()
      setInstallPromptEvent(event as BeforeInstallPromptEvent)
      setShowInstallPrompt(true)
    }
    const hideInstalledPrompt = () => {
      localStorage.setItem(PWA_INSTALL_INSTALLED_STORAGE_KEY, 'true')
      setInstallPromptEvent(null)
      setShowInstallPrompt(false)
    }
    const updateStandaloneMode = (event: MediaQueryListEvent) => {
      if (event.matches) {
        hideInstalledPrompt()
      }
    }

    window.addEventListener('beforeinstallprompt', captureInstallPrompt)
    window.addEventListener('appinstalled', hideInstalledPrompt)
    standaloneMedia.addEventListener('change', updateStandaloneMode)

    return () => {
      window.removeEventListener('beforeinstallprompt', captureInstallPrompt)
      window.removeEventListener('appinstalled', hideInstalledPrompt)
      standaloneMedia.removeEventListener('change', updateStandaloneMode)
    }
  }, [isHistoryViewer])

  useEffect(() => {
    const updateScrollToTopVisibility = () => setIsScrollToTopVisible(window.scrollY > 0)

    window.addEventListener('scroll', updateScrollToTopVisibility, { passive: true })

    return () => window.removeEventListener('scroll', updateScrollToTopVisibility)
  }, [])

  useEffect(() => {
    if (isHistoryViewer) {
      return
    }

    const retryWhenOnline = () => {
      if (loadSyncQueue().length > 0) {
        void runSyncQueue()
      }
    }

    window.addEventListener('online', retryWhenOnline)

    return () => window.removeEventListener('online', retryWhenOnline)
  }, [isHistoryViewer])

  useEffect(() => {
    if (user || !isGoogleAuthConfigured() || !googleButtonRef.current) {
      return
    }

    void renderGoogleSignInButton(
      appConfig.googleClientId,
      googleButtonRef.current,
      (signedInUser) => {
        setUser(signedInUser)
        setMessage('登入成功，可以開始建立維修紀錄。')
        setAuthMessage('Google 登入成功。')
      },
      setAuthMessage,
    )
  }, [user])

  useEffect(() => {
    if (!hasUnsavedChanges) {
      return
    }

    function warnBeforeClosing(event: BeforeUnloadEvent) {
      if (suppressBeforeUnloadRef.current) {
        return
      }

      event.preventDefault()
      event.returnValue = ''
    }

    window.addEventListener('beforeunload', warnBeforeClosing)

    return () => window.removeEventListener('beforeunload', warnBeforeClosing)
  }, [hasUnsavedChanges])

  function startNewRecord() {
    setMobileView('editor')
    setSelectedId(null)
    setForm(toRepairFormValues())
    setMessage('請先完成收到日期、回送地點、製造號碼等欄位後，即時儲存，如未儲存時執行其他動作，將移失尚未儲存資料。')
    setDraftAttachments([])
    setAttachmentMessage('可先加入照片，儲存維修單後會自動上傳。')
    setExportSelectionMode(null)
    setPreviewAttachment(null)
  }

  function requestNewRecord() {
    setIsMobileMenuOpen(false)

    if (hasUnsavedChanges) {
      setPendingSwitchTarget('new')
      return
    }

    startNewRecord()
  }

  function openCompletedRecord(record: RepairRecord) {
    if (!isCompletedRepairHistoryTarget(record)) {
      return
    }

    const url = new URL(window.location.href)
    url.searchParams.set('historyRecord', record.id)
    window.open(url.toString(), '_blank', 'noopener,noreferrer')
  }

  function copyCompletedRecord(record: RepairRecord) {
    if (!isRepairCompleted(record)) {
      setMessage('僅能複製已完成的維修紀錄。')
      return
    }

    if (hasUnsavedChanges) {
      setMessage('請先儲存或放棄目前表單的未儲存內容，再複製歷史工單。')
      return
    }

    setMobileView('editor')
    setSelectedId(null)
    setForm(copyRepairIdentityValues(record, toRepairFormValues().receivedDate))
    setDraftAttachments([])
    setMessage('已複製回送地點、製造號碼、客戶姓名及出貨日期；請填寫本次維修資料後儲存。')
    setAttachmentMessage('可先加入本次維修照片；不會複製歷史工單附件。')
    setExportSelectionMode(null)
    setPreviewAttachment(null)
    setDateNavigationError(null)
  }

  function editRecord(record: RepairRecord) {
    setMobileView('editor')
    setSelectedId(record.id)
    setForm(toRepairFormValues(record))
    setDraftAttachments([])
    setMessage(isRepairCompleted(record) ? '此案件已完成，依規則只能檢視。' : '正在編輯維修中案件。')
    setAttachmentMessage(
      isRepairCompleted(record) ? '此案件已完成，附件已鎖定。' : '可新增、更換或刪除最多六張圖片附件。',
    )
    setPreviewAttachment(null)
    setExportSelectionMode(null)
  }

  function requestEditRecord(record: RepairRecord) {
    if (record.id === selectedId) {
      setMobileView('editor')
      return
    }

    if (hasUnsavedChanges) {
      setPendingSwitchTarget(record)
      return
    }

    editRecord(record)
  }

  function updateForm<K extends keyof RepairFormValues>(key: K, value: RepairFormValues[K]) {
    setForm((current) => ({ ...current, [key]: value }))
  }

  async function toggleIncludeNoteInPdf(includeNoteInPdf: boolean) {
    const nextForm = { ...form, includeNoteInPdf }
    const hasValidReturnedDate = Boolean(nextForm.returnedDate) && isValidIsoDate(nextForm.returnedDate)

    if (hasValidReturnedDate && !window.confirm('此維修單已填寫送回日期。儲存後其他維修內容將維持鎖定且無法修改。確定要儲存嗎？')) {
      return
    }

    setForm(nextForm)

    if (!selectedRecord) {
      await runMutation(
        async () => {
          await saveRecordOperation(nextForm)
        },
        () => setMessage('目前正在處理上一個操作，請稍候。'),
      )
      return
    }

    await runMutation(async () => {
      const latestRecord = (await localRepairRecordService.list()).find((record) => record.id === selectedRecord.id) ?? selectedRecord
      await persistRecord({
        ...latestRecord,
        includeNoteInPdf,
        updatedAt: new Date().toISOString(),
      }, [], [], [], true)
    }, () => setMessage('目前正在處理上一個操作，請稍候。'))
  }

  function selectRecordStatus(status: 'active' | 'completed') {
    setRecordStatusFilter((current) => (isStatusFilterExplicit && current === status ? '' : status))
    setIsStatusFilterExplicit(true)
  }

  function updatePartCharge(part: string, amount: number) {
    setForm((current) => ({
      ...current,
      partChargeAmounts: {
        ...current.partChargeAmounts,
        [part]: amount,
      },
    }))
  }

  function toggleFaultPart(part: string) {
    const nextParts = formFaultParts.includes(part)
      ? formFaultParts.filter((item) => item !== part)
      : [...formFaultParts, part]
    updateForm('faultPartsText', sortFaultPartsByOptionOrder(nextParts).join('，'))
  }

  function getAttachmentDescription(): string {
    return attachmentDescription === '其他' ? customAttachmentDescription.trim() || '其他' : attachmentDescription
  }

  function moveToNextFormField(event: ReactKeyboardEvent<HTMLFormElement>) {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.target instanceof HTMLTextAreaElement) {
      return
    }

    const fields = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('input, select')).filter((field) => {
      if (field.hasAttribute('disabled') || field.matches('.date-picker-control')) {
        return false
      }

      return !(field instanceof HTMLInputElement && ['checkbox', 'radio', 'file', 'hidden'].includes(field.type))
    })
    const currentIndex = fields.indexOf(event.target as HTMLElement)

    if (currentIndex < 0) {
      return
    }

    if (event.target instanceof HTMLInputElement && event.target.matches('.date-text-input')) {
      const dateValue = event.target.value.replaceAll('/', '-')
      const isRequired = event.target.dataset.dateRequired === 'true'

      if ((isRequired && !dateValue) || (dateValue && !isValidIsoDate(dateValue))) {
        event.preventDefault()
        setDateNavigationError({
          fieldName: event.target.dataset.dateField ?? '',
          message: '日期格式不正確，請輸入 YYYY/MM/DD 的有效日期後再按 Enter。',
        })
        return
      }
    }

    event.preventDefault()
    setDateNavigationError(null)
    fields[currentIndex + 1]?.focus()
  }

  async function runMutation(action: () => Promise<void>, onBusy: () => void) {
    if (mutationInProgressRef.current) {
      onBusy()
      return
    }

    mutationInProgressRef.current = true
    setIsMutating(true)

    try {
      await action()
    } finally {
      mutationInProgressRef.current = false
      setIsMutating(false)
    }
  }

  async function saveRecord() {
    await runMutation(async () => {
      await saveRecordOperation()
    }, () => setMessage('目前正在處理上一個操作，請稍候。'))
  }

  async function saveRecordOperation(values: RepairFormValues = form): Promise<boolean> {
    if (selectedRecord && isRepairCompleted(selectedRecord)) {
      setMessage('已完成案件不可修改，請建立新紀錄補充說明。')
      return false
    }

    const errors = validateRepairForm(values)
    const completionErrors = validateRepairCompletion(values)

    if (errors.length > 0 || completionErrors.length > 0) {
      setMessage(
        completionErrors.length > 0
          ? `送回日期已填寫，請補足結案資料後再儲存：${[...errors, ...completionErrors].join(' ')}`
          : `請完成必填欄位後再儲存：${errors.join(' ')}`,
      )
      return false
    }

    if (hasOpenRepairWithSerial(records, values.serialNumber, selectedRecord?.id)) {
      setMessage('此製造號碼已有尚未完成的維修紀錄，請從左側列表前往編輯。')
      return false
    }

    const latestSelectedRecord = selectedRecord
      ? (await localRepairRecordService.list()).find((record) => record.id === selectedRecord.id) ?? selectedRecord
      : undefined
    const builtRecord = buildRepairRecord(values, latestSelectedRecord)
    const nextRecord = {
      ...builtRecord,
      attachments: latestSelectedRecord ? relabelAttachments(latestSelectedRecord.attachments) : draftAttachments,
    }
    try {
      await persistRecord(nextRecord, draftAttachments.map((attachment) => attachment.id))
      setDraftAttachments([])
      setAttachmentMessage(
        nextRecord.returnedDate
          ? '此案件已完成，附件已鎖定。'
          : '可新增、更換或刪除最多六張圖片附件。',
      )

      if (nextRecord.returnedDate) {
        setRecordStatusFilter('completed')
        setIsStatusFilterExplicit(true)
        setMessage('案件已完成並儲存，已切換至已完成清單。')
      }
      return true
    } catch (error) {
      setMessage(error instanceof Error ? `儲存失敗：${error.message}` : '儲存失敗，請稍後再試。')
      return false
    }
  }

  async function addAttachment(files: FileList | null) {
    await runMutation(
      () => addAttachmentOperation(files),
      () => setAttachmentMessage('目前正在處理上一個附件，請稍候。'),
    )
  }

  async function addAttachmentOperation(files: FileList | null) {
    if (!files?.[0]) {
      return
    }

    if (selectedRecord && isRepairCompleted(selectedRecord)) {
      setAttachmentMessage('已完成案件不可異動附件。')
      return
    }

    const file = files[0]
    const validationError = validateAttachmentFile(file, attachmentList)

    if (validationError) {
      setAttachmentMessage(validationError)
      return
    }

    try {
      const attachment = await createAttachmentFromFile(file, getAttachmentDescription(), attachmentList.length)

      if (!selectedRecord) {
        setDraftAttachments((attachments) => [...attachments, attachment])
        setAttachmentMessage('照片已加入維修單草稿；儲存後會自動上傳。')
        return
      }

      const latestRecord = (await localRepairRecordService.list()).find((record) => record.id === selectedRecord.id) ?? selectedRecord
      const nextRecord = {
        ...latestRecord,
        attachments: [...latestRecord.attachments, attachment],
        updatedAt: new Date().toISOString(),
      }

      await persistRecord(nextRecord, [attachment.id])
      setAttachmentMessage(attachment.compressed ? '已自動壓縮照片，以符合系統限制。' : '附件已加入待同步清單。')
    } catch (error) {
      setAttachmentMessage(error instanceof Error ? error.message : '附件處理失敗。')
    }
  }

  async function replaceAttachment(attachmentId: string, files: FileList | null) {
    await runMutation(
      () => replaceAttachmentOperation(attachmentId, files),
      () => setAttachmentMessage('目前正在處理上一個附件，請稍候。'),
    )
  }

  async function replaceAttachmentOperation(attachmentId: string, files: FileList | null) {
    if (!files?.[0]) {
      return
    }

    if (selectedRecord && isRepairCompleted(selectedRecord)) {
      setAttachmentMessage('已完成案件不可異動附件。')
      return
    }

    const file = files[0]
    const validationError = validateAttachmentFile(file, attachmentList, true)

    if (validationError) {
      setAttachmentMessage(validationError)
      return
    }

    try {
      const attachmentIndex = attachmentList.findIndex((attachment) => attachment.id === attachmentId)
      const attachment = await createAttachmentFromFile(file, getAttachmentDescription(), attachmentIndex)

      if (!selectedRecord) {
        setDraftAttachments((attachments) =>
          attachments.map((current) => (current.id === attachmentId ? { ...attachment, id: attachmentId } : current)),
        )
        setPreviewAttachment(null)
        setAttachmentMessage('草稿照片已更換，儲存後會自動上傳。')
        return
      }

      const latestRecord = (await localRepairRecordService.list()).find((record) => record.id === selectedRecord.id) ?? selectedRecord
      const replacedAttachment = latestRecord.attachments.find((current) => current.id === attachmentId)

      if (!replacedAttachment) {
        return
      }

      const nextRecord = {
        ...latestRecord,
        attachments: latestRecord.attachments.map((current) =>
          current.id === attachmentId ? { ...attachment, id: attachmentId } : current,
        ),
        updatedAt: new Date().toISOString(),
      }

      await persistRecord(nextRecord, [attachmentId], [replacedAttachment])
      setPreviewAttachment(null)
      setAttachmentMessage(
        replacedAttachment.driveFileId
          ? '照片已更換，正在同步上傳新照片並刪除舊有雲端照片。'
          : '照片已更換，正在同步上傳。',
      )
    } catch (error) {
      setAttachmentMessage(error instanceof Error ? error.message : '附件處理失敗。')
    }
  }

  async function removeAttachment(attachmentId: string) {
    await runMutation(
      () => runWithMinimumLock(() => removeAttachmentOperation(attachmentId)),
      () => setAttachmentMessage('目前正在處理上一個附件，請稍候。'),
    )
  }

  async function removeAttachmentOperation(attachmentId: string) {
    if (selectedRecord && isRepairCompleted(selectedRecord)) {
      setAttachmentMessage('已完成案件不可刪除附件。')
      return
    }

    if (!selectedRecord) {
      setDraftAttachments((attachments) => attachments.filter((attachment) => attachment.id !== attachmentId))
      setPreviewAttachment(null)
      setAttachmentMessage('草稿照片已刪除。')
      return
    }

    const latestRecord = (await localRepairRecordService.list()).find((record) => record.id === selectedRecord.id) ?? selectedRecord
    const attachment = latestRecord.attachments.find((item) => item.id === attachmentId)

    if (!attachment) {
      return
    }

    try {
      const nextRecord = {
        ...latestRecord,
        attachments: latestRecord.attachments.filter((item) => item.id !== attachmentId),
        updatedAt: new Date().toISOString(),
      }

      await persistRecord(nextRecord, [], [attachment], [attachmentId])
      setPreviewAttachment(null)
      setAttachmentMessage(attachment.driveFileId ? '照片已刪除，正在同步移除雲端照片。' : '照片已刪除。')
    } catch (error) {
      setAttachmentMessage(error instanceof Error ? error.message : '附件刪除失敗。')
    }
  }

  async function persistRecord(
    record: RepairRecord,
    attachmentIds: string[] = [],
    attachmentsToDelete: RepairAttachment[] = [],
    attachmentIdsToDiscard: string[] = [],
    preserveForm = false,
  ) {
    const nextRecords = await localRepairRecordService.save(record)
    const nextTextTasks = enqueueRepairTextSync(loadSyncQueue(), record)
    const nextAttachmentTasks = attachmentIds.reduce(
      (tasks, attachmentId) => {
        const attachment = record.attachments.find((item) => item.id === attachmentId)

        return attachment ? enqueueAttachmentSync(tasks, record.id, attachment) : tasks
      },
      nextTextTasks,
    )
    const tasksWithoutDiscardedAttachments = attachmentIdsToDiscard.reduce(
      (tasks, attachmentId) => discardAttachmentSync(tasks, record.id, attachmentId),
      nextAttachmentTasks,
    )
    const nextTasks = attachmentsToDelete.reduce(
      (tasks, attachment) => enqueueAttachmentDeletionSync(
        tasks,
        record.id,
        attachment,
      ),
      tasksWithoutDiscardedAttachments,
    )

    setRecords(nextRecords)
    setSyncTasks(nextTasks)
    if (!preserveForm) {
      setSelectedId(record.id)
      setForm(toRepairFormValues(record))
    }
    setMessage('已儲存到本機，正在背景同步雲端，可繼續操作。')
    void runSyncQueue()
  }

  async function runSyncQueue(retryFailed = false) {
    if (retryFailed) {
      retryFailedSyncTasks()
    }

    await syncRunnerRef.current?.request()
  }

  async function exportRecordPdf(record: RepairRecord) {
    try {
      setExportMessage('正在準備 PDF，請稍候。')
      const { browserExportService } = await import('./services/exportService')
      const currentFormRecord = selectedRecord?.id === record.id
        ? { ...record, note: form.note, includeNoteInPdf: form.includeNoteInPdf }
        : record
      await browserExportService.exportRecordPdf(currentFormRecord)
      setExportMessage('PDF 已產生；電腦可於列印視窗另存，手機可選擇 PDF 預覽程式。檔名會自動帶入送回日期與客戶名稱。')
    } catch (error) {
      setExportMessage(error instanceof Error ? error.message : 'PDF 匯出失敗。')
    }
  }

  function exportSelectedRecordPdf() {
    if (selectedRecord) {
      void exportRecordPdf(selectedRecord)
      return
    }

    if (window.matchMedia('(max-width: 720px)').matches) {
      setExportSelectionMode((mode) => {
        const nextMode = mode === 'pdf' ? null : 'pdf'
        setExportMessage(nextMode ? '請點選上方要匯出 PDF 的維修單。' : '已取消選擇匯出維修單。')
        return nextMode
      })
      return
    }

    setExportMessage('請先選擇一筆維修紀錄。')
  }

  async function exportAllRecordsExcel() {
    if (filteredRecords.length === 0) {
      setExportMessage('目前搜尋條件沒有可匯出的維修紀錄。')
      return
    }

    try {
      const { browserExportService } = await import('./services/exportService')
      const result = await browserExportService.exportRecordsExcel(filteredRecords)
      setExportMessage(
        result === 'saved'
          ? '已選擇儲存位置並匯出 .xlsx。'
          : result === 'cancelled'
            ? '已取消匯出 .xlsx。'
            : '此瀏覽器不支援選擇儲存位置，已下載 .xlsx。',
      )
    } catch (error) {
      setExportMessage(error instanceof Error ? error.message : 'Excel 匯出失敗。')
    }
  }

  async function handleLogin() {
    try {
      setAuthMessage('正在啟動 Google 登入...')
      const signedInUser = await signInWithGoogle(appConfig.googleClientId)
      setUser(signedInUser)
      setMessage('登入成功，可以開始建立維修紀錄。')
      setAuthMessage(isGoogleAuthConfigured() ? 'Google 登入成功。' : '本機開發登入成功。')
    } catch (error) {
      setAuthMessage(error instanceof Error ? error.message : 'Google 登入失敗。')
    }
  }

  async function installPwa() {
    if (!installPromptEvent) {
      return
    }

    await installPromptEvent.prompt()
    const choice = await installPromptEvent.userChoice

    setInstallPromptEvent(null)

    if (choice.outcome === 'accepted') {
      localStorage.setItem(PWA_INSTALL_INSTALLED_STORAGE_KEY, 'true')
      setShowInstallPrompt(false)
    }
  }

  function dismissInstallPrompt() {
    localStorage.setItem(PWA_INSTALL_DISMISS_STORAGE_KEY, String(Date.now()))
    setShowInstallPrompt(false)
  }

  function completeLogout() {
    clearStoredAuthUser()
    setUser(null)
    setAuthMessage(
      isGoogleAuthConfigured() ? '已登出，請重新使用 Google 登入。' : '已登出，本機開發模式可再次登入。',
    )
  }

  function requestExit(action: 'logout' | 'close') {
    setIsMobileMenuOpen(false)

    if (!hasUnsavedChanges) {
      if (action === 'logout') {
        completeLogout()
      } else {
        completeCloseApp()
      }
      return
    }

    setPendingExitAction(action)
  }

  function completeCloseApp() {
    suppressBeforeUnloadRef.current = true
    window.close()
    window.setTimeout(() => {
      suppressBeforeUnloadRef.current = false
      setMessage('若 APP 視窗未自動關閉，請使用視窗右上角的關閉按鈕。')
    }, 300)
  }

  async function confirmExit(saveBeforeExit: boolean) {
    const action = pendingExitAction

    if (!action) {
      return
    }

    if (saveBeforeExit) {
      let saved = false
      await runMutation(async () => {
        saved = await saveRecordOperation()
      }, () => setMessage('目前正在處理上一個操作，請稍候。'))

      if (!saved) {
        setPendingExitAction(null)
        return
      }

      await runSyncQueue()
    }

    setPendingExitAction(null)

    if (action === 'logout') {
      completeLogout()
      return
    }

    completeCloseApp()
  }

  async function confirmSwitch(saveBeforeSwitch: boolean) {
    const target = pendingSwitchTarget

    if (!target) {
      return
    }

    if (saveBeforeSwitch) {
      let saved = false
      await runMutation(async () => {
        saved = await saveRecordOperation()
      }, () => setMessage('目前正在處理上一個操作，請稍候。'))

      if (!saved) {
        setPendingSwitchTarget(null)
        return
      }
    }

    setPendingSwitchTarget(null)

    if (target === 'new') {
      startNewRecord()
      return
    }

    editRecord(target)
  }

  if (!user) {
    return (
      <main className="login-shell">
        <section className="login-panel">
          <p className="eyebrow">Repair Record System</p>
          <h1>{isHistoryViewer ? '維修紀錄唯讀檢視' : '開心農場維修紀錄系統'}</h1>
          <p className="auth-hint">{isHistoryViewer ? '請使用具備 Firestore 讀取權限的 Google 帳號登入。' : authMessage}</p>
          {isHistoryViewer && !isFirebaseConfigured() ? (
            <p className="auth-hint">此檢視頁未啟用 Firebase / Google 登入，因此無法讀取工單。</p>
          ) : isGoogleAuthConfigured() ? (
            <div className="google-button-wrap" ref={googleButtonRef} />
          ) : isHistoryViewer ? (
            <p className="auth-hint">此檢視頁未啟用 Firebase / Google 登入，因此無法讀取工單。</p>
          ) : (
            <button type="button" className="primary-action" onClick={handleLogin}>
              使用本機開發登入
            </button>
          )}
        </section>
      </main>
    )
  }

  return (
    <main className={isHistoryViewer ? 'app-shell history-viewer-shell' : 'app-shell'}>
      <header className="app-header">
        {!isHistoryViewer && <button
          type="button"
          className="menu-action"
          aria-label="開啟功能選單"
          onClick={() => setIsMobileMenuOpen(true)}
        >
          ☰
        </button>}
        <div className="header-title">
          <h1>{isHistoryViewer ? '維修紀錄唯讀檢視' : '維修紀錄工作台'}</h1>
          {isLoadingRecords ? <span className="loading-status">載入中</span> : null}
        </div>
        <div className="header-actions">
          {!isHistoryViewer && <div className="desktop-account-actions">
            {user.picture ? <img className="avatar" src={user.picture} alt="" /> : null}
            <button type="button" className="ghost-action" onClick={() => requestExit('logout')}>
              登出
            </button>
            <button type="button" className="ghost-action close-app-action" onClick={() => requestExit('close')}>
              <span aria-hidden="true">×</span> 關閉 APP
            </button>
          </div>}
          {!isHistoryViewer && <button type="button" className="ghost-action mobile-close-app-action" onClick={() => requestExit('close')}>
            <span aria-hidden="true">×</span> 關閉 APP
          </button>}
        </div>
      </header>

      {!isHistoryViewer && showInstallPrompt ? (
        <div className="pwa-install-overlay">
          <button
            type="button"
            className="pwa-install-backdrop"
            aria-label="關閉安裝提示"
            onClick={dismissInstallPrompt}
          />
          <section
            className="pwa-install-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="pwa-install-title"
          >
            <button
              type="button"
              className="pwa-install-close"
              aria-label="關閉安裝提示"
              onClick={dismissInstallPrompt}
            >
              ×
            </button>
            <div className="pwa-install-heading">
              <img src={`${import.meta.env.BASE_URL}pwa-icon-192.png`} alt="" />
              <div className="pwa-install-copy">
                <h2 id="pwa-install-title">安裝維修紀錄 APP</h2>
                <p>
                  {installPromptEvent
                    ? '安裝後可從手機主畫面直接開啟，使用方式如同一般 APP。'
                    : isIosInstall
                      ? '請在 Safari 點擊分享按鈕，再選擇「加入主畫面」。'
                      : '請開啟瀏覽器功能選單，選擇「安裝應用程式」或「加入主畫面」。'}
                </p>
              </div>
            </div>
            <div className="pwa-install-actions">
              {installPromptEvent ? (
                <button type="button" className="primary-action" onClick={() => void installPwa()}>
                  安裝維修紀錄 APP
                </button>
              ) : null}
              <button type="button" className="pwa-install-later" onClick={dismissInstallPrompt}>
                稍後提醒
              </button>
            </div>
          </section>
        </div>
      ) : null}

      {!isHistoryViewer && isMobileMenuOpen ? <button type="button" className="mobile-menu-backdrop" aria-label="關閉功能選單" onClick={() => setIsMobileMenuOpen(false)} /> : null}
      {!isHistoryViewer && <nav className={isMobileMenuOpen ? 'mobile-menu open' : 'mobile-menu'} aria-label="功能選單">
        <div className="mobile-menu-heading">功能選單</div>
        <button type="button" onClick={requestNewRecord}>
          新增維修紀錄
        </button>
        <button type="button" onClick={() => { setMobileView('records'); setIsMobileMenuOpen(false) }}>
          維修紀錄
        </button>
        <button type="button" onClick={() => { setMobileView('details'); setIsMobileMenuOpen(false) }}>
          其他功能
        </button>
        <div className="mobile-menu-account">
          {user.picture ? <img className="avatar" src={user.picture} alt="" /> : null}
          <span>{user.name}</span>
          <button type="button" className="ghost-action" onClick={() => requestExit('logout')}>登出</button>
        </div>
      </nav>}

      <div className="workspace-grid">
        {!isHistoryViewer && <aside className={mobileView === 'records' ? 'record-list mobile-panel mobile-active' : 'record-list mobile-panel'} aria-label="維修紀錄列表">
          <section className="record-statistics" aria-label="維修紀錄統計">
            <h2>維修紀錄統計</h2>
            <div className="stats-row">
              <button
                type="button"
                className={(!hasRecordSearch || isStatusFilterExplicit) && recordStatusFilter === 'active' ? 'stat-filter active' : 'stat-filter'}
                aria-pressed={(!hasRecordSearch || isStatusFilterExplicit) && recordStatusFilter === 'active'}
                onClick={() => selectRecordStatus('active')}
              >
                <span>{stats.active}</span>
                <p>維修中</p>
              </button>
              <button
                type="button"
                className={(!hasRecordSearch || isStatusFilterExplicit) && recordStatusFilter === 'completed' ? 'stat-filter active' : 'stat-filter'}
                aria-pressed={(!hasRecordSearch || isStatusFilterExplicit) && recordStatusFilter === 'completed'}
                onClick={() => selectRecordStatus('completed')}
              >
                <span>{stats.completed}</span>
                <p>已完成</p>
              </button>
            </div>
          </section>
          <div className="list-title">
            <h2>維修紀錄查詢</h2>
          </div>
          <div className="search-panel">
            <label>
              關鍵字
              <input
                value={searchText}
                placeholder="姓名、製造號碼、回送地點"
                onChange={(event) => {
                  setSearchText(event.target.value)
                  setIsStatusFilterExplicit(false)
                }}
              />
            </label>
            <label>
              開始日期
              <DateField
                value={startDateFilter}
                disabled={false}
                fieldName="startDateFilter"
                onChange={(value) => {
                  setStartDateFilter(value)
                  setIsStatusFilterExplicit(false)
                }}
              />
            </label>
            <label>
              結束日期
              <DateField
                value={endDateFilter}
                disabled={false}
                fieldName="endDateFilter"
                onChange={(value) => {
                  setEndDateFilter(value)
                  setIsStatusFilterExplicit(false)
                }}
              />
            </label>
            <label>
              更換零件
              <select
                value={faultPartFilter}
                onChange={(event) => {
                  setFaultPartFilter(event.target.value)
                  setIsStatusFilterExplicit(false)
                }}
              >
                <option value="">全部</option>
                {DEFAULT_FAULT_PARTS.map((part) => (
                  <option key={part} value={part}>
                    {part}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {records.length === 0 ? (
            <p className="empty-state">尚無資料，建立第一筆維修紀錄。</p>
          ) : filteredRecords.length === 0 ? (
            <p className="empty-state">沒有符合條件的維修紀錄。</p>
          ) : (
            <ul>
              {filteredRecords.map((record) => (
                <li key={record.id}>
                  <button
                    type="button"
                    className={record.id === selectedId ? 'record-item active' : 'record-item'}
                    onClick={() => {
                      if (exportSelectionMode === 'pdf') {
                        setSelectedId(record.id)
                        setExportSelectionMode(null)
                        void exportRecordPdf(record)
                        return
                      }

                      requestEditRecord(record)
                    }}
                  >
                    <strong>{record.serialNumber}</strong>
                    <span>
                      {record.returnLocation || '未填寫'}／{record.customerName || '未填寫'}／{getPurchaseTypeLabel(record.purchaseType)}
                    </span>
                    <small>
                      {record.receivedDate} · {getRepairStatusLabel(record)}{record.attachments.length > 0 ? '（有附件）' : ''}
                    </small>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <section className="export-section">
            <h2>匯出</h2>
            <p className="mini-notice">{exportMessage}</p>
            <div className="export-actions">
              <button type="button" className="secondary-action" onClick={exportSelectedRecordPdf}>
                {exportSelectionMode === 'pdf' ? '取消選擇匯出單' : '匯出單筆 PDF'}
              </button>
              <button type="button" className="secondary-action" onClick={() => void exportAllRecordsExcel()}>
                依搜尋條件結果匯出 Excel
              </button>
            </div>
          </section>
          <section className="mobile-history-section">
            <h2>維修歷史</h2>
            {selectedRecord && serialHistory.length > 0 ? (
              <ul className="history-list">
                {serialHistory.map((record) => (
                  <li key={record.id}>
                    {isCompletedRepairHistoryTarget(record) ? (
                      <a className="history-record-link" href={`?historyRecord=${encodeURIComponent(record.id)}`} target="_blank" rel="noopener noreferrer" onClick={(event) => { event.preventDefault(); openCompletedRecord(record) }}>
                        送回日期：{record.returnedDate}
                      </a>
                    ) : (
                      <strong>送回日期：{record.returnedDate || '尚未送回'}</strong>
                    )}
                    <span>收費項目：{getHistoryChargeSummary(record)}</span>
                    <span>收費總額：{sumCharges(record.charges).toLocaleString()} 元</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="empty-state">新維修表單輸入製造號碼並儲存後，會顯示相同設備的歷史維修摘要。</p>
            )}
          </section>
        </aside>}

        <section className={mobileView === 'editor' ? 'editor-panel mobile-panel mobile-active' : 'editor-panel mobile-panel'}>
          {isHistoryViewer ? (
            !isValidHistoryView ? (
              <div className="panel-heading">
                <h2>維修紀錄檢視</h2>
                <button type="button" className="ghost-action" onClick={() => window.close()}>關閉檢視</button>
                <p className="notice">{historyViewError}</p>
              </div>
            ) : (
              <>
                <div className="panel-heading">
                  <div>
                    <p className="eyebrow">已完成工單 · 唯讀檢視</p>
                    <h2>{historyRecord?.serialNumber}</h2>
                  </div>
                  <button type="button" className="ghost-action" onClick={() => window.close()}>關閉檢視</button>
                </div>
                <p className="notice">已完成工單唯讀檢視。</p>
                <form className="repair-form" onSubmit={(event) => event.preventDefault()}>
                  <fieldset disabled className="history-view-fields">
                    {historyRecord ? (
                      <>
                        <label>收到日期<input value={historyRecord.receivedDate} readOnly /></label>
                        <label>回送地點<input value={historyRecord.returnLocation} readOnly /></label>
                        <label>製造號碼<input value={historyRecord.serialNumber} readOnly /></label>
                        <label>客戶姓名<input value={historyRecord.customerName} readOnly /></label>
                        <label>出貨日期<input value={historyRecord.shippedDate} readOnly /></label>
                        <label>機器屬性<input value={getPurchaseTypeLabel(historyRecord.purchaseType)} readOnly /></label>
                        <label>維修日期<input value={historyRecord.repairDate} readOnly /></label>
                        <label>故障分類<input value={historyRecord.faultCategory} readOnly /></label>
                        <label>保固期判斷<input value={getWarrantyStatus(historyRecord.receivedDate, historyRecord.shippedDate)} readOnly /></label>
                        <label>故障零件<input value={historyRecord.faultParts.join('、')} readOnly /></label>
                        {historyChargeSummaryItems.map((charge) => (
                          <label key={charge.id}>{charge.label}<input value={typeof charge.amount === 'number' ? charge.amount.toLocaleString() : charge.amount} readOnly /></label>
                        ))}
                        <label>送回日期<input value={historyRecord.returnedDate} readOnly /></label>
                        <label className="wide-field">維修內容<textarea value={historyRecord.repairContent} readOnly rows={4} /></label>
                        <label className="wide-field">備註<textarea value={historyRecord.note} readOnly rows={3} /></label>
                      </>
                    ) : null}
                  </fieldset>
                </form>
                {historyRecord?.attachments.length ? (
                  <section className="attachment-section">
                    <h2>附件</h2>
                    <ul className="attachment-list">
                      {historyRecord.attachments.map((attachment, index) => (
                        <li key={attachment.id}>
                          {getAttachmentPreviewUrl(attachment) ? (
                            <a href={getAttachmentPreviewUrl(attachment)} target="_blank" rel="noopener noreferrer">
                              <img src={getAttachmentPreviewUrl(attachment)} alt={attachment.label || getAttachmentLabel(index)} />
                            </a>
                          ) : null}
                          <span>{attachment.label || getAttachmentLabel(index)}</span>
                        </li>
                      ))}
                    </ul>
                  </section>
                ) : null}
              </>
            )
          ) : (
            <>
              <div className="panel-heading">
                <div>
                  {selectedRecord ? <p className="eyebrow">{getRepairStatusLabel(selectedRecord)}</p> : null}
                  <h2>{selectedRecord?.serialNumber || '新增維修紀錄'}</h2>
                </div>
                <div className="editor-actions">
                  {selectedRecord && completed ? (
                    <button type="button" className="ghost-action" onClick={() => copyCompletedRecord(selectedRecord)} disabled={operationInProgress}>複製</button>
                  ) : null}
                  <button type="button" className="ghost-action" onClick={requestNewRecord}>新增</button>
                  <button type="button" className="primary-action" onClick={() => void saveRecord()} disabled={completed || operationInProgress}>
                    {operationInProgress ? '處理中…' : '儲存'}
                  </button>
                </div>
              </div>
              <p className={
                message.includes('送回日期已填寫')
                  ? 'notice completion-warning'
                  : message.includes('不可') || message.includes('請完成') || message.includes('尚未儲存')
                    ? 'notice warning'
                    : 'notice'
              }>{message}</p>
              <form className="repair-form" onSubmit={(event) => event.preventDefault()} onKeyDown={moveToNextFormField}>
                <fieldset disabled={completed} className="history-view-fields">
            <label>
              收到日期 *
              <DateField
                value={form.receivedDate}
                disabled={completed}
                fieldName="receivedDate"
                required
                errorMessage={dateNavigationError?.fieldName === 'receivedDate' ? dateNavigationError.message : undefined}
                onChange={(value) => {
                  setDateNavigationError(null)
                  updateForm('receivedDate', value)
                }}
              />
            </label>
            <label>
              回送地點 *
              <input
                value={form.returnLocation}
                disabled={completed}
                onChange={(event) => updateForm('returnLocation', event.target.value)}
              />
            </label>
            <label>
              製造號碼 *
              <input
                value={form.serialNumber}
                disabled={completed}
                maxLength={16}
                inputMode="text"
                autoCapitalize="characters"
                aria-invalid={Boolean(serialNumberError)}
                onChange={(event) => updateForm('serialNumber', event.target.value.toUpperCase())}
                onBlur={() => {
                  if (serialNumberError) {
                    setMessage(serialNumberError)
                  }
                }}
              />
            </label>
            <label>
              客戶姓名
              <input
                value={form.customerName}
                disabled={completed}
                onChange={(event) => updateForm('customerName', event.target.value)}
              />
            </label>
            <label>
              出貨日期
              <DateField
                value={form.shippedDate}
                disabled={completed}
                fieldName="shippedDate"
                errorMessage={dateNavigationError?.fieldName === 'shippedDate' ? dateNavigationError.message : undefined}
                onChange={(value) => {
                  setDateNavigationError(null)
                  updateForm('shippedDate', value)
                }}
              />
            </label>
            <label>
              機器屬性
              <select
                value={form.purchaseType}
                disabled={completed}
                onChange={(event) => updateForm('purchaseType', event.target.value as PurchaseType)}
              >
                <option value="">未選擇</option>
                <option value="customer">門市客人</option>
                <option value="online">網購</option>
                <option value="demo">展示機</option>
              </select>
            </label>
            <label>
              維修日期
              <DateField
                value={form.repairDate}
                disabled={completed}
                fieldName="repairDate"
                errorMessage={dateNavigationError?.fieldName === 'repairDate' ? dateNavigationError.message : undefined}
                onChange={(value) => {
                  setDateNavigationError(null)
                  updateForm('repairDate', value)
                }}
              />
            </label>
            <label>
              故障分類
              <select
                value={form.faultCategory}
                disabled={completed}
                onChange={(event) => updateForm('faultCategory', event.target.value)}
              >
                <option value="">未選擇</option>
                {DEFAULT_FAULT_CATEGORIES.map((category) => (
                  <option key={category} value={category}>
                    {category}
                  </option>
                ))}
              </select>
            </label>
            <label>
              保固期判斷
              <input
                value={getWarrantyStatus(form.receivedDate, form.shippedDate)}
                disabled
                readOnly
              />
            </label>
            <fieldset className="wide-field option-fieldset" disabled={completed}>
              故障零件
              <div className="option-grid">
                {availableFaultParts.map((part) => (
                  <label key={part}>
                    <input
                      type="checkbox"
                      checked={formFaultParts.includes(part)}
                      onChange={() => toggleFaultPart(part)}
                    />
                    {part}
                  </label>
                ))}
              </div>
            </fieldset>
            {formFaultParts.length > 0 ? (
              <fieldset className="wide-field part-charge-grid" disabled={completed}>
                <legend>零件收費</legend>
                {formFaultParts.map((part) => (
                  <label key={part}>
                    {part}
                    <input
                      type="number"
                      min="0"
                      value={form.partChargeAmounts[part] ?? 0}
                      onFocus={(event) => {
                        if (event.currentTarget.value === '0') {
                          event.currentTarget.select()
                        }
                      }}
                      onChange={(event) => updatePartCharge(part, Number(event.target.value))}
                    />
                  </label>
                ))}
              </fieldset>
            ) : null}
            <label>
              檢修測試費
              <input
                type="number"
                min="0"
                value={form.inspectionFee}
                disabled={completed}
                onFocus={(event) => {
                  if (event.currentTarget.value === '0') {
                    event.currentTarget.select()
                  }
                }}
                onChange={(event) => updateForm('inspectionFee', Number(event.target.value))}
              />
            </label>
            <label>
              運費
              <input
                type="number"
                min="0"
                value={form.shippingFee}
                disabled={completed}
                onFocus={(event) => {
                  if (event.currentTarget.value === '0') {
                    event.currentTarget.select()
                  }
                }}
                onChange={(event) => updateForm('shippingFee', Number(event.target.value))}
              />
            </label>
            <label>
              送回日期
              <DateField
                value={form.returnedDate}
                disabled={completed}
                fieldName="returnedDate"
                errorMessage={dateNavigationError?.fieldName === 'returnedDate' ? dateNavigationError.message : undefined}
                onChange={(value) => {
                  setDateNavigationError(null)
                  updateForm('returnedDate', value)
                }}
              />
            </label>
            <p className="completion-warning wide-field">
              注意：如輸入送回日期並儲存後，此維修單將鎖定，不提供再次編輯以及刪除之功能。
            </p>
            <label className="wide-field">
              維修內容
              <textarea
                rows={4}
                value={form.repairContent}
                disabled={completed}
                onChange={(event) => updateForm('repairContent', event.target.value)}
              />
            </label>
            <label className="wide-field">
              備註
              <textarea
                rows={3}
                value={form.note}
                disabled={completed}
                onChange={(event) => updateForm('note', event.target.value)}
              />
              <label className="pdf-note-option">
                <input
                  type="checkbox"
                  checked={form.includeNoteInPdf}
                  disabled={operationInProgress}
                  onChange={(event) => void toggleIncludeNoteInPdf(event.target.checked)}
                />
                匯出 PDF 時包含備註
              </label>
            </label>
                </fieldset>
              </form>
              </>
              )}
              {!isHistoryViewer && <section className="attachment-section">
            <h2>附件</h2>
            <p className={attachmentMessage.includes('不可') || attachmentMessage.includes('僅支援') ? 'mini-notice warning' : 'mini-notice'}>
              {attachmentMessage}
            </p>
            <fieldset className="attachment-description" disabled={completed || operationInProgress}>
              <legend>照片說明</legend>
              <div className="option-grid">
                {ATTACHMENT_DESCRIPTIONS.map((description) => (
                  <label key={description}>
                    <input
                      type="radio"
                      name="attachment-description"
                      value={description}
                      checked={attachmentDescription === description}
                      onChange={() => setAttachmentDescription(description)}
                    />
                    {description}
                  </label>
                ))}
              </div>
              {attachmentDescription === '其他' ? (
                <input
                  value={customAttachmentDescription}
                  placeholder="輸入照片說明"
                  onChange={(event) => setCustomAttachmentDescription(event.target.value)}
                />
              ) : null}
            </fieldset>
            <div className="attachment-file-actions">
              <label className={completed || operationInProgress || attachmentList.length >= MAX_ATTACHMENT_COUNT ? 'file-action disabled' : 'file-action'}>
                拍照新增
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  disabled={completed || operationInProgress || attachmentList.length >= MAX_ATTACHMENT_COUNT}
                  onChange={(event) => {
                    void addAttachment(event.target.files)
                    event.currentTarget.value = ''
                  }}
                />
              </label>
              <label className={completed || operationInProgress || attachmentList.length >= MAX_ATTACHMENT_COUNT ? 'file-action disabled' : 'file-action'}>
                從裝置選擇
                <input
                  type="file"
                  accept="image/*"
                  disabled={completed || operationInProgress || attachmentList.length >= MAX_ATTACHMENT_COUNT}
                  onChange={(event) => {
                    void addAttachment(event.target.files)
                    event.currentTarget.value = ''
                  }}
                />
              </label>
            </div>
            {attachmentList.length > 0 ? (
              <ul className="attachment-list">
                {attachmentList.map((attachment, index) => (
                  <li key={attachment.id}>
                    <button type="button" className="attachment-preview" onClick={() => setPreviewAttachment(attachment)}>
                      {getAttachmentPreviewUrl(attachment) ? (
                        <img src={getAttachmentPreviewUrl(attachment)} alt={attachment.label} />
                      ) : null}
                      <span>{attachment.label || getAttachmentLabel(index)}</span>
                    </button>
                    <small>
                      {(attachment.size / 1024).toFixed(0)} KB · {getAttachmentSyncStatusLabel(attachment)}
                    </small>
                    <div className="attachment-actions">
                      <label className={completed || operationInProgress ? 'text-action disabled' : 'text-action'}>
                        拍照更換
                        <input
                          type="file"
                          accept="image/*"
                          capture="environment"
                          disabled={completed || operationInProgress}
                          onChange={(event) => {
                            void replaceAttachment(attachment.id, event.target.files)
                            event.currentTarget.value = ''
                          }}
                        />
                      </label>
                      <label className={completed || operationInProgress ? 'text-action disabled' : 'text-action'}>
                        選擇更換
                        <input
                          type="file"
                          accept="image/*"
                          disabled={completed || operationInProgress}
                          onChange={(event) => {
                            void replaceAttachment(attachment.id, event.target.files)
                            event.currentTarget.value = ''
                          }}
                        />
                      </label>
                      <button type="button" className="text-action danger" disabled={completed || operationInProgress} onClick={() => void removeAttachment(attachment.id)}>
                        刪除
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="empty-state">尚未加入照片，可新增最多六張圖片。</p>
            )}
            <section className="charge-summary mobile-charge-summary">
              <h2>收費摘要</h2>
              {selectedRecord ? (
                <>
                  <ul className="charge-list">
                    {chargeSummaryItems.map((charge) => (
                      <li key={charge.id}>
                        <span>{charge.label}</span>
                        <strong>{typeof charge.amount === 'number' ? `${charge.amount.toLocaleString()} 元` : charge.amount}</strong>
                      </li>
                    ))}
                  </ul>
                  <div className="total-row">
                    <span>維修總金額</span>
                    <strong>{sumCharges(selectedRecord.charges).toLocaleString()} 元</strong>
                  </div>
                </>
              ) : (
                <p className="empty-state">儲存後會產生檢修測試費、運費與零件費用。</p>
              )}
            </section>
          </section>}
        </section>

        {!isHistoryViewer && <aside className={mobileView === 'details' ? 'side-panel mobile-panel mobile-active' : 'side-panel mobile-panel'}>
          <section className="charge-summary desktop-charge-summary">
            <h2>收費摘要</h2>
            {selectedRecord ? (
              <>
                <ul className="charge-list">
                  {chargeSummaryItems.map((charge) => (
                    <li key={charge.id}>
                      <span>{charge.label}</span>
                      <strong>{typeof charge.amount === 'number' ? `${charge.amount.toLocaleString()} 元` : charge.amount}</strong>
                    </li>
                  ))}
                </ul>
                <div className="total-row">
                  <span>維修總金額</span>
                  <strong>{sumCharges(selectedRecord.charges).toLocaleString()} 元</strong>
                </div>
              </>
            ) : (
              <p className="empty-state">儲存後會產生檢修測試費、運費與零件費用。</p>
            )}
          </section>

          {!isHistoryViewer && <section className="sync-section">
            <h2>同步狀態</h2>
            {syncSummary.total === 0 ? (
              <p className="mini-notice">所有資料已同步。</p>
            ) : (
              <>
                <p className="empty-state">
                  待同步 {syncSummary.pending} 筆；失敗 {syncSummary.failed} 筆。
                </p>
                <p className={syncSummary.failed > 0 ? 'mini-notice warning' : 'mini-notice'}>{syncMessage}</p>
                {syncSummary.failed > 0 ? (
                  <p className="mini-notice warning">同步未完成，請確認提示內容後再次同步。</p>
                ) : null}
                {!isHistoryViewer ? <button type="button" className="secondary-action" disabled={isSyncing} onClick={() => void runSyncQueue(true)}>
                  {isSyncing ? '同步中…' : syncSummary.failed > 0 ? '再次同步' : '立即同步'}
                </button> : null}
                <ul className="sync-list">
                  {syncPlan.map((item) => (
                    <li key={item.target}>
                      <span>{item.title}（{item.count} 筆）</span>
                      <small>{getSyncTaskStatusLabel(item.status)}</small>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>}

          <section className="desktop-history-section">
            <h2>維修歷史</h2>
            {isHistoryViewer ? (
              isValidHistoryView && selectedRecord ? (
                <p className="mini-notice">此頁為已完成工單唯讀檢視。</p>
              ) : (
                <p className="mini-notice warning">{historyViewError || '找不到這筆已完成維修工單。'}</p>
              )
            ) : selectedRecord && serialHistory.length > 0 ? (
              <ul className="history-list">
                {serialHistory.map((record) => (
                  <li key={record.id}>
                    {isCompletedRepairHistoryTarget(record) ? (
                      <a
                        className="history-record-link"
                        href={`?historyRecord=${encodeURIComponent(record.id)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(event) => {
                          event.preventDefault()
                          openCompletedRecord(record)
                        }}
                      >
                        送回日期：{record.returnedDate}
                      </a>
                    ) : (
                      <strong>送回日期：{record.returnedDate || '尚未送回'}</strong>
                    )}
                    <span>收費項目：{getHistoryChargeSummary(record)}</span>
                    <span>收費總額：{sumCharges(record.charges).toLocaleString()} 元</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="empty-state">新維修表單輸入製造號碼並儲存後，會顯示相同設備的歷史維修摘要。</p>
            )}
          </section>

        </aside>}
      </div>
      {isScrollToTopVisible ? (
        <button
          type="button"
          className="scroll-to-top-action"
          aria-label="回到頁面頂端"
          title="回到頁面頂端"
          onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
        >
          <span aria-hidden="true">↑</span>
        </button>
      ) : null}
      {!isHistoryViewer && previewAttachment && getAttachmentPreviewUrl(previewAttachment) ? (
        <div className="preview-dialog" role="dialog" aria-modal="true" aria-label="附件預覽">
          <button type="button" className="preview-backdrop" onClick={() => setPreviewAttachment(null)} aria-label="關閉預覽" />
          <div className="preview-content">
            <div className="preview-header">
              <strong>{previewAttachment.label}</strong>
              <button type="button" className="ghost-action" onClick={() => setPreviewAttachment(null)}>
                關閉
              </button>
            </div>
            <img src={getAttachmentPreviewUrl(previewAttachment)} alt={previewAttachment.label} />
          </div>
        </div>
      ) : null}
      {pendingExitAction || pendingSwitchTarget ? (
        <div className="exit-confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="exit-confirm-title">
          <div className="exit-confirm-backdrop" />
          <section className="exit-confirm-content">
            <h2 id="exit-confirm-title">尚有未儲存的變更</h2>
            <p>{pendingSwitchTarget ? '請先儲存維修資料，避免切換後遺失未儲存的內容。' : '請先儲存維修資料，避免未儲存的內容遺失。'}</p>
            <div className="exit-confirm-actions">
              <button type="button" className="ghost-action" disabled={operationInProgress} onClick={() => void (pendingSwitchTarget ? confirmSwitch(false) : confirmExit(false))}>
                不儲存直接{pendingSwitchTarget ? '切換' : pendingExitAction === 'logout' ? '登出' : '關閉'}
              </button>
              <button type="button" className="primary-action" disabled={operationInProgress} onClick={() => void (pendingSwitchTarget ? confirmSwitch(true) : confirmExit(true))}>
                儲存後{pendingSwitchTarget ? '切換' : pendingExitAction === 'logout' ? '登出' : '關閉'}
              </button>
            </div>
          </section>
        </div>
      ) : null}
    </main>
  )
}

export default App
