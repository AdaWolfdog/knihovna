import { useDatabase } from '../db/DatabaseContext';
import { BookCoverImage } from './BookCoverImage';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { BrowserMultiFormatReader } from '@zxing/library';
import { getMissingBookDetails, lookupBookByIsbnDetailed, normalizeIsbn, type CatalogLookupResult } from '../services/isbnService';
import { canonicalBookIsbn } from '../services/bookIsbn';
import { isValidIsbnChecksum, recognizeIsbnFromSource } from '../services/isbnOcrService';
import { type Book } from '../db/db';
import { Camera, Search, CheckCircle, AlertCircle, RefreshCw, BookPlus, Zap, SkipForward, ArrowRight, Image as ImageIcon, RotateCcw, Edit3, Info } from 'lucide-react';
import { DuplicateModal } from './DuplicateModal';
import { ManualBookModal } from './ManualBookModal';
import { BookConfirmModal } from './BookConfirmModal';
import catLoadingImg from '../assets/cat-loading.png';
import { ScannerDialog } from './ScannerDialog';
import barcodeExample from '../assets/isbn-barcode-example.svg';
import type { SyncStatus } from '../firebase/cloudWorkspace';
import catThumbsupImg from '../assets/cat-thumbsup.png';
import { useLanguage } from '../i18n';

const SCAN_GUIDE_KEY = 'knihovnik_scan_guide_seen';

const BARCODE_GRACE_MS = 4000;
const OCR_WARNING_MS = 4500;
const FAST_SCAN_WARNING_MS = 30_000;

const panelHelp = {
  camera: { title: 'scannerHelpTitle', description: 'scanGuideText' },
  fast: { title: 'fastScanModeTitle', description: 'fastScanHelp' },
  location: { title: 'targetScanLocation', description: 'targetScanHelp' },
  recent: { title: 'recentScansHeading', description: 'recentScansHelp' },
  manual: { title: 'manualIsbnHeading', description: 'manualIsbnHelp' },
} as const;

function bookScanKey(isbn: string): string {
  return canonicalBookIsbn(isbn) ?? normalizeIsbn(isbn).toUpperCase();
}

function hasCameraFrame(video: HTMLVideoElement | null): video is HTMLVideoElement {
  return Boolean(video && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
    && video.videoWidth > 0 && video.videoHeight > 0);
}

interface ScannerTabProps {
  activeShelfId: number | null;
  onNavigateToStructure: () => void;
  syncStatus?: SyncStatus;
}

export const ScannerTab: React.FC<ScannerTabProps> = ({
  activeShelfId,
  onNavigateToStructure,
  syncStatus = 'ready',
}) => {
  const { t } = useLanguage();
  const { db } = useDatabase();
  const [openHelp, setOpenHelp] = useState<keyof typeof panelHelp | null>(null);
  const [shelfDetails, setShelfDetails] = useState<{
    shelfId: number;
    shelfName: string;
    roomName: string;
    libraryName: string;
    libraryId: number;
    roomId: number;
  } | null>(null);

  const [isScanning, setIsScanning] = useState(false);
  const [showScanGuide, setShowScanGuide] = useState(false);
  const [showFastCompletion, setShowFastCompletion] = useState(false);
  const guideSeen = useRef(false);
  const fastSaved = useRef(0);
  const fastHadError = useRef(false);
  const [manualIsbn, setManualIsbn] = useState('');
  const [loading, setLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{
    type: 'success' | 'error' | 'info';
    text: string;
    camera?: true;
  } | null>(null);

  // Recent scans in current session
  const [recentScans, setRecentScans] = useState<Book[]>([]);

  // Duplicate modal state
  const [duplicateBook, setDuplicateBook] = useState<Book | null>(null);
  const [pendingBookData, setPendingBookData] = useState<Partial<Book> | null>(null);

  // Standard mode book confirmation modal state
  const [scannedMetadataToConfirm, setScannedMetadataToConfirm] = useState<{
    bookData: Partial<Book>;
    sourceName?: string;
  } | null>(null);

  // Fast scanning mode state
  const [isFastScanMode, setIsFastScanMode] = useState(false);
  const [showThumbsUpOverlay, setShowThumbsUpOverlay] = useState(false);
  const [skippedIsbns, setSkippedIsbns] = useState<string[]>([]);
  const [unrecognizedIsbnBanner, setUnrecognizedIsbnBanner] = useState<string | null>(null);
  const [networkErrorIsbnBanner, setNetworkErrorIsbnBanner] = useState<string | null>(null);
  const [isProcessingSkippedList, setIsProcessingSkippedList] = useState(false);

  // Manual modal state
  const [showManualModal, setShowManualModal] = useState(false);
  const [manualModalIsbn, setManualModalIsbn] = useState('');
  const [foundCovers, setFoundCovers] = useState<Record<string, string>>({});

  const [saving, setSaving] = useState(false);
  const [modalSaveError, setModalSaveError] = useState<string>();
  const savingRef = useRef(false);

  // Error recovery / Reset state
  const [hasScannerError, setHasScannerError] = useState(false);

  // OCR recognition fallback states
  const [ocrErrorState, setOcrErrorState] = useState<'initial_failure' | 'persistent_failure' | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const cameraStreamRef = useRef<MediaStream | null>(null);
  const ocrControllerRef = useRef<AbortController | null>(null);
  const lookupRef = useRef<AbortController | null>(null);
  const restartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const modalReleaseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const zxingReaderRef = useRef<BrowserMultiFormatReader | null>(null);
  const isProcessingRef = useRef<boolean>(false);
  const isModalOpenRef = useRef<boolean>(false);
  const lastScanTimeRef = useRef<number>(0);
  const lastScannedIsbnRef = useRef<string>('');
  const activeShelfIdRef = useRef<number | null>(activeShelfId);
  const shelfDetailsRef = useRef(shelfDetails);
  const isFastScanModeRef = useRef<boolean>(isFastScanMode);
  const isProcessingSkippedListRef = useRef<boolean>(isProcessingSkippedList);
  const skippedIsbnsRef = useRef<string[]>(skippedIsbns);

  // OCR fallback timers and attempt tracking
  const readingSinceRef = useRef<number | null>(null);
  const cameraSessionRef = useRef(0);
  const pendingOcrSessionRef = useRef<number | null>(null);
  const fastSuccessTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const ocrAttemptCountRef = useRef<number>(0);
  const ocrIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const isScanningRef = useRef<boolean>(isScanning);

  // Keep refs up-to-date with states to avoid stale closures in camera callbacks
  useEffect(() => {
    activeShelfIdRef.current = activeShelfId;
  }, [activeShelfId]);

  useEffect(() => {
    shelfDetailsRef.current = shelfDetails;
  }, [shelfDetails]);

  useEffect(() => {
    isFastScanModeRef.current = isFastScanMode;
  }, [isFastScanMode]);

  useEffect(() => {
    isProcessingSkippedListRef.current = isProcessingSkippedList;
  }, [isProcessingSkippedList]);

  useEffect(() => {
    skippedIsbnsRef.current = skippedIsbns;
  }, [skippedIsbns]);

  useEffect(() => {
    isScanningRef.current = isScanning;
  }, [isScanning]);

  // Track modal open status to pause scanning while modal is active
  useEffect(() => {
    const isAnyModalOpen = Boolean(
      scannedMetadataToConfirm || duplicateBook || showManualModal
    );
    isModalOpenRef.current = isAnyModalOpen;
    if (isAnyModalOpen) {
      isProcessingRef.current = true;
    }
  }, [scannedMetadataToConfirm, duplicateBook, showManualModal]);

  // Release processing lock when all modals close
  const releaseModalLock = () => {
    isModalOpenRef.current = false;
    setModalSaveError(undefined);
    if (modalReleaseTimerRef.current !== null) clearTimeout(modalReleaseTimerRef.current);
    modalReleaseTimerRef.current = setTimeout(() => {
      modalReleaseTimerRef.current = null;
      if (!lookupRef.current && !isModalOpenRef.current) isProcessingRef.current = false;
    }, 400);
  };

  // Load target shelf info
  useEffect(() => {
    if (!activeShelfId) {
      setShelfDetails(null);
      return;
    }

    let cancelled = false;
    const loadShelf = async () => {
      const shelf = await db.shelves.get(activeShelfId);
      if (shelf) {
        const [room, library] = await Promise.all([db.rooms.get(shelf.roomId), db.libraries.get(shelf.libraryId)]);
        if (!cancelled && room && library) {
          setShelfDetails({
            shelfId: activeShelfId,
            shelfName: shelf.name,
            roomName: room.name,
            libraryName: library.name,
            libraryId: library.id!,
            roomId: room.id!,
          });
        }
      }
      if (!cancelled && !shelf) setShelfDetails(null);
    };
    void loadShelf().catch((error: unknown) => {
      if (!cancelled) console.error('Failed to load the target shelf:', error);
    });
    return () => { cancelled = true; };
  }, [activeShelfId, db]);

  const stopCamera = () => {
    cameraSessionRef.current += 1;
    ocrControllerRef.current?.abort();
    ocrControllerRef.current = null;
    lookupRef.current?.abort();
    lookupRef.current = null;
    setLoading(false);
    isProcessingRef.current = isModalOpenRef.current;
    if (restartTimerRef.current !== null) clearTimeout(restartTimerRef.current);
    if (modalReleaseTimerRef.current !== null) clearTimeout(modalReleaseTimerRef.current);
    restartTimerRef.current = null;
    modalReleaseTimerRef.current = null;
    readingSinceRef.current = null;
    setStatusMessage((current) => current?.camera ? null : current);
    if (fastSuccessTimeoutRef.current !== null) {
      clearTimeout(fastSuccessTimeoutRef.current);
      fastSuccessTimeoutRef.current = null;
      setShowThumbsUpOverlay(false);
      isProcessingRef.current = false;
    }
    if (ocrIntervalRef.current) {
      clearInterval(ocrIntervalRef.current);
      ocrIntervalRef.current = null;
    }
    if (zxingReaderRef.current) {
      try {
        zxingReaderRef.current.reset();
      } catch (err) {
        console.error('Error stopping camera:', err);
      }
    }
    zxingReaderRef.current = null;
    cameraStreamRef.current?.getTracks().forEach((track) => track.stop());
    cameraStreamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setIsScanning(false);
  };

  const showFastScanSuccess = () => {
    readingSinceRef.current = null;
    isModalOpenRef.current = false;
    setModalSaveError(undefined);
    setShowThumbsUpOverlay(true);
    fastSuccessTimeoutRef.current = setTimeout(() => {
      fastSuccessTimeoutRef.current = null;
      setShowThumbsUpOverlay(false);
      // A full waiting window begins when the scanner accepts the next book.
      readingSinceRef.current = hasCameraFrame(videoRef.current) ? Date.now() : null;
      isProcessingRef.current = false;
    }, 3000);
  };

  // Cancel work as soon as navigation or a target change commits.
  useLayoutEffect(() => {
    return () => {
      stopCamera();
    };
  }, [activeShelfId, db]);

  // Safe manual reset for user if camera or lock ever gets stuck
  const handleResetScanner = async () => {
    isProcessingRef.current = false;
    isModalOpenRef.current = false;
    lastScannedIsbnRef.current = '';
    lastScanTimeRef.current = 0;
    ocrAttemptCountRef.current = 0;
    setLoading(false);
    setHasScannerError(false);
    setOcrErrorState(null);
    setNetworkErrorIsbnBanner(null);
    setUnrecognizedIsbnBanner(null);

    stopCamera();
    if (isScanning) {
      restartTimerRef.current = setTimeout(() => {
        restartTimerRef.current = null;
        void startCamera();
      }, 300);
    }

    setStatusMessage({
      type: 'info',
      text: t('scannerResetReady'),
    });
  };

  // Give the barcode reader time before attempting to read the printed ISBN.
  const runOcrCheck = async (session: number) => {
    if (session !== cameraSessionRef.current || !isScanningRef.current) return;
    const video = videoRef.current;
    if (!hasCameraFrame(video) || isProcessingRef.current || isModalOpenRef.current) {
      readingSinceRef.current = null;
      return;
    }

    const now = Date.now();
    const since = readingSinceRef.current ?? now;
    readingSinceRef.current = since;
    if (now - since < BARCODE_GRACE_MS || pendingOcrSessionRef.current === session) return;

    pendingOcrSessionRef.current = session;
    let recognizedIsbn: string | null = null;
    try {
      recognizedIsbn = await recognizeIsbnFromSource(video, ocrControllerRef.current?.signal);
    } catch (error) {
      console.warn('OCR scan attempt warning:', error);
    } finally {
      if (pendingOcrSessionRef.current === session) pendingOcrSessionRef.current = null;
    }

    if (session !== cameraSessionRef.current || readingSinceRef.current !== since
      || !hasCameraFrame(video) || isProcessingRef.current || isModalOpenRef.current) return;

    if (recognizedIsbn) {
      const isbnKey = bookScanKey(recognizedIsbn);
      const readAt = Date.now();
      readingSinceRef.current = readAt;
      if (isbnKey === lastScannedIsbnRef.current && readAt - lastScanTimeRef.current < 2500) return;

      isProcessingRef.current = true;
      lastScanTimeRef.current = readAt;
      lastScannedIsbnRef.current = isbnKey;
      ocrAttemptCountRef.current = 0;
      setOcrErrorState(null);
      try {
        await handleProcessIsbn(recognizedIsbn);
      } catch (error) {
        console.warn('OCR scan attempt warning:', error);
      }
      return;
    }

    const elapsed = now - since;
    const shouldWarn = isFastScanModeRef.current ? elapsed >= FAST_SCAN_WARNING_MS : elapsed > OCR_WARNING_MS;
    if (shouldWarn) {
      ocrAttemptCountRef.current += 1;
      if (isFastScanModeRef.current) fastHadError.current = true;
      stopCamera();

      if (ocrAttemptCountRef.current === 1) {
        setOcrErrorState('initial_failure');
        setStatusMessage({
          type: 'error',
          text: t('ocrInitialFailureTitle'),
        });
      } else {
        setOcrErrorState('persistent_failure');
        setStatusMessage({
          type: 'error',
          text: t('ocrPersistentFailureTitle'),
        });
      }
    }
  };

  // Toggle Camera Scanning using high-performance ZXing
  const startCamera = async () => {
    if (!activeShelfIdRef.current || ocrControllerRef.current) return;
    if (restartTimerRef.current !== null) clearTimeout(restartTimerRef.current);
    restartTimerRef.current = null;
    const session = ++cameraSessionRef.current;
    ocrControllerRef.current = new AbortController();
    readingSinceRef.current = null;
    setIsScanning(true);
    setHasScannerError(false);
    setStatusMessage({ type: 'info', camera: true, text: t('cameraStarting') });

    try {
      const { BrowserMultiFormatReader, BarcodeFormat, DecodeHintType } = await import('@zxing/library');
      if (session !== cameraSessionRef.current) return;
      const hints = new Map();
      hints.set(DecodeHintType.POSSIBLE_FORMATS, [
        BarcodeFormat.EAN_13, BarcodeFormat.EAN_8, BarcodeFormat.UPC_A,
        BarcodeFormat.UPC_E, BarcodeFormat.CODE_128, BarcodeFormat.QR_CODE,
      ]);
      const reader = new BrowserMultiFormatReader(hints, 100);
      zxingReaderRef.current = reader;

      if (ocrIntervalRef.current) {
        clearInterval(ocrIntervalRef.current);
      }
      ocrIntervalRef.current = setInterval(() => {
        void runOcrCheck(session);
      }, 1200);

      const constraints: MediaTrackConstraints = {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      };

      let selectedDeviceId: string | null = null;
      try {
        const videoInputDevices = await reader.listVideoInputDevices();
        if (videoInputDevices && videoInputDevices.length > 0) {
          const rearCameras = videoInputDevices.filter((d) =>
            /back|rear|environment/i.test(d.label)
          );
          if (rearCameras.length > 0) {
            const mainRear = rearCameras.find((d) => !/wide|ultra|telephoto|macro/i.test(d.label)) || rearCameras[0];
            selectedDeviceId = mainRear.deviceId;
          }
        }
      } catch {
        selectedDeviceId = null;
      }

      if (session !== cameraSessionRef.current) return;
      const onResultCallback = async (result: any) => {
        if (result && session === cameraSessionRef.current) {
          if (isProcessingRef.current || isModalOpenRef.current) return;
          const decodedText = result.getText();
          const now = Date.now();
          const cleanIsbn = normalizeIsbn(decodedText);
          const isbnKey = bookScanKey(cleanIsbn);
          if (isValidIsbnChecksum(cleanIsbn)) readingSinceRef.current = now;

          if (
            isbnKey === lastScannedIsbnRef.current &&
            now - lastScanTimeRef.current < 2500
          ) {
            return;
          }

          isProcessingRef.current = true;
          lastScanTimeRef.current = now;
          lastScannedIsbnRef.current = isbnKey;
          ocrAttemptCountRef.current = 0;
          setOcrErrorState(null);

          try {
            await handleProcessIsbn(decodedText);
          } catch (err) {
            console.error('Unhandled scan callback error:', err);
            if (isFastScanModeRef.current) fastHadError.current = true;
            setHasScannerError(true);
            isProcessingRef.current = false;
          }
        }
      };

      if (selectedDeviceId) constraints.deviceId = { exact: selectedDeviceId };
      const stream = await navigator.mediaDevices.getUserMedia({ video: constraints });
      const video = videoRef.current;
      if (session !== cameraSessionRef.current || !video) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      cameraStreamRef.current = stream;
      setStatusMessage({ type: 'info', camera: true, text: t('cameraActiveTip') });
      await reader.decodeFromStream(stream, video, onResultCallback);
      if (session !== cameraSessionRef.current) reader.reset();
    } catch (err: any) {
      if (session !== cameraSessionRef.current) return;
      console.error('Error starting camera:', err);
      if (isFastScanModeRef.current) fastHadError.current = true;
      stopCamera();
      setHasScannerError(true);
      const errorMessage = typeof err === 'string' ? err : err?.message || '';
      if (err?.name === 'NotAllowedError' || errorMessage.toLowerCase().includes('notallowed') || errorMessage.toLowerCase().includes('permission')) {
        setStatusMessage({
          type: 'error',
          text: t('cameraErrorPermission'),
        });
      } else {
        setStatusMessage({
          type: 'error',
          text: t('cameraErrorGeneral', { err: errorMessage || 'error' }),
        });
      }
    }
  };

  function rememberScanGuide() {
    guideSeen.current = true;
    try { localStorage.setItem(SCAN_GUIDE_KEY, '1'); } catch { /* Remember it for this visit. */ }
    setShowScanGuide(false);
  }

  function scanNow() {
    setOcrErrorState(null);
    void startCamera();
  }

  function launchScanning() {
    if (!activeShelfIdRef.current || isProcessingRef.current) return;
    let seen = guideSeen.current;
    try { seen ||= localStorage.getItem(SCAN_GUIDE_KEY) === '1'; } catch { /* Show the guide if needed. */ }
    if (seen) scanNow();
    else setShowScanGuide(true);
  }

  function enableFastScanning() {
    fastSaved.current = 0;
    fastHadError.current = false;
    setIsFastScanMode(true);
    setStatusMessage({ type: 'info', text: t('fastScanModeActivated') });
  }

  const unresolvedFastScan = Boolean(networkErrorIsbnBanner || unrecognizedIsbnBanner);
  const finishingBlocked = loading || saving || unresolvedFastScan || syncStatus === 'saving' || syncStatus === 'loading';

  // Main logic for processing ISBN code
  const handleProcessIsbn = async (rawIsbn: string) => {
    const cleanIsbn = normalizeIsbn(rawIsbn);
    if (!cleanIsbn) {
      isProcessingRef.current = false;
      return;
    }

    const currentShelfId = activeShelfIdRef.current;
    const currentShelfDetails = shelfDetailsRef.current;

    if (!currentShelfId || currentShelfDetails?.shelfId !== currentShelfId) {
      setStatusMessage({ type: 'error', text: t('pleaseSelectTargetShelfFirst') });
      isProcessingRef.current = false;
      return;
    }

    const lookup = new AbortController();
    lookupRef.current = lookup;
    const { signal } = lookup;
    const isbnKey = bookScanKey(cleanIsbn);
    setLoading(true);
    setStatusMessage({ type: 'info', text: t('searchingCatalogFor', { isbn: cleanIsbn }) });

    try {
      // 1. If we are currently in "isProcessingSkippedList" mode
      if (isProcessingSkippedListRef.current && skippedIsbnsRef.current.length > 0) {
        const skipped = skippedIsbnsRef.current.find((isbn) => bookScanKey(isbn) === isbnKey);
        if (skipped) {
          setUnrecognizedIsbnBanner(null);
          setNetworkErrorIsbnBanner(null);
          setManualModalIsbn(skipped);
          setShowManualModal(true);
          setLoading(false);
          return;
        } else {
          setStatusMessage({
            type: 'info',
            text: t('scannedCodeNotInSkipped', { isbn: cleanIsbn }),
          });
          setLoading(false);
          isProcessingRef.current = false;
          return;
        }
      }

      const matchesIsbn = (book: Book) => bookScanKey(book.isbn) === isbnKey;
      const existingOnSameShelf = await db.books.where('shelfId').equals(currentShelfId).and(matchesIsbn).first();
      if (signal.aborted) return;
      if (existingOnSameShelf) {
        setDuplicateBook(existingOnSameShelf);
        setPendingBookData({ shelfId: currentShelfId, isbn: cleanIsbn, quantity: 1 });
        return;
      }

      const existingInLibrary = await db.books.where('libraryId').equals(currentShelfDetails.libraryId).and(matchesIsbn).first();
      if (signal.aborted) return;
      const lookupResult: CatalogLookupResult = existingInLibrary
        ? { metadata: null, isNetworkError: false }
        : await lookupBookByIsbnDetailed(cleanIsbn, signal);
      if (signal.aborted) return;
      const metadata = lookupResult.metadata;

      const candidateBook: Partial<Book> = {
        libraryId: currentShelfDetails.libraryId,
        roomId: currentShelfDetails.roomId,
        shelfId: currentShelfId,
        isbn: cleanIsbn,
        title: metadata?.title || existingInLibrary?.title || '',
        author: metadata?.author || existingInLibrary?.author || '',
        publishedYear: metadata?.publishedYear || existingInLibrary?.publishedYear || '',
        translator: metadata?.translator || existingInLibrary?.translator || '',
        illustrator: metadata?.illustrator || existingInLibrary?.illustrator || '',
        editionNumber: metadata?.editionNumber || existingInLibrary?.editionNumber || '',
        genre: existingInLibrary?.genre || metadata?.genre || '',
        keywords: existingInLibrary?.keywords || metadata?.keywords || '',
        coverUrl: existingInLibrary?.coverUrl || metadata?.coverUrl || lookupResult.coverUrl || '',
        publisher: metadata?.publisher || existingInLibrary?.publisher || '',
        placeOfPublication: metadata?.placeOfPublication || existingInLibrary?.placeOfPublication || '',
        cnb: metadata?.cnb || existingInLibrary?.cnb || '',
        physicalDescription: metadata?.physicalDescription || existingInLibrary?.physicalDescription || '',
        quantity: 1,
        scannedAt: new Date(),
      };

      // Case B: Network/catalog temporary failure (and not found in local library)
      if (!metadata && !existingInLibrary && lookupResult.isNetworkError && !lookupResult.coverUrl) {
        setLoading(false);
        isProcessingRef.current = false;
        if (isFastScanModeRef.current) {
          fastHadError.current = true;
          setNetworkErrorIsbnBanner(cleanIsbn);
          setStatusMessage({
            type: 'error',
            text: t('catalogsUnavailableFastMode', { isbn: cleanIsbn }),
          });
        } else {
          setHasScannerError(true);
          setStatusMessage({
            type: 'error',
            text: t('catalogsUnavailableNetworkError', { isbn: cleanIsbn }),
          });
        }
        return;
      }

      // Case C: No book record, with or without an ISBN cover
      if (!metadata && !existingInLibrary) {
        const coverUrl = lookupResult.coverUrl;
        if (coverUrl) setFoundCovers((previous) => ({ ...previous, [cleanIsbn]: coverUrl }));
        if (isFastScanModeRef.current) {
          fastHadError.current = true;
          setUnrecognizedIsbnBanner(cleanIsbn);
          setStatusMessage({
            type: 'info',
            text: t(lookupResult.coverUrl ? 'coverOnlyFastMode' : 'bookNotFoundFastMode', { isbn: cleanIsbn }),
          });
          isProcessingRef.current = false;
        } else {
          setStatusMessage({
            type: 'info',
            text: t(lookupResult.coverUrl ? 'coverOnlyStandardMode' : 'bookNotFoundStandardMode', { isbn: cleanIsbn }),
          });
          setManualModalIsbn(cleanIsbn);
          setShowManualModal(true);
        }
        setLoading(false);
        return;
      }

      // Case D: Found metadata or existing library book
      if (isFastScanModeRef.current) {
        const saved = await saveBookToDb(
          candidateBook,
          metadata?.source || (existingInLibrary ? 'Import' : undefined),
          signal,
        );
        if (signal.aborted) return;
        if (saved) {
          showFastScanSuccess();
        } else {
          isProcessingRef.current = false;
        }
      } else {
        setScannedMetadataToConfirm({
          bookData: candidateBook,
          sourceName: metadata?.source || (existingInLibrary ? 'Import' : undefined),
        });
      }
    } catch (err) {
      if (signal.aborted) return;
      console.error('Processing ISBN error:', err);
      if (isFastScanModeRef.current) fastHadError.current = true;
      setStatusMessage({ type: 'error', text: t('errorProcessingIsbn') });
      setHasScannerError(true);
      isProcessingRef.current = false;
    } finally {
      if (lookupRef.current === lookup) {
        lookupRef.current = null;
        setLoading(false);
      }
    }
  };

  const handleSkipIsbn = (isbnToSkip: string) => {
    if (!skippedIsbns.some((isbn) => bookScanKey(isbn) === bookScanKey(isbnToSkip))) {
      setSkippedIsbns((prev) => [...prev, isbnToSkip]);
    }
    setUnrecognizedIsbnBanner(null);
    setNetworkErrorIsbnBanner(null);
    isProcessingRef.current = false;
    setStatusMessage({
      type: 'info',
      text: t('bookSkippedMsg', { isbn: isbnToSkip }),
    });
  };

  const handleRetryNetworkIsbn = (isbnToRetry: string) => {
    if (isProcessingRef.current || isModalOpenRef.current) return;
    isProcessingRef.current = true;
    setNetworkErrorIsbnBanner(null);
    handleProcessIsbn(isbnToRetry);
  };

  const handleFinishFastScanning = () => {
    if (finishingBlocked) return;
    if (skippedIsbns.length === 0) {
      stopCamera();
      setIsFastScanMode(false);
      setIsProcessingSkippedList(false);
      if (fastSaved.current > 0 && !fastHadError.current && syncStatus === 'ready') {
        setStatusMessage(null);
        setShowFastCompletion(true);
      }
      return;
    }

    if (skippedIsbns.length === 1) {
      const targetIsbn = skippedIsbns[0];
      setManualModalIsbn(targetIsbn);
      setShowManualModal(true);
    } else {
      setIsProcessingSkippedList(true);
      setStatusMessage({
        type: 'info',
        text: t('rescanSkippedInstructions', { count: skippedIsbns.length }),
      });
    }
  };

  const saveBookToDb = async (bookData: Partial<Book>, sourceName?: string, signal?: AbortSignal): Promise<boolean> => {
    const currentShelfId = activeShelfIdRef.current;
    const currentShelfDetails = shelfDetailsRef.current;
    if (!currentShelfId || currentShelfDetails?.shelfId !== currentShelfId
      || (bookData.shelfId !== undefined && bookData.shelfId !== currentShelfId)) {
      return false;
    }

    const cleanIsbn = normalizeIsbn(bookData.isbn || '');
    const isbnKey = bookScanKey(cleanIsbn);
    const session = cameraSessionRef.current;
    const isCurrent = () => !signal?.aborted && session === cameraSessionRef.current
      && activeShelfIdRef.current === currentShelfId;

    try {
      const savedBook = await db.transaction('rw', [db.shelves, db.books], async () => {
        const shelf = await db.shelves.get(currentShelfId);
        if (!shelf) throw new Error('The target shelf no longer exists');

        const existing = isbnKey
          ? await db.books.where('shelfId').equals(currentShelfId)
              .and((book) => bookScanKey(book.isbn) === isbnKey).first()
          : undefined;
        if (!isCurrent()) return undefined;
        const scannedAt = new Date();
        if (existing?.id !== undefined) {
          const quantity = (existing.quantity || 1) + (bookData.quantity || 1);
          const changes = {
            quantity,
            scannedAt,
            ...getMissingBookDetails(existing, bookData, ['coverUrl', 'genre', 'keywords', 'illustrator']),
          };
          await db.books.update(existing.id, changes);
          return { book: { ...existing, ...changes }, isExisting: true };
        }

        const newBook: Book = {
          libraryId: shelf.libraryId,
          roomId: shelf.roomId,
          shelfId: currentShelfId,
          isbn: bookData.isbn || '',
          title: bookData.title || t('unknownTitle'),
          author: bookData.author || t('unknownAuthor'),
          publishedYear: bookData.publishedYear || '',
          translator: bookData.translator || '',
          illustrator: bookData.illustrator || '',
          editionNumber: bookData.editionNumber || '',
          quantity: bookData.quantity || 1,
          genre: bookData.genre || '',
          keywords: bookData.keywords || '',
          coverUrl: bookData.coverUrl || '',
          notes: bookData.notes || '',
          publisher: bookData.publisher || '',
          placeOfPublication: bookData.placeOfPublication || '',
          cnb: bookData.cnb || '',
          physicalDescription: bookData.physicalDescription || '',
          scannedAt,
        };
        const id = await db.books.add(newBook);
        return { book: { ...newBook, id }, isExisting: false };
      });

      if (!savedBook || !isCurrent()) return false;
      const { book, isExisting } = savedBook;
      if (isFastScanModeRef.current) fastSaved.current += 1;
      setRecentScans((prev) => [book, ...prev.filter((scan) => scan.id !== book.id)]);
      const skippedIsbns = skippedIsbnsRef.current;
      const remaining = skippedIsbns.filter((isbn) => bookScanKey(isbn) !== isbnKey);
      if (remaining.length < skippedIsbns.length) {
        setSkippedIsbns(remaining);

        if (remaining.length === 0) {
          setIsProcessingSkippedList(false);
          setIsFastScanMode(false);
          setStatusMessage({
            type: 'success',
            text: t('allSkippedSavedSuccess'),
          });
          return true;
        } else {
          setStatusMessage({
            type: 'info',
            text: t('bookSavedRemainingSkipped', { count: remaining.length }),
          });
          return true;
        }
      }

      if (isExisting) {
        setStatusMessage({
          type: 'success',
          text: t('quantityIncreasedMsg', { qty: book.quantity, shelf: currentShelfDetails.shelfName }),
        });
        return true;
      }

      const formattedSource = sourceName ? `${t('sourceLabelPrefix')} ${sourceName}` : t('manualSource');
      setStatusMessage({
        type: 'success',
        text: t('bookSavedSuccess', {
          shelf: currentShelfDetails.shelfName,
          source: formattedSource,
          qty: book.quantity,
        }),
      });
      return true;
    } catch (dbError) {
      if (!isCurrent()) return false;
      console.error('Failed to save book to database:', dbError);
      if (isFastScanModeRef.current) fastHadError.current = true;
      setHasScannerError(true);
      setStatusMessage({
        type: 'error',
        text: t('dbSaveError'),
      });
      return false;
    }
  };

  const saveFromModal = async (bookData: Partial<Book>, source?: string) => {
    if (savingRef.current) return false;

    const session = cameraSessionRef.current;
    savingRef.current = true;
    setSaving(true);
    setModalSaveError(undefined);
    try {
      const saved = await saveBookToDb(bookData, source);
      if (!saved && session === cameraSessionRef.current) setModalSaveError(t('dbSaveError'));
      return saved;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const handleManualSubmitIsbn = (e: React.FormEvent) => {
    e.preventDefault();
    if (manualIsbn.trim()) {
      if (isProcessingRef.current || isModalOpenRef.current) return;
      isProcessingRef.current = true;
      const isbnToLookup = manualIsbn;
      setManualIsbn('');
      handleProcessIsbn(isbnToLookup);
    }
  };

  const helpButton = (panel: keyof typeof panelHelp) => (
    <button
      type="button"
      aria-label={t('scannerPanelHelp', { panel: t(panelHelp[panel].title) })}
      aria-haspopup="dialog"
      onClick={() => setOpenHelp(panel)}
      className="absolute right-1 top-0.5 grid size-11 place-items-center rounded-lg text-current hover:bg-current/10 focus-visible:ring-2 focus-visible:ring-current sm:right-2 sm:top-1"
    >
      <Info className="size-[18px]" aria-hidden="true" />
    </button>
  );

  const scanInstructions = (onManualEntry: () => void) => (
    <>
      <img src={barcodeExample} alt={t('scanGuideImage')} className="mx-auto my-4 w-48 rounded-lg border border-slate-200" />
      <p className="text-sm leading-relaxed">
        {t('scanGuideText')}{' '}
        <button type="button" onClick={onManualEntry} disabled={!activeShelfId}
          className="font-semibold text-indigo-700 underline disabled:opacity-50">
          {t('scanGuideManual')}
        </button>.
      </p>
    </>
  );

  return (
    <div className="max-w-4xl mx-auto px-4 py-2 sm:p-6 space-y-2 sm:space-y-6">
      {/* Target Shelf Banner */}
      {shelfDetails ? (
        <div className="relative bg-emerald-600 text-on-accent p-2.5 sm:p-4 pr-12 sm:pr-14 rounded-xl sm:rounded-2xl shadow-md flex items-center justify-between">
          {helpButton('location')}
          <div>
            <span className="text-[10px] sm:text-xs font-semibold uppercase tracking-wider block">
              {t('targetScanLocation')}
            </span>
            <div className="text-xs sm:text-lg font-bold">
              {shelfDetails.libraryName} &rarr; {shelfDetails.roomName} &rarr;{' '}
              <span className="underline decoration-2">{shelfDetails.shelfName}</span>
            </div>
          </div>
          <button
            onClick={onNavigateToStructure}
            className="text-xs bg-emerald-700 hover:bg-emerald-800 text-on-accent font-medium px-2.5 py-1 sm:px-3 sm:py-1.5 rounded-lg transition cursor-pointer shrink-0 ml-2"
          >
            {t('changeShelf')}
          </button>
        </div>
      ) : (
        <div className="relative bg-amber-50 border-2 border-amber-400 p-4 pr-12 sm:pr-14 rounded-2xl flex items-center justify-between">
          {helpButton('location')}
          <div className="flex items-center gap-3">
            <AlertCircle className="w-6 h-6 text-amber-600 shrink-0" />
            <div>
              <h3 className="font-bold text-amber-900 text-sm">
                {t('noShelfSelectedTitle')}
              </h3>
              <p className="text-xs text-amber-700">
                {t('noShelfSelectedDesc')}
              </p>
            </div>
          </div>
          <button
            onClick={onNavigateToStructure}
            className="bg-amber-500 text-on-warning text-xs font-bold px-4 py-2 rounded-xl hover:bg-amber-400 transition cursor-pointer"
          >
            {t('selectShelfBtn')}
          </button>
        </div>
      )}

      {/* Fast Scan Mode Toggle Banner */}
      <div className={`relative pr-12 sm:p-4 sm:pr-14 rounded-xl sm:rounded-2xl transition sm:shadow-sm ${
        isFastScanMode
          ? 'p-2.5 border bg-amber-50 border-amber-300 text-amber-900 shadow-sm'
          : 'sm:border sm:bg-white sm:border-slate-200 text-slate-800'
      }`}>
        {helpButton('fast')}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-4">
          {!isFastScanMode ? (
            <>
              {/* Desktop view header & description */}
              <div className="hidden sm:flex items-center gap-3">
                <div className="p-2.5 rounded-xl bg-indigo-50 text-indigo-600">
                  <Zap className="w-6 h-6" />
                </div>
                <div>
                  <h3 className="font-bold text-sm sm:text-base">
                    {t('fastScanModeTitle')}
                  </h3>
                </div>
              </div>

              {/* Mobile button */}
              <button
                onClick={enableFastScanning}
                className="w-full min-h-12 sm:hidden py-2.5 px-4 bg-amber-500 hover:bg-amber-400 text-on-warning font-bold text-xs rounded-xl transition shadow-xs flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Zap className="w-4 h-4 fill-current" />
                <span>{t('fastScanModeTitle')}</span>
              </button>

              {/* Desktop toggle button */}
              <div className="hidden sm:flex items-center gap-2 shrink-0">
                <button
                  onClick={enableFastScanning}
                  className="py-2.5 px-4 bg-amber-500 hover:bg-amber-400 text-on-warning font-bold text-xs rounded-xl transition shadow-xs flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Zap className="w-4 h-4 fill-current" />
                  <span>{t('turnOnFastScan')}</span>
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="flex items-center gap-2 sm:gap-3">
                <div className="p-2 sm:p-2.5 rounded-xl bg-amber-500 text-on-warning shrink-0">
                  <Zap className="w-5 h-5 sm:w-6 sm:h-6" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="font-bold text-xs sm:text-base">
                      {t('fastScanModeTitle')}
                    </h3>
                    <span className="bg-amber-500 text-on-warning text-[9px] sm:text-[10px] uppercase font-bold px-1.5 sm:px-2 py-0.5 rounded-full">
                      {t('fastScanModeActive')}
                    </span>
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  onClick={handleFinishFastScanning}
                  disabled={finishingBlocked}
                  className="flex-1 sm:flex-initial py-2 sm:py-2.5 px-3 sm:px-4 bg-emerald-600 hover:bg-emerald-700 text-on-accent font-bold text-xs rounded-lg sm:rounded-xl transition shadow-xs flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <ArrowRight className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                  <span>
                    {t('finishFastScan')} ({skippedIsbns.length})
                  </span>
                </button>
                <button
                  onClick={() => {
                    setIsFastScanMode(false);
                    setSkippedIsbns([]);
                    setUnrecognizedIsbnBanner(null);
                    setNetworkErrorIsbnBanner(null);
                    setIsProcessingSkippedList(false);
                  }}
                  className="py-2 sm:py-2.5 px-2.5 sm:px-3 bg-slate-200 hover:bg-slate-300 text-slate-700 font-semibold text-xs rounded-lg sm:rounded-xl transition cursor-pointer"
                >
                  {t('turnOffFastScan')}
                </button>
              </div>
            </>
          )}
        </div>

        {/* Skipped ISBNs badge bar */}
        {skippedIsbns.length > 0 && (
          <div className="mt-2.5 sm:mt-3 pt-2.5 sm:pt-3 border-t border-amber-200 flex flex-wrap items-center gap-1.5 sm:gap-2 text-xs">
            <span className="font-semibold text-amber-900 text-[11px] sm:text-xs">
              {t('skippedIsbnsTitle')} ({skippedIsbns.length}):
            </span>
            {skippedIsbns.map((isbn) => (
              <span
                key={isbn}
                className="bg-amber-200/80 text-amber-900 font-mono px-1.5 py-0.5 rounded font-semibold text-[10px] sm:text-[11px]"
              >
                {isbn}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* OCR Error Notification Banner: Initial failure */}
      {ocrErrorState === 'initial_failure' && (
        <div className="bg-amber-50 border-2 border-amber-400 p-4 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 animate-fade-in shadow-sm">
          <div className="flex items-center gap-3">
            <AlertCircle className="w-6 h-6 text-amber-600 shrink-0" />
            <div>
              <div className="font-bold text-amber-900 text-sm">
                {t('ocrInitialFailureTitle')}
              </div>
              <p className="text-xs text-amber-700">
                {t('ocrInitialFailureDesc')}
              </p>
            </div>
          </div>
          <button
            onClick={() => {
              setOcrErrorState(null);
              startCamera();
            }}
            className="py-2 px-4 bg-amber-500 hover:bg-amber-400 text-on-warning font-bold text-xs rounded-xl transition flex items-center justify-center gap-1.5 shadow-xs cursor-pointer shrink-0"
          >
            <RefreshCw className="w-4 h-4" />
            <span>{t('retryBtn')}</span>
          </button>
        </div>
      )}

      {/* OCR Error Notification Banner: Persistent failure */}
      {ocrErrorState === 'persistent_failure' && (
        <div className="bg-red-50 border-2 border-red-400 p-4 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 animate-fade-in shadow-sm">
          <div className="flex items-center gap-3">
            <AlertCircle className="w-6 h-6 text-red-600 shrink-0" />
            <div>
              <div className="font-bold text-red-900 text-sm">
                {t('ocrPersistentFailureTitle')}
              </div>
              <p className="text-xs text-red-700">
                {t('ocrPersistentFailureDesc')}
              </p>
            </div>
          </div>
          <button
            onClick={() => {
              setOcrErrorState(null);
              setManualModalIsbn('');
              setShowManualModal(true);
            }}
            className="py-2 px-4 bg-indigo-600 hover:bg-indigo-700 text-on-accent font-bold text-xs rounded-xl transition flex items-center justify-center gap-1.5 shadow-xs cursor-pointer shrink-0"
          >
            <Edit3 className="w-4 h-4" />
            <span>{t('manualIsbnEntryBtn')}</span>
          </button>
        </div>
      )}

      {/* Network Error banner in Fast Mode */}
      {networkErrorIsbnBanner && isFastScanMode && (
        <div className="bg-red-50 border-2 border-red-400 p-4 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 animate-fade-in">
          <div className="flex items-center gap-3">
            <AlertCircle className="w-6 h-6 text-red-600 shrink-0" />
            <div>
              <div className="font-bold text-red-900 text-sm">
                {t('networkErrorBannerTitle', { isbn: networkErrorIsbnBanner })}
              </div>
              <p className="text-xs text-red-700">
                {t('networkErrorBannerDesc')}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => handleRetryNetworkIsbn(networkErrorIsbnBanner)}
              className="py-2 px-4 bg-indigo-600 hover:bg-indigo-700 text-on-accent font-bold text-xs rounded-xl transition flex items-center gap-1.5 shadow-xs cursor-pointer"
            >
              <RefreshCw className="w-4 h-4" />
              <span>{t('retryBtn')}</span>
            </button>
            <button
              onClick={() => handleSkipIsbn(networkErrorIsbnBanner)}
              className="py-2 px-3 bg-red-100 hover:bg-red-200 text-red-900 font-semibold text-xs border border-red-300 rounded-xl transition cursor-pointer"
            >
              {t('skipBookBtn')}
            </button>
          </div>
        </div>
      )}

      {/* Unrecognized ISBN banner in Fast Mode */}
      {unrecognizedIsbnBanner && isFastScanMode && (
        <div className="bg-amber-100 border-2 border-amber-400 p-4 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 animate-fade-in">
          <div className="flex items-center gap-3">
            <AlertCircle className="w-6 h-6 text-amber-700 shrink-0" />
            <div>
              <div className="font-bold text-amber-900 text-sm">
                {t(foundCovers[unrecognizedIsbnBanner] ? 'coverOnlyBannerTitle' : 'unrecognizedBannerTitle', { isbn: unrecognizedIsbnBanner })}
              </div>
              <p className="text-xs text-amber-800">
                {t('unrecognizedBannerDesc')}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => handleSkipIsbn(unrecognizedIsbnBanner)}
              className="py-2 px-4 bg-amber-500 hover:bg-amber-400 text-on-warning font-bold text-xs rounded-xl transition flex items-center gap-1.5 shadow-xs cursor-pointer"
            >
              <SkipForward className="w-4 h-4" />
              <span>{t('skipBookBtn')}</span>
            </button>
            <button
              onClick={() => {
                const targetIsbn = unrecognizedIsbnBanner;
                setUnrecognizedIsbnBanner(null);
                setManualModalIsbn(targetIsbn);
                setShowManualModal(true);
              }}
              className="py-2 px-3 bg-white hover:bg-amber-50 text-amber-900 font-semibold text-xs border border-amber-300 rounded-xl transition cursor-pointer"
            >
              {t('fillNowBtn')}
            </button>
          </div>
        </div>
      )}

      {/* Recovery / Reset Button Banner (Appears only when an error occurs) */}
      {hasScannerError && (
        <div className="bg-chrome-panel text-chrome-text p-3.5 sm:p-4 rounded-xl sm:rounded-2xl shadow-md flex items-center justify-between animate-fade-in">
          <div className="flex items-center gap-3">
            <RotateCcw className="w-5 h-5 text-amber-400 shrink-0" />
            <div>
              <div className="font-bold text-xs sm:text-sm">
                {t('readingTroubleTitle')}
              </div>
              <p className="text-[11px] sm:text-xs text-chrome-muted">
                {t('readingTroubleDesc')}
              </p>
            </div>
          </div>
          <button
            onClick={handleResetScanner}
            className="py-1.5 px-3 bg-amber-500 hover:bg-amber-400 text-on-warning font-bold text-xs rounded-lg transition shrink-0 ml-3 cursor-pointer"
          >
            {t('resetScannerBtn')}
          </button>
        </div>
      )}

      {/* Re-scan prompt mode for multiple skipped books */}
      {isProcessingSkippedList && (
        <div className="bg-indigo-600 text-on-accent p-4 rounded-2xl shadow-md flex items-center justify-between">
          <div className="flex items-center gap-3">
            <RefreshCw className="w-6 h-6 opacity-80 animate-spin" />
            <div>
              <div className="font-bold text-sm">
                {t('rescanSkippedHeading', { count: skippedIsbns.length })}
              </div>
              <p className="text-xs">
                {t('rescanSkippedSubheading')}
              </p>
            </div>
          </div>
          <button
            onClick={() => {
              if (skippedIsbns.length > 0) {
                setManualModalIsbn(skippedIsbns[0]);
                setShowManualModal(true);
              }
            }}
            className="py-1.5 px-3 bg-indigo-700 hover:bg-indigo-800 text-on-accent text-xs font-semibold rounded-lg transition"
          >
            {t('selectFromListBtn')}
          </button>
        </div>
      )}

      {showScanGuide && (
        <ScannerDialog title={t('scanGuideTitle')} onClose={() => setShowScanGuide(false)}>
          {scanInstructions(() => {
            rememberScanGuide();
            setManualModalIsbn('');
            setShowManualModal(true);
          })}
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <button type="button" className="rounded-lg border border-slate-200 px-3 py-2" onClick={() => setShowScanGuide(false)}>
              {t('cancelBtn')}
            </button>
            <button type="button" className="rounded-lg bg-indigo-600 px-3 py-2 font-semibold text-on-accent" onClick={(event) => {
              event.currentTarget.closest('dialog')?.close();
              rememberScanGuide();
              scanNow();
            }}>{t('startScanningBtn')}</button>
          </div>
        </ScannerDialog>
      )}
      {openHelp && (
        <ScannerDialog title={t(panelHelp[openHelp].title)} onClose={() => setOpenHelp(null)} dismissOnBackdrop>
          {openHelp === 'camera' ? scanInstructions(() => {
            setOpenHelp(null);
            setManualModalIsbn('');
            setShowManualModal(true);
          }) : (
            <p className="mt-3 text-sm leading-relaxed">{t(panelHelp[openHelp].description)}</p>
          )}
          <div className="mt-4 flex justify-end">
            <button type="button" className="rounded-lg border border-slate-200 px-3 py-2" onClick={() => setOpenHelp(null)}>
              {t('closeTooltip')}
            </button>
          </div>
        </ScannerDialog>
      )}
      {showFastCompletion && (
        <ScannerDialog title={t('fastScanCompletedMsg')} onClose={() => setShowFastCompletion(false)}>
          <img src={catThumbsupImg} alt="" className="mx-auto my-3 size-28 object-contain" />
          <button type="button" className="w-full rounded-lg bg-indigo-600 px-3 py-2 font-semibold text-on-accent"
            onClick={() => { setShowFastCompletion(false); onNavigateToStructure(); }}>
            {t('fastScanContinue')}
          </button>
        </ScannerDialog>
      )}

      {/* Main Scanner Section */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-2 sm:gap-6">
        {/* Left: Camera Scanner Box */}
        <div className="relative bg-white rounded-2xl shadow-sm border border-slate-200 p-5 flex flex-col items-center text-center">
          {helpButton('camera')}
          <h3 className="mx-8 text-base font-bold text-slate-800 mb-3 flex items-center gap-2">
            <Camera className="w-5 h-5 shrink-0 text-indigo-600" />
            {t('cameraScannerHeading')}
          </h3>

          <div className="w-full relative bg-overlay rounded-xl overflow-hidden h-[180px] sm:h-auto min-h-[180px] sm:min-h-[220px] flex items-center justify-center mb-3">
            <video
              ref={videoRef}
              onPlaying={({ currentTarget }) => {
                if (isScanningRef.current && hasCameraFrame(currentTarget)) {
                  readingSinceRef.current ??= Date.now();
                }
              }}
              className="w-full h-full object-cover max-h-[180px] sm:max-h-[300px]"
              playsInline
              muted
            />

            {/* Thumbs-Up Overlay (Fast mode success cat display) */}
            {showThumbsUpOverlay && (
              <div className="absolute inset-0 bg-overlay/85 backdrop-blur-xs flex flex-col items-center justify-center p-2 z-20 animate-fade-in">
                <img
                  src={catThumbsupImg}
                  alt="Kniha naskenována!"
                  className="w-20 h-20 sm:w-28 sm:h-28 object-contain animate-bounce"
                />
                <span className="text-on-accent font-bold text-xs sm:text-sm mt-1 bg-emerald-600 px-3 py-1 rounded-full shadow-md">
                  {t('bookSavedOverlay')}
                </span>
              </div>
            )}

            {isScanning && !showThumbsUpOverlay && (
              <div className="absolute inset-0 pointer-events-none flex items-center justify-center p-2 sm:p-4">
                <div className="w-full max-w-[320px] h-20 sm:h-32 border-2 border-dashed border-emerald-400/80 rounded-xl sm:rounded-2xl bg-emerald-500/10 shadow-lg animate-pulse" />
              </div>
            )}

            {!isScanning && !showThumbsUpOverlay && (
              <button
                type="button"
                onClick={launchScanning}
                disabled={!activeShelfId}
                aria-label={t('startScanningBtn')}
                className="absolute inset-0 flex flex-col sm:flex-col items-center justify-center p-2 sm:p-4 bg-overlay/90 space-y-1 sm:space-y-3 cursor-pointer disabled:cursor-not-allowed disabled:opacity-60"
              >
                <Camera className="w-8 h-8 sm:w-12 sm:h-12 text-overlay-muted stroke-1" />
              </button>
            )}
          </div>

          {/* Progress Bar with Loading Cat below scanner camera */}
          {loading && (
            <div className="w-full mb-3 p-3 bg-slate-900/5 rounded-xl border border-slate-200 flex flex-col items-center animate-fade-in">
              <img
                src={catLoadingImg}
                alt={t('searchingInCatalogs')}
                className="w-10 h-10 object-contain mb-1.5 animate-bounce"
              />
              <div className="w-full bg-slate-200 rounded-full h-3 overflow-hidden border border-slate-300 relative shadow-inner">
                <div className="bg-black h-full rounded-full w-full animate-pulse relative overflow-hidden" />
              </div>
              <span className="text-[11px] font-semibold text-slate-700 mt-1.5">
                {t('searchingInCatalogs')}
              </span>
            </div>
          )}

          <div className="w-full flex gap-2">
            {!isScanning ? (
              <button
                onClick={launchScanning}
                disabled={!activeShelfId}
                className="w-full py-2.5 px-4 bg-indigo-600 hover:bg-indigo-700 text-on-accent font-semibold text-sm rounded-xl transition shadow-sm disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 cursor-pointer"
              >
                <Camera className="w-4 h-4" />
                <span>{t('startScanningBtn')}</span>
              </button>
            ) : (
              <button
                onClick={stopCamera}
                className="w-full py-2.5 px-4 bg-danger hover:bg-danger-hover text-on-danger inset-ring-1 inset-ring-danger-outline font-semibold text-sm rounded-xl transition shadow-sm flex items-center justify-center gap-2 cursor-pointer"
              >
                <RefreshCw className="w-4 h-4" />
                <span>{t('stopCameraBtn')}</span>
              </button>
            )}
          </div>
        </div>

        {/* Right: Manual ISBN / Ruční vložení */}
        <div className="relative bg-white rounded-2xl shadow-sm border border-slate-200 p-5 flex flex-col justify-between">
          {helpButton('manual')}
          <div>
            <h3 className="text-base font-bold text-slate-800 mb-3 pr-8 flex items-center gap-2">
              <Search className="w-5 h-5 shrink-0 text-indigo-600" />
              {t('manualIsbnHeading')}
            </h3>

            <form onSubmit={handleManualSubmitIsbn} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  {t('manualIsbnLabel')}
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={manualIsbn}
                    onChange={(e) => setManualIsbn(e.target.value)}
                    placeholder="978-80-..."
                    className="min-w-0 flex-1 px-3 py-2 text-sm border border-slate-300 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none font-mono"
                  />
                  <button
                    type="submit"
                    disabled={!activeShelfId || !manualIsbn.trim() || loading}
                    className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-on-accent text-sm font-semibold rounded-xl transition disabled:opacity-50 cursor-pointer"
                  >
                    {t('searchBtn')}
                  </button>
                </div>
              </div>
            </form>
          </div>

          <div className="mt-6 pt-4 border-t border-slate-100">
            <p className="text-xs text-slate-500 mb-2">
              {t('noIsbnQuestion')}
            </p>
            <button
              onClick={() => {
                setManualModalIsbn('');
                setShowManualModal(true);
              }}
              disabled={!activeShelfId}
              className="w-full py-2.5 px-4 bg-slate-100 hover:bg-slate-200 text-slate-800 font-semibold text-sm rounded-xl transition flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
            >
              <BookPlus className="w-4 h-4 text-indigo-600" />
              <span>{t('fullManualEntryBtn')}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Status Alert Banner */}
      {statusMessage && (
        <div
          className={`p-4 rounded-xl flex items-center gap-3 text-sm font-medium ${
            statusMessage.type === 'success'
              ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
              : statusMessage.type === 'error'
              ? 'bg-red-50 text-red-800 border border-red-200'
              : 'bg-indigo-50 text-indigo-800 border border-indigo-200'
          }`}
        >
          {statusMessage.type === 'success' && <CheckCircle className="w-5 h-5 text-emerald-600 shrink-0" />}
          {statusMessage.type === 'error' && <AlertCircle className="w-5 h-5 text-red-600 shrink-0" />}
          {statusMessage.type === 'info' && <RefreshCw className={`w-5 h-5 text-indigo-600 shrink-0 ${loading ? 'animate-spin' : ''}`} />}
          <span>{statusMessage.text}</span>
        </div>
      )}

      {/* Recent Session Scans List */}
      <div className="relative bg-white rounded-2xl shadow-sm border border-slate-200 p-5">
        {helpButton('recent')}
        <h3 className="text-sm font-bold text-slate-800 mb-3 pr-8">
          {t('recentScansHeading')} ({recentScans.length})
        </h3>

        {recentScans.length === 0 ? (
          <p className="text-xs text-slate-400 py-3 text-center">
            {t('noRecentScans')}
          </p>
        ) : (
          <div className="space-y-2 max-h-60 overflow-y-auto">
            {recentScans.map((book) => (
              <div
                key={book.id}
                className="flex items-center justify-between p-3 bg-slate-50 rounded-xl text-xs border border-slate-100 gap-3"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <BookCoverImage
                    src={book.coverUrl}
                    isbn={book.isbn}
                    bookId={book.id}
                    alt={book.title}
                    className="w-9 h-12 object-cover rounded-md border border-slate-200 shrink-0 bg-slate-200"
                    fallback={
                      <div className="w-9 h-12 bg-slate-200 border border-slate-300 rounded-md flex items-center justify-center text-slate-400 shrink-0">
                        <ImageIcon className="w-5 h-5 stroke-1" />
                      </div>
                    }
                  />
                  <div className="min-w-0">
                    <div className="font-bold text-slate-900 truncate">{book.title}</div>
                    <div className="text-slate-500 truncate">
                      {book.author} {book.publishedYear ? `(${book.publishedYear})` : ''} | ISBN:{' '}
                      {book.isbn || t('noIsbnText')}
                    </div>
                    {(book.genre || book.keywords) && (
                      <div className="text-[10px] text-indigo-600 truncate mt-0.5">
                        {book.genre && <span className="font-semibold">{book.genre}</span>}
                        {book.genre && book.keywords && ' • '}
                        {book.keywords && <span>{book.keywords}</span>}
                      </div>
                    )}
                  </div>
                </div>
                <div className="text-right">
                  <span className="inline-block bg-indigo-100 text-indigo-800 px-2 py-0.5 rounded font-semibold">
                    {t('quantityLabel')} {book.quantity || 1} {t('piecesSuffix')}
                  </span>
                  <div className="text-[10px] text-slate-400 mt-0.5">
                    {new Date(book.scannedAt).toLocaleTimeString()}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* STANDARD MODE BOOK CONFIRMATION MODAL */}
      {!isFastScanMode && scannedMetadataToConfirm && shelfDetails && (
        <BookConfirmModal
          initialData={scannedMetadataToConfirm.bookData}
          shelfName={shelfDetails.shelfName}
          saving={saving}
          saveError={modalSaveError}
          sourceName={scannedMetadataToConfirm.sourceName}
          onConfirm={async (confirmedData) => {
            if (!await saveFromModal(confirmedData, scannedMetadataToConfirm.sourceName)) return;
            setScannedMetadataToConfirm(null);
            releaseModalLock();
          }}
          onCancel={() => {
            setScannedMetadataToConfirm(null);
            releaseModalLock();
            setStatusMessage({ type: 'info', text: t('confirmCancelMsg') });
          }}
        />
      )}

      {/* DUPLICATE MODAL */}
      {duplicateBook && pendingBookData && shelfDetails && (
        <DuplicateModal
          existingBook={duplicateBook}
          shelfName={shelfDetails.shelfName}
          saving={saving}
          saveError={modalSaveError}
          onAddExemplar={async () => {
            const inFastMode = isFastScanModeRef.current;
            if (!await saveFromModal(pendingBookData, t('duplicateSourceAnotherCopy'))) return;
            setDuplicateBook(null);
            setPendingBookData(null);
            if (inFastMode) {
              showFastScanSuccess();
            } else {
              releaseModalLock();
            }
          }}
          onCancel={() => {
            setDuplicateBook(null);
            setPendingBookData(null);
            releaseModalLock();
            setStatusMessage({ type: 'info', text: t('duplicateCancelledMsg') });
          }}
        />
      )}

      {/* MANUAL BOOK MODAL */}
      {showManualModal && shelfDetails && (
        <ManualBookModal
          initialIsbn={manualModalIsbn}
          initialCoverUrl={foundCovers[manualModalIsbn]}
          shelfName={shelfDetails.shelfName}
          saving={saving}
          saveError={modalSaveError}
          onSave={async (bookData) => {
            if (!await saveFromModal(bookData, t('manualSourceLabel'))) return;
            setShowManualModal(false);
            releaseModalLock();
          }}
          onClose={() => {
            setShowManualModal(false);
            releaseModalLock();
          }}
        />
      )}
    </div>
  );
};
